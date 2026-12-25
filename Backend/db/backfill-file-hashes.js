/**
 * Fingerprint documents uploaded before duplicate detection existed.
 *
 * Run from the backend folder:
 *   node db/backfill-file-hashes.js
 *   node db/backfill-file-hashes.js --apply
 *
 * PDFs are downloaded from the private Supabase rag-documents bucket.
 */

import path from "node:path";
import crypto from "node:crypto";
import dotenv from "dotenv";
import { fileURLToPath, pathToFileURL } from "node:url";

const BACKEND_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

dotenv.config({
  path: path.join(BACKEND_ROOT, ".env"),
  quiet: true,
});

const { supabase, RAG_BUCKET } = await import("../src/config/supabase.js");

const hasPdfSignature = (buffer) =>
  Buffer.isBuffer(buffer) &&
  buffer.length >= 5 &&
  buffer.subarray(0, 5).toString("ascii") === "%PDF-";

const calculateFileHash = (buffer) =>
  crypto.createHash("sha256").update(buffer).digest("hex");

async function fingerprint(document, storage) {
  const storagePath = document.storage_path;

  if (
    typeof storagePath !== "string" ||
    !storagePath ||
    storagePath.startsWith("/") ||
    storagePath.includes("\\") ||
    storagePath
      .split("/")
      .some((part) => !part || part === "." || part === "..")
  ) {
    return { problem: "stored path is invalid" };
  }

  let download;

  try {
    download = await storage.from(RAG_BUCKET).download(storagePath);
  } catch (error) {
    return {
      problem: `file cannot be downloaded (${error?.message ?? "unknown error"})`,
    };
  }

  if (download.error) {
    const message = download.error.message ?? "unknown error";

    if (/not found|does not exist|404/i.test(message)) {
      return { problem: "file is missing" };
    }

    return {
      problem: `file cannot be downloaded (${message})`,
    };
  }

  let buffer;

  try {
    buffer = Buffer.from(await download.data.arrayBuffer());
  } catch (error) {
    return {
      problem: `file cannot be read (${error?.message ?? "unknown error"})`,
    };
  }

  if (buffer.length !== Number(document.byte_size)) {
    return {
      problem: "file size differs from the size recorded at upload",
    };
  }

  if (!hasPdfSignature(buffer)) {
    return { problem: "file is not a PDF" };
  }

  return { hash: calculateFileHash(buffer) };
}

export async function backfillFileHashes({
  execute,
  apply = false,
  storage = supabase.storage,
}) {
  const documents = await execute(
    `SELECT document_id, user_id, status, storage_path, byte_size, file_hash
     FROM documents ORDER BY user_id, document_id`,
    [],
  );

  const owners = new Map(
    documents
      .filter((document) => document.file_hash)
      .map((document) => [
        `${document.user_id}:${document.file_hash}`,
        document.document_id,
      ]),
  );

  const report = [];

  for (const document of documents) {
    if (document.file_hash) continue;

    const add = (outcome, detail = "") => {
      report.push({
        documentId: document.document_id,
        userId: document.user_id,
        outcome,
        detail,
      });
    };

    if (document.status !== "ready") {
      add("skipped", `status is '${document.status}'`);
      continue;
    }

    const { hash, problem } = await fingerprint(document, storage);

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
      const result = await execute(
        `UPDATE documents SET file_hash = ?, updated_at = updated_at
         WHERE document_id = ? AND file_hash IS NULL AND status = 'ready'`,
        [hash, document.document_id],
      );

      if (result.affectedRows === 1) {
        add("fingerprinted");
      } else {
        add("skipped", "document changed while the backfill was running");
      }
    } catch (error) {
      if (error?.code !== "ER_DUP_ENTRY") throw error;

      add(
        "duplicate",
        "another document of this user already has this fingerprint",
      );
    }
  }

  return report;
}

const runFromCommandLine =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (runFromCommandLine) {
  const apply = process.argv.includes("--apply");
  const { db, safeExecute } = await import("./config.js");

  try {
    const report = await backfillFileHashes({
      execute: safeExecute,
      apply,
    });

    for (const { documentId, userId, outcome, detail } of report) {
      console.log(
        `document ${documentId} (user ${userId}): ${outcome}${
          detail ? ` - ${detail}` : ""
        }`,
      );
    }

    const count = (name) =>
      report.filter((item) => item.outcome === name).length;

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
