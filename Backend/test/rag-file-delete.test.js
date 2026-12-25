import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

// Test settings.
process.env.JWT_SECRET ||= "rag-file-delete-test-secret";

const { db } = await import("../db/config.js");
const { supabase } = await import("../src/config/supabase.js");
const { default: ragRoutes } =
  await import("../src/api/rag/routes/rag.routes.js");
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
const originalStorageFrom = supabase.storage.from;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;

const OWNER_ID = 7;
const OTHER_USER_ID = 8;

const createToken = (id = OWNER_ID) => jwt.sign({ id }, process.env.JWT_SECRET);

const PDF_BYTES = Buffer.from(
  "%PDF-1.4\n% test pdf body for streaming\n%%EOF\n",
  "latin1",
);

// ---------------------------------------------------------------------------
// Fake Supabase Storage
// ---------------------------------------------------------------------------

const storageObjects = new Map();
let storageDownloadFailure = null;
let storageRemoveFailure = null;

const storageKey = (bucket, key) => `${bucket}:${key}`;

const putObject = (key, bytes = PDF_BYTES) => {
  storageObjects.set(storageKey("rag-documents", key), Buffer.from(bytes));
};

const hasObject = (key) => storageObjects.has(storageKey("rag-documents", key));

const installStorageMock = () => {
  supabase.storage.from = (bucket) => ({
    download: async (key) => {
      if (storageDownloadFailure === "error") {
        return {
          data: null,
          error: { message: "Simulated Supabase download failure" },
        };
      }

      if (storageDownloadFailure === "exception") {
        return {
          data: {
            arrayBuffer: async () => {
              throw new Error("Simulated download stream failure");
            },
          },
          error: null,
        };
      }

      const bytes = storageObjects.get(storageKey(bucket, key));

      if (!bytes) {
        return {
          data: null,
          error: { message: "Object not found" },
        };
      }

      return {
        data: new Blob([bytes]),
        error: null,
      };
    },

    remove: async (keys) => {
      if (storageRemoveFailure) {
        return {
          data: null,
          error: { message: "Simulated Supabase removal failure" },
        };
      }

      for (const key of keys) {
        storageObjects.delete(storageKey(bucket, key));
      }

      return {
        data: keys.map((name) => ({ name })),
        error: null,
      };
    },
  });
};

beforeEach(() => {
  storageObjects.clear();
  storageDownloadFailure = null;
  storageRemoveFailure = null;
  installStorageMock();
});

afterEach(() => {
  db.execute = originalExecute;
  db.getConnection = originalGetConnection;
  supabase.storage.from = originalStorageFrom;
  console.error = originalConsoleError;
  console.warn = originalConsoleWarn;
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

// ---------------------------------------------------------------------------
// Test document and database helpers
// ---------------------------------------------------------------------------

const documentRow = (overrides = {}) => ({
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

const createFakeDb = ({
  documents = [],
  chunks = [],
  vectors = [],
  failOn,
} = {}) => {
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
    if (failOn === step) {
      throw new Error(`simulated ${step} failure`);
    }
  };

  const run = (rawSql, params, tx) => {
    const sql = rawSql.replace(/\s+/g, " ").trim();

    if (
      sql.includes(
        "FROM documents WHERE document_id = ? AND user_id = ? LIMIT 1",
      )
    ) {
      return [
        state.documents.filter(
          (d) => d.document_id === params[0] && d.user_id === params[1],
        ),
      ];
    }

    if (!tx) {
      throw new Error(`Statement must run inside the transaction: ${sql}`);
    }

    if (
      sql.startsWith(
        "DELETE v FROM document_chunk_vectors v JOIN document_chunks c",
      )
    ) {
      fail("deleteVectors");

      const chunkIds = new Set(
        state.chunks
          .filter((c) => c.document_id === params[0])
          .map((c) => c.chunk_id),
      );

      tx.ops.push(() => {
        state.vectors = state.vectors.filter((v) => !chunkIds.has(v.chunk_id));
      });

      return [
        {
          affectedRows: state.vectors.filter((v) => chunkIds.has(v.chunk_id))
            .length,
        },
      ];
    }

    if (sql.startsWith("DELETE FROM document_chunks WHERE document_id = ?")) {
      fail("deleteChunks");

      tx.ops.push(() => {
        state.chunks = state.chunks.filter((c) => c.document_id !== params[0]);
      });

      return [
        {
          affectedRows: state.chunks.filter((c) => c.document_id === params[0])
            .length,
        },
      ];
    }

    if (
      sql.startsWith(
        "DELETE FROM documents WHERE document_id = ? AND user_id = ?",
      )
    ) {
      fail("deleteDocument");

      const matches = state.documents.filter(
        (d) => d.document_id === params[0] && d.user_id === params[1],
      );

      if (failOn === "concurrentDelete") {
        return [{ affectedRows: 0 }];
      }

      tx.ops.push(() => {
        state.documents = state.documents.filter(
          (d) => !(d.document_id === params[0] && d.user_id === params[1]),
        );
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
        tx.ops.forEach((operation) => operation());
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

const request = async (
  method,
  urlPath,
  { token = createToken(), headers = {} } = {},
) => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag${urlPath}`,
    {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    },
  );

  const bytes = Buffer.from(await response.arrayBuffer());

  const isJson = (response.headers.get("content-type") || "").includes(
    "application/json",
  );

  return {
    status: response.status,
    headers: response.headers,
    bytes,
    body: isJson ? JSON.parse(bytes.toString("utf8")) : undefined,
  };
};

// ---------------------------------------------------------------------------
// Seed documents and Supabase objects
// ---------------------------------------------------------------------------

const seedLibrary = () => {
  const documents = [
    documentRow({
      document_id: 5,
      storage_path: "7/doc-5.pdf",
    }),
    documentRow({
      document_id: 9,
      storage_path: "7/doc-9.pdf",
      title: "Other_Mine.pdf",
    }),
    documentRow({
      document_id: 6,
      user_id: OTHER_USER_ID,
      storage_path: "8/doc-6.pdf",
      title: "Theirs.pdf",
    }),
  ];

  const chunks = [
    { chunk_id: 101, document_id: 5, chunk_index: 0 },
    { chunk_id: 102, document_id: 5, chunk_index: 1 },
    { chunk_id: 201, document_id: 9, chunk_index: 0 },
    { chunk_id: 301, document_id: 6, chunk_index: 0 },
  ];

  const vectors = chunks.map((chunk) => ({
    chunk_vector_id: chunk.chunk_id * 10,
    chunk_id: chunk.chunk_id,
  }));

  for (const doc of documents) {
    putObject(doc.storage_path);
  }

  return { documents, chunks, vectors };
};

const assertUntouched = (state, documentIds) => {
  for (const id of documentIds) {
    assert.ok(
      state.documents.some((d) => d.document_id === id),
      `document ${id} kept`,
    );

    const chunkIds = state.chunks
      .filter((c) => c.document_id === id)
      .map((c) => c.chunk_id);

    assert.ok(chunkIds.length > 0, `chunks of document ${id} kept`);

    for (const chunkId of chunkIds) {
      assert.ok(
        state.vectors.some((v) => v.chunk_id === chunkId),
        `vector of chunk ${chunkId} kept`,
      );
    }

    const doc = state.documents.find((d) => d.document_id === id);

    assert.ok(
      hasObject(doc.storage_path),
      `Supabase object of document ${id} kept`,
    );
  }
};

// ===========================================================================
// GET /api/rag/documents/:documentId/file
// ===========================================================================

test("file: owner downloads the stored PDF with PDF headers", async () => {
  const doc = documentRow();
  putObject(doc.storage_path);
  createFakeDb({ documents: [doc] });

  const res = await request("GET", "/documents/5/file");

  assert.equal(res.status, 200);
  assert.deepEqual(res.bytes, PDF_BYTES);
  assert.equal(res.headers.get("content-type"), "application/pdf");

  assert.equal(
    res.headers.get("content-disposition"),
    "inline; filename=\"React_Guide.pdf\"; filename*=UTF-8''React_Guide.pdf",
  );

  assert.equal(res.headers.get("x-content-type-options"), "nosniff");

  assert.equal(res.headers.get("cache-control"), "private, no-store");

  assert.equal(res.headers.get("content-length"), String(PDF_BYTES.length));
});

test("file: downloads support byte ranges", async () => {
  const doc = documentRow();
  putObject(doc.storage_path);
  createFakeDb({ documents: [doc] });

  const res = await request("GET", "/documents/5/file", {
    headers: { range: "bytes=0-4" },
  });

  assert.equal(res.status, 206);
  assert.equal(res.bytes.toString("latin1"), "%PDF-");
  assert.equal(
    res.headers.get("content-range"),
    `bytes 0-4/${PDF_BYTES.length}`,
  );
});

test("file: non-ASCII titles get safe ASCII and UTF-8 filenames", async () => {
  const doc = documentRow({
    title: 'Résumé "été".pdf',
  });

  putObject(doc.storage_path);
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
  assert.deepEqual(res.body, {
    msg: "Authentication invalid",
  });
});

test("file: invalid document IDs return 400", async () => {
  failIfCalled();

  for (const id of ["abc", "0", "-1", "1.5", "2147483648"]) {
    const res = await request("GET", `/documents/${id}/file`);

    assert.equal(res.status, 400, id);
    assert.deepEqual(res.body, {
      msg: "documentId must be a positive integer",
    });
  }
});

test("file: nonexistent document returns 404", async () => {
  createFakeDb();

  const res = await request("GET", "/documents/999/file");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, {
    msg: "Document not found",
  });
});

test("file: another user's document returns 404", async () => {
  const foreign = documentRow({
    document_id: 6,
    user_id: OTHER_USER_ID,
    storage_path: "8/1700-bbbb.pdf",
  });

  putObject(foreign.storage_path);
  createFakeDb({ documents: [foreign] });

  const res = await request("GET", "/documents/6/file");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, {
    msg: "Document not found",
  });

  assert.ok(!res.bytes.includes(PDF_BYTES));
});

test("file: missing PDF in Supabase returns 404 safely", async () => {
  const doc = documentRow();
  createFakeDb({ documents: [doc] });

  const res = await request("GET", "/documents/5/file");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, {
    msg: "Document file not found",
  });

  assert.ok(!res.bytes.toString().includes(doc.storage_path));
});

test("file: Supabase download errors return 404 safely", async () => {
  const doc = documentRow();
  putObject(doc.storage_path);
  createFakeDb({ documents: [doc] });

  storageDownloadFailure = "error";
  quietLogs();

  const res = await request("GET", "/documents/5/file");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, {
    msg: "Document file not found",
  });
});

test("file: unexpected download errors return a safe 500", async () => {
  const doc = documentRow();
  putObject(doc.storage_path);
  createFakeDb({ documents: [doc] });

  storageDownloadFailure = "exception";
  quietLogs();

  const res = await request("GET", "/documents/5/file");

  assert.equal(res.status, 500);
  assert.deepEqual(res.body, {
    msg: "Something went wrong try again later",
  });
});

// ===========================================================================
// DELETE /api/rag/documents/:documentId
// ===========================================================================

test("delete: owner deletes document, chunks, vectors and Supabase PDF", async () => {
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

  assert.ok(
    !state.vectors.some((v) => v.chunk_id === 101 || v.chunk_id === 102),
  );

  assert.ok(!hasObject("7/doc-5.pdf"));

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
  assert.deepEqual(res.body, {
    msg: "Authentication invalid",
  });

  assert.ok(hasObject("7/doc-5.pdf"));
});

test("delete: invalid document IDs return 400", async () => {
  failIfCalled();

  for (const id of ["abc", "0", "-1", "1.5", "2147483648"]) {
    const res = await request("DELETE", `/documents/${id}`);

    assert.equal(res.status, 400, id);
    assert.deepEqual(res.body, {
      msg: "documentId must be a positive integer",
    });
  }
});

test("delete: nonexistent document returns 404", async () => {
  const state = createFakeDb(seedLibrary());

  const res = await request("DELETE", "/documents/999");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, {
    msg: "Document not found",
  });

  assertUntouched(state, [5, 9, 6]);
  assert.equal(state.connections, 0);
});

test("delete: another user's document returns 404 and stays untouched", async () => {
  const state = createFakeDb(seedLibrary());

  const res = await request("DELETE", "/documents/6", {
    token: createToken(OWNER_ID),
  });

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, {
    msg: "Document not found",
  });

  assertUntouched(state, [5, 9, 6]);
});

test("delete: repeated deletion returns 404 the second time", async () => {
  const state = createFakeDb(seedLibrary());

  const first = await request("DELETE", "/documents/5");
  const second = await request("DELETE", "/documents/5");

  assert.equal(first.status, 200);
  assert.equal(second.status, 404);

  assert.deepEqual(second.body, {
    msg: "Document not found",
  });

  assertUntouched(state, [9, 6]);
});

test("delete: database failure rolls back and keeps records and PDF", async () => {
  const state = createFakeDb({
    ...seedLibrary(),
    failOn: "deleteChunks",
  });

  const logged = quietLogs();

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 500);
  assert.deepEqual(res.body, {
    msg: "Something went wrong try again later",
  });

  assert.equal(state.rollbacks, 1);
  assert.equal(state.commits, 0);
  assert.equal(state.releases, state.connections);

  assertUntouched(state, [5, 9, 6]);
  assert.ok(logged.length > 0);
});

test("delete: Supabase removal failure does not undo committed database deletion", async () => {
  const state = createFakeDb(seedLibrary());
  const logged = quietLogs();

  storageRemoveFailure = true;

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 200);

  assert.ok(!state.documents.some((d) => d.document_id === 5));

  assert.ok(!state.chunks.some((c) => c.document_id === 5));

  assert.ok(
    !state.vectors.some((v) => v.chunk_id === 101 || v.chunk_id === 102),
  );

  // Supabase cleanup failed, so the object remains for later cleanup.
  assert.ok(hasObject("7/doc-5.pdf"));

  assertUntouched(state, [9, 6]);
  assert.equal(state.commits, 1);
  assert.equal(state.rollbacks, 0);
  assert.ok(logged.length > 0);
});

test("delete: an already-missing Supabase PDF does not block record deletion", async () => {
  const state = createFakeDb(seedLibrary());

  storageObjects.delete(storageKey("rag-documents", "7/doc-5.pdf"));

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 200);

  assert.ok(!state.documents.some((d) => d.document_id === 5));

  assert.ok(!state.chunks.some((c) => c.document_id === 5));

  assertUntouched(state, [9, 6]);
});

test("delete: storage keys are treated as Supabase object keys, not filesystem paths", async () => {
  const outsideKey = "../outside.pdf";

  putObject(outsideKey);

  const seeded = seedLibrary();

  seeded.documents[0].storage_path = outsideKey;

  const state = createFakeDb(seeded);

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 200);

  assert.ok(!state.documents.some((d) => d.document_id === 5));

  // Only the exact Supabase object key is removed.
  assert.ok(!hasObject(outsideKey));

  assertUntouched(state, [9, 6]);
});

test("delete: concurrent deletion returns 404 and rolls back", async () => {
  const state = createFakeDb({
    ...seedLibrary(),
    failOn: "concurrentDelete",
  });

  const res = await request("DELETE", "/documents/5");

  assert.equal(res.status, 404);
  assert.deepEqual(res.body, {
    msg: "Document not found",
  });

  assert.equal(state.rollbacks, 1);
  assert.ok(hasObject("7/doc-5.pdf"));
});

test("delete: commit failure returns 500 and retry completes deletion", async () => {
  const seeded = seedLibrary();

  let state = createFakeDb({
    ...seeded,
    failOn: "commit",
  });

  quietLogs();

  const failed = await request("DELETE", "/documents/5");

  assert.equal(failed.status, 500);

  assert.ok(
    state.documents.some((d) => d.document_id === 5),
    "records kept after rollback",
  );

  assert.ok(hasObject("7/doc-5.pdf"), "PDF remains after failed commit");

  // Retry with the same database data, without the simulated failure.
  state = createFakeDb({
    documents: state.documents,
    chunks: state.chunks,
    vectors: state.vectors,
  });

  const retry = await request("DELETE", "/documents/5");

  assert.equal(retry.status, 200);

  assert.ok(!state.documents.some((d) => d.document_id === 5));

  assert.ok(!hasObject("7/doc-5.pdf"));

  assertUntouched(state, [9, 6]);
});
