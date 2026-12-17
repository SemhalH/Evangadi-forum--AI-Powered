
import { useRef, useState } from "react";
import { FileText, FileUp, Upload, X } from "lucide-react";

import {
  UPLOAD_STATUS,
  UPLOAD_ERROR_CODE,
  classifyUploadError,
  classifyUploadResponse,
} from "../../services/rag/ragUploadErrors.js";

import styles from "./RagLibrary.module.css";

// Short aliases for shared constants.
const STATUS = UPLOAD_STATUS;
const CODE = UPLOAD_ERROR_CODE;

// Match the current default backend upload limit.
const RAG_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

// Valid outcomes returned after an upload request.
const VALID_UPLOAD_OUTCOMES = new Set([
  STATUS.READY,
  STATUS.REJECTED,
  STATUS.FAILED,
  STATUS.PROCESSING,
  STATUS.PENDING,
  STATUS.UNKNOWN,
]);

// --------------------------------------------------
// FILE VALIDATION AND FORMATTING
// --------------------------------------------------

function formatFileSize(bytes) {
  if (bytes === 0) return "0 bytes";

  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function validatePdf(file) {
  const isPdfName = /\.pdf$/i.test(file.name);

  if (!isPdfName || file.type !== "application/pdf") {
    return {
      errorCode: CODE.INVALID_PDF,
      error:
        "Only PDF files can be uploaded. Please choose a .pdf file.",
    };
  }

  if (file.size === 0) {
    return {
      errorCode: CODE.INVALID_PDF,
      error: "This file is empty. Please choose another PDF.",
    };
  }

  if (file.size > RAG_MAX_UPLOAD_BYTES) {
    return {
      errorCode: CODE.FILE_TOO_LARGE,
      error: `This file is ${formatFileSize(file.size)}. The maximum size is 10 MB.`,
    };
  }

  return {
    errorCode: CODE.NONE,
    error: "",
  };
}

// Wording shown for each file's current state.
function getStatusLabel(item) {
  if (item.errorCode === CODE.DUPLICATE_DOCUMENT) {
    return "Duplicate - already in your library";
  }

  return {
    [STATUS.QUEUED]: "Waiting to upload",
    [STATUS.INVALID]: "Invalid file",
    [STATUS.UPLOADING]: "Uploading",
    [STATUS.READY]: "Uploaded",
    [STATUS.REJECTED]: "Not uploaded",
    [STATUS.FAILED]: "Failed",
    [STATUS.PROCESSING]: "Processing",
    [STATUS.PENDING]: "Pending",
    [STATUS.UNKNOWN]: "Unconfirmed",
  }[item.status];
}

// A file with one of these outcomes may be selected again.
const FINISHED_STATUSES = new Set([
  STATUS.READY,
  STATUS.REJECTED,
  STATUS.FAILED,
]);

// Detect repeated selections using file metadata.
// This is not a cryptographic content hash.
function getFileSignature(file) {
  return JSON.stringify([
    file.name,
    file.size,
    file.lastModified,
  ]);
}

// --------------------------------------------------
// UPLOAD RESULT VALIDATION
// --------------------------------------------------

function normalizeUploadResult(result) {
  const validDocumentId =
    result?.documentId === null ||
    (Number.isSafeInteger(result?.documentId) &&
      result.documentId > 0);

  if (
    !result ||
    !VALID_UPLOAD_OUTCOMES.has(result.status) ||
    !validDocumentId ||
    !Object.values(CODE).includes(result.errorCode) ||
    typeof result.error !== "string" ||
    typeof result.retryable !== "boolean" ||
    typeof result.pauseBatch !== "boolean" ||
    result.success !== (result.status === STATUS.READY)
  ) {
    return classifyUploadResponse(null);
  }

  // These outcomes must refer to a confirmed document.
  const requiresDocumentId = [
    STATUS.READY,
    STATUS.FAILED,
    STATUS.PROCESSING,
    STATUS.PENDING,
  ].includes(result.status);

  if (requiresDocumentId && result.documentId === null) {
    return classifyUploadResponse(null);
  }

  // A rejected request must not claim a document record.
  if (
    result.status === STATUS.REJECTED &&
    result.documentId !== null
  ) {
    return classifyUploadResponse(null);
  }

  // Apply conservative safeguards for uncertain outcomes.
  if (
    [
      STATUS.UNKNOWN,
      STATUS.PROCESSING,
      STATUS.PENDING,
    ].includes(result.status)
  ) {
    return {
      ...result,
      retryable: false,
      pauseBatch: true,
    };
  }

  return result;
}

// --------------------------------------------------
// BATCH PAUSE MESSAGES
// --------------------------------------------------

function getBatchPauseMessage(result) {
  switch (result.errorCode) {
    case CODE.AUTHENTICATION_REQUIRED:
      return "Upload sequence paused. Please log in again.";

    case CODE.DOCUMENT_LIMIT_REACHED:
      return "Upload sequence paused. Free some document capacity before continuing.";

    case CODE.EMBEDDING_FAILED:
      return "Upload sequence paused because embedding generation failed.";

    case CODE.STORAGE_FAILED:
      return "Upload sequence paused because document storage failed.";

    case CODE.PROCESSING_PENDING:
      return "Upload sequence paused. Check the document processing status.";

    case CODE.REQUEST_TIMEOUT:
    case CODE.NETWORK_ERROR:
    case CODE.SERVER_ERROR:
      return "Upload sequence paused. The last upload outcome is uncertain. Check the library before retrying.";

    default:
      return "Upload sequence paused. Review the last upload result before continuing.";
  }
}

// --------------------------------------------------
// MAIN COMPONENT
// --------------------------------------------------

/**
 * Sequential upload queue.
 * The parent owns the batch lock and API calls.
 */
export default function RagUploadBox({
  isUploading,
  isDeleting,
  onUpload,
  onBatchStart,
  onBatchComplete,
}) {
  const inputRef = useRef(null);
  const uploadLockRef = useRef(false);

  const [uploadQueue, setUploadQueue] = useState([]);
  const [batchActive, setBatchActive] = useState(false);
  const [batchMessage, setBatchMessage] = useState("");

  // ------------------------------------------------
  // DERIVED STATE
  // ------------------------------------------------

  const queuedCount = uploadQueue.filter(
    (item) => item.status === STATUS.QUEUED,
  ).length;

  const invalidCount = uploadQueue.filter(
    (item) => item.status === STATUS.INVALID,
  ).length;

  const readyCount = uploadQueue.filter(
    (item) => item.status === STATUS.READY,
  ).length;

  const duplicateCount = uploadQueue.filter(
    (item) => item.errorCode === CODE.DUPLICATE_DOCUMENT,
  ).length;

  const rejectedCount =
    uploadQueue.filter((item) => item.status === STATUS.REJECTED)
      .length - duplicateCount;

  const failedCount = uploadQueue.filter(
    (item) => item.status === STATUS.FAILED,
  ).length;

  const unknownCount = uploadQueue.filter(
    (item) => item.status === STATUS.UNKNOWN,
  ).length;

  const processingCount = uploadQueue.filter(
    (item) =>
      item.status === STATUS.PROCESSING ||
      item.status === STATUS.PENDING,
  ).length;

  const busy =
    isUploading ||
    isDeleting ||
    batchActive ||
    uploadQueue.some(
      (item) => item.status === STATUS.UPLOADING,
    );

  // ------------------------------------------------
  // FILE SELECTION
  // ------------------------------------------------

  const handleFileChange = (event) => {
    const chosenFiles = Array.from(
      event.target.files ?? [],
    );

    event.target.value = "";

    if (
      chosenFiles.length === 0 ||
      uploadLockRef.current ||
      busy
    ) {
      return;
    }

    const newItems = chosenFiles.map((file) => {
      const validation = validatePdf(file);

      return {
        id: crypto.randomUUID(),
        signature: getFileSignature(file),
        file,

        status: validation.error
          ? STATUS.INVALID
          : STATUS.QUEUED,

        documentId: null,
        errorCode: validation.errorCode,
        error: validation.error,
        retryable: false,
        pauseBatch: false,
      };
    });

    // Append unique files without mutating previous state.
    // Choosing a finished file again replaces its old entry.
    setUploadQueue((previous) => {
      const chosenSignatures = new Set(
        newItems.map((item) => item.signature),
      );

      const kept = previous.filter(
        (item) =>
          !(
            FINISHED_STATUSES.has(item.status) &&
            chosenSignatures.has(item.signature)
          ),
      );

      const existingSignatures = new Set(
        kept.map((item) => item.signature),
      );

      const uniqueItems = newItems.filter((item) => {
        if (existingSignatures.has(item.signature)) {
          return false;
        }

        existingSignatures.add(item.signature);
        return true;
      });

      return [...kept, ...uniqueItems];
    });
  };

  // ------------------------------------------------
  // QUEUE MANAGEMENT
  // ------------------------------------------------

  const handleRemove = (id) => {
    if (uploadLockRef.current || busy) return;

    setUploadQueue((previous) =>
      previous.filter((item) => item.id !== id),
    );
  };

  const handleClearAll = () => {
    if (uploadLockRef.current || busy) return;

    setUploadQueue([]);
    setBatchMessage("");
  };

  const updateQueueItem = (id, changes) => {
    setUploadQueue((previous) =>
      previous.map((item) =>
        item.id === id
          ? { ...item, ...changes }
          : item,
      ),
    );
  };

  // ------------------------------------------------
  // SEQUENTIAL UPLOAD EXECUTION
  // ------------------------------------------------

  const runUploads = async (items) => {
    if (
      busy ||
      uploadLockRef.current ||
      items.length === 0
    ) {
      return;
    }

    if (!onBatchStart()) return;

    uploadLockRef.current = true;
    setBatchActive(true);
    setBatchMessage("");

    const results = [];

    try {
      for (const item of items) {
        // Reset metadata before starting the request.
        updateQueueItem(item.id, {
          status: STATUS.UPLOADING,
          documentId: null,
          errorCode: CODE.NONE,
          error: "",
          retryable: false,
          pauseBatch: false,
        });

        let result;

        try {
          const response = await onUpload(item.file);

          result = normalizeUploadResult(response);
        } catch (error) {
          result = classifyUploadError(error);
        }

        results.push(result);

        // Preserve all metadata required for reconciliation.
        updateQueueItem(item.id, {
          status: result.status,
          documentId: result.documentId,
          errorCode: result.errorCode,
          error: result.error,
          retryable: result.retryable,
          pauseBatch: result.pauseBatch,
        });

        // Respect the classification utility's decision.
        if (result.pauseBatch) {
          setBatchMessage(
            getBatchPauseMessage(result),
          );

          break;
        }
      }
    } finally {
      try {
        // One final library refresh after the batch.
        await onBatchComplete(
          results,
          items.length,
        );
      } catch {
        setBatchMessage((previous) =>
          [
            previous,
            "Could not refresh the library. Reload the page to check the library before retrying.",
          ]
            .filter(Boolean)
            .join(" "),
        );
      } finally {
        uploadLockRef.current = false;
        setBatchActive(false);
      }
    }
  };

  const handleUpload = (item) => {
    if (item.status === STATUS.QUEUED) {
      void runUploads([item]);
    }
  };

  const handleRetry = (item) => {
    if (item.status === STATUS.FAILED && item.retryable) {
      void runUploads([item]);
    }
  };

  const handleUploadAll = () => {
    const queuedItems = uploadQueue.filter(
      (item) => item.status === STATUS.QUEUED,
    );

    void runUploads(queuedItems);
  };

  // ------------------------------------------------
  // COMPONENT RENDERING
  // ------------------------------------------------

  return (
    <div className={styles.ragLibrary__upload}>
      <p className={styles.ragLibrary__uploadHint}>
        PDF files only. Maximum 10 MB per file.
      </p>

      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className={styles.ragLibrary__fileInput}
        onChange={handleFileChange}
        disabled={busy}
        tabIndex={-1}
        aria-hidden="true"
      />

      <div className={styles.ragLibrary__uploadActions}>
        <button
          type="button"
          className={styles.ragLibrary__chooseButton}
          onClick={() => inputRef.current?.click()}
          disabled={busy}
        >
          <FileUp size={16} aria-hidden />
          Choose files
        </button>

        <button
          type="button"
          className={styles.ragLibrary__chooseButton}
          onClick={handleClearAll}
          disabled={uploadQueue.length === 0 || busy}
        >
          Clear all
        </button>
      </div>

      {(queuedCount > 0 || batchActive) && (
        <button
          type="button"
          className={styles.ragLibrary__uploadButton}
          onClick={handleUploadAll}
          disabled={busy}
          aria-busy={batchActive}
        >
          <Upload size={16} aria-hidden />

          {batchActive
            ? "Uploading..."
            : `Upload all (${queuedCount})`}
        </button>
      )}

      {batchMessage && (
        <p
          role="status"
          className={styles.ragLibrary__uploadHint}
        >
          {batchMessage}
        </p>
      )}

      {uploadQueue.length === 0 ? (
        <p className={styles.ragLibrary__noFile}>
          No files selected.
        </p>
      ) : (
        <>
          <p
            className={styles.ragLibrary__uploadHint}
            role="status"
          >
            {uploadQueue.length} selected
            {" | "}{queuedCount} queued
            {" | "}{invalidCount} invalid
            {" | "}{readyCount} uploaded
            {" | "}{duplicateCount} duplicate
            {" | "}{rejectedCount} rejected
            {" | "}{failedCount} failed
            {" | "}{processingCount} processing/pending
            {" | "}{unknownCount} unknown
          </p>

          {uploadQueue.map((item) => (
            <div key={item.id}>
              <div
                className={styles.ragLibrary__selectedFile}
              >
                <FileText
                  size={16}
                  className={
                    styles.ragLibrary__selectedFileIcon
                  }
                  aria-hidden
                />

                <span
                  className={
                    styles.ragLibrary__selectedFileName
                  }
                >
                  {item.file.name}
                </span>

                <span
                  className={
                    styles.ragLibrary__selectedFileSize
                  }
                >
                  {formatFileSize(item.file.size)}
                </span>

                <button
                  type="button"
                  className={
                    styles.ragLibrary__cancelButton
                  }
                  onClick={() => handleRemove(item.id)}
                  disabled={busy}
                  aria-label={`Remove ${item.file.name} from upload queue`}
                >
                  <X size={14} aria-hidden />
                </button>
              </div>

              <p
                className={styles.ragLibrary__uploadHint}
                role="status"
              >
                Status: {getStatusLabel(item)}
              </p>

              {(item.status === STATUS.QUEUED ||
                item.status === STATUS.UPLOADING) && (
                <button
                  type="button"
                  className={
                    styles.ragLibrary__uploadButton
                  }
                  onClick={() => handleUpload(item)}
                  disabled={busy}
                  aria-busy={
                    item.status === STATUS.UPLOADING
                  }
                >
                  <Upload size={16} aria-hidden />

                  {item.status === STATUS.UPLOADING
                    ? "Uploading..."
                    : "Upload"}
                </button>
              )}

              {[
                STATUS.PROCESSING,
                STATUS.PENDING,
              ].includes(item.status) && (
                <p
                  className={
                    styles.ragLibrary__uploadHint
                  }
                >
                  Request completed. See the library
                  for processing status.
                </p>
              )}

              {item.status === STATUS.UNKNOWN && (
                <p
                  className={
                    styles.ragLibrary__uploadHint
                  }
                >
                  Upload outcome not confirmed.
                  Do not upload this file again until
                  its previous outcome is established.
                </p>
              )}

              {item.status === STATUS.READY && (
                <p
                  className={
                    styles.ragLibrary__uploadSuccess
                  }
                  role="status"
                >
                  Uploaded successfully.
                </p>
              )}

              {item.error && (
                <p
                  className={
                    styles.ragLibrary__uploadError
                  }
                  role="alert"
                >
                  {item.error}
                </p>
              )}

              {item.status === STATUS.FAILED && item.retryable && (
                <>
                  <p className={styles.ragLibrary__uploadHint}>
                    You can try again. The failed entry stays in your
                    library until you delete it.
                  </p>
                  <button
                    type="button"
                    className={styles.ragLibrary__uploadButton}
                    onClick={() => handleRetry(item)}
                    disabled={busy}
                    aria-label={`Retry uploading ${item.file.name}`}
                  >
                    <Upload size={16} aria-hidden />
                    Retry
                  </button>
                </>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
