import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

// Test-only settings (set before modules read them; dotenv never overrides).
process.env.JWT_SECRET ||= "rag-foundation-test-secret";
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-foundation-"));
process.env.RAG_UPLOAD_DIR = uploadDir;
process.env.RAG_MAX_UPLOAD_MB = "0.001"; // ~1 KB, to exercise the size limit

const { db } = await import("../db/config.js");
const { default: ragRoutes } = await import(
  "../src/api/rag/routes/rag.routes.js"
);
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { assertOwnedDocument, countDocumentsForUser, mapDocument } =
  await import("../src/api/rag/service/rag.service.js");
const { uploadRoot } = await import("../src/api/rag/rag.upload.config.js");
const jwt = (await import("jsonwebtoken")).default;

const app = express();
app.use(express.json());
app.use("/api/rag", ragRoutes);
app.use(errorHandler);

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

const OWNER_ID = 7;
const OTHER_USER_ID = 8;
const createToken = (id = OWNER_ID) => jwt.sign({ id }, process.env.JWT_SECRET);

const documentRow = (overrides) => ({
  document_id: 5,
  user_id: OWNER_ID,
  title: "React_Docs",
  mime_type: "application/pdf",
  storage_path: "7/1700000000000-abc.pdf",
  byte_size: 1048576,
  status: "ready",
  error_message: null,
  created_at: "2026-11-28T10:00:00.000Z",
  updated_at: "2026-11-28T10:00:00.000Z",
  ...overrides,
});

// Doc 5 belongs to user 7, doc 6 belongs to user 8.
const tableRows = [
  documentRow(),
  documentRow({ document_id: 6, user_id: OTHER_USER_ID }),
];

// Fake `documents` table that honours the WHERE clause the service sends.
const fakeDocumentsTable = (calls) => async (sql, params) => {
  calls.push({ sql, params });
  if (sql.includes("FROM documents WHERE document_id = ? AND user_id = ?")) {
    const [docId, userId] = params;
    return [
      tableRows.filter((r) => r.document_id === docId && r.user_id === userId),
      undefined,
    ];
  }
  if (sql.includes("COUNT(*) AS total FROM documents WHERE user_id = ?")) {
    const total = tableRows.filter((r) => r.user_id === params[0]).length;
    return [[{ total }], undefined];
  }
  throw new Error(`Unexpected SQL in test: ${sql}`);
};

const failIfCalled = async () => {
  throw new Error("database must not be called");
};

const withDatabase = async (execute, action) => {
  const originalExecute = db.execute;
  db.execute = withActiveAccount(execute);
  try {
    return await action();
  } finally {
    db.execute = originalExecute;
  }
};

const request = async (method, urlPath, { token = createToken(), body } = {}) => {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag${urlPath}`,
    { method, headers, body: payload },
  );
  return { status: response.status, body: await response.json() };
};

// The five routes that take :documentId, with a valid query/body each.
const documentRoutes = [
  { method: "GET", suffix: "" },
  { method: "GET", suffix: "/file" },
  { method: "DELETE", suffix: "" },
  { method: "GET", suffix: "/search?query=what%20is%20react" },
  { method: "POST", suffix: "/query", body: { query: "What is React?" } },
];

const routePath = (id, suffix) => {
  const [route, qs] = suffix.split("?");
  return `/documents/${id}${route}${qs ? `?${qs}` : ""}`;
};

test("all seven RAG endpoints are mounted and require authentication", async () => {
  const endpoints = [
    ["POST", "/documents"],
    ["GET", "/documents"],
    ["GET", "/documents/5"],
    ["GET", "/documents/5/file"],
    ["GET", "/documents/5/search?query=x"],
    ["POST", "/documents/5/query"],
    ["DELETE", "/documents/5"],
  ];
  await withDatabase(failIfCalled, async () => {
    for (const [method, url] of endpoints) {
      const res = await request(method, url, { token: null });
      assert.equal(res.status, 401, `${method} ${url}`);
      assert.equal(res.body.msg, "Authentication invalid");
    }
  });
});

test("invalid document IDs return 400 without touching the database", async () => {
  const invalidIds = ["abc", "0", "-1", "1.5", "2147483648"];
  await withDatabase(failIfCalled, async () => {
    for (const { method, suffix, body } of documentRoutes) {
      for (const id of invalidIds) {
        const res = await request(method, routePath(id, suffix), { body });
        assert.equal(res.status, 400, `${method} ${routePath(id, suffix)}`);
        assert.match(res.body.msg, /documentId must be a positive integer/);
      }
    }
  });
});

test("unknown document IDs return 404", async () => {
  const calls = [];
  await withDatabase(fakeDocumentsTable(calls), async () => {
    for (const { method, suffix, body } of documentRoutes) {
      const res = await request(method, routePath(999, suffix), { body });
      assert.equal(res.status, 404, `${method} ${suffix}`);
      assert.deepEqual(res.body, { msg: "Document not found" });
    }
  });
  // Ownership is enforced in SQL with both the document id and the user id.
  assert.ok(calls.length > 0);
  for (const call of calls) {
    assert.match(call.sql, /WHERE document_id = \? AND user_id = \?/);
    assert.deepEqual(call.params, [999, OWNER_ID]);
  }
});

test("documents owned by another user return the same 404 as unknown IDs", async () => {
  await withDatabase(fakeDocumentsTable([]), async () => {
    for (const { method, suffix, body } of documentRoutes) {
      // Doc 6 exists but belongs to user 8.
      const foreign = await request(method, routePath(6, suffix), { body });
      const unknown = await request(method, routePath(999, suffix), { body });
      assert.equal(foreign.status, 404, `${method} ${suffix}`);
      assert.deepEqual(foreign.body, unknown.body);
    }
  });
});

// The Stage 1 "501 placeholder" test was retired in Stage 6: every endpoint
// is now implemented and covered by its own file (rag-read, rag-upload,
// rag-file-delete, rag-search, rag-query).

test("search and query validate their inputs with 400", async () => {
  await withDatabase(failIfCalled, async () => {
    const cases = [
      ["GET", "/documents/5/search", undefined, /query must be a string/],
      ["GET", "/documents/5/search?query=%20%20", undefined, /query is required/],
      ["GET", "/documents/5/search?query=react&k=0", undefined, /k must be between 1 and 20/],
      ["GET", "/documents/5/search?query=react&k=21", undefined, /k must be between 1 and 20/],
      ["POST", "/documents/5/query", {}, /query must be a string/],
      ["POST", "/documents/5/query", { query: "   " }, /query is required/],
      ["POST", "/documents/5/query", { query: "x".repeat(2001) }, /at most 2000 characters/],
    ];
    for (const [method, url, body, message] of cases) {
      const res = await request(method, url, { body });
      assert.equal(res.status, 400, `${method} ${url}`);
      assert.match(res.body.msg, message);
    }
  });
});

const pdfForm = ({ field = "file", name = "doc.pdf", type = "application/pdf", bytes = "%PDF-1.4\n%test\n" } = {}) => {
  const form = new FormData();
  form.append(field, new Blob([bytes], { type }), name);
  return form;
};

const filesInUploadDir = () =>
  fs.readdirSync(uploadDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).length;

// The successful upload path is implemented in Stage 3 and covered by
// rag-upload.test.js; this file keeps the Stage 1 rejection checks.

test("upload middleware rejects non-PDF, oversized and misnamed uploads with 400", async () => {
  await withDatabase(failIfCalled, async () => {
    const notPdf = await request("POST", "/documents", {
      body: pdfForm({ name: "notes.txt", type: "text/plain", bytes: "hello" }),
    });
    assert.equal(notPdf.status, 400);
    assert.equal(notPdf.body.msg, "Only PDF uploads are allowed");

    const tooLarge = await request("POST", "/documents", {
      body: pdfForm({ bytes: `%PDF-1.4\n${"x".repeat(4096)}` }),
    });
    assert.equal(tooLarge.status, 400);
    assert.match(tooLarge.body.msg, /too large/);

    const wrongField = await request("POST", "/documents", {
      body: pdfForm({ field: "document" }),
    });
    assert.equal(wrongField.status, 400);
    assert.match(wrongField.body.msg, /"file" field/);
  });
  assert.equal(filesInUploadDir(), 0);
});

test("assertOwnedDocument returns the mapped document for its owner", async () => {
  await withDatabase(fakeDocumentsTable([]), async () => {
    const doc = await assertOwnedDocument(String(OWNER_ID), "5");
    assert.deepEqual(doc, mapDocument(tableRows[0]));
    await assert.rejects(assertOwnedDocument(OTHER_USER_ID, 5), {
      statusCode: 404,
      message: "Document not found",
    });
  });
  await withDatabase(failIfCalled, async () => {
    await assert.rejects(assertOwnedDocument(undefined, 5), { statusCode: 404 });
    await assert.rejects(assertOwnedDocument(OWNER_ID, "abc"), { statusCode: 404 });
  });
});

test("countDocumentsForUser counts only that user's documents", async () => {
  await withDatabase(fakeDocumentsTable([]), async () => {
    assert.equal(await countDocumentsForUser(OWNER_ID), 1);
    assert.equal(await countDocumentsForUser(12345), 0);
  });
});

test("mapDocument returns the spec's snake_case shape with a numeric byte_size", () => {
  const doc = mapDocument(documentRow({ byte_size: "2048", error_message: undefined }));
  assert.deepEqual(Object.keys(doc), [
    "document_id", "title", "mime_type", "byte_size", "status",
    "error_message", "created_at", "updated_at", "user_id", "storage_path",
  ]);
  assert.equal(doc.byte_size, 2048);
  assert.equal(doc.error_message, null);
});

test("uploadRoot resolves RAG_UPLOAD_DIR to an absolute path", () => {
  assert.equal(uploadRoot(), path.resolve(uploadDir));
});
