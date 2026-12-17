import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

// Test-only settings (set before modules read them; dotenv never overrides).
process.env.JWT_SECRET ||= "rag-search-test-secret";
process.env.RAG_SEARCH_THRESHOLD = "0.45";

const { db } = await import("../db/config.js");
const { default: ragRoutes } = await import(
  "../src/api/rag/routes/rag.routes.js"
);
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { geminiEmbeddingTransport, embedSearchQuery } = await import(
  "../src/api/rag/service/ragGemini.service.js"
);
const { rankChunksBySimilarity, RAG_SEARCH_THRESHOLD } = await import(
  "../src/api/rag/service/rag.service.js"
);
const { ServiceUnavailableError } = await import("../src/utils/errors/index.js");
const jwt = (await import("jsonwebtoken")).default;

const app = express();
app.use(express.json());
app.use("/api/rag", ragRoutes);
app.use(errorHandler);

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const originalTransport = geminiEmbeddingTransport.requestEmbeddings;
const originalExecute = db.execute;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;

afterEach(() => {
  geminiEmbeddingTransport.requestEmbeddings = originalTransport;
  db.execute = originalExecute;
  console.error = originalConsoleError;
  console.warn = originalConsoleWarn;
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

const OWNER_ID = 7;
const OTHER_USER_ID = 8;
const createToken = (id = OWNER_ID) => jwt.sign({ id }, process.env.JWT_SECRET);

// ---------------------------------------------------------------------------
// Vectors with known cosine similarities against the query direction e0
// ---------------------------------------------------------------------------
const DIM = 768;
const vector = (entries) => {
  const v = Array(DIM).fill(0);
  for (const [i, value] of Object.entries(entries)) v[Number(i)] = value;
  return v;
};
const QUERY_VECTOR = vector({ 0: 1 });
const EXACT = vector({ 0: 1 }); // score 1
const CLOSE = vector({ 0: 1, 1: 1 }); // score ≈ 0.707107
const WEAK = vector({ 0: 1, 1: 2 }); // score ≈ 0.447214 (just below 0.45)
const UNRELATED = vector({ 1: 1 }); // score 0
const OPPOSITE = vector({ 0: -1 }); // score -1

const documentRow = (overrides) => ({
  document_id: 5,
  user_id: OWNER_ID,
  title: "React_Guide.pdf",
  mime_type: "application/pdf",
  storage_path: "7/doc-5.pdf",
  byte_size: 1000,
  status: "ready",
  error_message: null,
  created_at: "2026-11-28T10:00:00.000Z",
  updated_at: "2026-11-28T10:00:00.000Z",
  ...overrides,
});

const chunk = (chunk_id, document_id, chunk_index, embedding, extra = {}) => ({
  chunk_id,
  document_id,
  chunk_index,
  page_start: extra.page_start ?? chunk_index + 1,
  page_end: extra.page_end ?? chunk_index + 1,
  content: extra.content ?? `Content of chunk ${chunk_id}`,
  // mysql2 may return JSON columns parsed or as strings: use both.
  embedding: extra.raw ? embedding : chunk_id % 2 ? JSON.stringify(embedding) : embedding,
  vector_status: extra.vector_status ?? "ready",
});

// Document 5 (owner), document 9 (owner, another document), document 6 (user 8).
const defaultDocuments = [
  documentRow(),
  documentRow({ document_id: 9, storage_path: "7/doc-9.pdf", title: "Other.pdf" }),
  documentRow({ document_id: 6, user_id: OTHER_USER_ID, storage_path: "8/doc-6.pdf" }),
];
const defaultChunks = [
  chunk(101, 5, 0, UNRELATED),
  chunk(102, 5, 1, CLOSE, { content: "Hooks let you use state", page_start: 2, page_end: 3 }),
  chunk(103, 5, 2, EXACT, { content: "React is a UI library", page_start: 3, page_end: 3 }),
  chunk(104, 5, 3, WEAK),
  chunk(105, 5, 4, OPPOSITE),
  // Perfect matches in OTHER documents must never appear.
  chunk(901, 9, 0, EXACT, { content: "Owner's other document" }),
  chunk(601, 6, 0, EXACT, { content: "Someone else's secret" }),
];

/** Fake documents + chunk/vector JOIN that honours the WHERE clause. */
const createFakeDb = ({ documents = defaultDocuments, chunks = defaultChunks, failOn } = {}) => {
  const calls = [];
  db.execute = withActiveAccount(async (rawSql, params) => {
    const sql = rawSql.replace(/\s+/g, " ").trim();
    calls.push({ sql, params });
    if (sql.includes("FROM documents WHERE document_id = ? AND user_id = ? LIMIT 1")) {
      return [documents.filter((d) => d.document_id === params[0] && d.user_id === params[1]), undefined];
    }
    if (sql.includes("FROM document_chunks c JOIN document_chunk_vectors v")) {
      if (failOn === "chunks") throw new Error("simulated chunk query failure");
      const [documentId, userId] = params;
      const owner = documents.find((d) => d.document_id === documentId)?.user_id;
      const rows = chunks
        .filter((c) => c.document_id === documentId && owner === userId && c.vector_status === "ready")
        .map(({ chunk_id, chunk_index, page_start, page_end, content, embedding }) => ({
          chunk_id, chunk_index, page_start, page_end, content, embedding,
        }));
      return [rows, undefined];
    }
    throw new Error(`Unexpected SQL in test: ${sql}`);
  });
  return calls;
};

/** Replace the Gemini call; records every request. */
const fakeGemini = (behaviour = "ok") => {
  const calls = [];
  geminiEmbeddingTransport.requestEmbeddings = async (texts, taskType) => {
    calls.push({ texts, taskType });
    if (behaviour === "rate-limit") throw Object.assign(new Error("quota"), { status: 429 });
    if (behaviour === "network") throw new Error("socket hang up");
    if (behaviour === "bad-vector") return [[0.1, 0.2]];
    return texts.map(() => QUERY_VECTOR);
  };
  return calls;
};

const quietLogs = () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  console.warn = (...args) => logged.push(args);
  return logged;
};

const search = async (documentId, params = { query: "What is React?" }, token = createToken()) => {
  const qs = new URLSearchParams(params).toString();
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag/documents/${documentId}/search${qs ? `?${qs}` : ""}`,
    { headers: token ? { authorization: `Bearer ${token}` } : {} },
  );
  return { status: response.status, body: await response.json() };
};

// ---------------------------------------------------------------------------
// Successful search
// ---------------------------------------------------------------------------

test("owner gets ranked excerpts in the approved snake_case shape", async () => {
  createFakeDb();
  fakeGemini();

  const res = await search(5, { query: "  What is React?  " });

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.message, "Ranked chunk excerpts");
  assert.equal(res.body.data.query, "What is React?");
  assert.deepEqual(res.body.data.results, [
    {
      chunk_id: 103,
      chunk_index: 2,
      score: 1,
      excerpt: "React is a UI library",
      page_start: 3,
      page_end: 3,
    },
    {
      chunk_id: 102,
      chunk_index: 1,
      score: 0.707107,
      excerpt: "Hooks let you use state",
      page_start: 2,
      page_end: 3,
    },
  ]);
});

test("one RETRIEVAL_QUERY embedding is generated for the trimmed query", async () => {
  createFakeDb();
  const calls = fakeGemini();
  await search(5, { query: "  What is React?  " });
  assert.deepEqual(calls, [{ texts: ["What is React?"], taskType: "RETRIEVAL_QUERY" }]);
});

test("results are ranked by cosine similarity and filtered by the 0.45 threshold", async () => {
  createFakeDb();
  fakeGemini();
  assert.equal(RAG_SEARCH_THRESHOLD, 0.45);

  const res = await search(5);

  const scores = res.body.data.results.map((r) => r.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  // WEAK (≈0.447), UNRELATED (0) and OPPOSITE (-1) are below the threshold.
  const ids = res.body.data.results.map((r) => r.chunk_id);
  assert.ok(!ids.includes(104) && !ids.includes(101) && !ids.includes(105));
});

test("rankChunksBySimilarity breaks score ties by chunk order and applies k", () => {
  const chunks = [
    { chunk_index: 4, embedding: EXACT },
    { chunk_index: 1, embedding: EXACT },
    { chunk_index: 2, embedding: CLOSE },
    { chunk_index: 0, embedding: UNRELATED },
  ];
  const ranked = rankChunksBySimilarity(QUERY_VECTOR, chunks, { k: 2, threshold: 0.45 });
  assert.deepEqual(ranked.map((r) => r.chunk.chunk_index), [1, 4]);
  assert.ok(ranked.every((r) => r.score === 1));
  const all = rankChunksBySimilarity(QUERY_VECTOR, chunks, { k: 20, threshold: -1 });
  assert.deepEqual(all.map((r) => r.chunk.chunk_index), [1, 4, 2, 0]);
});

test("default k is 5 and k limits the number of results", async () => {
  const many = Array.from({ length: 8 }, (_, i) => chunk(200 + i, 5, i, EXACT));
  createFakeDb({ chunks: many });
  fakeGemini();

  const byDefault = await search(5);
  assert.deepEqual(byDefault.body.data.results.map((r) => r.chunk_index), [0, 1, 2, 3, 4]);

  const two = await search(5, { query: "react", k: "2" });
  assert.equal(two.body.data.results.length, 2);

  const twenty = await search(5, { query: "react", k: "20" });
  assert.equal(twenty.body.data.results.length, 8);
});

test("only the requested document is searched (no cross-document leakage)", async () => {
  const calls = createFakeDb();
  fakeGemini();

  const res = await search(5);

  const ids = res.body.data.results.map((r) => r.chunk_id);
  assert.ok(!ids.includes(901), "owner's other document is not searched");
  assert.ok(!ids.includes(601), "another user's document is not searched");
  assert.ok(!JSON.stringify(res.body).includes("secret"));
  const chunkQuery = calls.find((c) => c.sql.includes("FROM document_chunks c"));
  assert.match(chunkQuery.sql, /WHERE c\.document_id = \? AND d\.user_id = \?/);
  assert.deepEqual(chunkQuery.params, [5, OWNER_ID]);
});

test("no user_id, storage_path or embeddings are exposed", async () => {
  createFakeDb();
  fakeGemini();
  const res = await search(5);
  const text = JSON.stringify(res.body);
  for (const forbidden of ["user_id", "storage_path", "embedding", "7/doc-5.pdf"]) {
    assert.ok(!text.includes(forbidden), forbidden);
  }
});

test("no match above the threshold returns 200 with an empty result list", async () => {
  createFakeDb({ chunks: [chunk(101, 5, 0, UNRELATED), chunk(105, 5, 1, OPPOSITE)] });
  const calls = fakeGemini();
  const res = await search(5);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, { query: "What is React?", results: [] });
  assert.equal(calls.length, 1);
});

test("a ready document without chunk vectors returns empty results without calling Gemini", async () => {
  createFakeDb({ chunks: [] });
  const calls = fakeGemini();
  const res = await search(5);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.results, []);
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// Validation and access
// ---------------------------------------------------------------------------

const failIfCalled = () => {
  db.execute = withActiveAccount(async () => {
    throw new Error("database must not be called");
  });
  geminiEmbeddingTransport.requestEmbeddings = async () => {
    throw new Error("Gemini must not be called");
  };
};

test("missing authentication returns 401", async () => {
  failIfCalled();
  for (const token of [null, "not-a-jwt"]) {
    const res = await search(5, { query: "react" }, token);
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { msg: "Authentication invalid" });
  }
});

test("invalid document IDs return 400", async () => {
  failIfCalled();
  for (const id of ["abc", "0", "-1", "1.5", "2147483648"]) {
    const res = await search(id, { query: "react" });
    assert.equal(res.status, 400, id);
    assert.deepEqual(res.body, { msg: "documentId must be a positive integer" });
  }
});

test("missing, empty or invalid queries return 400", async () => {
  failIfCalled();
  const cases = [
    [{}, "query must be a string"],
    [{ query: "" }, "query is required"],
    [{ query: "    " }, "query is required"],
    [{ query: "react", k: "0" }, "k must be between 1 and 20"],
    [{ query: "react", k: "21" }, "k must be between 1 and 20"],
    [{ query: "react", k: "two" }, "k must be between 1 and 20"],
  ];
  for (const [params, message] of cases) {
    const res = await search(5, params);
    assert.equal(res.status, 400, JSON.stringify(params));
    assert.deepEqual(res.body, { msg: message });
  }
  // Repeated ?query= parameters are not a single string.
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag/documents/5/search?query=a&query=b`,
    { headers: { authorization: `Bearer ${createToken()}` } },
  );
  assert.equal(response.status, 400);
});

test("queries longer than 2000 characters return 400; exactly 2000 is accepted", async () => {
  failIfCalled();
  const tooLong = await search(5, { query: "x".repeat(2001) });
  assert.equal(tooLong.status, 400);
  assert.deepEqual(tooLong.body, { msg: "query must be at most 2000 characters" });

  createFakeDb();
  fakeGemini();
  const atLimit = await search(5, { query: "x".repeat(2000) });
  assert.equal(atLimit.status, 200);
});

test("nonexistent document returns 404", async () => {
  createFakeDb();
  const calls = fakeGemini();
  const res = await search(999);
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
  assert.equal(calls.length, 0);
});

test("another user's document returns the same 404 and leaks nothing", async () => {
  createFakeDb();
  const calls = fakeGemini();
  const res = await search(6);
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
  assert.equal(calls.length, 0);
});

test("documents that are not ready return 400 without calling Gemini", async () => {
  for (const status of ["processing", "failed", "pending"]) {
    createFakeDb({ documents: [documentRow({ status })] });
    const calls = fakeGemini();
    const res = await search(5);
    assert.equal(res.status, 400, status);
    assert.deepEqual(res.body, { msg: `Document is not ready for search (status: ${status}).` });
    assert.equal(calls.length, 0);
  }
});

// ---------------------------------------------------------------------------
// Stored vector, Gemini and database problems
// ---------------------------------------------------------------------------

test("missing or malformed stored vectors are skipped; valid ones are still searched", async () => {
  const logged = quietLogs();
  createFakeDb({
    chunks: [
      chunk(301, 5, 0, "not json at all", { raw: true }),
      chunk(302, 5, 1, null, { raw: true }),
      chunk(303, 5, 2, JSON.stringify([1, 0, 0]), { raw: true }), // wrong dimensions
      chunk(304, 5, 3, vector({ 0: Number.NaN }), { raw: true }),
      chunk(305, 5, 4, JSON.stringify({ values: EXACT }), { raw: true }),
      chunk(306, 5, 5, EXACT, { content: "the only valid chunk" }),
    ],
  });
  fakeGemini();

  const res = await search(5);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.results.map((r) => r.chunk_id), [306]);
  assert.ok(logged.some((args) => String(args[0]).includes("skipped 5 chunk(s)")));
});

test("only malformed vectors → empty results, no Gemini call", async () => {
  quietLogs();
  createFakeDb({ chunks: [chunk(301, 5, 0, "{broken", { raw: true })] });
  const calls = fakeGemini();
  const res = await search(5);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.results, []);
  assert.equal(calls.length, 0);
});

test("Gemini errors return a safe 503", async () => {
  quietLogs();
  const cases = [
    ["rate-limit", "Gemini is rate limited or over quota. Please try again later."],
    ["network", "Gemini embedding service is temporarily unavailable. Please try again later."],
    ["bad-vector", "Gemini returned an invalid query embedding (expected 768 values)."],
  ];
  for (const [behaviour, message] of cases) {
    createFakeDb();
    fakeGemini(behaviour);
    const res = await search(5);
    assert.equal(res.status, 503, behaviour);
    assert.deepEqual(res.body, { msg: message });
  }
});

test("missing Gemini key returns 503", async () => {
  createFakeDb();
  const savedKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const res = await search(5);
    assert.equal(res.status, 503);
    assert.deepEqual(res.body, { msg: "Gemini embedding service is not configured." });
  } finally {
    if (savedKey !== undefined) process.env.GEMINI_API_KEY = savedKey;
  }
});

test("database errors return a generic 500 without internal details", async () => {
  quietLogs();
  createFakeDb({ failOn: "chunks" });
  const calls = fakeGemini();
  const res = await search(5);
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { msg: "Something went wrong try again later" });
  assert.equal(calls.length, 0);
});

test("embedSearchQuery validates the vector and rejects bad responses", async () => {
  const ok = await embedSearchQuery("q", { requestEmbeddings: async () => [EXACT] });
  assert.equal(ok.length, 768);
  for (const response of [[], [EXACT, EXACT], [[1, 2, 3]], [vector({ 3: Infinity })], null]) {
    await assert.rejects(
      embedSearchQuery("q", { requestEmbeddings: async () => response }),
      ServiceUnavailableError,
    );
  }
});
