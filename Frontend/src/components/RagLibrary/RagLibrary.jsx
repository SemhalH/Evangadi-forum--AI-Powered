
import { useState } from "react";
import { Trash2 } from "lucide-react";
import RagUploadBox from "./RagUploadBox.jsx";
import styles from "./RagLibrary.module.css";

const STATUS_BADGES = {
  ready: {
    label: "Ready",
    className: "ragLibrary__badge--ready",
  },
  processing: {
    label: "Processing",
    className: "ragLibrary__badge--processing",
  },
  pending: {
    label: "Pending",
    className: "ragLibrary__badge--processing",
  },
  failed: {
    label: "Failed",
    className: "ragLibrary__badge--failed",
  },
};

export function RagStatusBadge({ status }) {
  const badge = STATUS_BADGES[status] ?? {
    label: status || "Unknown",
    className: "ragLibrary__badge--neutral",
  };

  return (
    <span
      className={`${styles.ragLibrary__badge} ${styles[badge.className]}`}
    >
      {badge.label}
    </span>
  );
}

export default function RagLibrary({
  status,
  documents,
  selectedId,
  onSelect,
  selectedDocumentIds = [],
  onToggleDocument,
  onSelectAllDocuments,
  onClearSelection,
  isUploading,
  onUpload,
  onBatchStart,
  onBatchComplete,
  onDelete,
}) {
  // Existing document deletion state.
  const [confirmingId, setConfirmingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [deleteError, setDeleteError] = useState(null);

  // Derived selection information.
  const readyCount = documents.filter(
    (document) => document.status === "ready",
  ).length;

  const selectedCount = selectedDocumentIds.length;

  const selectionDisabled =
    isUploading ||
    deletingId !== null ||
    status !== "success";

  const allReadySelected =
    readyCount > 0 && selectedCount === readyCount;

  const askToDelete = (id) => {
    setDeleteError(null);
    setConfirmingId(id);
  };

  const confirmDelete = async (id) => {
    if (deletingId !== null || isUploading) return;

    setDeletingId(id);

    try {
      const error = await onDelete(id);

      if (error) {
        setDeleteError({ id, message: error });
      } else {
        setConfirmingId(null);
      }
    } catch {
      setDeleteError({
        id,
        message: "Could not delete the document.",
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section
      className={styles.ragLibrary}
      aria-labelledby="rag-library-title"
    >
      <header className={styles.ragLibrary__header}>
        <h2
          className={styles.ragLibrary__title}
          id="rag-library-title"
        >
          Library
        </h2>

        <p className={styles.ragLibrary__subtitle}>
          Add PDFs here. Files are uploaded one at a time.
        </p>
      </header>

      {/* Existing multiple PDF upload functionality */}
      <div className={styles.ragLibrary__section}>
        <h3 className={styles.ragLibrary__sectionTitle}>
          Upload Queue
        </h3>

        <RagUploadBox
          isUploading={isUploading}
          isDeleting={
            deletingId !== null || status === "loading"
          }
          onUpload={onUpload}
          onBatchStart={onBatchStart}
          onBatchComplete={onBatchComplete}
        />
      </div>

      {/* Persistent document library */}
      <div className={styles.ragLibrary__section}>
        <div className={styles.ragLibrary__sectionHeader}>
          <h3 className={styles.ragLibrary__sectionTitle}>
            My Documents
          </h3>

          <span className={styles.ragLibrary__documentCount}>
            {documents.length} documents
          </span>
        </div>

        {status === "loading" ? (
          <p
            className={styles.ragLibrary__message}
            role="status"
          >
            Loading your library...
          </p>
        ) : status === "error" && documents.length === 0 ? (
          <p className={styles.ragLibrary__message}>
            Library unavailable. Refresh the page to try again.
          </p>
        ) : documents.length === 0 ? (
          <p className={styles.ragLibrary__message}>
            Your library is empty. Upload a PDF to index it
            for search and Q&amp;A.
          </p>
        ) : (
          <>
            {/* Multiple document selection controls */}
            <div className={styles.ragLibrary__selectionPanel}>
              <div className={styles.ragLibrary__selectionSummary}>
                <span
                  className={styles.ragLibrary__selectionCount}
                  role="status"
                >
                  {selectedCount} of {readyCount} ready selected
                </span>

                <span className={styles.ragLibrary__selectionHint}>
                  Select documents for AI analysis.
                  Click a title to open the reader.
                </span>
              </div>

              <div className={styles.ragLibrary__selectionActions}>
                <button
                  type="button"
                  className={styles.ragLibrary__selectionButton}
                  onClick={onSelectAllDocuments}
                  disabled={
                    selectionDisabled ||
                    readyCount === 0 ||
                    allReadySelected
                  }
                >
                  Select all ready
                </button>

                <button
                  type="button"
                  className={styles.ragLibrary__selectionButton}
                  onClick={onClearSelection}
                  disabled={
                    selectionDisabled || selectedCount === 0
                  }
                >
                  Clear selection
                </button>
              </div>
            </div>

            {/* Document list */}
            <ul className={styles.ragLibrary__list}>
              {documents.map((document) => {
                const id = document.document_id;

                const isActive = id === selectedId;
                const isChecked =
                  selectedDocumentIds.includes(id);

                const isReady = document.status === "ready";
                const isConfirming = id === confirmingId;
                const isDeleting = id === deletingId;

                return (
                  <li
                    key={id}
                    className={[
                      styles.ragLibrary__item,
                      isActive
                        ? styles["ragLibrary__item--selected"]
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <div className={styles.ragLibrary__itemRow}>
                      {/* Independent RAG selection */}
                      <input
                        type="checkbox"
                        className={styles.ragLibrary__checkbox}
                        checked={isChecked}
                        disabled={
                          !isReady ||
                          selectionDisabled ||
                          isConfirming
                        }
                        onChange={() => onToggleDocument(id)}
                        aria-label={`Select ${document.title} for AI analysis`}
                        title={
                          isReady
                            ? "Select for AI analysis"
                            : "Only ready documents can be selected"
                        }
                      />

                      {/* Independent PDF reader navigation */}
                      <button
                        type="button"
                        className={styles.ragLibrary__selectButton}
                        aria-pressed={isActive}
                        onClick={() => onSelect(id)}
                        title="Open document"
                      >
                        <span
                          className={styles.ragLibrary__itemTitle}
                        >
                          {document.title}
                        </span>

                        <RagStatusBadge
                          status={document.status}
                        />
                      </button>

                      {/* Existing document deletion */}
                      <button
                        type="button"
                        className={styles.ragLibrary__deleteButton}
                        aria-label={`Delete ${document.title}`}
                        title="Permanently delete document"
                        onClick={() => askToDelete(id)}
                        disabled={
                          isUploading ||
                          deletingId !== null ||
                          isConfirming
                        }
                      >
                        <Trash2 size={15} aria-hidden />
                      </button>
                    </div>

                    {isConfirming && (
                      <div
                        className={styles.ragLibrary__confirm}
                        role="group"
                        aria-label={`Confirm deleting ${document.title}`}
                      >
                        <p
                          className={
                            styles.ragLibrary__confirmText
                          }
                        >
                          Delete this document? This cannot
                          be undone.
                        </p>

                        <div
                          className={
                            styles.ragLibrary__confirmActions
                          }
                        >
                          <button
                            type="button"
                            className={
                              styles.ragLibrary__cancelButton
                            }
                            onClick={() => {
                              setConfirmingId(null);
                              setDeleteError(null);
                            }}
                            disabled={isDeleting}
                          >
                            Cancel
                          </button>

                          <button
                            type="button"
                            className={
                              styles.ragLibrary__confirmDeleteButton
                            }
                            onClick={() => confirmDelete(id)}
                            disabled={
                              isUploading ||
                              deletingId !== null
                            }
                            aria-busy={isDeleting}
                          >
                            {isDeleting
                              ? "Deleting..."
                              : "Delete"}
                          </button>
                        </div>

                        {deleteError?.id === id && (
                          <p
                            className={
                              styles.ragLibrary__deleteError
                            }
                            role="alert"
                          >
                            {deleteError.message}
                          </p>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
