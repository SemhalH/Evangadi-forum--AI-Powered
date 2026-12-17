/**
 * Fingerprint documents uploaded before duplicate detection existed.
 * Run after migrations/005_document_file_hash.sql, from the backend folder:
 *
 *   node db/backfill-file-hashes.js           # report only, changes nothing
 *   node db/backfill-file-hashes.js --apply   # write the fingerprints
 *
 * Only `file_hash` of 'ready' documents that have none is written. A document
 * whose PDF cannot be verified keeps NULL and is listed with the reason.
 * Within one user's library, only the oldest copy of a PDF gets the hash.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import fs from "node:fs/promises";
import dotenv from "dotenv";

const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(BACKEND_ROOT, ".env"), quiet: true });

// Imported after .env is loaded: these modules read it when first evaluated.
const { calculateFileHash, hasPdfSignature, resolveStoragePath } = await import(
  "../src/api/rag/rag.upload.config.js"
);

/** Why the stored PDF cannot be trusted, or its fingerprint. */
async function fingerprint(document) {
  let filePath;
  try {
    filePath = resolveStoragePath(document.storage_path);
  } catch {
    return { problem: "stored path is outside the upload folder" };
  }
  try {
    const stats = await fs.stat(filePath);
    if (!stats.isFile()) return { problem: "stored path is not a file" };
    if (stats.size !== Number(document.byte_size)) {
      return { problem: "file size differs from the size recorded at upload" };
    }
    if (!(await hasPdfSignature(filePath))) return { problem: "file is not a PDF" };
    return { hash: await calculateFileHash(filePath) };
  } catch (error) {
    return {
      problem:
        error?.code === "ENOENT"
          ? "file is missing"
          : `file cannot be read (${error?.code ?? error.message})`,
    };
  }
}

/**
 * @param {{ execute: (sql: string, params: unknown[]) => Promise<any>, apply?: boolean }} options
 *   `execute` resolves to rows for SELECT and to a result header for UPDATE.
 * @returns {Promise<Array<{ documentId: number, userId: number, outcome: string, detail: string }>>}
 *   outcome: "fingerprinted" (or "would-fingerprint"), "duplicate", "skipped".
 */
export async function backfillFileHashes({ execute, apply = false }) {
  const documents = await execute(
    `SELECT document_id, user_id, status, storage_path, byte_size, file_hash
     FROM documents ORDER BY user_id, document_id`,
    [],
  );

  // "userId:hash" → the document that already owns that fingerprint.
  const owners = new Map(
    documents
      .filter((d) => d.file_hash)
      .map((d) => [`${d.user_id}:${d.file_hash}`, d.document_id]),
  );
  const report = [];

  for (const document of documents) {
    if (document.file_hash) continue;
    const add = (outcome, detail = "") =>
      report.push({
        documentId: document.document_id,
        userId: document.user_id,
        outcome,
        detail,
      });

    // A fingerprint on a failed or unfinished upload would block retrying it.
    if (document.status !== "ready") {
      add("skipped", `status is '${document.status}'`);
      continue;
    }

    const { hash, problem } = await fingerprint(document);
    if (problem) {
      add("skipped", problem);
      continue;
    }

    const key = `${document.user_id}:${hash}`;
    if (owners.has(key)) {
      add("duplicate", `same PDF as document ${owners.get(key)}`);
      continue;
    }
    owners.set(key, document.document_id);

    if (!apply) {
      add("would-fingerprint");
      continue;
    }

    try {
      // updated_at is assigned to itself so the backfill does not touch it.
      const result = await execute(
        `UPDATE documents SET file_hash = ?, updated_at = updated_at
         WHERE document_id = ? AND file_hash IS NULL AND status = 'ready'`,
        [hash, document.document_id],
      );
      if (result.affectedRows === 1) add("fingerprinted");
      else add("skipped", "document changed while the backfill was running");
    } catch (error) {
      if (error?.code !== "ER_DUP_ENTRY") throw error;
      add("duplicate", "another document of this user already has this fingerprint");
    }
  }

  return report;
}

const runFromCommandLine =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (runFromCommandLine) {
  const apply = process.argv.includes("--apply");
  const { db, safeExecute } = await import("./config.js");
  try {
    const report = await backfillFileHashes({ execute: safeExecute, apply });
    for (const { documentId, userId, outcome, detail } of report) {
      console.log(`document ${documentId} (user ${userId}): ${outcome}${detail ? ` - ${detail}` : ""}`);
    }
    const count = (name) => report.filter((r) => r.outcome === name).length;
    console.log(
      apply
        ? `Done: ${count("fingerprinted")} fingerprinted, ${count("duplicate")} duplicate, ${count("skipped")} skipped.`
        : `Dry run: ${count("would-fingerprint")} would be fingerprinted, ${count("duplicate")} duplicate, ${count("skipped")} skipped. Add --apply to write.`,
    );
  } catch (error) {
    console.error("Backfill failed:", error.message);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
