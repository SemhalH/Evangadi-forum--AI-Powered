import { body, param, query } from "express-validator";
import { validationErrorHandler } from "../../../middleware/validation-handler.js";

// MySQL INT upper bound (documents.document_id is INT).
const MAX_DOCUMENT_ID = 2147483647;

// Fresh chain per route (chains are not shared between routes).
const documentIdParam = () =>
  param("documentId")
    .isInt({ min: 1, max: MAX_DOCUMENT_ID })
    .withMessage("documentId must be a positive integer")
    .toInt();

export const documentIdParamValidation = [
  documentIdParam(),
  validationErrorHandler,
];

// GET /api/rag/documents/:documentId/search?query=...&k=...
export const searchInDocumentValidation = [
  documentIdParam(),
  query("query")
    .isString()
    .withMessage("query must be a string")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("query is required")
    .bail()
    .isLength({ max: 2000 })
    .withMessage("query must be at most 2000 characters"),
  query("k")
    .optional()
    .isInt({ min: 1, max: 20 })
    .withMessage("k must be between 1 and 20")
    .toInt(),
  validationErrorHandler,
];

// POST /api/rag/documents/:documentId/query  { "query": "..." }
export const queryDocumentBodyValidation = [
  documentIdParam(),
  body("query")
    .isString()
    .withMessage("query must be a string")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("query is required")
    .bail()
    .isLength({ max: 2000 })
    .withMessage("query must be at most 2000 characters"),
  validationErrorHandler,
];

/**
 * Creates validation rules for multi-document RAG requests.
 *
 * Both semantic search and AI answering require:
 * - An array of valid document IDs.
 * - A non-empty search query or question.
 * - An optional limit on retrieved chunks.
 *
 * Fresh validation chains are created for each endpoint
 * to keep request validation independent.
 */
const multiDocumentRequestRules = () => [
  // Validate the selected document IDs.
  body("documentIds")
    .isArray({ min: 1, max: 20 })
    .withMessage("Select between 1 and 20 documents")
    .bail(),

  // Validate each document ID individually.
  body("documentIds.*")
    .custom((value) => {
      return (
        Number.isSafeInteger(value) && value > 0 && value <= MAX_DOCUMENT_ID
      );
    })
    .withMessage("Each document ID must be a positive integer"),

  // Validate and normalize the question or search query.
  body("query")
    .isString()
    .withMessage("query must be a string")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("query is required")
    .bail()
    .isLength({ max: 2000 })
    .withMessage("query must be at most 2000 characters"),

  // Validate the optional retrieval limit.
  body("k")
    .optional()
    .isInt({ min: 1, max: 20 })
    .withMessage("k must be between 1 and 20")
    .toInt(),

  // Return validation errors before reaching the controller.
  validationErrorHandler,
];

// POST /api/rag/search
export const multiDocumentSearchValidation = multiDocumentRequestRules();

// POST /api/rag/query
export const multiDocumentQueryValidation = multiDocumentRequestRules();
