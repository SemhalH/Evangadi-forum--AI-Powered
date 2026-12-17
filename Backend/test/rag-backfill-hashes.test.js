// Backfill of fingerprints for documents uploaded before duplicate detection.
// Real files in a temporary upload folder; the database is a fake `execute`.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-backfill-"));
process.env.RAG_UPLOAD_DIR = uploadDir;

const { backfillFileHashes } = await import("../db/backfill-file-hashes.js");

after(() => fs.rmSync(uploadDir, { recursive: true, force: true }));

const store = (storagePath, content) => {
  const target = path.join(uploadDir, storagePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return Buffer.byteLength(content);
};

const PDF_A = "%PDF-1.4 first document";
const PDF_B = "%PDF-1.4 second document";
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

const row = (document_id, user_id, name, content, extra = {}) => ({
  document_id,
  user_id,
  status: "ready",
  storage_path: `${user_id}/${name}`,
  byte_size: content === null ? 10 : store(`${user_id}/${name}`, content),
  file_hash: null,
  ...extra,
});

const fixtures = () => [
  row(1, 7, "a.pdf", PDF_A),
  row(2, 7, "a-copy.pdf", PDF_A),
  row(3, 8, "a.pdf", PDF_A),
  row(4, 7, "gone.pdf", null),
  row(5, 7, "failed.pdf", PDF_B, { status: "failed" }),
  row(6, 7, "short.pdf", PDF_B, { byte_size: 3 }),
  row(7, 7, "text.pdf", "not a pdf at all"),
  row(8, 7, "x.pdf", null, { storage_path: "../outside.pdf" }),
];

const fakeExecute = (documents) => {
  const updates = [];
  const execute = async (sql, params) => {
    if (sql.trim().startsWith("SELECT")) return documents;
    assert.match(sql, /updated_at = updated_at/);
    assert.match(sql, /file_hash IS NULL AND status = 'ready'/);
    updates.push(params);
    documents.find((d) => d.document_id === params[1]).file_hash = params[0];
    return { affectedRows: 1 };
  };
  return { execute, updates };
};

const outcomes = (report) =>
  Object.fromEntries(report.map((r) => [r.documentId, [r.outcome, r.detail]]));

test("a dry run reports what would happen and writes nothing", async () => {
  const { execute, updates } = fakeExecute(fixtures());
  const result = outcomes(await backfillFileHashes({ execute }));

  assert.equal(updates.length, 0);
  assert.equal(result[1][0], "would-fingerprint");
  assert.equal(result[3][0], "would-fingerprint");
});

test("only verifiable ready documents are fingerprinted; the rest are explained", async () => {
  const documents = fixtures();
  const { execute, updates } = fakeExecute(documents);
  const result = outcomes(await backfillFileHashes({ execute, apply: true }));

  // The oldest copy per user gets the hash; another user's copy is independent.
  assert.deepEqual(updates, [
    [sha256(PDF_A), 1],
    [sha256(PDF_A), 3],
  ]);
  assert.deepEqual(result[2], ["duplicate", "same PDF as document 1"]);
  assert.deepEqual(result[4], ["skipped", "file is missing"]);
  assert.deepEqual(result[5], ["skipped", "status is 'failed'"]);
  assert.deepEqual(result[6], ["skipped", "file size differs from the size recorded at upload"]);
  assert.deepEqual(result[7], ["skipped", "file is not a PDF"]);
  assert.deepEqual(result[8], ["skipped", "stored path is outside the upload folder"]);

  // Running again changes nothing and still treats the copy as a duplicate.
  const second = outcomes(await backfillFileHashes({ execute, apply: true }));
  assert.equal(updates.length, 2);
  assert.equal(second[1], undefined);
  assert.equal(second[2][0], "duplicate");
});
