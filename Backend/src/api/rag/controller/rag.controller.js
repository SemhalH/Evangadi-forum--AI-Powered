import multer from "multer";
import { StatusCodes } from "http-status-codes";
import { BadRequestError, NotFoundError } from "../../../utils/errors/index.js";
import {
  createDocumentFromUploadService,
  deleteDocumentService,
  getDocumentFileService,
  getDocumentMetaService,
  listDocumentsForUserService,
  queryDocumentService,
  searchInDocumentService,
} from "../service/rag.service.js";
import { ONLY_PDF_MESSAGE, RAG_MAX_UPLOAD_MB } from "../rag.upload.config.js";
import {
  searchAcrossDocumentsService,
  queryAcrossDocumentsService,
} from "../service/multiDocument.service.js";

// HTTP layer for the seven RAG endpoints. Ownership, processing and storage
// live in the services; errors go to the shared error handler ({ msg }).

/**
 * POST /api/rag/documents (Task 1): upload, extract, chunk, embed, store.
 * Responds 201 with the public document. When processing fails after the
 * PDF was accepted, the document is stored as 'failed' (with error_message)
 * and is still returned with 201, as in create-document.md's flow diagram.
 */
export const createDocumentController = async (req, res, next) => {
  try {
    const data = await createDocumentFromUploadService(req.user.id, req.file);

    res.status(StatusCodes.CREATED).json({
      success: true,
      message:
        data.status === "ready"
          ? "Document uploaded and processed."
          : "Document uploaded but processing failed.",
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Maps upload (multer) errors to clear 400 responses.
 * @param {Error} err
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export const createDocumentMulterErrorHandler = (err, req, res, next) => {
  if (!err) {
    next();
    return;
  }
  if (err.code === "LIMIT_FILE_SIZE") {
    next(
      new BadRequestError(
        `PDF is too large for the upload limit (${RAG_MAX_UPLOAD_MB} MB).`,
      ),
    );
    return;
  }
  if (err.message === ONLY_PDF_MESSAGE) {
    next(new BadRequestError(err.message));
    return;
  }
  if (err instanceof multer.MulterError) {
    // e.g. wrong field name or more than one file.
    next(
      new BadRequestError(
        `Upload error: ${err.message}. Send one PDF in the "file" field.`,
      ),
    );
    return;
  }
  next(err);
};

/**
 * GET /api/rag/documents (Task 6): the authenticated user's documents,
 * newest first.
 */
export const listDocumentsController = async (req, res, next) => {
  try {
    const data = await listDocumentsForUserService(req.user.id);
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Documents fetched successfully.",
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/rag/documents/:documentId (Task 4): metadata of one owned
 * document. Missing or foreign documents → 404 (from assertOwnedDocument).
 */
export const getDocumentMetaController = async (req, res, next) => {
  try {
    const data = await getDocumentMetaService(
      req.user.id,
      req.params.documentId,
    );
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Document fetched successfully.",
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Content-Disposition value for inline viewing: an ASCII-only `filename`
 * fallback plus the exact UTF-8 name in `filename*` (RFC 6266 / 5987).
 * @param {string} title
 */
const inlineDisposition = (title) => {
  const name = /\.pdf$/i.test(title) ? title : `${title}.pdf`;
  const asciiName =
    name
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\]/g, "_")
      .slice(0, 150) || "document.pdf";
  const encodedName = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `inline; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
};

/**
 * GET /api/rag/documents/:documentId/file (Task 5): stream the owner's PDF.
 * res.sendFile streams from disk (no full read into memory) and sets
 * Content-Length / Last-Modified / ETag and range support.
 */
export const getDocumentFileController = async (req, res, next) => {
  try {
    const { buffer, title } = await getDocumentFileService(
      req.user.id,
      req.params.documentId,
    );

    const headers = {
      "Content-Type": "application/pdf",
      "Content-Disposition": inlineDisposition(title),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Accept-Ranges": "bytes",
    };

    const range = req.headers.range;

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);

      if (!match) {
        res.set("Content-Range", `bytes */${buffer.length}`);
        return res.status(416).end();
      }

      let start = match[1] ? Number(match[1]) : null;
      let end = match[2] ? Number(match[2]) : null;

      if (start === null) {
        const suffixLength = end;
        start = Math.max(buffer.length - suffixLength, 0);
        end = buffer.length - 1;
      } else {
        end =
          end === null ? buffer.length - 1 : Math.min(end, buffer.length - 1);
      }

      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        start >= buffer.length ||
        start > end
      ) {
        res.set("Content-Range", `bytes */${buffer.length}`);
        return res.status(416).end();
      }

      const chunk = buffer.subarray(start, end + 1);

      return res
        .status(206)
        .set({
          ...headers,
          "Content-Range": `bytes ${start}-${end}/${buffer.length}`,
          "Content-Length": String(chunk.length),
        })
        .send(chunk);
    }

    return res
      .status(200)
      .set({
        ...headers,
        "Content-Length": String(buffer.length),
      })
      .send(buffer);
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/rag/documents/:documentId (Task 7): remove the owner's
 * document, its chunks/vectors and its PDF. Missing or foreign → 404.
 */
export const deleteDocumentController = async (req, res, next) => {
  try {
    const data = await deleteDocumentService(
      req.user.id,
      req.params.documentId,
    );
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Document deleted successfully.",
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/rag/documents/:documentId/search?query=...&k=... (Task 2):
 * ranked excerpts of the owner's document. Express 5 does not keep the
 * validator's trim/toInt on req.query, so they are applied here.
 */
export const searchInDocumentController = async (req, res, next) => {
  try {
    const { query, k } = req.query;
    const data = await searchInDocumentService(
      req.user.id,
      req.params.documentId,
      {
        query: String(query).trim(),
        k: k === undefined ? undefined : Number(k),
      },
    );
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Ranked chunk excerpts",
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/rag/documents/:documentId/query { "query": "..." } (Task 3):
 * an answer grounded in the owner's document, with citations.
 */
export const queryDocumentController = async (req, res, next) => {
  try {
    const data = await queryDocumentService(
      req.user.id,
      req.params.documentId,
      { query: String(req.body.query).trim() },
    );
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Answer and citations",
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Handles semantic search across selected documents.
 *
 * POST /api/rag/search
 *
 * Retrieves relevant chunks across documents owned by
 * the authenticated user and returns globally ranked results.
 *
 * Authentication identifies the user, while the service
 * verifies document ownership and processing status.
 */
export async function searchAcrossDocumentsController(req, res, next) {
  try {
    const { documentIds, query, k } = req.body;

    const data = await searchAcrossDocumentsService(req.user.id, {
      documentIds,
      query,
      k,
    });

    return res.status(StatusCodes.OK).json({
      success: true,
      message: "Multi-document search completed successfully.",
      data,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Handles grounded AI answering across selected documents.
 *
 * POST /api/rag/query
 *
 * Retrieves relevant evidence, generates an AI answer,
 * and returns citations linked to the original documents,
 * chunks, and page numbers.
 */
export async function queryAcrossDocumentsController(req, res, next) {
  try {
    const { documentIds, query, k } = req.body;

    const data = await queryAcrossDocumentsService(req.user.id, {
      documentIds,
      query,
      k,
    });

    return res.status(StatusCodes.OK).json({
      success: true,
      message: "Multi-document query completed successfully.",
      data,
    });
  } catch (error) {
    next(error);
  }
}
