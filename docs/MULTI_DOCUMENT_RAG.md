# Multi-Document PDF RAG

This document describes the PDF retrieval-augmented generation (RAG) workflows implemented in this repository. It complements the general setup and feature overview in the [project README](../README.md).

## Overview

Authenticated learners can upload private PDFs, search their documents, and ask questions grounded in one or more selected documents. The backend extracts text and page information, divides text into overlapping chunks, generates Gemini embeddings, and stores document metadata, chunks, and vectors in MySQL. At query time it retrieves relevant chunks and asks Gemini to answer using those excerpts. Answers return citations that identify the document and page, and the UI can navigate to the source page.

## User features

- Upload PDFs sequentially from the document library, with per-file progress/result feedback.
- Browse owned documents, preview them through an authenticated endpoint, and delete them.
- Search or ask against an individual document, or select multiple documents for combined search and grounded answers.
- See source excerpts and document/page references, with navigation to the relevant PDF page.
- Receive clear upload, parsing, search, and generation errors; citation validation can trigger a controlled retry.
- Duplicate PDFs for the same owner are detected using a file hash. This is implemented; duplicate detection is not a pending enhancement.

## API endpoints

All endpoints require a valid bearer token. Document IDs are scoped to the signed-in owner; attempts to access another user's PDF or metadata do not grant access.

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/rag/documents` | Upload one PDF in the `file` multipart field and process it. |
| `GET` | `/api/rag/documents` | List the current user's documents. |
| `GET` | `/api/rag/documents/:documentId` | Read document metadata/status. |
| `GET` | `/api/rag/documents/:documentId/file` | Stream the owned PDF for preview. |
| `DELETE` | `/api/rag/documents/:documentId` | Delete the owned document and its associated database records/file. |
| `GET` | `/api/rag/documents/:documentId/search?query=...&k=...` | Semantic search within one document. |
| `POST` | `/api/rag/documents/:documentId/query` | Generate an answer grounded in one document. |
| `POST` | `/api/rag/search` | Search across selected documents. |
| `POST` | `/api/rag/query` | Generate an answer across selected documents with citations. |

The multi-document request validators define the accepted request fields and limits; consult `backend/src/api/rag/validations/rag.validation.js` when integrating a client. The services and controllers are in `backend/src/api/rag/`.

## Storage and configuration

The `documents`, `document_chunks`, and `document_chunk_vectors` tables hold metadata, extracted text chunks, page ranges, and embeddings. PDF files are stored under `RAG_UPLOAD_DIR` (default `uploads/rag` relative to the backend working directory) and are not exposed as static files. The authenticated preview endpoint is the access path.

Configure the upload size, chunk size/overlap, per-user and per-document caps, minimum extracted text, and search threshold through the `RAG_*` settings in [`backend/.env.example`](../backend/.env.example). Gemini embeddings require `GEMINI_API_KEY` and a valid `GEMINI_EMBEDDING_MODEL`. For a fresh database, use `backend/db/schema.sql`; for an existing database, follow the ordered migration guidance in [`backend/db/migrations/README.md`](../backend/db/migrations/README.md), including the document hash migration. The hash backfill script supports report-only mode and `--apply` mode for existing ready documents.

## Operational notes

- PDF extraction works on machine-readable text. Scanned/image-only files need OCR, which is not implemented.
- A provider outage, quota limit, unreadable PDF, or unusable extracted text can prevent successful processing or answering. Inspect document status and the API error response.
- AI responses can misstate or overgeneralize a source. Users should follow citations and verify claims in the original PDF.
- File storage must be persistent and private in production. Back up the files and database together, and define a retention/deletion policy.
- The document library and administrator document list are currently unpaginated.

## Verification status

The repository includes automated backend tests for RAG upload, read, delete, search, query, ownership, multi-document routes, citation page handling, and file-hash backfill, plus frontend logic tests for upload errors. Automated tests use controlled dependencies and do not establish live Gemini quality, production storage durability, or full browser end-to-end behavior. Run the package scripts in the root README to check the current checkout; this guide intentionally avoids fixed test counts and completion dates that become stale.

## Potential improvements

- Add OCR for scanned documents and richer PDF extraction for tables and code.
- Evaluate retrieval quality against a curated set of questions, then consider reranking and hybrid keyword/vector search.
- Move parsing and embedding into durable background jobs with retry and recovery for large uploads.
- Add pagination, bulk deletion, and explicit retry/reprocess controls to the library.
- Add end-to-end tests that upload a sample PDF, query it, verify citations, and exercise ownership boundaries.
