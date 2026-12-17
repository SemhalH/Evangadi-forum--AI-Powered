import { apiClient } from "../core/api.client.js";

/**
 * RAG (Knowledge Base) API — nine endpoints supporting
 * document management, single-document RAG and multi-document RAG.
 *
 * Contract: backend/docs/RAG_API_FRONTEND_INTEGRATION.md.
 *
 * Authentication comes from `apiClient` (Bearer token interceptor, 401 → /auth).
 * Request timeouts below override the client's 10 s default where the backend
 * does slow work (PDF processing, Gemini calls, PDF download).
 */
export const RAG_UPLOAD_TIMEOUT_MS = 120_000; // extract + chunk + embed in-request
export const RAG_QUERY_TIMEOUT_MS = 60_000; // Gemini answer generation
export const RAG_SEARCH_TIMEOUT_MS = 30_000; // Gemini query embedding
export const RAG_FILE_TIMEOUT_MS = 60_000; // PDF download (up to 10 MB)

// Multi-document RAG timeouts
export const RAG_MULTI_SEARCH_TIMEOUT_MS = 30_000;
export const RAG_MULTI_QUERY_TIMEOUT_MS = 120_000;

const BASE_PATH = "/api/rag/documents";
const MULTI_DOCUMENT_BASE_PATH = "/api/rag";

const documentPath = (id) => `${BASE_PATH}/${encodeURIComponent(id)}`;

/**
 * For `responseType: "blob"` requests, axios also delivers error bodies as a
 * Blob. Replace it with the parsed JSON (`{ msg }`) so callers can read
 * `error.response.data.msg` exactly like for every other request.
 * @param {unknown} error
 * @returns {Promise<unknown>} the same error object
 */
async function parseBlobErrorBody(error) {
  const data = error?.response?.data;
  if (typeof Blob === "undefined" || !(data instanceof Blob)) return error;
  try {
    const text = await data.text();
    error.response.data = text ? JSON.parse(text) : {};
  } catch {
    error.response.data = {};
  }
  return error;
}

/** GET /api/rag/documents → `{ success, message, data: Document[] }` (newest first). */
async function getDocuments() {
  const response = await apiClient.get(BASE_PATH);
  return response.data;
}

/** GET /api/rag/documents/:id → `{ success, message, data: Document }`. */
async function getDocument(id) {
  const response = await apiClient.get(documentPath(id));
  return response.data;
}

/**
 * POST /api/rag/documents (multipart, field `file`) → 201
 * `{ success, message, data: Document }` with `data.status` "ready" or "failed".
 * @param {File} file a PDF (≤ 10 MB, validated by the server)
 */
async function uploadDocument(file) {
  const form = new FormData();
  form.append("file", file);
  const response = await apiClient.post(BASE_PATH, form, {
    // Must override the client's JSON default: with "application/json" axios
    // would serialise the FormData to JSON. With this value axios sends real
    // multipart data and adds the boundary itself.
    headers: { "Content-Type": "multipart/form-data" },
    timeout: RAG_UPLOAD_TIMEOUT_MS,
  });
  return response.data;
}

/**
 * GET /api/rag/documents/:id/search?query=&k= →
 * `{ success, message, data: { query, results: [{ chunk_id, chunk_index, score, excerpt, page_start, page_end }] } }`.
 * @param {number|string} id
 * @param {string} query 1–2000 characters
 * @param {number} [k] 1–20; omitted → server default (5)
 */
async function searchDocument(id, query, k) {
  const response = await apiClient.get(`${documentPath(id)}/search`, {
    params: { query, k },
    timeout: RAG_SEARCH_TIMEOUT_MS,
  });
  return response.data;
}

/**
 * POST /api/rag/documents/:id/query `{ query }` →
 * `{ success, message, data: { answer, citations: [{ ref, chunk_index, chunk_id, page_start, page_end }], chunks_used } }`.
 * @param {number|string} id
 * @param {string} query 1–2000 characters
 */
async function queryDocument(id, query) {
  const response = await apiClient.post(
    `${documentPath(id)}/query`,
    { query },
    { timeout: RAG_QUERY_TIMEOUT_MS },
  );
  return response.data;
}

/**
 * POST /api/rag/search
 * Retrieve relevant excerpts across selected documents.
 *
 * @param {number[]} documentIds
 * @param {string} query
 * @param {number} [k] Number of chunks to retrieve
 */
async function searchAcrossDocuments(documentIds, query, k) {
  const response = await apiClient.post(
    `${MULTI_DOCUMENT_BASE_PATH}/search`,
    {
      documentIds,
      query,
      k,
    },
    {
      timeout: RAG_MULTI_SEARCH_TIMEOUT_MS,
    },
  );

  return response.data;
}

/**
 * POST /api/rag/query
 * Generate a grounded AI answer across selected documents.
 *
 * @param {number[]} documentIds
 * @param {string} query
 * @param {number} [k] Number of chunks to retrieve
 */
async function queryAcrossDocuments(documentIds, query, k) {
  const response = await apiClient.post(
    `${MULTI_DOCUMENT_BASE_PATH}/query`,
    {
      documentIds,
      query,
      k,
    },
    {
      timeout: RAG_MULTI_QUERY_TIMEOUT_MS,
    },
  );

  return response.data;
}

/**
 * GET /api/rag/documents/:id/file → the PDF as a Blob (application/pdf).
 * Use with `URL.createObjectURL(blob)`; revoke the URL when done.
 * On failure the axios error is rethrown with `error.response.data` parsed to
 * `{ msg }` (e.g. "Document file not found").
 * @param {number|string} id
 * @param {{ signal?: AbortSignal }} [options] cancel when the selection changes
 * @returns {Promise<Blob>}
 */
async function getDocumentFile(id, { signal } = {}) {
  try {
    const response = await apiClient.get(`${documentPath(id)}/file`, {
      responseType: "blob",
      timeout: RAG_FILE_TIMEOUT_MS,
      signal,
    });
    return response.data;
  } catch (error) {
    throw await parseBlobErrorBody(error);
  }
}

/** DELETE /api/rag/documents/:id → `{ success, message, data: { id } }`. */
async function deleteDocument(id) {
  const response = await apiClient.delete(documentPath(id));
  return response.data;
}

/**
 * RAG API methods return the backend JSON envelope unchanged (the file method
 * returns the Blob). Failed requests reject with the original Axios error,
 * including status and response.
 */
export const ragService = {
  // Document management
  getDocuments,
  getDocument,
  uploadDocument,
  getDocumentFile,
  deleteDocument,

  // Single-document RAG
  searchDocument,
  queryDocument,

  // Multi-document RAG
  searchAcrossDocuments,
  queryAcrossDocuments,
};
