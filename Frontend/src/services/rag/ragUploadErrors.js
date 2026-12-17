
// src/services/rag/ragUploadErrors.js

// ==================================================
// SECTION 1: UPLOAD STATUSES AND ERROR CODES
// ==================================================

export const UPLOAD_STATUS = Object.freeze({
  QUEUED: "queued",
  INVALID: "invalid",
  UPLOADING: "uploading",
  READY: "ready",
  REJECTED: "rejected",
  FAILED: "failed",
  PROCESSING: "processing",
  PENDING: "pending",
  UNKNOWN: "unknown",
});

export const UPLOAD_ERROR_CODE = Object.freeze({
  NONE: "NONE",

  // Request validation errors
  INVALID_PDF: "INVALID_PDF",
  FILE_TOO_LARGE: "FILE_TOO_LARGE",
  MISSING_FILE: "MISSING_FILE",
  INVALID_UPLOAD_REQUEST: "INVALID_UPLOAD_REQUEST",
  DOCUMENT_LIMIT_REACHED: "DOCUMENT_LIMIT_REACHED",
  DUPLICATE_DOCUMENT: "DUPLICATE_DOCUMENT",
  AUTHENTICATION_REQUIRED: "AUTHENTICATION_REQUIRED",

  // Document processing errors
  PDF_PASSWORD_PROTECTED: "PDF_PASSWORD_PROTECTED",
  PDF_UNREADABLE: "PDF_UNREADABLE",
  INSUFFICIENT_TEXT: "INSUFFICIENT_TEXT",
  DOCUMENT_TOO_LONG: "DOCUMENT_TOO_LONG",
  EMBEDDING_FAILED: "EMBEDDING_FAILED",
  STORAGE_FAILED: "STORAGE_FAILED",
  PROCESSING_FAILED: "PROCESSING_FAILED",
  PROCESSING_PENDING: "PROCESSING_PENDING",

  // Uncertain upload outcomes
  REQUEST_TIMEOUT: "REQUEST_TIMEOUT",
  NETWORK_ERROR: "NETWORK_ERROR",
  SERVER_ERROR: "SERVER_ERROR",
  UNEXPECTED_RESPONSE: "UNEXPECTED_RESPONSE",
  UNKNOWN_ERROR: "UNKNOWN_ERROR",
});

// Short aliases for internal use.
const STATUS = UPLOAD_STATUS;
const CODE = UPLOAD_ERROR_CODE;


// ==================================================
// SECTION 2: STANDARDIZED RESULT FACTORY
// ==================================================

/**
 * Create a consistent upload result.
 *
 * Defaults are deliberately conservative:
 * - Unknown outcome
 * - No automatic retry
 * - Pause remaining uploads
 */
function createUploadResult({
  documentId = null,
  status = STATUS.UNKNOWN,
  errorCode = CODE.UNKNOWN_ERROR,
  error = "",
  retryable = false,
  pauseBatch = true,
} = {}) {
  return {
    success: status === STATUS.READY,
    documentId,
    status,
    errorCode,
    error,
    retryable,
    pauseBatch,
  };
}

/**
 * Normalize an error message for comparison.
 */
function normalizeMessage(message) {
  return typeof message === "string"
    ? message.trim().toLowerCase()
    : "";
}

/**
 * Accept only positive, safe integer document IDs.
 */
function normalizeDocumentId(value) {
  if (
    typeof value !== "number" &&
    typeof value !== "string"
  ) {
    return null;
  }

  const id = Number(value);

  return Number.isSafeInteger(id) && id > 0
    ? id
    : null;
}


// ==================================================
// SECTION 3: DOCUMENT PROCESSING FAILURES
// ==================================================

/**
 * Classify a confirmed failed document.
 *
 * A failed document keeps its database record but not
 * its fingerprint, so the same PDF may be uploaded
 * again. Retry is offered only for failures that are
 * not caused by the file itself.
 */
function classifyProcessingFailure(document) {
  const documentId = normalizeDocumentId(
    document.document_id
  );

  const error =
    typeof document.error_message === "string" &&
    document.error_message.trim()
      ? document.error_message.trim()
      : "Document processing failed.";

  const message = normalizeMessage(error);

  let errorCode = CODE.PROCESSING_FAILED;
  let pauseBatch = true;

  // File-specific processing failures.
  if (
    message ===
    "the pdf is password-protected and cannot be processed."
  ) {
    errorCode = CODE.PDF_PASSWORD_PROTECTED;
    pauseBatch = false;

  } else if (
    message ===
    "the pdf could not be read. the file may be damaged."
  ) {
    errorCode = CODE.PDF_UNREADABLE;
    pauseBatch = false;

  } else if (
    message ===
    "the pdf does not contain enough extractable text (it may be scanned or image-only)."
  ) {
    errorCode = CODE.INSUFFICIENT_TEXT;
    pauseBatch = false;

  } else if (
    /^the document is too long to process \(more than \d+ text chunks\)\.$/.test(
      message
    )
  ) {
    errorCode = CODE.DOCUMENT_TOO_LONG;
    pauseBatch = false;

  // Potentially system-wide processing failures.
  } else if (
    message ===
    "embedding generation failed. please try again later."
  ) {
    errorCode = CODE.EMBEDDING_FAILED;

  } else if (
    message ===
    "the processed document could not be saved. please try again."
  ) {
    errorCode = CODE.STORAGE_FAILED;
  }

  return createUploadResult({
    documentId,
    status: STATUS.FAILED,
    errorCode,
    error,
    retryable: [
      CODE.EMBEDDING_FAILED,
      CODE.STORAGE_FAILED,
      CODE.PROCESSING_FAILED,
    ].includes(errorCode),
    pauseBatch,
  });
}


// ==================================================
// SECTION 4: SUCCESSFUL HTTP RESPONSES
// ==================================================

/**
 * Classify the response body returned by
 * ragService.uploadDocument().
 *
 * HTTP success does not necessarily mean that
 * document processing succeeded.
 */
export function classifyUploadResponse(response) {
  const document = response?.data;

  const documentId = normalizeDocumentId(
    document?.document_id
  );

  // Validate the expected backend response structure.
  if (
    response?.success !== true ||
    !document ||
    documentId === null
  ) {
    return createUploadResult({
      documentId,
      errorCode: CODE.UNEXPECTED_RESPONSE,
      error:
        "Unexpected upload response. Check the library before retrying.",
    });
  }

  switch (document.status) {
    case STATUS.READY:
      return createUploadResult({
        documentId,
        status: STATUS.READY,
        errorCode: CODE.NONE,
        pauseBatch: false,
      });

    case STATUS.FAILED:
      return classifyProcessingFailure(document);

    case STATUS.PROCESSING:
    case STATUS.PENDING:
      return createUploadResult({
        documentId,
        status: document.status,
        errorCode: CODE.PROCESSING_PENDING,
        error:
          "Document processing is not complete. Check the library before continuing.",
      });

    default:
      return createUploadResult({
        documentId,
        errorCode: CODE.UNEXPECTED_RESPONSE,
        error:
          "Unexpected document status. Check the library before retrying.",
      });
  }
}


// ==================================================
// SECTION 5: AXIOS AND HTTP ERRORS
// ==================================================

/**
 * Classify an exception thrown during an upload.
 *
 * Only recognized pre-processing errors are
 * classified as confirmed rejections.
 */
export function classifyUploadError(error) {
  const httpStatus = error?.response?.status;

  const responseMessage = error?.response?.data?.msg;

  const message = normalizeMessage(responseMessage);

  // ----------------------------------------------
  // A. Authentication failure
  // ----------------------------------------------

  if (
    httpStatus === 401 &&
    message === "authentication invalid"
  ) {
    return createUploadResult({
      status: STATUS.REJECTED,
      errorCode: CODE.AUTHENTICATION_REQUIRED,
      error: "Your session is invalid or has expired. Please log in again.",
    });
  }

  // ----------------------------------------------
  // B. Confirmed HTTP 400 validation rejections
  // ----------------------------------------------

  if (httpStatus === 400) {

    // The same PDF is already in this user's library.
    // Only this file is affected; the batch continues.
    if (
      /^this pdf has already been uploaded(?: as ".*")?\.$/s.test(message)
    ) {
      const title = /as "(.*)"\.\s*$/s.exec(responseMessage)?.[1];

      return createUploadResult({
        status: STATUS.REJECTED,
        errorCode: CODE.DUPLICATE_DOCUMENT,
        error: title
          ? `This PDF has already been uploaded. It is in your library as "${title}".`
          : "This PDF has already been uploaded.",
        pauseBatch: false,
      });
    }

    // Incorrect file type or PDF signature.
    if (
      message === "only pdf uploads are allowed" ||
      message === "uploaded file is not a valid pdf."
    ) {
      return createUploadResult({
        status: STATUS.REJECTED,
        errorCode: CODE.INVALID_PDF,
        error: responseMessage,
        pauseBatch: false,
      });
    }

    // File exceeds configured backend size limit.
    if (
      /^pdf is too large for the upload limit \(.+ mb\)\.$/.test(
        message
      )
    ) {
      return createUploadResult({
        status: STATUS.REJECTED,
        errorCode: CODE.FILE_TOO_LARGE,
        error: responseMessage,
        pauseBatch: false,
      });
    }

    // Missing upload file.
    if (
      message ===
      "pdf file is required (field name: file)"
    ) {
      return createUploadResult({
        status: STATUS.REJECTED,
        errorCode: CODE.MISSING_FILE,
        error: responseMessage,
      });
    }

    // User has reached the document allowance.
    if (
      /^you can upload at most \d+ pdfs\. delete one to add another\.$/.test(
        message
      )
    ) {
      return createUploadResult({
        status: STATUS.REJECTED,
        errorCode: CODE.DOCUMENT_LIMIT_REACHED,
        error: responseMessage,
      });
    }

    // Other recognized pre-processing errors.
    if (
      message ===
        "authenticated user is required for upload." ||
      message ===
        "upload was not stored in the expected location." ||
      (
        message.startsWith("upload error:") &&
        message.endsWith(
          'send one pdf in the "file" field.'
        )
      )
    ) {
      return createUploadResult({
        status: STATUS.REJECTED,
        errorCode: CODE.INVALID_UPLOAD_REQUEST,
        error: responseMessage,
      });
    }

    // Unrecognized HTTP 400:
    // Do not assume that document creation failed.
    return createUploadResult({
      errorCode: CODE.UNKNOWN_ERROR,
      error:
        "The server rejected the request, but the upload outcome is not confirmed. Check the library before retrying.",
    });
  }

  // ----------------------------------------------
  // C. Request timeout
  // ----------------------------------------------

  if (
    !error?.response &&
    (
      error?.code === "ECONNABORTED" ||
      error?.code === "ETIMEDOUT"
    )
  ) {
    return createUploadResult({
      errorCode: CODE.REQUEST_TIMEOUT,
      error:
        "The upload request timed out. The server may still be processing the document. Check the library before retrying.",
    });
  }

  // ----------------------------------------------
  // D. Network interruption
  // ----------------------------------------------

  if (
    !error?.response &&
    (
      error?.code === "ERR_NETWORK" ||
      error?.request
    )
  ) {
    return createUploadResult({
      errorCode: CODE.NETWORK_ERROR,
      error:
        "The connection was interrupted. Check the library before retrying.",
    });
  }

  // ----------------------------------------------
  // E. Server-side failure
  // ----------------------------------------------

  if (
    Number.isInteger(httpStatus) &&
    httpStatus >= 500 &&
    httpStatus <= 599
  ) {
    return createUploadResult({
      errorCode: CODE.SERVER_ERROR,
      error:
        "The server encountered an error. The upload outcome is not confirmed. Check the library before retrying.",
    });
  }

  // ----------------------------------------------
  // F. Conservative fallback
  // ----------------------------------------------

  return createUploadResult({
    errorCode: CODE.UNKNOWN_ERROR,
    error:
      "The upload outcome could not be confirmed. Check the library before retrying.",
  });
}
