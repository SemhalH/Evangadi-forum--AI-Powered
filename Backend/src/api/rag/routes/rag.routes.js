import express from "express";
import { authenticateUser } from "../../../middleware/authentication.js";
import { ragPdfUpload, requireValidPdfUpload } from "../rag.upload.config.js";
import {
  listDocumentsController,
  getDocumentMetaController,
  createDocumentController,
  createDocumentMulterErrorHandler,
  deleteDocumentController,
  getDocumentFileController,
  searchInDocumentController,
  queryDocumentController,
  searchAcrossDocumentsController,
  queryAcrossDocumentsController,
} from "../controller/rag.controller.js";
import {
  documentIdParamValidation,
  searchInDocumentValidation,
  queryDocumentBodyValidation,
  multiDocumentSearchValidation,
  multiDocumentQueryValidation,
} from "../validations/rag.validation.js";

const router = express.Router();

// Runs multer for one PDF in the "file" field and maps its errors to 400.
const uploadSinglePdf = (req, res, next) => {
  ragPdfUpload.single("file")(req, res, (err) => {
    if (err) {
      createDocumentMulterErrorHandler(err, req, res, next);
      return;
    }
    next();
  });
};

/**
 * @route POST /api/rag/documents
 * @desc Upload and process a PDF. Auth runs before multer (nothing is written
 *       for anonymous requests); the signature check runs before processing.
 */
router.post(
  "/documents",
  authenticateUser,
  uploadSinglePdf,
  requireValidPdfUpload,
  createDocumentController,
);

/**
 * @route GET /api/rag/documents/:documentId/file
 * @desc Stream PDF for preview (register before generic :documentId GET)
 */
router.get(
  "/documents/:documentId/file",
  authenticateUser,
  documentIdParamValidation,
  getDocumentFileController,
);

/**
 * @route GET /api/rag/documents/:documentId/search
 */
router.get(
  "/documents/:documentId/search",
  authenticateUser,
  searchInDocumentValidation,
  searchInDocumentController,
);

/**
 * @route POST /api/rag/documents/:documentId/query
 */
router.post(
  "/documents/:documentId/query",
  authenticateUser,
  queryDocumentBodyValidation,
  queryDocumentController,
);

/**
 * @route GET /api/rag/documents/:documentId
 */
router.get(
  "/documents/:documentId",
  authenticateUser,
  documentIdParamValidation,
  getDocumentMetaController,
);

/**
 * @route DELETE /api/rag/documents/:documentId
 */
router.delete(
  "/documents/:documentId",
  authenticateUser,
  documentIdParamValidation,
  deleteDocumentController,
);

/**
 * @route GET /api/rag/documents
 */
router.get("/documents", authenticateUser, listDocumentsController);

// --------------------------------------------------
// Multi-document RAG endpoints
// --------------------------------------------------

/**
 * Search for relevant excerpts across selected documents.
 * Requires authentication and a valid request body.
 */
router.post(
  "/search",
  authenticateUser,
  multiDocumentSearchValidation,
  searchAcrossDocumentsController,
);

/**
 * Generate a grounded AI answer across selected documents.
 * Returns the answer and traceable source citations.
 */
router.post(
  "/query",
  authenticateUser,
  multiDocumentQueryValidation,
  queryAcrossDocumentsController,
);

export default router;
