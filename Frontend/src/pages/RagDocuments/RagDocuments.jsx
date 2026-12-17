/** Private PDF library: batch upload coordination and document workspace. */
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import RagLibrary from "../../components/RagLibrary/RagLibrary.jsx";
import RagReader from "../../components/RagReader/RagReader.jsx";
import RagSearchPanel from "../../components/RagSearchPanel/RagSearchPanel.jsx";
import RagAskPanel from "../../components/RagAskPanel/RagAskPanel.jsx";
import { ragService } from "../../services/rag/rag.service.js";
import {
  UPLOAD_STATUS,
  classifyUploadResponse,
  classifyUploadError,
} from "../../services/rag/ragUploadErrors.js";

import styles from "./RagDocuments.module.css";

function getErrorDetail(error) {
  return (
    error?.response?.data?.msg ||
    error?.response?.data?.message ||
    error?.message ||
    ""
  );
}
async function fetchDocuments() {
  const response = await ragService.getDocuments();
  if (!Array.isArray(response?.data))
    throw new Error("Unexpected document list.");
  return response.data;
}
export default function RagDocuments() {
  const [requestState, setRequestState] = useState(null);

  // Document currently open in the pdf reader.
  // A ?document=<id> link (used by the admin page) sets the initial one.
  const [searchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState(() => {
    const requestedId = Number(searchParams.get("document"));
    return Number.isInteger(requestedId) && requestedId > 0
      ? requestedId
      : null;
  });

  // Documents selected for semantic search and AI answers
  const [selectedDocumentIds, setSelectedDocumentIds] = useState([]);
    const [pageRequest, setPageRequest] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const batchRef = useRef(false);
  const uploadInFlightRef = useRef(false);
  const deleteInFlightRef = useRef(false);
  const requestVersion = useRef(0);

  // Ignore stale GET responses after a newer request or mutation begins.
  const refreshLibrary = async () => {
    const version = ++requestVersion.current;
    try {
      const documents = await fetchDocuments();
      if (version === requestVersion.current) {
  setRequestState({ status: "success", documents });
  const readyIds = new Set(
    documents
      .filter((document) => document.status === "ready")
      .map((document) => document.document_id),
  );

  setSelectedDocumentIds((previous) =>
    previous.filter((id) => readyIds.has(id)),
  );

  setSelectedId((current) =>
    documents.some((document) => document.document_id === current)
      ? current
      : null,
  );
}
    } catch (error) {
      if (version === requestVersion.current)
        setRequestState((previous) => ({
          status: "error",
          detail: getErrorDetail(error),
          documents: previous?.documents ?? [],
        }));
      throw error;
    }
  };
  useEffect(() => {
    const version = ++requestVersion.current;
    void fetchDocuments()
      .then((documents) => {
        if (version !== requestVersion.current) return;
        setRequestState({ status: "success", documents });
        // Drop a ?document= id that is not in this user's library.
        setSelectedId((current) =>
          documents.some((document) => document.document_id === current)
            ? current
            : null,
        );
      })
      .catch((error) => {
        if (version === requestVersion.current)
          setRequestState({
            status: "error",
            detail: getErrorDetail(error),
            documents: [],
          });
      });
    return () => {
      requestVersion.current += 1;
    };
  }, []);

  const handleBatchStart = () => {
    if (batchRef.current || deleteInFlightRef.current || requestState === null)
      return false;
    batchRef.current = true;
    requestVersion.current += 1;
    setIsUploading(true);
    return true;
  };

  const handleUpload = async (file) => {
    // 1. Prevent unauthorized or overlapping upload operations.
    if (!batchRef.current || uploadInFlightRef.current) {
      return classifyUploadError(new Error("Upload operation unavailable."));
    }

    // 2. Lock the current upload operation.
    uploadInFlightRef.current = true;

    try {
      // 3. Send the PDF to the backend.
      const response = await ragService.uploadDocument(file);

      // 4. Interpret the backend response using our tested utility.
      const result = classifyUploadResponse(response);

      // 5. Update the library only with recognized document records.
      const recognizedStatuses = [
        UPLOAD_STATUS.READY,
        UPLOAD_STATUS.FAILED,
        UPLOAD_STATUS.PROCESSING,
        UPLOAD_STATUS.PENDING,
      ];

      if (
        result.documentId !== null &&
        recognizedStatuses.includes(result.status)
      ) {
        const uploaded = {
          ...response.data,
          document_id: result.documentId,
        };

        setRequestState((previous) => ({
          status: "success",
          documents: [
            uploaded,
            ...(previous?.documents ?? []).filter(
              (document) => Number(document.document_id) !== result.documentId,
            ),
          ],
        }));
      }

      // 6. Return the standardized result to the upload queue.
      return result;
    } catch (error) {
      // 7. Classify HTTP, network and unexpected errors.
      return classifyUploadError(error);
    } finally {
      // 8. Release the upload lock regardless of the outcome.
      uploadInFlightRef.current = false;
    }
  };

  const handleBatchComplete = async (results, requestedCount) => {
    try {
      const firstReady = results.find((result) => result.status === "ready");
      if (firstReady)
        setSelectedId((current) =>
          requestedCount === 1
            ? firstReady.documentId
            : (current ?? firstReady.documentId),
        );
      await refreshLibrary();
    } finally {
      batchRef.current = false;
      setIsUploading(false);
    }
  };

  const removeFromList = (id) => {
  setRequestState((previous) =>
    previous
      ? {
          ...previous,
          documents: (previous.documents ?? []).filter(
            (document) => document.document_id !== id,
          ),
        }
      : previous,
  );

  // Close the reader if the active document was deleted.
  setSelectedId((current) =>
    current === id ? null : current,
  );

  // Remove the deleted document from the RAG selection.
  setSelectedDocumentIds((previous) =>
    previous.filter((documentId) => documentId !== id),
  );
};
  const handleDelete = async (id) => {
    if (batchRef.current || deleteInFlightRef.current)
      return "Another operation is in progress.";
    deleteInFlightRef.current = true;
    requestVersion.current += 1;
    try {
      try {
        await ragService.deleteDocument(id);
      } catch (error) {
        if (error?.response?.status !== 404) throw error;
      }
      removeFromList(id);
      // A refresh failure is separate from a successful deletion.
      try {
        await refreshLibrary();
      } catch {
        /* Error banner reports refresh failure. */
      }
      return "";
    } catch (error) {
      return `Could not delete the document. ${getErrorDetail(error) || "Please try again."}`;
    } finally {
      deleteInFlightRef.current = false;
    }
  };
  const libraryStatus = requestState === null ? "loading" : requestState.status;
  const documents = requestState?.documents ?? [];

  // Only successfully processed documents are eligible for RAG.
const readyDocuments = documents.filter(
  (document) => document.status === "ready",
);

const readyDocumentIds = readyDocuments.map(
  (document) => document.document_id,
);

// Derive a valid selection from the current library.
const validSelectedDocumentIds = selectedDocumentIds.filter(
  (id) => readyDocumentIds.includes(id),
);

// Select or deselect one document.
const handleToggleDocument = (id) => {
  if (!readyDocumentIds.includes(id)) return;

  setSelectedDocumentIds((previous) =>
    previous.includes(id)
      ? previous.filter((documentId) => documentId !== id)
      : [...previous, id],
  );
};

// Select every ready document.
const handleSelectAllDocuments = () => {
  setSelectedDocumentIds(readyDocumentIds);
};

// Clear the RAG selection without closing the reader.
const handleClearSelection = () => {
  setSelectedDocumentIds([]);
};

  const selectedDocument =
    documents.find((document) => document.document_id === selectedId) ?? null;

    // Explicit checkbox selection takes priority.
  // Otherwise, use the active PDF if it is ready.
const scopeDocumentIds =
  validSelectedDocumentIds.length > 0
    ? validSelectedDocumentIds
    : selectedDocument?.status === "ready"
      ? [selectedDocument.document_id]
      : [];

const scopeDocuments = scopeDocumentIds
  .map((id) =>
    documents.find(
      (document) => document.document_id === id,
    ),
  )
  .filter(Boolean);

// Open a document manually and reset the requested page.
const handleSelectDocument = (id) => {
  setPageRequest(null);
  setSelectedId(id);
};

// Open a specific source document and page.
const handleOpenSource = (documentId, page) => {
  const sourceDocument = documents.find(
    (document) =>
      document.document_id === documentId &&
      document.status === "ready",
  );

  if (!sourceDocument) return;

  if (!Number.isInteger(page) || page < 1) return;

  setSelectedId(documentId);

  setPageRequest((previous) => ({
    documentId,
    page,
    nonce: (previous?.nonce ?? 0) + 1,
  }));
};


  return (
    <div className={styles.ragDocuments}>
      <section
        className={styles.ragDocuments__hero}
        aria-labelledby="rag-documents-title"
      >
        <p className={styles.ragDocuments__eyebrow}>Knowledge base</p>
        <h1 className={styles.ragDocuments__title} id="rag-documents-title">
          Private PDF library
        </h1>
        <p className={styles.ragDocuments__description}>
          Upload study or reference PDFs to your private workspace.Select ready documents for semantic search and AI-assisted analysis. Open individual PDFs to read and explore their content. Your uploaded documents are private to your account.
        </p>
      </section>
      {requestState?.status === "error" && (
        <div className={styles.ragDocuments__errorBanner} role="alert">
          Could not load documents. {requestState.detail}
        </div>
      )}
      <div className={styles.ragDocuments__columns}>
        <RagLibrary
          status={libraryStatus}
          documents={documents}
          selectedId={selectedDocument ? selectedId : null}
          onSelect={handleSelectDocument}
          selectedDocumentIds={validSelectedDocumentIds}
          onToggleDocument={handleToggleDocument}
          onSelectAllDocuments={handleSelectAllDocuments}
          onClearSelection={handleClearSelection}
          isUploading={isUploading}
          onUpload={handleUpload}
          onBatchStart={handleBatchStart}
          onBatchComplete={handleBatchComplete}
          onDelete={handleDelete}
        />
        <section
  className={styles.ragDocuments__workspace}
  aria-label="Document workspace"
>
  <div className={styles.ragDocuments__readyWorkspace}>
    <WorkspacePanel
      document={selectedDocument}
      pageRequest={
        pageRequest?.documentId === selectedId
          ? pageRequest
          : null
      }
    />

    <RagSearchPanel
      documents={scopeDocuments}
      availableDocuments={readyDocuments}
      onOpenSource={handleOpenSource}
      disabled={libraryStatus !== "success"}
    />

    <RagAskPanel
      documents={scopeDocuments}
      availableDocuments={readyDocuments}
      onOpenSource={handleOpenSource}
      disabled={libraryStatus !== "success"}
    />
  </div>
</section>
      </div>
    </div>
  );
}
// function WorkspacePanel({ document }) {
//   if (!document)
//     return (
//       <div className={styles.ragDocuments__notice}>
//         Choose a document from the library to open the reader, run semantic
//         search over its text, and ask questions with AI-assisted answers
//         grounded in that file.
//       </div>
//     );
//   if (document.status === "failed")
//     return (
//       <div
//         className={`${styles.ragDocuments__notice} ${styles["ragDocuments__notice--failed"]}`}
//         role="status"
//       >
//         <p>
//           This document could not be processed. Current status:{" "}
//           <strong>failed</strong>.
//         </p>
//         {document.error_message && (
//           <p className={styles.ragDocuments__failureReason}>
//             {document.error_message}
//           </p>
//         )}
//       </div>
//     );
//   if (document.status !== "ready")
//     return (
//       <div className={styles.ragDocuments__notice} role="status">
//         <p>
//           This document is not ready for preview or AI tools. Current status:{" "}
//           <strong>{document.status}</strong>.
//         </p>
//       </div>
//     );
//   return <ReadyWorkspace key={document.document_id} document={document} />;
// }
// function ReadyWorkspace({ document }) {
//   const [pageRequest, setPageRequest] = useState(null);
//   const openPage = (page) =>
//     setPageRequest((previous) => ({ page, nonce: (previous?.nonce ?? 0) + 1 }));
//   return (
//     <div className={styles.ragDocuments__readyWorkspace}>
//       <RagReader document={document} pageRequest={pageRequest} />
//       <RagSearchPanel document={document} />
//       <RagAskPanel document={document} onOpenPage={openPage} />
//     </div>
//   );
// }

function WorkspacePanel({ document, pageRequest }) {
  if (!document) {
    return (
      <div className={styles.ragDocuments__notice}>
        Click a document title in the library to open
        its PDF preview. Use the checkboxes to select
        documents for semantic search and AI analysis.
      </div>
    );
  }

  if (document.status === "failed") {
    return (
      <div
        className={`${styles.ragDocuments__notice} ${
          styles["ragDocuments__notice--failed"]
        }`}
        role="status"
      >
        <p>
          This document could not be processed.
          Current status: <strong>failed</strong>.
        </p>

        {document.error_message && (
          <p className={styles.ragDocuments__failureReason}>
            {document.error_message}
          </p>
        )}
      </div>
    );
  }

  if (document.status !== "ready") {
    return (
      <div
        className={styles.ragDocuments__notice}
        role="status"
      >
        <p>
          This document is not ready for preview or AI
          tools. Current status:{" "}
          <strong>{document.status}</strong>.
        </p>
      </div>
    );
  }

  return (
    <RagReader
      key={document.document_id}
      document={document}
      pageRequest={pageRequest}
    />
  );
}
