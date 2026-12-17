
import test from "node:test";
import assert from "node:assert/strict";

import {
  UPLOAD_STATUS,
  UPLOAD_ERROR_CODE,
  classifyUploadResponse,
  classifyUploadError,
} from "../src/services/rag/ragUploadErrors.js";

const STATUS = UPLOAD_STATUS;
const CODE = UPLOAD_ERROR_CODE;


// ==================================================
// TEST HELPERS
// ==================================================

function createResponse(status, errorMessage = null) {
  return {
    success: true,
    data: {
      document_id: 15,
      title: "sample.pdf",
      status,
      error_message: errorMessage,
    },
  };
}

function createHttpError(status, message) {
  return {
    response: {
      status,
      data: {
        msg: message,
      },
    },
  };
}

function assertOutcome(result, expected) {
  assert.equal(result.status, expected.status);
  assert.equal(result.errorCode, expected.errorCode);
  assert.equal(result.pauseBatch, expected.pauseBatch);
  assert.equal(result.documentId, expected.documentId);

  // Retry is offered only where a test expects it.
  assert.equal(result.retryable, expected.retryable ?? false);

  // Only ready documents count as successful.
  assert.equal(
    result.success,
    expected.status === STATUS.READY
  );
}


// ==================================================
// GROUP 1: SUCCESSFUL HTTP RESPONSES
// 3 tests
// ==================================================

test("01 - Ready document is classified successfully", () => {
  const result = classifyUploadResponse(
    createResponse("ready")
  );

  assertOutcome(result, {
    status: STATUS.READY,
    errorCode: CODE.NONE,
    pauseBatch: false,
    documentId: 15,
  });

  assert.equal(result.error, "");
});

test("02 - Processing document pauses the batch", () => {
  const result = classifyUploadResponse(
    createResponse("processing")
  );

  assertOutcome(result, {
    status: STATUS.PROCESSING,
    errorCode: CODE.PROCESSING_PENDING,
    pauseBatch: true,
    documentId: 15,
  });
});

test("03 - Pending document pauses the batch", () => {
  const result = classifyUploadResponse(
    createResponse("pending")
  );

  assertOutcome(result, {
    status: STATUS.PENDING,
    errorCode: CODE.PROCESSING_PENDING,
    pauseBatch: true,
    documentId: 15,
  });
});


// ==================================================
// GROUP 2: DOCUMENT PROCESSING FAILURES
// 8 tests
// ==================================================

const processingCases = [
  {
    name: "04 - Password-protected PDF",
    message:
      "The PDF is password-protected and cannot be processed.",
    errorCode: CODE.PDF_PASSWORD_PROTECTED,
    pauseBatch: false,
  },
  {
    name: "05 - Unreadable PDF",
    message:
      "The PDF could not be read. The file may be damaged.",
    errorCode: CODE.PDF_UNREADABLE,
    pauseBatch: false,
  },
  {
    name: "06 - Insufficient extractable text",
    message:
      "The PDF does not contain enough extractable text (it may be scanned or image-only).",
    errorCode: CODE.INSUFFICIENT_TEXT,
    pauseBatch: false,
  },
  {
    name: "07 - Document exceeds chunk limit",
    message:
      "The document is too long to process (more than 1000 text chunks).",
    errorCode: CODE.DOCUMENT_TOO_LONG,
    pauseBatch: false,
  },
  {
    name: "08 - Embedding generation failure",
    message:
      "Embedding generation failed. Please try again later.",
    errorCode: CODE.EMBEDDING_FAILED,
    pauseBatch: true,
  },
  {
    name: "09 - Database storage failure",
    message:
      "The processed document could not be saved. Please try again.",
    errorCode: CODE.STORAGE_FAILED,
    pauseBatch: true,
  },
  {
    name: "10 - Unrecognized processing failure",
    message: "An unexpected processing problem occurred.",
    errorCode: CODE.PROCESSING_FAILED,
    pauseBatch: true,
  },
  {
    name: "11 - Failed document without error message",
    message: null,
    errorCode: CODE.PROCESSING_FAILED,
    pauseBatch: true,
  },
];

for (const scenario of processingCases) {
  test(scenario.name, () => {
    const result = classifyUploadResponse(
      createResponse("failed", scenario.message)
    );

    assertOutcome(result, {
      status: STATUS.FAILED,
      errorCode: scenario.errorCode,
      pauseBatch: scenario.pauseBatch,
      documentId: 15,
      retryable: [
        CODE.EMBEDDING_FAILED,
        CODE.STORAGE_FAILED,
        CODE.PROCESSING_FAILED,
      ].includes(scenario.errorCode),
    });

    assert.equal(
      result.error,
      scenario.message ?? "Document processing failed."
    );
  });
}


// ==================================================
// GROUP 3: CONFIRMED REQUEST REJECTIONS
// 8 tests
// ==================================================

const rejectionCases = [
  {
    name: "12 - Unsupported file type",
    httpStatus: 400,
    message: "Only PDF uploads are allowed",
    errorCode: CODE.INVALID_PDF,
    pauseBatch: false,
  },
  {
    name: "13 - Invalid PDF signature",
    httpStatus: 400,
    message: "Uploaded file is not a valid PDF.",
    errorCode: CODE.INVALID_PDF,
    pauseBatch: false,
  },
  {
    name: "14 - File exceeds upload size limit",
    httpStatus: 400,
    message:
      "PDF is too large for the upload limit (10 MB).",
    errorCode: CODE.FILE_TOO_LARGE,
    pauseBatch: false,
  },
  {
    name: "15 - Missing PDF file",
    httpStatus: 400,
    message: "PDF file is required (field name: file)",
    errorCode: CODE.MISSING_FILE,
    pauseBatch: true,
  },
  {
    name: "16 - Document allowance reached",
    httpStatus: 400,
    message:
      "You can upload at most 20 PDFs. Delete one to add another.",
    errorCode: CODE.DOCUMENT_LIMIT_REACHED,
    pauseBatch: true,
  },
  {
    name: "17 - Invalid authentication",
    httpStatus: 401,
    message: "Authentication invalid",
    errorCode: CODE.AUTHENTICATION_REQUIRED,
    pauseBatch: true,
  },
  {
    name: "18 - Unexpected upload storage location",
    httpStatus: 400,
    message:
      "Upload was not stored in the expected location.",
    errorCode: CODE.INVALID_UPLOAD_REQUEST,
    pauseBatch: true,
  },
  {
    name: "19 - Multer unexpected field",
    httpStatus: 400,
    message:
      'Upload error: Unexpected field. Send one PDF in the "file" field.',
    errorCode: CODE.INVALID_UPLOAD_REQUEST,
    pauseBatch: true,
  },
];

for (const scenario of rejectionCases) {
  test(scenario.name, () => {
    const result = classifyUploadError(
      createHttpError(
        scenario.httpStatus,
        scenario.message
      )
    );

    assertOutcome(result, {
      status: STATUS.REJECTED,
      errorCode: scenario.errorCode,
      pauseBatch: scenario.pauseBatch,
      documentId: null,
    });

    assert.ok(result.error.length > 0);
  });
}


// ==================================================
// GROUP 4: UNEXPECTED HTTP ERRORS
// 5 tests
// ==================================================

const unexpectedHttpCases = [
  {
    name: "20 - Database uniqueness violation",
    httpStatus: 400,
    message:
      "Duplicate value entered for a unique field",
    errorCode: CODE.UNKNOWN_ERROR,
  },
  {
    name: "21 - Unrecognized bad request",
    httpStatus: 400,
    message: "Unexpected request error",
    errorCode: CODE.UNKNOWN_ERROR,
  },
  {
    name: "22 - Unexpected resource not found",
    httpStatus: 404,
    message: "Document not found",
    errorCode: CODE.UNKNOWN_ERROR,
  },
  {
    name: "23 - Internal server error",
    httpStatus: 500,
    message: "Something went wrong try again later",
    errorCode: CODE.SERVER_ERROR,
  },
  {
    name: "24 - Service unavailable",
    httpStatus: 503,
    message: "Service temporarily unavailable",
    errorCode: CODE.SERVER_ERROR,
  },
];

for (const scenario of unexpectedHttpCases) {
  test(scenario.name, () => {
    const result = classifyUploadError(
      createHttpError(
        scenario.httpStatus,
        scenario.message
      )
    );

    assertOutcome(result, {
      status: STATUS.UNKNOWN,
      errorCode: scenario.errorCode,
      pauseBatch: true,
      documentId: null,
    });

    assert.ok(result.error.length > 0);
  });
}


// ==================================================
// GROUP 5: NETWORK ERRORS AND TIMEOUTS
// 4 tests
// ==================================================

const networkCases = [
  {
    name: "25 - Axios ECONNABORTED timeout",
    error: { code: "ECONNABORTED" },
    errorCode: CODE.REQUEST_TIMEOUT,
  },
  {
    name: "26 - Axios ETIMEDOUT timeout",
    error: { code: "ETIMEDOUT" },
    errorCode: CODE.REQUEST_TIMEOUT,
  },
  {
    name: "27 - Axios network error",
    error: { code: "ERR_NETWORK" },
    errorCode: CODE.NETWORK_ERROR,
  },
  {
    name: "28 - Request sent without response",
    error: { request: {} },
    errorCode: CODE.NETWORK_ERROR,
  },
];

for (const scenario of networkCases) {
  test(scenario.name, () => {
    const result = classifyUploadError(scenario.error);

    assertOutcome(result, {
      status: STATUS.UNKNOWN,
      errorCode: scenario.errorCode,
      pauseBatch: true,
      documentId: null,
    });

    assert.ok(result.error.length > 0);
  });
}


// ==================================================
// GROUP 6: INVALID RESPONSE STRUCTURES
// 5 tests
// ==================================================

const invalidResponseCases = [
  {
    name: "29 - Undefined response",
    response: undefined,
    documentId: null,
  },
  {
    name: "30 - Missing document metadata",
    response: { success: true },
    documentId: null,
  },
  {
    name: "31 - Missing document ID",
    response: {
      success: true,
      data: { status: "ready" },
    },
    documentId: null,
  },
  {
    name: "32 - Invalid document ID",
    response: {
      success: true,
      data: {
        document_id: -1,
        status: "ready",
      },
    },
    documentId: null,
  },
  {
    name: "33 - Unexpected document status",
    response: {
      success: true,
      data: {
        document_id: 15,
        status: "unrecognized",
      },
    },
    documentId: 15,
  },
];

for (const scenario of invalidResponseCases) {
  test(scenario.name, () => {
    const result = classifyUploadResponse(
      scenario.response
    );

    assertOutcome(result, {
      status: STATUS.UNKNOWN,
      errorCode: CODE.UNEXPECTED_RESPONSE,
      pauseBatch: true,
      documentId: scenario.documentId,
    });

    assert.ok(result.error.length > 0);
  });
}


// ==================================================
// GROUP 7: SAFETY AND RESULT CONSISTENCY
// 2 tests
// ==================================================

test("34 - Unknown exception uses conservative defaults", () => {
  const result = classifyUploadError(
    new Error("Unexpected JavaScript error")
  );

  assertOutcome(result, {
    status: STATUS.UNKNOWN,
    errorCode: CODE.UNKNOWN_ERROR,
    pauseBatch: true,
    documentId: null,
  });

  assert.ok(result.error.length > 0);
});

test("35 - All results follow the standardized contract", () => {
  const expectedKeys = [
    "success",
    "documentId",
    "status",
    "errorCode",
    "error",
    "retryable",
    "pauseBatch",
  ].sort();

  const results = [
    classifyUploadResponse(createResponse("ready")),
    classifyUploadResponse(createResponse("failed")),
    classifyUploadResponse(createResponse("processing")),
    classifyUploadResponse(createResponse("pending")),
    classifyUploadError(
      createHttpError(400, "Only PDF uploads are allowed")
    ),
    classifyUploadError({ code: "ECONNABORTED" }),
    classifyUploadError(null),
  ];

  for (const result of results) {
    assert.deepEqual(
      Object.keys(result).sort(),
      expectedKeys
    );

    assert.equal(typeof result.success, "boolean");
    assert.equal(typeof result.status, "string");
    assert.equal(typeof result.errorCode, "string");
    assert.equal(typeof result.error, "string");
    assert.equal(typeof result.retryable, "boolean");
    assert.equal(typeof result.pauseBatch, "boolean");

    // Of these, only the failed document may be retried.
    assert.equal(result.retryable, result.status === STATUS.FAILED);

    assert.equal(
      result.success,
      result.status === STATUS.READY
    );
  }
});


// ==================================================
// DUPLICATE PDF RESPONSES
// ==================================================

const duplicateCases = [
  {
    name: "36 - Duplicate PDF keeps the batch going and names the document",
    message: 'This PDF has already been uploaded as "My "best" notes.pdf".',
    error:
      'This PDF has already been uploaded. It is in your library as "My "best" notes.pdf".',
  },
  {
    name: "37 - Duplicate PDF without a title",
    message: "This PDF has already been uploaded.",
    error: "This PDF has already been uploaded.",
  },
];

for (const scenario of duplicateCases) {
  test(scenario.name, () => {
    const result = classifyUploadError(
      createHttpError(400, scenario.message)
    );

    assertOutcome(result, {
      status: STATUS.REJECTED,
      errorCode: CODE.DUPLICATE_DOCUMENT,
      pauseBatch: false,
      documentId: null,
    });
    assert.equal(result.error, scenario.error);
    assert.doesNotMatch(result.error, /not confirmed/i);
  });
}
