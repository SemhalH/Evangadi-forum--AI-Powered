import assert from "node:assert/strict";
import { test } from "node:test";
import crypto from "node:crypto";

const PDF_A = "%PDF-1.4 first document";
const PDF_B = "%PDF-1.4 second document";

const sha256 = (value) =>
  crypto.createHash("sha256").update(value).digest("hex");

const objects = new Map();

const fakeStorage = {
  from(bucket) {
    assert.equal(bucket, "rag-documents");

    return {
      async download(storagePath) {
        if (!objects.has(storagePath)) {
          return {
            data: null,
            error: { message: "Object not found" },
          };
        }

        const content = objects.get(storagePath);

        return {
          data: {
            async arrayBuffer() {
              return Uint8Array.from(content).buffer;
            },
          },
          error: null,
        };
      },
    };
  },
};

const store = (storagePath, content) => {
  objects.set(storagePath, Buffer.from(content));
  return Buffer.byteLength(content);
};

const row = (document_id, user_id, name, content, extra = {}) => {
  const storage_path = `${user_id}/${name}`;

  return {
    document_id,
    user_id,
    status: "ready",
    storage_path,
    byte_size: content === null ? 10 : store(storage_path, content),
    file_hash: null,
    ...extra,
  };
};

const fixtures = () => {
  objects.clear();

  return [
    row(1, 7, "a.pdf", PDF_A),
    row(2, 7, "a-copy.pdf", PDF_A),
    row(3, 8, "a.pdf", PDF_A),
    row(4, 7, "gone.pdf", null),
    row(5, 7, "failed.pdf", PDF_B, {
      status: "failed",
    }),
    row(6, 7, "short.pdf", PDF_B, {
      byte_size: 3,
    }),
    row(7, 7, "text.pdf", "not a pdf at all"),
    row(8, 7, "x.pdf", null, {
      storage_path: "../outside.pdf",
    }),
  ];
};

const fakeExecute = (documents) => {
  const updates = [];

  const execute = async (sql, params) => {
    if (sql.trim().startsWith("SELECT")) {
      return documents;
    }

    assert.match(sql, /updated_at = updated_at/);
    assert.match(sql, /file_hash IS NULL AND status = 'ready'/);

    updates.push(params);

    const document = documents.find((item) => item.document_id === params[1]);

    if (!document || document.file_hash !== null) {
      return { affectedRows: 0 };
    }

    document.file_hash = params[0];

    return { affectedRows: 1 };
  };

  return { execute, updates };
};

const outcomes = (report) =>
  Object.fromEntries(
    report.map((item) => [item.documentId, [item.outcome, item.detail]]),
  );

test("a dry run reports what would happen and writes nothing", async () => {
  const documents = fixtures();
  const { execute, updates } = fakeExecute(documents);

  const { backfillFileHashes } = await import("../db/backfill-file-hashes.js");

  const result = outcomes(
    await backfillFileHashes({
      execute,
      storage: fakeStorage,
    }),
  );

  assert.equal(updates.length, 0);
  assert.equal(result[1][0], "would-fingerprint");
  assert.equal(result[3][0], "would-fingerprint");
  assert.equal(documents[0].file_hash, null);
  assert.equal(documents[2].file_hash, null);
});

test("only verifiable ready documents are fingerprinted; the rest are explained", async () => {
  const documents = fixtures();
  const { execute, updates } = fakeExecute(documents);

  const { backfillFileHashes } = await import("../db/backfill-file-hashes.js");

  const result = outcomes(
    await backfillFileHashes({
      execute,
      apply: true,
      storage: fakeStorage,
    }),
  );

  assert.deepEqual(updates, [
    [sha256(PDF_A), 1],
    [sha256(PDF_A), 3],
  ]);

  assert.deepEqual(result[2], ["duplicate", "same PDF as document 1"]);

  assert.deepEqual(result[4], ["skipped", "file is missing"]);

  assert.deepEqual(result[5], ["skipped", "status is 'failed'"]);

  assert.deepEqual(result[6], [
    "skipped",
    "file size differs from the size recorded at upload",
  ]);

  assert.deepEqual(result[7], ["skipped", "file is not a PDF"]);

  assert.deepEqual(result[8], ["skipped", "stored path is invalid"]);

  assert.equal(documents[0].file_hash, sha256(PDF_A));
  assert.equal(documents[2].file_hash, sha256(PDF_A));

  // Running again must not update already fingerprinted documents.
  const second = outcomes(
    await backfillFileHashes({
      execute,
      apply: true,
      storage: fakeStorage,
    }),
  );

  assert.equal(updates.length, 2);
  assert.equal(second[1], undefined);
  assert.deepEqual(second[2], ["duplicate", "same PDF as document 1"]);
});
