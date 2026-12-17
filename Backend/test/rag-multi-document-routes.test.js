// Multi-document RAG endpoint integration tests.
//
// Tests the complete HTTP request-response cycle using
// real Express routes, authentication and controllers.
//
// Database and Gemini calls are mocked to avoid modifying
// real records or consuming API credits.

import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

// Configure test settings before importing application modules.
process.env.JWT_SECRET ||= "rag-multi-document-test-secret";
process.env.RAG_SEARCH_THRESHOLD = "0.45";

const { db } = await import("../db/config.js");

const { default: ragRoutes } = await import(
  "../src/api/rag/routes/rag.routes.js"
);

const { errorHandler } = await import(
  "../src/middleware/error-handler.js"
);

const {
  geminiEmbeddingTransport,
  geminiTextTransport,
  MULTI_DOCUMENT_SYSTEM_INSTRUCTION,
} = await import(
  "../src/api/rag/service/ragGemini.service.js"
);

const {
  MULTI_DOCUMENT_NOT_FOUND_ANSWER,
} = await import(
  "../src/api/rag/service/multiDocument.service.js"
);

const jwt = (await import("jsonwebtoken")).default;

// ==================================================
// 1. EXPRESS TEST SERVER
// ==================================================

const app = express();

app.use(express.json());
app.use("/api/rag", ragRoutes);
app.use(errorHandler);

// Port 0 allows the operating system to select a free port.
// This avoids conflicts with the development server.
const server = app.listen(0, "127.0.0.1");

await new Promise((resolve) =>
  server.once("listening", resolve),
);

// Save original dependencies so every test starts cleanly.
const originalExecute = db.execute;
const originalEmbed =
  geminiEmbeddingTransport.requestEmbeddings;
const originalGenerate =
  geminiTextTransport.generateJson;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;

afterEach(() => {
  db.execute = originalExecute;
  geminiEmbeddingTransport.requestEmbeddings =
    originalEmbed;
  geminiTextTransport.generateJson =
    originalGenerate;
  console.error = originalConsoleError;
  console.warn = originalConsoleWarn;
});

// Close the temporary HTTP server after all tests.
after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) =>
      error ? reject(error) : resolve(),
    ),
  );
});

// ==================================================
// 2. TEST FIXTURES
// ==================================================

const OWNER_ID = 7;
const OTHER_USER_ID = 8;

const createToken = (id = OWNER_ID) =>
  jwt.sign({ id }, process.env.JWT_SECRET);

const ENDPOINTS = ["search", "query"];

/**
 * Creates a valid 768-dimensional embedding.
 * Known vector directions produce predictable similarity.
 */
function vector(x, y) {
  return [x, y, ...Array(766).fill(0)];
}

const STRONG_MATCH = vector(1, 0);
const MEDIUM_MATCH = vector(0.8, 0.6);
const WEAK_MATCH = vector(0.6, 0.8);
const IRRELEVANT = vector(0, 1);

// Documents owned by different users and in different states.
const defaultDocuments = [
  {
    document_id: 5,
    user_id: OWNER_ID,
    title: "React Guide.pdf",
    status: "ready",
    storage_path: "7/doc-5.pdf",
  },
  {
    document_id: 9,
    user_id: OWNER_ID,
    title: "React Hooks.pdf",
    status: "ready",
    storage_path: "7/doc-9.pdf",
  },
  {
    document_id: 10,
    user_id: OWNER_ID,
    title: "Unselected Document.pdf",
    status: "ready",
    storage_path: "7/doc-10.pdf",
  },
  {
    document_id: 6,
    user_id: OTHER_USER_ID,
    title: "Private Document.pdf",
    status: "ready",
    storage_path: "8/doc-6.pdf",
  },
  {
    document_id: 11,
    user_id: OWNER_ID,
    title: "Processing Document.pdf",
    status: "processing",
  },
  {
    document_id: 12,
    user_id: OWNER_ID,
    title: "Failed Document.pdf",
    status: "failed",
  },
];

/**
 * Creates a simulated chunk and its stored embedding.
 */
function chunk(
  chunkId,
  documentId,
  chunkIndex,
  embedding,
  content,
  pageStart,
  pageEnd = pageStart,
) {
  return {
    chunk_id: chunkId,
    document_id: documentId,
    chunk_index: chunkIndex,
    content,
    page_start: pageStart,
    page_end: pageEnd,
    embedding: JSON.stringify(embedding),
    status: "ready",
  };
}

const defaultChunks = [
  chunk(
    101, 5, 0, STRONG_MATCH,
    "React is a library for building user interfaces.",
    1,
  ),
  chunk(
    102, 5, 1, MEDIUM_MATCH,
    "React applications use reusable components.",
    2,
  ),
  chunk(
    201, 9, 0, WEAK_MATCH,
    "Hooks allow function components to use state.",
    3, 4,
  ),
  chunk(
    103, 5, 2, IRRELEVANT,
    "Installation requires Node.js.",
    5,
  ),
  chunk(
    301, 10, 0, STRONG_MATCH,
    "UNSELECTED_DOCUMENT_CONTENT",
    1,
  ),
  chunk(
    401, 6, 0, STRONG_MATCH,
    "FOREIGN_USER_SECRET_CONTENT",
    1,
  ),
];

const validBody = {
  documentIds: [5, 9],
  query: "Explain React and Hooks.",
  k: 3,
};

// ==================================================
// 3. MOCK DATABASE
// ==================================================

/**
 * Simulates document ownership checks and chunk retrieval.
 *
 * The mock also verifies that the actual SQL contains
 * the required ownership and document-selection filters.
 *
 * This prevents the tests from passing merely because
 * the mock independently filters unauthorized records.
 */
function createFakeDb({
  documents = defaultDocuments,
  chunks = defaultChunks,
  failOn,
} = {}) {
  const calls = [];

  db.execute = withActiveAccount(async (rawSql, params) => {
    const sql = rawSql.replace(/\s+/g, " ").trim();

    calls.push({ sql, params });

    // Query 1: verify ownership of all selected documents.
    if (
      sql.includes("FROM documents") &&
      !sql.includes("FROM document_chunks")
    ) {
      if (failOn === "documents") {
        throw new Error("Simulated database failure");
      }

      assert.match(sql, /user_id\s*=\s*\?/i);
      assert.match(sql, /document_id\s+IN\s*\(/i);

      const [userId, ...documentIds] = params;

      const rows = documents
        .filter(
          (document) =>
            document.user_id === Number(userId) &&
            documentIds.includes(document.document_id),
        )
        .map(({ document_id, title, status }) => ({
          document_id,
          title,
          status,
        }));

      return [rows, undefined];
    }

    // Query 2: retrieve vectors from selected owned documents.
    if (sql.includes("FROM document_chunks")) {
      if (failOn === "chunks") {
        throw new Error("Simulated chunk retrieval failure");
      }

      assert.match(sql, /d\.user_id\s*=\s*\?/i);
      assert.match(sql, /c\.document_id\s+IN\s*\(/i);
      assert.match(sql, /d\.status\s*=\s*'ready'/i);
      assert.match(sql, /v\.status\s*=\s*'ready'/i);

      const [userId, ...documentIds] = params;

      const rows = chunks
        .filter((item) => {
          const document = documents.find(
            (d) => d.document_id === item.document_id,
          );

          return (
            documentIds.includes(item.document_id) &&
            document?.user_id === Number(userId) &&
            document?.status === "ready" &&
            item.status === "ready"
          );
        })
        .map((item) => ({
          ...item,
          document_title: documents.find(
            (d) => d.document_id === item.document_id,
          ).title,
        }));

      return [rows, undefined];
    }

    throw new Error(`Unexpected SQL: ${sql}`);
  });

  return calls;
}

// ==================================================
// 4. MOCK GEMINI
// ==================================================

/**
 * Records embedding requests and returns known vectors.
 */
function mockEmbeddings({
  embedding = STRONG_MATCH,
  fail = false,
} = {}) {
  const calls = [];

  geminiEmbeddingTransport.requestEmbeddings =
    async (texts, taskType) => {
      calls.push({ texts, taskType });

      if (fail) {
        throw Object.assign(
          new Error("Gemini quota exceeded"),
          { status: 429 },
        );
      }

      return texts.map(() => embedding);
    };

  return calls;
}

/**
 * Returns simulated structured Gemini responses.
 *
 * Multiple replies allow us to test regeneration after
 * an invalid first response.
 */
function mockAnswer(
  replies = [
    {
      answer: "React builds interfaces [1]. Hooks manage state [2].",
      found: true,
      citations: [1, 2],
    },
  ],
) {
  const calls = [];

  geminiTextTransport.generateJson = async (request) => {
    calls.push(request);

    const reply =
      replies[Math.min(calls.length - 1, replies.length - 1)];

    if (reply instanceof Error) {
      throw reply;
    }

    return JSON.stringify(reply);
  };

  return calls;
}

/**
 * Suppresses expected error logs in negative tests.
 */
function quietLogs() {
  console.error = () => {};
  console.warn = () => {};
}

// ==================================================
// 5. HTTP REQUEST HELPER
// ==================================================

async function request(
  endpoint,
  body = validBody,
  token = createToken(),
) {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag/${endpoint}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token
          ? { authorization: `Bearer ${token}` }
          : {}),
      },
      body: JSON.stringify(body),
    },
  );

  return {
    status: response.status,
    body: await response.json(),
  };
}

// ==================================================
// 6. AUTHENTICATION AND REQUEST VALIDATION
// ==================================================

test("both endpoints reject missing and invalid authentication", async () => {
  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  for (const endpoint of ENDPOINTS) {
    for (const token of [null, "invalid-jwt"]) {
      const res = await request(endpoint, validBody, token);

      assert.equal(res.status, 401);
    }
  }

  assert.equal(dbCalls.length, 0);
  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

test("both endpoints reject invalid document selections", async () => {
  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  const invalidSelections = [
    undefined,
    null,
    [],
    "5",
    [0],
    [-1],
    [1.5],
    ["5"],
    [2147483648],
    [5, null],
    Array.from({ length: 21 }, (_, i) => i + 1),
  ];

  for (const endpoint of ENDPOINTS) {
    for (const documentIds of invalidSelections) {
      const res = await request(endpoint, {
        ...validBody,
        documentIds,
      });

      assert.equal(
        res.status,
        400,
        JSON.stringify(documentIds),
      );
    }
  }

  assert.equal(dbCalls.length, 0);
  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

test("both endpoints reject invalid questions", async () => {
  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  const invalidQuestions = [
    undefined,
    null,
    "",
    "   ",
    123,
    ["question"],
    "x".repeat(2001),
  ];

  for (const endpoint of ENDPOINTS) {
    for (const query of invalidQuestions) {
      const res = await request(endpoint, {
        ...validBody,
        query,
      });

      assert.equal(res.status, 400);
    }
  }

  assert.equal(dbCalls.length, 0);
  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

test("both endpoints reject invalid k values", async () => {
  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  for (const endpoint of ENDPOINTS) {
    for (const k of [0, -1, 1.5, 21, "abc"]) {
      const res = await request(endpoint, {
        ...validBody,
        k,
      });

      assert.equal(res.status, 400);
    }
  }

  assert.equal(dbCalls.length, 0);
  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

// ==================================================
// 7. OWNERSHIP AND DATA PRIVACY
// ==================================================

test("foreign and nonexistent documents return the same 404", async () => {
  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  for (const endpoint of ENDPOINTS) {
    const foreign = await request(endpoint, {
      ...validBody,
      documentIds: [6],
    });

    const missing = await request(endpoint, {
      ...validBody,
      documentIds: [999],
    });

    assert.equal(foreign.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(foreign.body, missing.body);
  }

  // Only ownership checks should have occurred.
  assert.equal(dbCalls.length, 4);

  assert.ok(
    dbCalls.every(
      ({ sql }) => !sql.includes("FROM document_chunks"),
    ),
  );

  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

test("mixed owned and foreign documents reject the entire request", async () => {
  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  for (const endpoint of ENDPOINTS) {
    const res = await request(endpoint, {
      ...validBody,
      documentIds: [5, 6, 9],
    });

    assert.equal(res.status, 404);
    assert.ok(!JSON.stringify(res.body).includes("SECRET"));
  }

  assert.equal(dbCalls.length, 2);
  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

test("ownership comes from JWT, not a user ID in the request body", async () => {
  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  for (const endpoint of ENDPOINTS) {
    const res = await request(endpoint, {
      ...validBody,
      documentIds: [6],
      userId: OTHER_USER_ID,
      user_id: OTHER_USER_ID,
    });

    assert.equal(res.status, 404);
  }

  assert.ok(
    dbCalls.every(
      ({ params }) => Number(params[0]) === OWNER_ID,
    ),
  );

  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

test("processing and failed documents are rejected before retrieval", async () => {
  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  for (const endpoint of ENDPOINTS) {
    for (const documentId of [11, 12]) {
      const res = await request(endpoint, {
        ...validBody,
        documentIds: [5, documentId],
      });

      assert.equal(res.status, 400);
    }
  }

  assert.equal(dbCalls.length, 4);
  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

test("duplicate document IDs are safely deduplicated", async () => {
  const dbCalls = createFakeDb();
  mockEmbeddings();

  const res = await request("search", {
    ...validBody,
    documentIds: [5, 5, 9, 9],
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.data.documents.length, 2);

  for (const { params } of dbCalls) {
    assert.deepEqual(params.slice(1), [5, 9]);
  }
});

// ==================================================
// 8. SUCCESSFUL MULTI-DOCUMENT SEARCH
// ==================================================

test("search returns globally ranked results from selected documents", async () => {
  createFakeDb();
  mockEmbeddings();
  const answerCalls = mockAnswer();

  const res = await request("search");

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);

  const { results } = res.body.data;

  // Search uses global similarity ranking.
  assert.deepEqual(
    results.map((item) => item.chunk_id),
    [101, 102, 201],
  );

  assert.deepEqual(
    results.map((item) => item.document_id),
    [5, 5, 9],
  );

  assert.equal(answerCalls.length, 0);
});

test("search embeds the trimmed query exactly once", async () => {
  createFakeDb();
  const embedCalls = mockEmbeddings();

  const res = await request("search", {
    ...validBody,
    query: "   Explain React and Hooks.   ",
  });

  assert.equal(res.status, 200);

  assert.deepEqual(embedCalls, [
    {
      texts: ["Explain React and Hooks."],
      taskType: "RETRIEVAL_QUERY",
    },
  ]);
});

test("search excludes foreign and unselected document content", async () => {
  createFakeDb();
  mockEmbeddings();

  const res = await request("search", {
    ...validBody,
    k: 20,
  });

  assert.equal(res.status, 200);

  const responseText = JSON.stringify(res.body);

  for (const forbidden of [
    "UNSELECTED_DOCUMENT_CONTENT",
    "FOREIGN_USER_SECRET_CONTENT",
    "storage_path",
    "user_id",
    "embedding",
  ]) {
    assert.ok(!responseText.includes(forbidden), forbidden);
  }
});

test("search respects k and supports the default limit", async () => {
  createFakeDb();
  mockEmbeddings();

  const limited = await request("search", {
    ...validBody,
    k: 1,
  });

  assert.equal(limited.status, 200);
  assert.equal(limited.body.data.results.length, 1);

  const defaultLimit = await request("search", {
    documentIds: [5, 9],
    query: validBody.query,
  });

  assert.equal(defaultLimit.status, 200);
  assert.equal(defaultLimit.body.data.results.length, 3);
});

// ==================================================
// 9. SUCCESSFUL MULTI-DOCUMENT ANSWERING
// ==================================================

test("query returns citations mapped to the correct documents and pages", async () => {
  createFakeDb();
  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  const res = await request("query");

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);

  const { citations, chunks_used } = res.body.data;

  // Answer generation uses source-aware retrieval.
  assert.deepEqual(chunks_used, [101, 201, 102]);

  assert.deepEqual(citations, [
    {
      ref: 1,
      document_id: 5,
      document_title: "React Guide.pdf",
      chunk_id: 101,
      chunk_index: 0,
      page_start: 1,
      page_end: 1,
    },
    {
      ref: 2,
      document_id: 9,
      document_title: "React Hooks.pdf",
      chunk_id: 201,
      chunk_index: 0,
      page_start: 3,
      page_end: 4,
    },
  ]);

  assert.equal(embedCalls.length, 1);
  assert.equal(answerCalls.length, 1);
});

test("query sends only selected document evidence to Gemini", async () => {
  createFakeDb();
  mockEmbeddings();
  const answerCalls = mockAnswer();

  const res = await request("query");

  assert.equal(res.status, 200);

  const { prompt, systemInstruction } = answerCalls[0];

  assert.equal(
    systemInstruction,
    MULTI_DOCUMENT_SYSTEM_INSTRUCTION,
  );

  assert.match(prompt, /React Guide\.pdf/);
  assert.match(prompt, /React Hooks\.pdf/);

  assert.ok(!prompt.includes("UNSELECTED_DOCUMENT_CONTENT"));
  assert.ok(!prompt.includes("FOREIGN_USER_SECRET_CONTENT"));
  assert.ok(!prompt.includes("Installation requires Node.js"));

  const responseText = JSON.stringify(res.body);

  for (const forbidden of [
    "storage_path",
    "user_id",
    "embedding",
    "FOREIGN_USER_SECRET_CONTENT",
    "UNSELECTED_DOCUMENT_CONTENT",
  ]) {
    assert.ok(!responseText.includes(forbidden), forbidden);
  }
});

test("citation recovery does not repeat database retrieval or embedding", async () => {
  quietLogs();

  const dbCalls = createFakeDb();
  const embedCalls = mockEmbeddings();

  const answerCalls = mockAnswer([
    {
      answer: "Invalid evidence [99].",
      found: true,
      citations: [99],
    },
    {
      answer: "Corrected evidence [1, 2].",
      found: true,
      citations: [1, 2],
    },
  ]);

  const res = await request("query");

  assert.equal(res.status, 200);

  assert.equal(
    res.body.data.answer,
    "Corrected evidence [1] [2].",
  );

  assert.equal(dbCalls.length, 2);
  assert.equal(embedCalls.length, 1);
  assert.equal(answerCalls.length, 2);

  // Both attempts must use exactly the same evidence.
  assert.equal(
    answerCalls[0].prompt,
    answerCalls[1].prompt,
  );
});

test("two invalid citation responses return a safe 503", async () => {
  quietLogs();
  createFakeDb();
  const embedCalls = mockEmbeddings();

  const answerCalls = mockAnswer([
    {
      answer: "Invalid evidence [99].",
      found: true,
      citations: [99],
    },
  ]);

  const res = await request("query");

  assert.equal(res.status, 503);
  assert.equal(embedCalls.length, 1);
  assert.equal(answerCalls.length, 2);
});

// ==================================================
// 10. INSUFFICIENT EVIDENCE AND FAILURE HANDLING
// ==================================================

test("no relevant chunks return safe empty results", async () => {
  createFakeDb({
    chunks: [
      chunk(
        103, 5, 0, IRRELEVANT,
        "Unrelated content",
        1,
      ),
    ],
  });

  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  const search = await request("search");
  const query = await request("query");

  assert.equal(search.status, 200);
  assert.deepEqual(search.body.data.results, []);

  assert.equal(query.status, 200);

  assert.equal(
    query.body.data.answer,
    MULTI_DOCUMENT_NOT_FOUND_ANSWER,
  );

  assert.deepEqual(query.body.data.citations, []);
  assert.deepEqual(query.body.data.chunks_used, []);

  assert.equal(embedCalls.length, 2);
  assert.equal(answerCalls.length, 0);
});

test("documents without valid vectors avoid unnecessary Gemini calls", async () => {
  createFakeDb({
    chunks: [
      {
        ...defaultChunks[0],
        embedding: "{invalid-json",
      },
      {
        ...defaultChunks[2],
        embedding: null,
      },
    ],
  });

  const embedCalls = mockEmbeddings();
  const answerCalls = mockAnswer();

  const search = await request("search");
  const query = await request("query");

  assert.equal(search.status, 200);
  assert.deepEqual(search.body.data.results, []);

  assert.equal(query.status, 200);

  assert.equal(
    query.body.data.answer,
    MULTI_DOCUMENT_NOT_FOUND_ANSWER,
  );

  assert.equal(embedCalls.length, 0);
  assert.equal(answerCalls.length, 0);
});

test("Gemini found=false returns a safe answer without retry", async () => {
  createFakeDb();
  mockEmbeddings();

  const answerCalls = mockAnswer([
    {
      answer: "The available evidence is insufficient.",
      found: false,
      citations: [],
    },
  ]);

  const res = await request("query");

  assert.equal(res.status, 200);

  assert.equal(
    res.body.data.answer,
    MULTI_DOCUMENT_NOT_FOUND_ANSWER,
  );

  assert.deepEqual(res.body.data.citations, []);
  assert.equal(answerCalls.length, 1);
});

test("embedding failures return 503 without answer generation", async () => {
  quietLogs();
  createFakeDb();

  const embedCalls = mockEmbeddings({ fail: true });
  const answerCalls = mockAnswer();

  for (const endpoint of ENDPOINTS) {
    const res = await request(endpoint);

    assert.equal(res.status, 503);
  }

  assert.equal(embedCalls.length, 2);
  assert.equal(answerCalls.length, 0);
});

test("general generation failures return 503 without retry", async () => {
  quietLogs();
  createFakeDb();
  mockEmbeddings();

  const answerCalls = mockAnswer([
    Object.assign(
      new Error("Gemini quota exceeded"),
      { status: 429 },
    ),
  ]);

  const res = await request("query");

  assert.equal(res.status, 503);
  assert.equal(answerCalls.length, 1);
});

test("database failures return generic 500 responses", async () => {
  quietLogs();

  for (const failOn of ["documents", "chunks"]) {
    createFakeDb({ failOn });

    const embedCalls = mockEmbeddings();
    const answerCalls = mockAnswer();

    for (const endpoint of ENDPOINTS) {
      const res = await request(endpoint);

      assert.equal(res.status, 500);

      assert.ok(
        !JSON.stringify(res.body).includes("Simulated"),
      );
    }

    assert.equal(embedCalls.length, 0);
    assert.equal(answerCalls.length, 0);
  }
});