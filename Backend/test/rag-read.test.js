import assert from "node:assert/strict";
import { after, test } from "node:test";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

process.env.JWT_SECRET ||= "rag-read-test-secret";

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

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

const OWNER_ID = 7;
const OTHER_USER_ID = 8;
const USER_WITHOUT_DOCS = 12;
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
  created_at: "2026-11-01T10:00:00.000Z",
  updated_at: "2026-11-01T10:00:00.000Z",
  ...overrides,
});

// Deliberately not in date order, so sorting must come from the query.
const tableRows = [
  documentRow(),
  documentRow({
    document_id: 6,
    user_id: OTHER_USER_ID,
    title: "Someone_Else",
    storage_path: "8/1700000000001-def.pdf",
    created_at: "2026-11-25T10:00:00.000Z",
  }),
  documentRow({
    document_id: 9,
    title: "Newest",
    status: "failed",
    error_message: "No extractable text",
    created_at: "2026-11-20T10:00:00.000Z",
  }),
  documentRow({
    document_id: 3,
    title: "Oldest",
    created_at: "2026-10-15T10:00:00.000Z",
  }),
];

const byNewest = (a, b) =>
  b.created_at.localeCompare(a.created_at) || b.document_id - a.document_id;

// Fake `documents` table that honours the WHERE / ORDER BY the service sends.
const fakeDocumentsTable = (calls) => async (sql, params) => {
  calls.push({ sql, params });
  if (sql.includes("FROM documents WHERE document_id = ? AND user_id = ?")) {
    const [docId, userId] = params;
    return [
      tableRows.filter((r) => r.document_id === docId && r.user_id === userId),
      undefined,
    ];
  }
  if (sql.includes("FROM documents WHERE user_id = ?")) {
    let rows = tableRows.filter((r) => r.user_id === params[0]);
    if (sql.includes("ORDER BY created_at DESC, document_id DESC")) {
      rows = [...rows].sort(byNewest);
    }
    return [rows, undefined];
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

const get = async (urlPath, token = createToken()) => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag${urlPath}`,
    { headers: token ? { authorization: `Bearer ${token}` } : {} },
  );
  return { status: response.status, body: await response.json() };
};

// ---------------------------------------------------------------------------
// GET /api/rag/documents/:documentId
// ---------------------------------------------------------------------------

test("metadata: owner gets 200 with the public document metadata", async () => {
  const calls = [];
  const res = await withDatabase(fakeDocumentsTable(calls), () =>
    get("/documents/5"),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    success: true,
    message: "Document fetched successfully.",
    data: {
      document_id: 5,
      title: "React_Docs",
      mime_type: "application/pdf",
      byte_size: 1048576,
      status: "ready",
      error_message: null,
      created_at: "2026-11-01T10:00:00.000Z",
      updated_at: "2026-11-01T10:00:00.000Z",
    },
  });
  // Internal fields are never exposed (approved decision).
  assert.ok(!("user_id" in res.body.data));
  assert.ok(!("storage_path" in res.body.data));
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /WHERE document_id = \? AND user_id = \?/);
  assert.deepEqual(calls[0].params, [5, OWNER_ID]);
});

test("metadata: a document that does not exist returns 404", async () => {
  const res = await withDatabase(fakeDocumentsTable([]), () =>
    get("/documents/999"),
  );
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
});

test("metadata: another user's document returns the same 404 and no data", async () => {
  const res = await withDatabase(fakeDocumentsTable([]), () =>
    get("/documents/6"),
  );
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { msg: "Document not found" });
  assert.ok(!JSON.stringify(res.body).includes("Someone_Else"));
});

test("metadata: invalid document IDs return 400 without a database call", async () => {
  await withDatabase(failIfCalled, async () => {
    for (const id of ["abc", "0", "-3", "2.5", "2147483648"]) {
      const res = await get(`/documents/${id}`);
      assert.equal(res.status, 400, id);
      assert.deepEqual(res.body, {
        msg: "documentId must be a positive integer",
      });
    }
  });
});

test("metadata: unauthenticated requests return 401", async () => {
  await withDatabase(failIfCalled, async () => {
    for (const token of [null, "not-a-jwt"]) {
      const res = await get("/documents/5", token);
      assert.equal(res.status, 401);
      assert.deepEqual(res.body, { msg: "Authentication invalid" });
    }
  });
});

// ---------------------------------------------------------------------------
// GET /api/rag/documents
// ---------------------------------------------------------------------------

test("list: user with documents gets 200 with their documents in the spec shape", async () => {
  const calls = [];
  const res = await withDatabase(fakeDocumentsTable(calls), () =>
    get("/documents"),
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.message, "Documents fetched successfully.");
  assert.equal(res.body.data.length, 3);
  assert.deepEqual(res.body.data[0], {
    document_id: 9,
    title: "Newest",
    mime_type: "application/pdf",
    byte_size: 1048576,
    status: "failed",
    error_message: "No extractable text",
    created_at: "2026-11-20T10:00:00.000Z",
    updated_at: "2026-11-01T10:00:00.000Z",
  });
  // Owner id and internal storage path are not part of the list response.
  for (const item of res.body.data) {
    assert.ok(!("user_id" in item));
    assert.ok(!("storage_path" in item));
  }
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, [OWNER_ID]);
});

test("list: returns only the authenticated user's documents", async () => {
  await withDatabase(fakeDocumentsTable([]), async () => {
    const mine = await get("/documents", createToken(OWNER_ID));
    assert.deepEqual(
      mine.body.data.map((d) => d.document_id).sort(),
      [3, 5, 9],
    );
    const theirs = await get("/documents", createToken(OTHER_USER_ID));
    assert.deepEqual(theirs.body.data.map((d) => d.document_id), [6]);
  });
});

test("list: documents are sorted newest first", async () => {
  const calls = [];
  const res = await withDatabase(fakeDocumentsTable(calls), () =>
    get("/documents"),
  );
  assert.deepEqual(res.body.data.map((d) => d.document_id), [9, 5, 3]);
  assert.match(calls[0].sql, /ORDER BY created_at DESC, document_id DESC/);
});

test("list: user without documents gets 200 with an empty array", async () => {
  const res = await withDatabase(fakeDocumentsTable([]), () =>
    get("/documents", createToken(USER_WITHOUT_DOCS)),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    success: true,
    message: "Documents fetched successfully.",
    data: [],
  });
});

test("list: unauthenticated requests return 401", async () => {
  await withDatabase(failIfCalled, async () => {
    for (const token of [null, "not-a-jwt"]) {
      const res = await get("/documents", token);
      assert.equal(res.status, 401);
      assert.deepEqual(res.body, { msg: "Authentication invalid" });
    }
  });
});
