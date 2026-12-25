import crypto from "node:crypto";
import { PDFParse } from "pdf-parse";
import { db, safeExecute } from "../../../../db/config.js";
import {
  BadRequestError,
  NotFoundError,
  ServiceUnavailableError,
} from "../../../utils/errors/index.js";
import { calculateFileHash } from "../rag.upload.config.js";
import {
  answerFromRagChunksService,
  embedDocumentChunks,
  embedSearchQuery,
  isValidEmbedding,
} from "./ragGemini.service.js";
import { cosineSimilarity as calculateCosineSimilarity } from "../../question/service/vector.service.js";
import { supabase, RAG_BUCKET } from "../../../config/supabase.js";
// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------
const readIntEnv = (name, fallback, { min = 1 } = {}) => {
  const value = Number(process.env[name]?.trim());
  return Number.isInteger(value) && value >= min ? value : fallback;
};

export const RAG_MAX_PDFS_PER_USER = readIntEnv("RAG_MAX_PDFS_PER_USER", 20);
export const RAG_MAX_CHUNKS_PER_DOC = readIntEnv(
  "RAG_MAX_CHUNKS_PER_DOC",
  1000,
);
export const RAG_MIN_TEXT_CHARS = readIntEnv("RAG_MIN_TEXT_CHARS", 50);

// Chunk window and overlap (.env: RAG_CHUNK_CHARS / RAG_CHUNK_OVERLAP).
// Defaults follow create-document.md (1000 chars, 150 overlap).
const configuredChunkChars = readIntEnv("RAG_CHUNK_CHARS", 1000);
const configuredChunkOverlap = readIntEnv("RAG_CHUNK_OVERLAP", 150, { min: 0 });
const chunkSettingsValid = configuredChunkOverlap < configuredChunkChars;
if (!chunkSettingsValid) {
  console.warn(
    "RAG_CHUNK_OVERLAP must be smaller than RAG_CHUNK_CHARS; using 1000/150.",
  );
}
export const RAG_CHUNK_CHARS = chunkSettingsValid ? configuredChunkChars : 1000;
export const RAG_CHUNK_OVERLAP = chunkSettingsValid
  ? configuredChunkOverlap
  : 150;

const DOCUMENT_COLUMNS = `
  document_id, user_id, title, mime_type, storage_path, byte_size,
  status, error_message, created_at, updated_at
`;

// Same message for "does not exist" and "belongs to someone else".
const DOCUMENT_NOT_FOUND_MESSAGE = "Document not found";

// -----------------------------------------------------------------------------
// Shared helpers
// -----------------------------------------------------------------------------

/**
 * Map a `documents` row to the API shape used in the RAG task specs.
 * @param {object} row
 * @returns {object}
 */
export function mapDocument(row) {
  return {
    document_id: row.document_id,
    title: row.title,
    mime_type: row.mime_type,
    byte_size: Number(row.byte_size),
    status: row.status,
    error_message: row.error_message ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    user_id: row.user_id,
    storage_path: row.storage_path,
  };
}

const toPositiveInt = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Load a document only if it belongs to the given user.
 * Missing and foreign documents both raise the same 404, so callers cannot
 * learn whether another user's document exists.
 * @param {number|string} userId - Authenticated user id (req.user.id).
 * @param {number|string} documentId
 * @returns {Promise<object>} mapped document
 * @throws {NotFoundError}
 */
export async function assertOwnedDocument(userId, documentId) {
  const ownerId = toPositiveInt(userId);
  const docId = toPositiveInt(documentId);
  if (!ownerId || !docId) {
    throw new NotFoundError(DOCUMENT_NOT_FOUND_MESSAGE);
  }

  // Ownership is part of the WHERE clause: one query, one possible outcome.
  const rows = await safeExecute(
    `SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE document_id = ? AND user_id = ? LIMIT 1`,
    [docId, ownerId],
  );
  if (rows.length === 0) {
    throw new NotFoundError(DOCUMENT_NOT_FOUND_MESSAGE);
  }
  return mapDocument(rows[0]);
}

/**
 * Count how many documents a user has (used for RAG_MAX_PDFS_PER_USER).
 * @param {number|string} userId
 * @returns {Promise<number>}
 */
export async function countDocumentsForUser(userId) {
  const rows = await safeExecute(
    "SELECT COUNT(*) AS total FROM documents WHERE user_id = ?",
    [userId],
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * Find a document with the same PDF hash in one user's library.
 *
 * @param {number|string} userId
 * @param {string} fileHash
 * @returns {Promise<object|null>}
 */
export async function findDocumentByHashForUser(userId, fileHash) {
  const ownerId = toPositiveInt(userId);
  const normalizedHash = String(fileHash ?? "")
    .trim()
    .toLowerCase();

  if (!ownerId || !/^[a-f0-9]{64}$/.test(normalizedHash)) {
    return null;
  }

  const rows = await safeExecute(
    `SELECT document_id, title, status
     FROM documents
     WHERE user_id = ? AND file_hash = ?
     LIMIT 1`,
    [ownerId, normalizedHash],
  );

  return rows[0] ?? null;
}

// -----------------------------------------------------------------------------
// Read endpoints (Stage 2)
// -----------------------------------------------------------------------------

/**
 * Public API shape for a document (used by every RAG response).
 * `mapDocument` keeps `user_id` and `storage_path` for backend use; they are
 * never sent to clients.
 * @param {object} document - result of mapDocument / assertOwnedDocument
 * @returns {object}
 */
export function toPublicDocument(document) {
  const {
    user_id: _userId,
    storage_path: _storagePath,
    ...publicFields
  } = document;
  return publicFields;
}

/**
 * All documents owned by a user, newest first.
 * @param {number|string} userId - Authenticated user id (req.user.id).
 * @returns {Promise<object[]>} empty array when the user has no documents
 */
export async function listDocumentsForUserService(userId) {
  const rows = await safeExecute(
    `SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE user_id = ? ORDER BY created_at DESC, document_id DESC`,
    [userId],
  );
  return rows.map((row) => toPublicDocument(mapDocument(row)));
}

/**
 * Get the full metadata for a single document (after checking ownership).
 * @param {number} userId
 * @param {number} documentId
 * @returns {Promise<object>}
 */
export async function getDocumentMetaService(userId, documentId) {
  return toPublicDocument(await assertOwnedDocument(userId, documentId));
}

// -----------------------------------------------------------------------------
// Upload pipeline (Stage 3): extract → chunk → embed → store → status
// -----------------------------------------------------------------------------

/**
 * A processing failure with a message that is safe to store in
 * documents.error_message and return to the client.
 */
export class RagProcessingError extends Error {
  constructor(publicMessage, cause) {
    super(publicMessage);
    this.name = "RagProcessingError";
    this.publicMessage = publicMessage;
    this.cause = cause;
  }
}

const UNEXPECTED_PROCESSING_MESSAGE =
  "Document processing failed due to an unexpected error.";

/**
 * Read the PDF and return its text page by page (pdf-parse v2).
 * @param {string} filePath
 * @returns {Promise<Array<{ num: number, text: string }>>}
 * @throws {RagProcessingError} unreadable, damaged or password-protected PDF
 */
export async function extractPdfPages(fileBuffer) {
  const parser = new PDFParse({ data: fileBuffer });

  try {
    const result = await parser.getText();

    return result.pages.map((page, index) => ({
      num: page.num || index + 1,
      text: page.text || "",
    }));
  } catch (error) {
    throw new RagProcessingError(
      "The PDF could not be read. The file may be damaged.",
      error,
    );
  } finally {
    await parser.destroy();
  }
}

const normalizeWhitespace = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Split text into overlapping windows of at most `chunkSize` characters.
 * Prefers to end a chunk at a space (so words are not cut), keeps the text
 * order, never returns empty chunks, and always keeps the final piece.
 * @param {string} text
 * @param {{ chunkSize: number, overlap: number }} options
 * @returns {Array<{ content: string, start: number, end: number }>}
 *   `start`/`end` are character offsets into `text`.
 */
export function chunkText(text, { chunkSize, overlap }) {
  if (
    !Number.isInteger(chunkSize) ||
    chunkSize < 1 ||
    !Number.isInteger(overlap) ||
    overlap < 0 ||
    overlap >= chunkSize
  ) {
    throw new Error("Invalid chunk settings: need 0 <= overlap < chunkSize");
  }
  const value = String(text ?? "");
  const chunks = [];
  let start = 0;
  while (start < value.length) {
    while (start < value.length && /\s/.test(value[start])) start += 1;
    if (start >= value.length) break;

    let end = Math.min(start + chunkSize, value.length);
    if (end < value.length) {
      // Break at the last space in the back part of the window, but only if
      // the next window still moves forward past the overlap.
      const earliestBreak =
        start + Math.max(overlap, Math.floor(chunkSize * 0.6));
      const spaceAt = value.lastIndexOf(" ", end);
      if (spaceAt > earliestBreak) end = spaceAt;
    }

    const content = value.slice(start, end).trim();
    if (content) chunks.push({ content, start, end });
    if (end >= value.length) break;

    // Next window starts `overlap` characters back. If that lands inside a
    // word, move back to the start of the word (still after `start`).
    let nextStart = Math.max(end - overlap, start + 1);
    if (value[nextStart - 1] !== " ") {
      const wordStart = value.lastIndexOf(" ", nextStart - 1) + 1;
      if (wordStart > start) nextStart = wordStart;
    }
    start = nextStart;
  }
  return chunks;
}

/**
 * The document text exactly as it is chunked (normalized pages joined by one
 * space), plus where each page sits inside it.
 * @param {Array<{ num: number, text: string }>} pages
 * @returns {{ text: string, pageAt: (offset: number) => number|null }}
 */
function joinPages(pages) {
  const ranges = [];
  let text = "";
  for (const page of pages) {
    const pageText = normalizeWhitespace(page.text);
    if (!pageText) continue;
    if (text) text += " ";
    ranges.push({
      num: page.num,
      start: text.length,
      end: text.length + pageText.length,
    });
    text += pageText;
  }
  const pageAt = (offset) =>
    ranges.find((r) => offset < r.end)?.num ?? ranges.at(-1)?.num ?? null;
  return { text, pageAt };
}

/**
 * Join the page texts and chunk them, recording which pages each chunk spans.
 * @param {Array<{ num: number, text: string }>} pages
 * @param {{ chunkSize: number, overlap: number }} options
 * @returns {{ totalChars: number, chunks: Array<{ chunk_index: number, content: string, page_start: number|null, page_end: number|null }> }}
 */
export function chunkPages(pages, options) {
  const { text, pageAt } = joinPages(pages);

  const chunks = chunkText(text, options).map((chunk, index) => ({
    chunk_index: index,
    content: chunk.content,
    page_start: pageAt(chunk.start),
    page_end: pageAt(Math.max(chunk.start, chunk.end - 1)),
  }));
  return { totalChars: text.length, chunks };
}

/**
 * Safe document title from the client's filename: no folders, no control
 * characters, fits documents.title (VARCHAR 512). Keeps the extension.
 */
const toDocumentTitle = (originalName) => {
  const base = String(originalName ?? "")
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return (base || "document.pdf").slice(0, 512);
};

const insertProcessingDocument = async ({
  userId,
  title,
  storagePath,
  byteSize,
  fileHash,
}) => {
  const result = await safeExecute(
    `INSERT INTO documents (user_id, title, mime_type, storage_path, byte_size, file_hash, status)
     VALUES (?, ?, 'application/pdf', ?, ?, ?, 'processing')`,
    [userId, title, storagePath, byteSize, fileHash],
  );
  return result.insertId;
};

const duplicatePdfError = (existingDocument) =>
  new BadRequestError(
    existingDocument
      ? `This PDF has already been uploaded as "${existingDocument.title}".`
      : "This PDF has already been uploaded.",
  );

/** True when the insert lost a race against another upload of the same PDF. */
const isDuplicateFileHashError = (error) =>
  error?.code === "ER_DUP_ENTRY" &&
  String(error.sqlMessage ?? error.message).includes(
    "uniq_documents_user_file_hash",
  );

// A failed document releases its fingerprint so the same PDF can be retried.
const markDocumentFailed = (documentId, message) =>
  safeExecute(
    "UPDATE documents SET status = 'failed', error_message = ?, file_hash = NULL WHERE document_id = ?",
    [message, documentId],
  );

const placeholders = (columns, rows) =>
  Array.from(
    { length: rows },
    () => `(${Array(columns).fill("?").join(", ")})`,
  ).join(", ");

const CHUNK_INSERT_BATCH = 100;
// Each vector row carries ~768 numbers as JSON; keep statements well below
// MySQL's max_allowed_packet.
const VECTOR_INSERT_BATCH = 25;

/**
 * In ONE transaction: insert chunks, insert their vectors, mark the document
 * ready. Any error rolls everything back (no partial chunks or vectors).
 */
async function storeChunksAndVectors({ documentId, chunks, vectors }) {
  let connection;
  let transactionStarted = false;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    for (let i = 0; i < chunks.length; i += CHUNK_INSERT_BATCH) {
      const batch = chunks.slice(i, i + CHUNK_INSERT_BATCH);
      await connection.execute(
        `INSERT INTO document_chunks (document_id, chunk_index, content, page_start, page_end)
         VALUES ${placeholders(5, batch.length)}`,
        batch.flatMap((c) => [
          documentId,
          c.chunk_index,
          c.content,
          c.page_start,
          c.page_end,
        ]),
      );
    }

    // Map chunk_index → chunk_id from the database (no assumptions about
    // consecutive auto-increment ids).
    const [chunkRows] = await connection.execute(
      "SELECT chunk_id, chunk_index FROM document_chunks WHERE document_id = ?",
      [documentId],
    );
    const chunkIdByIndex = new Map(
      chunkRows.map((r) => [Number(r.chunk_index), r.chunk_id]),
    );
    if (chunkIdByIndex.size !== chunks.length) {
      throw new Error(
        `Stored ${chunkIdByIndex.size} chunks for document ${documentId}, expected ${chunks.length}`,
      );
    }

    for (let i = 0; i < chunks.length; i += VECTOR_INSERT_BATCH) {
      const batch = chunks.slice(i, i + VECTOR_INSERT_BATCH);
      await connection.execute(
        `INSERT INTO document_chunk_vectors (chunk_id, source_text, embedding, status)
         VALUES ${placeholders(4, batch.length)}`,
        batch.flatMap((c) => [
          chunkIdByIndex.get(c.chunk_index),
          c.content,
          JSON.stringify(vectors[c.chunk_index]),
          "ready",
        ]),
      );
    }

    await connection.execute(
      "UPDATE documents SET status = 'ready', error_message = NULL WHERE document_id = ?",
      [documentId],
    );
    await connection.commit();
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) {
      await connection.rollback().catch((rollbackError) => {
        console.error("Failed to roll back RAG chunk storage:", rollbackError);
      });
    }
    throw new RagProcessingError(
      "The processed document could not be saved. Please try again.",
      error,
    );
  } finally {
    connection?.release();
  }
}

/** Extraction → chunking → embeddings → storage for an inserted document. */
async function processDocument({
  documentId,
  fileBuffer,
  extractPages,
  embedChunks,
}) {
  const pages = await extractPages(fileBuffer);

  const { totalChars, chunks } = chunkPages(pages, {
    chunkSize: RAG_CHUNK_CHARS,
    overlap: RAG_CHUNK_OVERLAP,
  });
  if (totalChars < RAG_MIN_TEXT_CHARS || chunks.length === 0) {
    throw new RagProcessingError(
      "The PDF does not contain enough extractable text (it may be scanned or image-only).",
    );
  }
  if (chunks.length > RAG_MAX_CHUNKS_PER_DOC) {
    throw new RagProcessingError(
      `The document is too long to process (more than ${RAG_MAX_CHUNKS_PER_DOC} text chunks).`,
    );
  }

  let vectors;
  try {
    vectors = await embedChunks(chunks.map((c) => c.content));
  } catch (error) {
    throw new RagProcessingError(
      error instanceof ServiceUnavailableError
        ? error.message
        : "Embedding generation failed. Please try again later.",
      error,
    );
  }

  await storeChunksAndVectors({ documentId, chunks, vectors });
}

/**
 * Store status 'failed' so the document is never left in 'processing'.
 * If that update fails, remove the row instead; if both fail, surface the
 * original processing error (logged together with the cleanup errors).
 */
async function recordProcessingFailure(
  documentId,
  publicMessage,
  originalError,
) {
  try {
    await markDocumentFailed(documentId, publicMessage);
    return;
  } catch (markError) {
    console.error(
      `Could not mark RAG document ${documentId} as failed:`,
      markError,
    );
  }
  try {
    await safeExecute("DELETE FROM documents WHERE document_id = ?", [
      documentId,
    ]);
  } catch (deleteError) {
    console.error(
      `Could not remove RAG document ${documentId} after failure:`,
      deleteError,
    );
  }
  throw originalError;
}

/**
 * Handle POST /api/rag/documents after multer + PDF signature check.
 *
 * - Pre-processing problems (per-user limit, bad storage location) → 400,
 *   the file is removed and no row is kept.
 * - Processing problems (unreadable PDF, too little text, too many chunks,
 *   Gemini or storage failure) → the row is kept with status 'failed' and a
 *   safe error_message, chunks/vectors are rolled back and the file is
 *   removed. The controller still answers 201 (create-document.md diagram).
 *
 * @param {{ userId: number|string, file: Express.Multer.File }} input
 * @param {{ extractPages?: Function, embedChunks?: Function }} [deps] test seams
 * @returns {Promise<object>} public document (status 'ready' or 'failed')
 */

export async function createDocumentFromUploadService(
  userId,
  file,
  { extractPages = extractPdfPages, embedChunks = embedDocumentChunks } = {},
) {
  const ownerId = toPositiveInt(userId);

  if (!ownerId || !Buffer.isBuffer(file?.buffer)) {
    throw new BadRequestError("A valid PDF upload is required.");
  }

  const fileHash = calculateFileHash(file.buffer);
  const title = toDocumentTitle(file.originalname);

  // Reject duplicate PDFs belonging to this user.
  const existing = await findDocumentByHashForUser(ownerId, fileHash);
  if (existing) {
    throw duplicatePdfError(existing);
  }

  // Enforce the per-user PDF limit before uploading anything.
  const total = await countDocumentsForUser(ownerId);
  if (total >= RAG_MAX_PDFS_PER_USER) {
    throw new BadRequestError(
      `You can upload at most ${RAG_MAX_PDFS_PER_USER} PDFs. Delete one to add another.`,
    );
  }

  const storagePath = `${ownerId}/${Date.now()}-${crypto.randomBytes(8).toString("hex")}.pdf`;

  // Upload the PDF to Supabase Storage.
  const { error: uploadError } = await supabase.storage
    .from(RAG_BUCKET)
    .upload(storagePath, file.buffer, {
      contentType: "application/pdf",
      upsert: false,
    });

  if (uploadError) {
    console.error("Supabase PDF upload failed:", uploadError.message);
    throw new ServiceUnavailableError("PDF storage is unavailable.");
  }

  let documentId;

  try {
    // Create the database record.
    documentId = await insertProcessingDocument({
      userId: ownerId,
      title,
      storagePath,
      byteSize: file.size ?? file.buffer.length,
      fileHash,
    });
  } catch (error) {
    // Remove the uploaded object if database insertion fails.
    try {
      await deleteStoredFile(storagePath);
    } catch (cleanupError) {
      console.error("Supabase upload cleanup failed:", cleanupError.message);
    }

    // Handle two simultaneous uploads of the same PDF.
    if (isDuplicateFileHashError(error)) {
      const duplicate = await findDocumentByHashForUser(ownerId, fileHash);
      throw duplicatePdfError(duplicate);
    }

    throw error;
  }

  try {
    await processDocument({
      documentId,
      fileBuffer: file.buffer,
      extractPages,
      embedChunks,
    });

    return await getDocumentMetaService(ownerId, documentId);
  } catch (error) {
    const publicMessage =
      error instanceof RagProcessingError
        ? error.publicMessage
        : UNEXPECTED_PROCESSING_MESSAGE;

    console.error(`RAG document ${documentId} processing failed:`, error);

    try {
      await recordProcessingFailure(documentId, publicMessage, error);
    } finally {
      try {
        await deleteStoredFile(storagePath);
      } catch (cleanupError) {
        console.error("Supabase upload cleanup failed:", cleanupError.message);
      }
    }

    return await getDocumentMetaService(ownerId, documentId);
  }
}


// -----------------------------------------------------------------------------
// File streaming and deletion (Stage 4)
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// File streaming and deletion (Stage 4)
// -----------------------------------------------------------------------------

const DOCUMENT_FILE_NOT_FOUND_MESSAGE = "Document file not found";

/**
 * Download the PDF of an owned document from Supabase Storage.
 * Returns a Buffer and the document title.
 */
export async function getDocumentFileService(userId, documentId) {
  const document = await assertOwnedDocument(userId, documentId);

  const { data, error } = await supabase.storage
    .from(RAG_BUCKET)
    .download(document.storage_path);

  if (error || !data) {
    console.warn("RAG PDF download failed:", error?.message);
    throw new NotFoundError(DOCUMENT_FILE_NOT_FOUND_MESSAGE);
  }

  return {
    buffer: Buffer.from(await data.arrayBuffer()),
    title: document.title,
  };
}

/**
 * Remove a PDF from Supabase Storage.
 */
async function deleteStoredFile(storagePath) {
  const { error } = await supabase.storage
    .from(RAG_BUCKET)
    .remove([storagePath]);

  if (error) {
    throw error;
  }
}

/**
 * Delete an owned document, its vectors, chunks and PDF.
 *
 * Database deletion is transactional. The Supabase object is deleted
 * after the database transaction succeeds.
 */
export async function deleteDocumentService(userId, documentId) {
  const document = await assertOwnedDocument(userId, documentId);

  let connection;
  let transactionStarted = false;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    // Delete vectors belonging to this document's chunks.
    await connection.execute(
      `DELETE v
       FROM document_chunk_vectors v
       JOIN document_chunks c ON c.chunk_id = v.chunk_id
       WHERE c.document_id = ?`,
      [document.document_id],
    );

    // Delete document chunks.
    await connection.execute(
      "DELETE FROM document_chunks WHERE document_id = ?",
      [document.document_id],
    );

    // Delete the document record, checking ownership again.
    const [result] = await connection.execute(
      "DELETE FROM documents WHERE document_id = ? AND user_id = ?",
      [document.document_id, userId],
    );

    if (result.affectedRows !== 1) {
      throw new NotFoundError("Document not found");
    }

    await connection.commit();
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("RAG delete rollback failed:", rollbackError.message);
      }
    }

    throw error;
  } finally {
    connection?.release();
  }

  // Remove the Supabase PDF after the database deletion succeeds.
  try {
    await deleteStoredFile(document.storage_path);
  } catch (error) {
    console.error(
      "Failed to delete RAG PDF from Supabase:",
      error.message,
    );
  }

  return { id: document.document_id };
}
// -----------------------------------------------------------------------------
// Semantic search (Stage 5)
// -----------------------------------------------------------------------------

// search-document.md: k is optional, default 5 (validation allows 1–20).
export const RAG_SEARCH_DEFAULT_K = 5;
export const RAG_SEARCH_MAX_K = 20;

const configuredThreshold = Number(process.env.RAG_SEARCH_THRESHOLD?.trim());
// Minimum cosine similarity for a chunk to be returned (.env, default 0.45).
export const RAG_SEARCH_THRESHOLD =
  process.env.RAG_SEARCH_THRESHOLD?.trim() &&
  Number.isFinite(configuredThreshold) &&
  configuredThreshold >= 0 &&
  configuredThreshold <= 1
    ? configuredThreshold
    : 0.45;

/** Parse a stored JSON embedding; null when missing or malformed. */
const parseStoredChunkEmbedding = (value) => {
  try {
    const embedding = typeof value === "string" ? JSON.parse(value) : value;
    return isValidEmbedding(embedding) ? embedding : null;
  } catch {
    return null;
  }
};

/**
 * Chunk text and vectors of ONE document, scoped to its owner.
 * @returns {Promise<Array<{ chunk_id, chunk_index, page_start, page_end, content, embedding: number[] }>>}
 */
async function loadSearchableChunks(documentId, userId) {
  const rows = await safeExecute(
    `SELECT c.chunk_id, c.chunk_index, c.page_start, c.page_end, c.content, v.embedding
     FROM document_chunks c
     JOIN document_chunk_vectors v ON v.chunk_id = c.chunk_id
     JOIN documents d ON d.document_id = c.document_id
     WHERE c.document_id = ? AND d.user_id = ? AND v.status = 'ready'`,
    [documentId, userId],
  );

  const chunks = [];
  let skipped = 0;
  for (const row of rows) {
    const embedding = parseStoredChunkEmbedding(row.embedding);
    if (!embedding) {
      skipped += 1;
      continue;
    }
    chunks.push({ ...row, embedding });
  }
  if (skipped > 0) {
    console.warn(
      `RAG search: skipped ${skipped} chunk(s) of document ${documentId} with missing or malformed embeddings.`,
    );
  }
  return chunks;
}

/**
 * Score chunks against the query (cosine similarity, same function as the
 * Milestone 2 question search), keep those at or above the threshold, sort
 * best first (ties → earlier chunk first) and return the top k.
 */
export function rankChunksBySimilarity(
  queryEmbedding,
  chunks,
  { k, threshold },
) {
  return chunks
    .map((chunk) => ({
      chunk,
      score: calculateCosineSimilarity(queryEmbedding, chunk.embedding),
    }))
    .filter(({ score }) => Number.isFinite(score) && score >= threshold)
    .sort(
      (a, b) => b.score - a.score || a.chunk.chunk_index - b.chunk.chunk_index,
    )
    .slice(0, k);
}

/**
 * GET /api/rag/documents/:documentId/search
 * @param {number|string} userId - authenticated user
 * @param {number|string} documentId
 * @param {{ query: string, k?: number, purpose?: string }} options
 *   `purpose` only changes the "not ready" message (default "search";
 *   the query endpoint passes "querying").
 * @returns {Promise<{ query: string, results: Array<{ chunk_id, chunk_index, score, excerpt, page_start, page_end }> }>}
 * @throws {NotFoundError} missing or foreign document
 * @throws {BadRequestError} document not ready
 * @throws {ServiceUnavailableError} Gemini failure
 */
export async function searchInDocumentService(
  userId,
  documentId,
  { query, k, purpose = "search" },
) {
  const document = await assertOwnedDocument(userId, documentId);
  if (document.status !== "ready") {
    throw new BadRequestError(
      `Document is not ready for ${purpose} (status: ${document.status}).`,
    );
  }

  const searchText = String(query ?? "").trim();
  const limit =
    Number.isInteger(k) && k >= 1
      ? Math.min(k, RAG_SEARCH_MAX_K)
      : RAG_SEARCH_DEFAULT_K;

  const chunks = await loadSearchableChunks(
    document.document_id,
    document.user_id,
  );
  if (chunks.length === 0) {
    // Nothing to compare against: skip the Gemini call.
    return { query: searchText, results: [] };
  }

  const queryEmbedding = await embedSearchQuery(searchText);
  const ranked = rankChunksBySimilarity(queryEmbedding, chunks, {
    k: limit,
    threshold: RAG_SEARCH_THRESHOLD,
  });

  return {
    query: searchText,
    results: ranked.map(({ chunk, score }) => ({
      chunk_id: chunk.chunk_id,
      chunk_index: chunk.chunk_index,
      score: Number(score.toFixed(6)),
      excerpt: chunk.content,
      page_start: chunk.page_start,
      page_end: chunk.page_end,
    })),
  };
}

// -----------------------------------------------------------------------------
// Grounded AI query (Stage 6)
// -----------------------------------------------------------------------------

// Number of top chunks given to Gemini as context (same default as /search).
export const RAG_QUERY_CONTEXT_K = RAG_SEARCH_DEFAULT_K;

export const RAG_NOT_FOUND_ANSWER =
  "I could not find information about this in the document.";

// -----------------------------------------------------------------------------
// Exact citation pages
// -----------------------------------------------------------------------------
// A stored chunk only knows its page range. When it spans pages, the page that
// holds the cited text is found by locating Gemini's quote inside the PDF text.

/** Letters and digits of `value`, lowercased, each with its offset in `value`. */
const toMatchable = (value) => {
  let key = "";
  const offsets = [];
  let offset = 0;
  for (const char of value) {
    if (/[\p{L}\p{M}\p{N}]/u.test(char)) {
      for (const unit of char.toLowerCase().split("")) {
        key += unit;
        offsets.push(offset);
      }
    }
    offset += char.length;
  }
  return { key, offsets };
};

/** The longest unbroken part of a quote, with prompt escaping undone. */
const cleanQuote = (quote) =>
  String(quote ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .split(/\.{3}|…/)
    .sort((a, b) => b.length - a.length)[0]
    .normalize("NFKC");

/**
 * The page on which quoted text of a chunk starts.
 * Spacing, punctuation and letter case are ignored when matching.
 * @param {Array<{ num: number, text: string }>} pages - the PDF's pages
 * @param {{ excerpt: string, page_start: number, page_end: number }} chunk
 * @param {string[]} quotes - tried in order
 * @returns {number|null} null when no quote points at exactly one page
 */
export function findCitedPage(pages, chunk, quotes) {
  const { text, pageAt } = joinPages(pages);

  // Where this chunk sits in the document (repeated text can occur twice).
  let start = text.indexOf(chunk.excerpt);
  while (
    start !== -1 &&
    !(
      pageAt(start) === chunk.page_start &&
      pageAt(start + chunk.excerpt.length - 1) <= chunk.page_end
    )
  ) {
    start = text.indexOf(chunk.excerpt, start + 1);
  }
  if (start === -1) return null;

  const excerpt = toMatchable(chunk.excerpt);
  for (const quote of quotes) {
    const needle = toMatchable(cleanQuote(quote)).key;
    if (!needle) continue;
    const found = new Set();
    for (
      let i = excerpt.key.indexOf(needle);
      i !== -1;
      i = excerpt.key.indexOf(needle, i + 1)
    ) {
      found.add(pageAt(start + excerpt.offsets[i]));
    }
    if (found.size === 1) return [...found][0];
  }
  return null;
}

/** Reads page texts for citation lookup. Tests can replace `extractPages`. */
export const ragPdfTextSource = { extractPages: extractPdfPages };

const spansPages = (chunk) =>
  chunk.page_start != null &&
  chunk.page_end != null &&
  chunk.page_end > chunk.page_start;

/** Page texts of an owned document, or null. Never fails the question. */
async function loadPagesForCitations(userId, documentId) {
  try {
    const { buffer } = await getDocumentFileService(userId, documentId);
    return await ragPdfTextSource.extractPages(buffer);
  } catch (error) {
    console.warn(
      `RAG citations: could not read document ${documentId}; using chunk start pages. ${error.message}`,
    );
    return null;
  }
}

/**
 * POST /api/rag/documents/:documentId/query
 *
 * 1. Semantic search (reuses searchInDocumentService: ownership, ready
 *    status, RETRIEVAL_QUERY embedding, this document's vectors only).
 * 2. No relevant chunk → fixed "not found" answer, Gemini is not asked.
 * 3. Otherwise Gemini answers from the retrieved excerpts only.
 * 4. For a cited chunk spanning pages, `page` is the page holding the quoted
 *    text. It is omitted when that cannot be determined (use `page_start`).
 *
 * @param {number|string} userId
 * @param {number|string} documentId
 * @param {{ query: string }} options
 * @returns {Promise<{ answer: string, citations: Array<{ ref, chunk_index, chunk_id, page_start, page_end, page? }>, chunks_used: number[] }>}
 */
export async function queryDocumentService(userId, documentId, { query }) {
  const { query: question, results } = await searchInDocumentService(
    userId,
    documentId,
    {
      query,
      k: RAG_QUERY_CONTEXT_K,
      purpose: "querying",
    },
  );

  if (results.length === 0) {
    return { answer: RAG_NOT_FOUND_ANSWER, citations: [], chunks_used: [] };
  }

  // results are best match first; excerpt [n] in the prompt is results[n - 1].
  // The PDF is read while Gemini works, so citations add little waiting time.
  const pagesPromise = results.some(spansPages)
    ? loadPagesForCitations(userId, documentId)
    : null;
  const {
    answer,
    refs,
    quotes = [],
  } = await answerFromRagChunksService(question, results);
  const pages = await pagesPromise;

  return {
    answer,
    citations: refs.map((ref) => {
      const source = results[ref - 1];
      const page =
        pages && spansPages(source)
          ? findCitedPage(
              pages,
              source,
              quotes.filter((q) => q.ref === ref).map((q) => q.quote),
            )
          : null;
      return {
        ref,
        chunk_index: source.chunk_index,
        chunk_id: source.chunk_id,
        page_start: source.page_start,
        page_end: source.page_end,
        ...(page != null && { page }),
      };
    }),
    chunks_used: results.map((result) => result.chunk_id),
  };
}
