import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

// Test-only settings (set before modules read them; dotenv never overrides).
process.env.JWT_SECRET ||= "rag-file-delete-test-secret";
const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-file-delete-"));
const uploadDir = path.join(sandboxDir, "uploads");
process.env.RAG_UPLOAD_DIR = uploadDir;

const { db } = await import("../db/config.js");
const { default: ragRoutes } = await import(
  "../src/api/rag/routes/rag.routes.js"
);
const { errorHandler } = await import("../src/middleware/error-handler.js");
const jwt = (await import("jsonwebtoken")).default;

const app = express();
app.use(express.json());
app.use("/api/rag", ragRoutes);
app.use(errorHandler);

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const originalExecute = db.execute;
const originalGetConnection = db.getConnection;
const originalSendFile = express.response.sendFile;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;

beforeEach(() => {
  fs.rmSync(uploadDir, { recursive: true, force: true });
  fs.mkdirSync(uploadDir, { recursive: true });
});

afterEach(() => {
  db.execute = originalExecute;
  db.getConnection = originalGetConnection;
  express.response.sendFile = originalSendFile;
  console.error = originalConsoleError;
  console.warn = originalConsoleWarn;
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  fs.rmSync(sandboxDir, { recursive: true, force: true });
});

const OWNER_ID = 7;
const OTHER_USER_ID = 8;
const createToken = (id = OWNER_ID) => jwt.sign({ id }, process.env.JWT_SECRET);

const PDF_BYTES = Buffer.from("%PDF-1.4\n% test pdf body for streaming\n%%EOF\n", "latin1");

const documentRow = (overrides) => ({
  document_id: 5,
  user_id: OWNER_ID,
  title: "React_Guide.pdf",
  mime_type: "application/pdf",
  storage_path: "7/1700000000000-aaaa.pdf",
  byte_size: PDF_BYTES.length,
  status: "ready",
  error_message: null,
  created_at: "2026-11-28T10:00:00.000Z",
  updated_at: "2026-11-28T10:00:00.000Z",
  ...overrides,
});

/** Write a file below the upload root (or anywhere, for unsafe-path tests). */
const writeFile = (relativeOrAbsolute, bytes = PDF_BYTES) => {
  const target = path.resolve(uploadDir, relativeOrAbsolute);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  return target;
};

const fileExists = (relative) => fs.existsSync(path.resolve(uploadDir, relative));

/**
 * In-memory documents / document_chunks / document_chunk_vectors.
 * Transaction writes are applied only on commit and dropped on rollback.
 * `failOn` simulates a database error at one step.
 */
const createFakeDb = ({ documents = [], chunks = [], vectors = [], failOn } = {}) => {
  const state = {
    documents: documents.map((d) => ({ ...d })),
    chunks: chunks.map((c) => ({ ...c })),
    vectors: vectors.map((v) => ({ ...v })),
    commits: 0,
    rollbacks: 0,
    connections: 0,
    releases: 0,
  };
  const fail = (step) => {
    if (failOn === step) throw new Error(`simulated ${step} failure`);
  };

  const run = (rawSql, params, tx) => {
    const sql = rawSql.replace(/\s+/g, " ").trim();
    if (sql.includes("FROM documents WHERE document_id = ? AND user_id = ? LIMIT 1")) {
      return [state.documents.filter((d) => d.document_id === params[0] && d.user_id === params[1])];
    }
    if (!tx) throw new Error(`Statement must run inside the transaction: ${sql}`);
    if (sql.startsWith("DELETE v FROM document_chunk_vectors v JOIN document_chunks c")) {
      fail("deleteVectors");
      const chunkIds = new Set(state.chunks.filter((c) => c.document_id === params[0]).map((c) => c.chunk_id));
      tx.ops.push(() => { state.vectors = state.vectors.filter((v) => !chunkIds.has(v.chunk_id)); });
      return [{ affectedRows: state.vectors.filter((v) => chunkIds.has(v.chunk_id)).length }];
    }
    if (sql.startsWith("DELETE FROM document_chunks WHERE document_id = ?")) {
      fail("deleteChunks");
      tx.ops.push(() => { state.chunks = state.chunks.filter((c) => c.document_id !== params[0]); });
      return [{ affectedRows: state.chunks.filter((c) => c.document_id === params[0]).length }];
    }
    if (sql.startsWith("DELETE FROM documents WHERE document_id = ? AND user_id = ?")) {
      fail("deleteDocument");
      const matches = state.documents.filter((d) => d.document_id === params[0] && d.user_id === params[1]);
      if (failOn === "concurrentDelete") return [{ affectedRows: 0 }];
      tx.ops.push(() => {
        state.documents = state.documents.filter((d) => !(d.document_id === params[0] && d.user_id === params[1]));
      });
      return [{ affectedRows: matches.length }];
    }
    throw new Error(`Unexpected SQL in test: ${sql}`);
  };

  db.execute = withActiveAccount(async (sql, params) => run(sql, params, null));
  db.getConnection = async () => {
    state.connections += 1;
    const tx = { ops: [] };
    return {
      beginTransaction: async () => {},
      execute: async (sql, params) => run(sql, params, tx),
      commit: async () => {
        fail("commit");
        tx.ops.forEach((op) => op());
        state.commits += 1;
      },
      rollback: async () => {
        tx.ops = [];
        state.rollbacks += 1;
      },
      release: () => {
        state.releases += 1;
      },
    };
  };
  return state;
};

const failIfCalled = () => {
  db.execute = withActiveAccount(async () => {
    throw new Error("database must not be called");
  });
  db.getConnection = async () => {
    throw new Error("database must not be called");
  };
};

const quietLogs = () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  console.warn = (...args) => logged.push(args);
  return logged;
};

const request = async (method, urlPath, { token = createToken(), headers = {} } = {}) => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag${urlPath}`,
    {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    },
  );
  const bytes = Buffer.from(await response.arrayBuffer());
  const isJson = (response.headers.get("content-type") || "").includes("application/json");
  return {
    status: response.status,
    headers: response.headers,
    bytes,
    body: isJson ? JSON.parse(bytes.toString("utf8")) : undefined,
  };
};

// ===========================================================================
// GET /api/rag/documents/:documentId/file
// ===========================================================================

test("file: owner streams the stored PDF with PDF headers", async () => {
  const doc = documentRow();
  writeFile(doc.storage_path);
  createFakeDb({ documents: [doc] });

  const res = await request("GET", "/documents/5/file");

  assert.equal(res.status, 200);
  assert.deepEqual(res.bytes, PDF_BYTES);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.equal(
    res.headers.get("content-disposition"),
    `inline; filename="React_Guide.pdf"; filename*=UTF-8''React_Guide.pdf`,
  );
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("content-length"), String(PDF_BYTES.length));
});

test("file: streaming supports byte ranges (served from disk, not buffered JSON)", async () => {
  const doc = documentRow();
  writeFile(doc.storage_path);
  createFakeDb({ documents: [doc] });

  const res = await request("GET", "/documents/5/file", { headers: { range: "bytes=0-4" } });

  assert.equal(res.status, 206);
  assert.equal(res.bytes.toString("latin1"), "%PDF-");
});

test("file: non-ASCII titles get a safe ASCII fallback and an exact UTF-8 filename*", async () => {
  const doc = documentRow({ title: 'Résumé "été".pdf' });
  writeFile(doc.storage_path);
  createFakeDb({ documents: [doc] });

  const res = await request("GET", "/documents/5/file");

  assert.equal(res.status, 200);
  assert.equal(
    res.headers.get("content-disposition"),
    `inline; filename="R_sum_ __t__.pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%22%C3%A9t%C3%A9%22.pdf`,
  );
});

test("file: missing authentication returns 401", async () => {
  failIfCalled();
  const res = await request("GET", "/documents/5/file", { token: null });
  assert.equal(res.status, 401);
  assert.deepEqual(res.body, { msg: "Authentication invalid" });
});

test("file: invalid document IDs return 400", async () => {
  failIfCalled();
  for (const id of ["abc", "0", "-1", "1.5", "2147483648"]) {
    const res = await request("GET", `/documents/${id}/file`);
    assert.equal(res.status, 400, id);
    assert.deepEqual(res.body, { msg: "documentId must be a positive integer" });
  }
});

test("file: nonexistent document returns 404", async () => {
  createFakeDb();
  const res = await request("GET", "/documents/999/file");
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
});

test("file: another user's document returns 404 and its bytes are never sent", async () => {
  const foreign = documentRow({ document_id: 6, user_id: OTHER_USER_ID, storage_path: "8/1700-bbbb.pdf" });
  writeFile(foreign.storage_path);
  createFakeDb({ documents: [foreign] });

  const res = await request("GET", "/documents/6/file");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
  assert.ok(!res.bytes.includes(PDF_BYTES));
});

test("file: a missing PDF on disk returns 404 without revealing the path", async () => {
  const doc = documentRow();
  createFakeDb({ documents: [doc] });

  const res = await request("GET", "/documents/5/file");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document file not found" });
  assert.ok(!res.bytes.toString().includes(doc.storage_path));
  assert.ok(!res.bytes.toString().includes(uploadDir));
});

test("file: unsafe or invalid storage paths are rejected with 404", async () => {
  const logged = quietLogs();
  // A real file OUTSIDE the upload root that a traversal would reach.
  const outside = path.join(sandboxDir, "secret.pdf");
  fs.writeFileSync(outside, PDF_BYTES);
  // A directory where a file is expected.
  fs.mkdirSync(path.join(uploadDir, "7", "folder.pdf"), { recursive: true });

  for (const storagePath of ["../secret.pdf", "7/../../secret.pdf", outside, "", "7/folder.pdf"]) {
    createFakeDb({ documents: [documentRow({ storage_path: storagePath })] });
    const res = await request("GET", "/documents/5/file");
    assert.equal(res.status, 404, `storage_path ${JSON.stringify(storagePath)}`);
    assert.deepEqual(res.body, { msg: "Document file not found" });
  }
  assert.ok(logged.length > 0, "unsafe paths are logged for the server operator");
});

test("file: streaming errors are handled safely (500 without details, 404 on race)", async () => {
  const doc = documentRow();
  writeFile(doc.storage_path);
  createFakeDb({ documents: [doc] });
  quietLogs();

  express.response.sendFile = function fakeSendFile(filePath, options, callback) {
    callback(Object.assign(new Error(`EACCES: permission denied, open '${filePath}'`), { code: "EACCES" }));
  };
  const denied = await request("GET", "/documents/5/file");
  assert.equal(denied.status, 500);
  assert.deepEqual(denied.body, { msg: "Something went wrong try again later" });
  assert.ok(!denied.bytes.toString().includes(uploadDir));

  express.response.sendFile = function fakeSendFile(filePath, options, callback) {
    callback(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
  };
  const vanished = await request("GET", "/documents/5/file");
  assert.equal(vanished.status, 404);
  assert.deepEqual(vanished.body, { msg: "Document file not found" });
});

// ===========================================================================
// DELETE /api/rag/documents/:documentId
// ===========================================================================

// Owner (7) has documents 5 and 9; user 8 has document 6. Each has chunks,
// vectors and a PDF on disk.
const seedLibrary = () => {
  const documents = [
    documentRow({ document_id: 5, storage_path: "7/doc-5.pdf" }),
    documentRow({ document_id: 9, storage_path: "7/doc-9.pdf", title: "Other_Mine.pdf" }),
    documentRow({ document_id: 6, user_id: OTHER_USER_ID, storage_path: "8/doc-6.pdf", title: "Theirs.pdf" }),
  ];
  const chunks = [
    { chunk_id: 101, document_id: 5, chunk_index: 0 },
    { chunk_id: 102, document_id: 5, chunk_index: 1 },
    { chunk_id: 201, document_id: 9, chunk_index: 0 },
    { chunk_id: 301, document_id: 6, chunk_index: 0 },
  ];
  const vectors = chunks.map((c) => ({ chunk_vector_id: c.chunk_id * 10, chunk_id: c.chunk_id }));
  for (const d of documents) writeFile(d.storage_path);
  return { documents, chunks, vectors };
};

const assertUntouched = (state, documentIds) => {
  for (const id of documentIds) {
    assert.ok(state.documents.some((d) => d.document_id === id), `document ${id} kept`);
    const chunkIds = state.chunks.filter((c) => c.document_id === id).map((c) => c.chunk_id);
    assert.ok(chunkIds.length > 0, `chunks of document ${id} kept`);
    for (const chunkId of chunkIds) {
      assert.ok(state.vectors.some((v) => v.chunk_id === chunkId), `vector of chunk ${chunkId} kept`);
    }
    const doc = state.documents.find((d) => d.document_id === id);
    assert.ok(fileExists(doc.storage_path), `file of document ${id} kept`);
  }
};

test("delete: owner deletes a document with its chunks, vectors and PDF", async () => {
  const state = createFakeDb(seedLibrary());

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    success: true,
    message: "Document deleted successfully.",
    data: { id: 5 },
  });
  assert.ok(!state.documents.some((d) => d.document_id === 5));
  assert.ok(!state.chunks.some((c) => c.document_id === 5));
  assert.ok(!state.vectors.some((v) => v.chunk_id === 101 || v.chunk_id === 102));
  assert.ok(!fileExists("7/doc-5.pdf"));
  // Nothing else touched: the owner's other document and user 8's document.
  assertUntouched(state, [9, 6]);
  assert.equal(state.commits, 1);
  assert.equal(state.rollbacks, 0);
  assert.equal(state.releases, state.connections);
});

test("delete: missing authentication returns 401 and deletes nothing", async () => {
  failIfCalled();
  seedLibrary();
  const res = await request("DELETE", "/documents/5", { token: null });
  assert.equal(res.status, 401);
  assert.deepEqual(res.body, { msg: "Authentication invalid" });
  assert.ok(fileExists("7/doc-5.pdf"));
});

test("delete: invalid document IDs return 400", async () => {
  failIfCalled();
  for (const id of ["abc", "0", "-1", "1.5", "2147483648"]) {
    const res = await request("DELETE", `/documents/${id}`);
    assert.equal(res.status, 400, id);
    assert.deepEqual(res.body, { msg: "documentId must be a positive integer" });
  }
});

test("delete: nonexistent document returns 404", async () => {
  const state = createFakeDb(seedLibrary());
  const res = await request("DELETE", "/documents/999");
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
  assertUntouched(state, [5, 9, 6]);
  assert.equal(state.connections, 0, "no transaction is opened");
});

test("delete: another user's document returns 404 and stays untouched", async () => {
  const state = createFakeDb(seedLibrary());
  const res = await request("DELETE", "/documents/6", { token: createToken(OWNER_ID) });
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
  assertUntouched(state, [5, 9, 6]);
});

test("delete: repeated deletion returns 404 the second time", async () => {
  const state = createFakeDb(seedLibrary());
  const first = await request("DELETE", "/documents/5");
  const second = await request("DELETE", "/documents/5");
  assert.equal(first.status, 200);
  assert.equal(second.status, 404);
  assert.deepEqual(second.body, { msg: "Document not found" });
  assertUntouched(state, [9, 6]);
});

test("delete: a database failure rolls back and keeps records and PDF", async () => {
  const state = createFakeDb({ ...seedLibrary(), failOn: "deleteChunks" });
  const logged = quietLogs();

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { msg: "Something went wrong try again later" });
  assert.equal(state.rollbacks, 1);
  assert.equal(state.commits, 0);
  assert.equal(state.releases, state.connections);
  assertUntouched(state, [5, 9, 6]);
  assert.ok(logged.length > 0);
});

test("delete: a filesystem failure rolls back and keeps the records", async () => {
  const seeded = seedLibrary();
  // Make the stored "file" a non-empty directory so unlink fails (EPERM/EISDIR).
  fs.rmSync(path.join(uploadDir, "7", "doc-5.pdf"));
  fs.mkdirSync(path.join(uploadDir, "7", "doc-5.pdf", "inner"), { recursive: true });
  const state = createFakeDb(seeded);
  quietLogs();

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { msg: "Something went wrong try again later" });
  assert.equal(state.rollbacks, 1);
  assert.ok(state.documents.some((d) => d.document_id === 5));
  assert.equal(state.chunks.filter((c) => c.document_id === 5).length, 2);
  assert.ok(fs.existsSync(path.join(uploadDir, "7", "doc-5.pdf")));
  assertUntouched(state, [9, 6]);
});

test("delete: an already-missing PDF does not block deleting the records", async () => {
  const state = createFakeDb(seedLibrary());
  fs.rmSync(path.join(uploadDir, "7", "doc-5.pdf"));

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 200);
  assert.ok(!state.documents.some((d) => d.document_id === 5));
  assert.ok(!state.chunks.some((c) => c.document_id === 5));
  assertUntouched(state, [9, 6]);
});

test("delete: an unsafe storage path never touches files outside the upload root", async () => {
  const outside = path.join(sandboxDir, "outside.pdf");
  fs.writeFileSync(outside, PDF_BYTES);
  const seeded = seedLibrary();
  seeded.documents[0].storage_path = "../outside.pdf";
  const state = createFakeDb(seeded);
  quietLogs();

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 200);
  assert.ok(!state.documents.some((d) => d.document_id === 5));
  assert.ok(fs.existsSync(outside), "file outside the root is not deleted");
  assertUntouched(state, [9, 6]);
});

test("delete: a concurrent deletion after the ownership check returns 404 and rolls back", async () => {
  const state = createFakeDb({ ...seedLibrary(), failOn: "concurrentDelete" });

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
  assert.equal(state.rollbacks, 1);
  assert.ok(fileExists("7/doc-5.pdf"), "file is only removed after the row delete succeeds");
});

test("delete: a commit failure returns 500 and a retry completes the deletion", async () => {
  const seeded = seedLibrary();
  let state = createFakeDb({ ...seeded, failOn: "commit" });
  quietLogs();

  const failed = await request("DELETE", "/documents/5");
  assert.equal(failed.status, 500);
  assert.ok(state.documents.some((d) => d.document_id === 5), "records kept after rollback");

  // Retry against the same data (now without the failure).
  state = createFakeDb({ documents: state.documents, chunks: state.chunks, vectors: state.vectors });
  const retry = await request("DELETE", "/documents/5");
  assert.equal(retry.status, 200);
  assert.ok(!state.documents.some((d) => d.document_id === 5));
  assert.ok(!fileExists("7/doc-5.pdf"));
  assertUntouched(state, [9, 6]);
});
