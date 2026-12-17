import { useEffect, useRef, useState } from "react";
import { ragService } from "../../services/rag/rag.service.js";
import styles from "./RagReader.module.css";

/** Friendly message plus the safe backend detail (decision 4). */
function getPreviewErrorMessage(error) {
  if (error?.code === "ECONNABORTED") {
    return "Could not load the document preview. The request took too long. Please try again.";
  }
  const detail =
    error?.response?.data?.msg ||
    error?.response?.data?.message ||
    error?.message ||
    "";
  return detail
    ? `Could not load the document preview. ${detail}`
    : "Could not load the document preview. Please try again.";
}

/**
 * Reader section of the Knowledge Base workspace (design: rag-preview-loading).
 * Fetches the PDF with the authenticated API client (a plain iframe URL would
 * not send the Bearer token), shows it through an object URL, and releases the
 * URL and any in-flight request when the document changes or on unmount.
 *
 * Only rendered for documents whose status is "ready".
 *
 * Optional `pageRequest` ({ page, nonce }) opens a page (e.g. from an AI
 * citation): the viewer is re-created at `#page=N` from the same object URL
 * (no new download) and the reader scrolls into view. `#page=` is honoured
 * by Chromium and Firefox PDF viewers; other browsers show the first page.
 *
 * @param {{
 *   document: { document_id: number, title: string },
 *   pageRequest?: { page: number, nonce: number } | null,
 * }} props
 */
export default function RagReader({ document, pageRequest = null }) {
  const documentId = document.document_id;
  const sectionRef = useRef(null);
  // Incremented by "Try again" to re-run the loading effect below.
  const [attempt, setAttempt] = useState(0);
  // Result for a given document id + attempt: { …, status: "ready", url } or
  // { …, status: "error", message }. Anything else means loading.
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    let isActive = true;
    let objectUrl = null;

    ragService
      .getDocumentFile(documentId, { signal: controller.signal })
      .then((blob) => {
        if (!isActive) return;
        const pdfBlob =
          blob.type === "application/pdf"
            ? blob
            : new Blob([blob], { type: "application/pdf" });
        objectUrl = URL.createObjectURL(pdfBlob);
        setPreview({ documentId, attempt, status: "ready", url: objectUrl });
      })
      .catch((error) => {
        if (!isActive || error?.code === "ERR_CANCELED") return;
        setPreview({
          documentId,
          attempt,
          status: "error",
          message: getPreviewErrorMessage(error),
        });
      });

    return () => {
      isActive = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [documentId, attempt]);

  // Bring the reader into view when a page is requested (e.g. citation click).
  useEffect(() => {
    if (pageRequest) {
      sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [pageRequest]);

  const current =
    preview?.documentId === documentId && preview?.attempt === attempt
      ? preview
      : null;

  return (
    <section
      ref={sectionRef}
      className={styles.ragReader}
      aria-labelledby="rag-reader-title"
    >
      <header className={styles.ragReader__header}>
        <h2 className={styles.ragReader__title} id="rag-reader-title">
          Reader
        </h2>
        <p className={styles.ragReader__subtitle}>
          Inline preview of the selected PDF.
        </p>
      </header>

      {current?.status === "ready" ? (
        <iframe
          // A new key re-creates the viewer so it opens the requested page.
          key={pageRequest?.nonce ?? 0}
          className={styles.ragReader__frame}
          src={
            pageRequest ? `${current.url}#page=${pageRequest.page}` : current.url
          }
          title={`PDF preview: ${document.title}`}
        />
      ) : current?.status === "error" ? (
        <div className={styles.ragReader__error} role="alert">
          <p>{current.message}</p>
          <button
            type="button"
            className={styles.ragReader__retryButton}
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      ) : (
        <div className={styles.ragReader__placeholder} role="status">
          Loading document preview...
        </div>
      )}
    </section>
  );
}
