import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

// Test-only settings (set before modules read them; dotenv never overrides).
process.env.JWT_SECRET ||= "rag-upload-test-secret";
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-upload-"));
process.env.RAG_UPLOAD_DIR = uploadDir;
process.env.RAG_MAX_UPLOAD_MB = "10";
process.env.RAG_CHUNK_CHARS = "200";
process.env.RAG_CHUNK_OVERLAP = "40";
process.env.RAG_MAX_CHUNKS_PER_DOC = "5";
process.env.RAG_MAX_PDFS_PER_USER = "3";
process.env.RAG_MIN_TEXT_CHARS = "50";

const { db } = await import("../db/config.js");
const { default: ragRoutes } = await import(
  "../src/api/rag/routes/rag.routes.js"
);
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { chunkText, chunkPages } = await import(
  "../src/api/rag/service/rag.service.js"
);
const { embedDocumentChunks, geminiEmbeddingTransport } = await import(
  "../src/api/rag/service/ragGemini.service.js"
);
const { resolveStoragePath } = await import(
  "../src/api/rag/rag.upload.config.js"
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
const originalGetConnection = db.getConnection;
const originalConsoleError = console.error;

afterEach(() => {
  geminiEmbeddingTransport.requestEmbeddings = originalTransport;
  db.execute = originalExecute;
  db.getConnection = originalGetConnection;
  console.error = originalConsoleError;
  // Each test starts with an empty upload folder.
  fs.rmSync(uploadDir, { recursive: true, force: true });
  fs.mkdirSync(uploadDir, { recursive: true });
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

const OWNER_ID = 7;
const OTHER_USER_ID = 8;
const createToken = (id = OWNER_ID) => jwt.sign({ id }, process.env.JWT_SECRET);

// ---------------------------------------------------------------------------
// Helpers: real PDF bytes, fake database, fake Gemini
// ---------------------------------------------------------------------------

// Wrap text into ~80-character lines (text past the page edge is not
// extracted by pdf-parse, just like in a real PDF viewer).
const toPdfLines = (text) => {
  const lines = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + word.length + 1 > 80) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => `(${l}) Tj T*`).join(" ");
};

/** Build a small but valid PDF; each entry of `pages` is one page's text. */
const makePdf = (pages) => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pages.forEach((text, i) => {
    const stream = text ? `BT /F1 10 Tf 12 TL 20 770 Td ${toPdfLines(text)} ET` : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  });
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
};

const words = (count, prefix = "word") =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ");

// Two pages, ~300 characters in total → 2 chunks with 200/40 settings.
const GOOD_PDF = makePdf([
  `React components ${words(18, "alpha")}`,
  `Hooks and state ${words(18, "beta")}`,
]);

/**
 * In-memory documents / document_chunks / document_chunk_vectors.
 * Transaction writes become visible only on commit and vanish on rollback.
 * `failOn` simulates a database error at one step.
 */
const createFakeDb = ({ failOn, existingDocuments = [] } = {}) => {
  const state = {
    documents: existingDocuments.map((d) => ({ ...d })),
    chunks: [],
    vectors: [],
    nextDocumentId: 100,
    nextChunkId: 1000,
    commits: 0,
    rollbacks: 0,
    releases: 0,
    connections: 0,
  };
  const now = new Date().toISOString();
  const fail = (step) => {
    if (failOn === step) throw new Error(`simulated ${step} failure`);
  };
  const findDocument = (id) => state.documents.find((d) => d.document_id === id);

  const run = (rawSql, params, tx) => {
    const sql = rawSql.replace(/\s+/g, " ").trim();
    if (sql.startsWith("SELECT COUNT(*) AS total FROM documents WHERE user_id = ?")) {
      return [[{ total: state.documents.filter((d) => d.user_id === params[0]).length }]];
    }

    if (sql.includes("WHERE user_id = ? AND file_hash = ?")) {
      return [
        state.documents.filter(
          (document) =>
            document.user_id === params[0] && document.file_hash === params[1],
        ),
      ];
    }


    if (sql.startsWith("INSERT INTO documents")) {
      fail("insertDocument");
      const [user_id, title, storage_path, byte_size, file_hash] = params;
      if (state.documents.some((d) => d.user_id === user_id && d.file_hash === file_hash)) {
        throw Object.assign(new Error("Duplicate entry for key 'uniq_documents_user_file_hash'"), {
          code: "ER_DUP_ENTRY",
        });
      }
      const row = {
        document_id: state.nextDocumentId++,
        user_id,
        title,
        mime_type: "application/pdf",
        storage_path,
        byte_size,
        file_hash,
        status: "processing",
        error_message: null,
        created_at: now,
        updated_at: now,
      };
      state.documents.push(row);
      return [{ insertId: row.document_id }];
    }
    if (sql.includes("SET status = 'failed'")) {
      fail("markFailed");
      assert.match(sql, /file_hash = NULL/);
      Object.assign(findDocument(params[1]), {
        status: "failed",
        error_message: params[0],
        file_hash: null,
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("DELETE FROM documents WHERE document_id = ?")) {
      state.documents = state.documents.filter((d) => d.document_id !== params[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.includes("FROM documents WHERE document_id = ? AND user_id = ?")) {
      return [state.documents.filter((d) => d.document_id === params[0] && d.user_id === params[1])];
    }
    if (sql.includes("FROM documents WHERE user_id = ?")) {
      return [state.documents.filter((d) => d.user_id === params[0]).reverse()];
    }
    if (!tx) throw new Error(`Statement must run inside the transaction: ${sql}`);
    if (sql.startsWith("INSERT INTO document_chunks")) {
      fail("insertChunks");
      for (let i = 0; i < params.length; i += 5) {
        const [document_id, chunk_index, content, page_start, page_end] = params.slice(i, i + 5);
        tx.chunks.push({ chunk_id: state.nextChunkId++, document_id, chunk_index, content, page_start, page_end });
      }
      return [{ affectedRows: params.length / 5 }];
    }
    if (sql.startsWith("SELECT chunk_id, chunk_index FROM document_chunks WHERE document_id = ?")) {
      return [[...state.chunks, ...tx.chunks].filter((c) => c.document_id === params[0])];
    }
    if (sql.startsWith("INSERT INTO document_chunk_vectors")) {
      fail("insertVectors");
      for (let i = 0; i < params.length; i += 4) {
        const [chunk_id, source_text, embedding, status] = params.slice(i, i + 4);
        tx.vectors.push({ chunk_id, source_text, embedding, status });
      }
      return [{ affectedRows: params.length / 4 }];
    }
    if (sql.includes("SET status = 'ready'")) {
      tx.ready.push(params[0]);
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL in test: ${sql}`);
  };

  db.execute = withActiveAccount(async (sql, params) => run(sql, params, null));
  db.getConnection = async () => {
    state.connections += 1;
    let tx = { chunks: [], vectors: [], ready: [] };
    return {
      beginTransaction: async () => {},
      execute: async (sql, params) => run(sql, params, tx),
      commit: async () => {
        state.chunks.push(...tx.chunks);
        state.vectors.push(...tx.vectors);
        for (const id of tx.ready) {
          Object.assign(findDocument(id), { status: "ready", error_message: null });
        }
        state.commits += 1;
      },
      rollback: async () => {
        tx = { chunks: [], vectors: [], ready: [] };
        state.rollbacks += 1;
      },
      release: () => {
        state.releases += 1;
      },
    };
  };
  return state;
};

const fakeVector = (seed) =>
  Array.from({ length: 768 }, (_, j) => ((seed + j) % 11) / 10);

/** Replace the Gemini call; records every request. */
const fakeGemini = (behaviour = "ok") => {
  const calls = [];
  geminiEmbeddingTransport.requestEmbeddings = async (texts, taskType) => {
    calls.push({ texts, taskType });
    if (behaviour === "rate-limit") {
      throw Object.assign(new Error("quota"), { status: 429 });
    }
    if (behaviour === "bad-dimensions") return texts.map(() => [0.1, 0.2]);
    return texts.map((_, i) => fakeVector(i));
  };
  return calls;
};

const quietErrors = () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  return logged;
};

const uploadForm = ({
  bytes = GOOD_PDF,
  name = "React_Guide.pdf",
  type = "application/pdf",
  field = "file",
  extraFields = {},
} = {}) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(extraFields)) form.append(key, value);
  if (bytes !== null) form.append(field, new Blob([bytes], { type }), name);
  return form;
};

const upload = async (form, token = createToken()) => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag/documents`,
    {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: form,
    },
  );
  return { status: response.status, body: await response.json() };
};

const get = async (urlPath, token = createToken()) => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag${urlPath}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  return { status: response.status, body: await response.json() };
};

const storedFiles = () =>
  fs.readdirSync(uploadDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(uploadDir, path.join(entry.parentPath, entry.name)).replace(/\\/g, "/"));

const PUBLIC_FIELDS = [
  "document_id", "title", "mime_type", "byte_size", "status",
  "error_message", "created_at", "updated_at",
];

// ---------------------------------------------------------------------------
// Successful upload
// ---------------------------------------------------------------------------

test("valid PDF upload → 201 ready, with document, chunks and vectors stored", async () => {
  const dbState = createFakeDb();
  const geminiCalls = fakeGemini();

  const res = await upload(uploadForm());

  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.message, "Document uploaded and processed.");
  assert.deepEqual(Object.keys(res.body.data), PUBLIC_FIELDS);
  assert.equal(res.body.data.status, "ready");
  assert.equal(res.body.data.error_message, null);
  assert.equal(res.body.data.title, "React_Guide.pdf");
  assert.equal(res.body.data.mime_type, "application/pdf");
  assert.equal(res.body.data.byte_size, GOOD_PDF.length);

  // Document row
  assert.equal(dbState.documents.length, 1);
  const doc = dbState.documents[0];
  assert.equal(doc.user_id, OWNER_ID);
  assert.equal(doc.status, "ready");
  assert.match(doc.storage_path, /^7\/\d+-[a-f0-9]{16}\.pdf$/);

  // Chunks: in order, non-empty, with page numbers
  assert.ok(dbState.chunks.length >= 2);
  dbState.chunks.forEach((chunk, i) => {
    assert.equal(chunk.document_id, doc.document_id);
    assert.equal(chunk.chunk_index, i);
    assert.ok(chunk.content.length > 0 && chunk.content.length <= 200);
  });
  assert.equal(dbState.chunks[0].page_start, 1);
  assert.equal(dbState.chunks.at(-1).page_end, 2);
  assert.match(dbState.chunks[0].content, /^React components/);
  // The full text of both pages was extracted (nothing truncated).
  const allText = dbState.chunks.map((c) => c.content).join(" ");
  assert.match(allText, /alpha17/);
  assert.match(allText, /beta17/);

  // Vectors: one per chunk, linked by chunk_id, 768 values each
  assert.equal(dbState.vectors.length, dbState.chunks.length);
  dbState.vectors.forEach((vector, i) => {
    assert.equal(vector.chunk_id, dbState.chunks[i].chunk_id);
    assert.equal(vector.source_text, dbState.chunks[i].content);
    assert.equal(vector.status, "ready");
    assert.equal(JSON.parse(vector.embedding).length, 768);
  });

  // Gemini: retrieval-document embeddings for exactly the chunk texts
  assert.equal(geminiCalls.length, 1);
  assert.equal(geminiCalls[0].taskType, "RETRIEVAL_DOCUMENT");
  assert.deepEqual(geminiCalls[0].texts, dbState.chunks.map((c) => c.content));

  // One committed transaction, connection released, PDF kept on disk
  assert.equal(dbState.commits, 1);
  assert.equal(dbState.rollbacks, 0);
  assert.equal(dbState.releases, dbState.connections);
  assert.deepEqual(storedFiles(), [doc.storage_path]);
});


test("duplicate PDF upload by the same user is rejected and removed", async () => {
  const dbState = createFakeDb();
  const geminiCalls = fakeGemini();

  const first = await upload(uploadForm({ name: "Original_Guide.pdf" }));
  const duplicate = await upload(uploadForm({ name: "Renamed_Guide.pdf" }));

  assert.equal(first.status, 201);
  assert.equal(duplicate.status, 400);
  assert.equal(
    duplicate.body.msg,
    'This PDF has already been uploaded as "Original_Guide.pdf".',
  );

  assert.equal(dbState.documents.length, 1);
  assert.match(dbState.documents[0].file_hash, /^[a-f0-9]{64}$/);
  assert.equal(geminiCalls.length, 1);
  assert.deepEqual(storedFiles(), [dbState.documents[0].storage_path]);
});
test("the same PDF can be uploaded by another user", async () => {
  const dbState = createFakeDb();
  fakeGemini();

  const first = await upload(uploadForm());
  const other = await upload(uploadForm(), createToken(OTHER_USER_ID));

  assert.equal(first.status, 201);
  assert.equal(other.status, 201);
  assert.equal(dbState.documents.length, 2);
  assert.equal(dbState.documents[0].file_hash, dbState.documents[1].file_hash);
});

test("losing the insert race returns the same duplicate message, not a server error", async () => {
  const dbState = createFakeDb();
  const geminiCalls = fakeGemini();
  await upload(uploadForm({ name: "Winner.pdf" }));

  // The pre-check misses the other upload; only the unique key can stop this one.
  const execute = db.execute;
  let lookups = 0;
  db.execute = async (sql, params) => {
    if (sql.includes("file_hash = ?") && lookups++ === 0) return [[]];
    return execute(sql, params);
  };

  const res = await upload(uploadForm({ name: "Loser.pdf" }));

  assert.equal(res.status, 400);
  assert.equal(res.body.msg, 'This PDF has already been uploaded as "Winner.pdf".');
  assert.equal(dbState.documents.length, 1);
  assert.equal(geminiCalls.length, 1);
  assert.deepEqual(storedFiles(), [dbState.documents[0].storage_path]);
});

test("a failed upload releases its fingerprint so the same PDF can be retried", async () => {
  const dbState = createFakeDb();
  fakeGemini("rate-limit");
  quietErrors();
  const failed = await upload(uploadForm());
  assert.equal(failed.body.data.status, "failed");
  assert.equal(dbState.documents[0].file_hash, null);

  fakeGemini();
  const retry = await upload(uploadForm());

  assert.equal(retry.status, 201);
  assert.equal(retry.body.data.status, "ready");
  assert.match(dbState.documents[1].file_hash, /^[a-f0-9]{64}$/);

  // The successful retry now blocks further copies.
  const again = await upload(uploadForm());
  assert.equal(again.status, 400);
});

test("ownership comes from the token: a user cannot upload as someone else", async () => {
  const dbState = createFakeDb();
  fakeGemini();

  const res = await upload(
    uploadForm({ extraFields: { user_id: String(OTHER_USER_ID), userId: String(OTHER_USER_ID) } }),
    createToken(OWNER_ID),
  );

  assert.equal(res.status, 201);
  assert.equal(dbState.documents[0].user_id, OWNER_ID);
  const files = storedFiles();
  assert.equal(files.length, 1);
  assert.ok(files[0].startsWith(`${OWNER_ID}/`));
  assert.ok(!fs.existsSync(path.join(uploadDir, String(OTHER_USER_ID))));
});

test("uploaded documents are visible through the Stage 2 endpoints", async () => {
  createFakeDb();
  fakeGemini();
  const created = await upload(uploadForm());

  const list = await get("/documents");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.data, [created.body.data]);

  const meta = await get(`/documents/${created.body.data.document_id}`);
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.body.data, created.body.data);

  const otherUser = await get(`/documents/${created.body.data.document_id}`, createToken(OTHER_USER_ID));
  assert.equal(otherUser.status, 404);
});

test("non-ASCII filenames are stored as the title without folders or control characters", async () => {
  const dbState = createFakeDb();
  fakeGemini();
  const res = await upload(uploadForm({ name: "Résumé été.pdf" }));
  assert.equal(res.status, 201);
  assert.equal(res.body.data.title, "Résumé été.pdf");
  assert.equal(dbState.documents[0].title, "Résumé été.pdf");
});

// ---------------------------------------------------------------------------
// Validation (400, nothing stored, nothing left on disk)
// ---------------------------------------------------------------------------

test("invalid uploads are rejected with 400 before any processing", async () => {
  const dbState = createFakeDb();
  const geminiCalls = fakeGemini();
  const cases = [
    ["non-PDF file", { bytes: "plain text", name: "notes.txt", type: "text/plain" }, "Only PDF uploads are allowed"],
    ["wrong MIME type", { name: "report.pdf", type: "text/plain" }, "Only PDF uploads are allowed"],
    ["wrong extension", { name: "report.txt" }, "Only PDF uploads are allowed"],
    ["no extension", { name: "report" }, "Only PDF uploads are allowed"],
    [".pdf but not a PDF", { bytes: "hello, not really a pdf" }, "Uploaded file is not a valid PDF."],
    ["empty .pdf", { bytes: "" }, "Uploaded file is not a valid PDF."],
    ["missing file", { bytes: null, extraFields: { title: "x" } }, "PDF file is required (field name: file)"],
  ];
  for (const [label, options, message] of cases) {
    const res = await upload(uploadForm(options));
    assert.equal(res.status, 400, label);
    assert.equal(res.body.msg, message, label);
  }
  assert.equal(dbState.documents.length, 0);
  assert.equal(geminiCalls.length, 0);
  assert.deepEqual(storedFiles(), []);
});

test("a file larger than 10 MB is rejected with 400 and not kept", async () => {
  const dbState = createFakeDb();
  const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0x20);
  big.write("%PDF-1.4\n");
  const res = await upload(uploadForm({ bytes: big }));
  assert.equal(res.status, 400);
  assert.equal(res.body.msg, "PDF is too large for the upload limit (10 MB).");
  assert.equal(dbState.documents.length, 0);
  assert.deepEqual(storedFiles(), []);
});

test("unauthenticated uploads are rejected with 401 and nothing is written", async () => {
  const dbState = createFakeDb();
  const res = await upload(uploadForm(), null);
  assert.equal(res.status, 401);
  assert.equal(dbState.documents.length, 0);
  assert.deepEqual(storedFiles(), []);
});

test("the per-user document limit returns 400, keeps no row and removes the file", async () => {
  const existing = [1, 2, 3].map((id) => ({
    document_id: id, user_id: OWNER_ID, title: `d${id}.pdf`, mime_type: "application/pdf",
    storage_path: `7/${id}.pdf`, byte_size: 1, status: "ready", error_message: null,
    created_at: "2026-11-01T00:00:00.000Z", updated_at: "2026-11-01T00:00:00.000Z",
  }));
  const dbState = createFakeDb({ existingDocuments: existing });
  const geminiCalls = fakeGemini();
  const res = await upload(uploadForm());
  assert.equal(res.status, 400);
  assert.equal(res.body.msg, "You can upload at most 3 PDFs. Delete one to add another.");
  assert.equal(dbState.documents.length, 3);
  assert.equal(geminiCalls.length, 0);
  assert.deepEqual(storedFiles(), []);
});

// ---------------------------------------------------------------------------
// Processing failures → 201 with status 'failed' (approved behaviour)
// ---------------------------------------------------------------------------

const assertFailedUpload = (res, dbState, messagePattern) => {
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.message, "Document uploaded but processing failed.");
  assert.deepEqual(Object.keys(res.body.data), PUBLIC_FIELDS);
  assert.equal(res.body.data.status, "failed");
  assert.match(res.body.data.error_message, messagePattern);
  // Stored as failed (never stuck in 'processing'), no chunks or vectors.
  assert.equal(dbState.documents.length, 1);
  assert.equal(dbState.documents[0].status, "failed");
  assert.equal(dbState.chunks.length, 0);
  assert.equal(dbState.vectors.length, 0);
  // The uploaded PDF was removed.
  assert.deepEqual(storedFiles(), []);
};

test("PDF extraction failure → failed document, file removed", async () => {
  const dbState = createFakeDb();
  const geminiCalls = fakeGemini();
  quietErrors();
  // Starts with %PDF- (passes the signature check) but is not a real PDF.
  const res = await upload(uploadForm({ bytes: "%PDF-1.4\nthis is not a parsable pdf body" }));
  assertFailedUpload(res, dbState, /^The PDF could not be read\. The file may be damaged\.$/);
  assert.equal(geminiCalls.length, 0);
});

test("PDF with insufficient extractable text (scanned/empty) → failed document", async () => {
  const dbState = createFakeDb();
  const geminiCalls = fakeGemini();
  quietErrors();
  const res = await upload(uploadForm({ bytes: makePdf(["", "Hi"]) }));
  assertFailedUpload(res, dbState, /does not contain enough extractable text/);
  assert.equal(geminiCalls.length, 0);
});

test("chunking failure (more chunks than RAG_MAX_CHUNKS_PER_DOC) → failed document", async () => {
  const dbState = createFakeDb();
  const geminiCalls = fakeGemini();
  quietErrors();
  const res = await upload(uploadForm({ bytes: makePdf([words(250)]) }));
  assertFailedUpload(res, dbState, /too long to process \(more than 5 text chunks\)/);
  assert.equal(geminiCalls.length, 0);
});

test("Gemini embedding failure → failed document with a safe message", async () => {
  const dbState = createFakeDb();
  fakeGemini("rate-limit");
  const logged = quietErrors();
  const res = await upload(uploadForm());
  assertFailedUpload(res, dbState, /^Gemini is rate limited or over quota\. Please try again later\.$/);
  assert.ok(logged.length > 0, "the internal error is logged");
});

test("invalid Gemini embeddings are never stored → failed document", async () => {
  const dbState = createFakeDb();
  fakeGemini("bad-dimensions");
  quietErrors();
  const res = await upload(uploadForm());
  assertFailedUpload(res, dbState, /Gemini returned invalid embeddings/);
});

test("database failure while storing vectors rolls back chunks → failed document", async () => {
  const dbState = createFakeDb({ failOn: "insertVectors" });
  fakeGemini();
  quietErrors();
  const res = await upload(uploadForm());
  assertFailedUpload(res, dbState, /^The processed document could not be saved\. Please try again\.$/);
  assert.equal(dbState.rollbacks, 1);
  assert.equal(dbState.commits, 0);
  assert.equal(dbState.releases, dbState.connections);
  // Internal SQL error text is not exposed.
  assert.ok(!JSON.stringify(res.body).includes("simulated"));
});

test("database failure while storing chunks rolls back → failed document", async () => {
  const dbState = createFakeDb({ failOn: "insertChunks" });
  fakeGemini();
  quietErrors();
  const res = await upload(uploadForm());
  assertFailedUpload(res, dbState, /could not be saved/);
  assert.equal(dbState.rollbacks, 1);
});

test("database failure creating the document row → 500, no row, file removed", async () => {
  const dbState = createFakeDb({ failOn: "insertDocument" });
  const geminiCalls = fakeGemini();
  quietErrors();
  const res = await upload(uploadForm());
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { msg: "Something went wrong try again later" });
  assert.equal(dbState.documents.length, 0);
  assert.equal(geminiCalls.length, 0);
  assert.deepEqual(storedFiles(), []);
});

test("if the failed status cannot be saved, the row is removed (never stuck in processing)", async () => {
  const dbState = createFakeDb({ failOn: "markFailed" });
  fakeGemini("rate-limit");
  quietErrors();
  const res = await upload(uploadForm());
  assert.equal(res.status, 500);
  assert.equal(dbState.documents.length, 0);
  assert.deepEqual(storedFiles(), []);
});

// ---------------------------------------------------------------------------
// Unit tests: chunking, embeddings batching, storage paths
// ---------------------------------------------------------------------------

test("chunkText keeps order, overlaps, avoids empty chunks and keeps the final piece", () => {
  const text = words(300);
  const chunks = chunkText(text, { chunkSize: 200, overlap: 40 });
  assert.ok(chunks.length > 1);
  for (const [i, chunk] of chunks.entries()) {
    assert.ok(chunk.content.length > 0 && chunk.content.length <= 200);
    assert.equal(chunk.content, text.slice(chunk.start, chunk.end).trim());
    assert.ok(chunk.start === 0 || text[chunk.start - 1] === " ", "starts at a word");
    assert.ok(chunk.end === text.length || text[chunk.end] === " ", "ends at a word");
    if (i > 0) {
      assert.ok(chunk.start > chunks[i - 1].start, "text order is preserved");
      assert.ok(chunks[i - 1].end - chunk.start >= 40, "chunks overlap");
    }
  }
  assert.equal(chunks.at(-1).end, text.length);
  assert.ok(chunks.at(-1).content.endsWith("word299"));
});

test("chunkText handles short, empty and space-free text", () => {
  assert.deepEqual(chunkText("", { chunkSize: 100, overlap: 10 }), []);
  assert.deepEqual(chunkText("   \n  ", { chunkSize: 100, overlap: 10 }), []);
  assert.deepEqual(
    chunkText("short text", { chunkSize: 100, overlap: 10 }).map((c) => c.content),
    ["short text"],
  );
  const solid = chunkText("x".repeat(250), { chunkSize: 100, overlap: 20 });
  assert.deepEqual(solid.map((c) => [c.start, c.end]), [[0, 100], [80, 180], [160, 250]]);
});

test("chunkText rejects invalid settings", () => {
  for (const options of [
    { chunkSize: 0, overlap: 0 },
    { chunkSize: 100, overlap: 100 },
    { chunkSize: 100, overlap: -1 },
    { chunkSize: 1.5, overlap: 0 },
  ]) {
    assert.throws(() => chunkText("abc", options), /Invalid chunk settings/);
  }
});

test("chunkPages normalizes whitespace, skips empty pages and tracks page ranges", () => {
  const { totalChars, chunks } = chunkPages(
    [
      { num: 1, text: "  First\n\npage   text " },
      { num: 2, text: "" },
      { num: 3, text: "Third page" },
    ],
    { chunkSize: 1000, overlap: 100 },
  );
  assert.equal(totalChars, "First page text Third page".length);
  assert.deepEqual(chunks, [
    { chunk_index: 0, content: "First page text Third page", page_start: 1, page_end: 3 },
  ]);
});

test("embedDocumentChunks batches requests and keeps the input order", async () => {
  const batches = [];
  const texts = Array.from({ length: 120 }, (_, i) => `text ${i}`);
  const vectors = await embedDocumentChunks(texts, {
    requestEmbeddings: async (batch, taskType) => {
      batches.push({ size: batch.length, taskType, first: batch[0] });
      return batch.map((text) => fakeVector(Number(text.split(" ")[1])));
    },
  });
  assert.deepEqual(batches.map((b) => b.size), [50, 50, 20]);
  assert.ok(batches.every((b) => b.taskType === "RETRIEVAL_DOCUMENT"));
  assert.deepEqual(batches.map((b) => b.first), ["text 0", "text 50", "text 100"]);
  assert.equal(vectors.length, 120);
  assert.deepEqual(vectors[73], fakeVector(73));
});

test("embedDocumentChunks rejects missing, short or non-finite vectors", async () => {
  const responses = [
    [],
    [[0.1, 0.2]],
    [Array(768).fill(Number.NaN)],
  ];
  for (const response of responses) {
    await assert.rejects(
      embedDocumentChunks(["one"], { requestEmbeddings: async () => response }),
      ServiceUnavailableError,
    );
  }
});

test("embedDocumentChunks without a Gemini key reports the service as unavailable", async () => {
  const savedKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await assert.rejects(embedDocumentChunks(["one"]), (error) => {
      assert.ok(error instanceof ServiceUnavailableError);
      assert.equal(error.message, "Gemini embedding service is not configured.");
      return true;
    });
  } finally {
    if (savedKey !== undefined) process.env.GEMINI_API_KEY = savedKey;
  }
});

test("resolveStoragePath refuses paths outside the upload root", () => {
  assert.equal(resolveStoragePath("7/a.pdf"), path.join(path.resolve(uploadDir), "7", "a.pdf"));
  for (const unsafe of ["../secret.pdf", "7/../../x.pdf", path.resolve(os.tmpdir(), "x.pdf"), ""]) {
    assert.throws(() => resolveStoragePath(unsafe), /outside the RAG upload root/);
  }
});
