
import { useRef, useState } from "react";
import { Sparkles, FileText, LoaderCircle } from "lucide-react";
import { ragService } from "../../services/rag/rag.service.js";
import styles from "./RagSearchPanel.module.css";

const MAX_QUERY_LENGTH = 2000;

function getSearchErrorMessage(error) {
  if (
    error?.code === "ECONNABORTED" ||
    error?.code === "ETIMEDOUT"
  ) {
    return "Search failed. The request took too long. Please try again.";
  }

  const detail =
    error?.response?.data?.msg ||
    error?.response?.data?.message ||
    error?.message ||
    "";

  return detail
    ? `Search failed. ${detail}`
    : "Search failed. Please try again.";
}

function formatPageRange(start, end) {
  if (start == null) return "Page unknown";
  if (end == null || end === start) return `Page ${start}`;
  return `Pages ${start}–${end}`;
}

export default function RagSearchPanel({
  documents = [],
  availableDocuments = [],
  onOpenSource,
  disabled = false,
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ status: "idle" });
  const [validationError, setValidationError] = useState("");

  const latestRequestRef = useRef(0);
  const inFlightRef = useRef(false);

  const isLoading = search.status === "loading";
  const hasDocuments = documents.length > 0;

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (inFlightRef.current || disabled) return;

    if (!hasDocuments) {
      setValidationError("Select at least one ready document.");
      return;
    }

    const trimmed = query.trim();

    if (!trimmed) {
      setValidationError("Enter a search query.");
      return;
    }

    if (trimmed.length > MAX_QUERY_LENGTH) {
      setValidationError(
        `The search query can be at most ${MAX_QUERY_LENGTH.toLocaleString("en-US")} characters.`,
      );
      return;
    }

    setValidationError("");

    // Capture the document scope at submission time.
    const submittedDocuments = documents.map((document) => ({
      document_id: document.document_id,
      title: document.title,
    }));

    const documentIds = submittedDocuments.map(
      (document) => document.document_id,
    );

    const isMultiDocument = documentIds.length > 1;

    const requestId = ++latestRequestRef.current;
    inFlightRef.current = true;

    setSearch({
      status: "loading",
      query: trimmed,
      documents: submittedDocuments,
    });

    try {
      // Choose the appropriate backend endpoint.
      const response = isMultiDocument
        ? await ragService.searchAcrossDocuments(
            documentIds,
            trimmed,
          )
        : await ragService.searchDocument(
            documentIds[0],
            trimmed,
          );

      const results = response?.data?.results;

      if (!Array.isArray(results)) {
        throw new Error(
          "The server returned an unexpected search response.",
        );
      }

      // Give single-document and multi-document results
      // a consistent source structure.
      const normalizedResults = results.map((result) => {
        const sourceId = isMultiDocument
          ? result.document_id
          : documentIds[0];

        const source = submittedDocuments.find(
          (document) => document.document_id === sourceId,
        );

        if (!source) {
          throw new Error(
            "The server returned an unexpected source document.",
          );
        }

        return {
          ...result,
          document_id: sourceId,
          document_title: source.title,
        };
      });

      if (latestRequestRef.current !== requestId) return;

      setSearch({
        status: "success",
        query: trimmed,
        documents: submittedDocuments,
        results: normalizedResults,
      });

      // Clear the input only after a successful request.
      setQuery("");
    } catch (error) {
      if (latestRequestRef.current !== requestId) return;

      setSearch({
        status: "error",
        message: getSearchErrorMessage(error),
      });
    } finally {
      if (latestRequestRef.current === requestId) {
        inFlightRef.current = false;
      }
    }
  };

  return (
    <section
      className={styles.ragSearch}
      aria-labelledby="rag-search-title"
    >
      <header className={styles.ragSearch__header}>
        <h2
          className={styles.ragSearch__title}
          id="rag-search-title"
        >
          Semantic search
        </h2>

        <p className={styles.ragSearch__subtitle}>
          Find relevant passages by meaning across your
          selected documents, not only by exact keywords.
        </p>
      </header>

      <div className={styles.ragSearch__scope}>
        <strong>
          Search scope: {documents.length}{" "}
          {documents.length === 1 ? "document" : "documents"}
        </strong>

        {hasDocuments ? (
          <ul className={styles.ragSearch__scopeList}>
            {documents.map((document) => (
              <li key={document.document_id}>
                {document.title}
              </li>
            ))}
          </ul>
        ) : (
          <p>Select a ready document from the library.</p>
        )}
      </div>

      <form
        className={styles.ragSearch__form}
        onSubmit={handleSubmit}
        noValidate
      >
        <label
          className={styles.ragSearch__label}
          htmlFor="rag-search-query"
        >
          Search query
        </label>

        <input
          id="rag-search-query"
          type="search"
          className={styles.ragSearch__input}
          placeholder="Describe the topic you are looking for"
          value={query}
          disabled={isLoading || disabled || !hasDocuments}
          onChange={(event) => {
            setQuery(event.target.value);
            if (validationError) setValidationError("");
          }}
          aria-invalid={Boolean(validationError)}
          aria-describedby={
            validationError ? "rag-search-validation" : undefined
          }
        />

        {validationError && (
          <p
            className={styles.ragSearch__validation}
            id="rag-search-validation"
            role="alert"
          >
            {validationError}
          </p>
        )}

        <div>
          <button
            type="submit"
            className={styles.ragSearch__button}
            disabled={
              isLoading || disabled || !hasDocuments
            }
            aria-busy={isLoading}
          >
            {isLoading ? (
              <LoaderCircle
                size={16}
                className={styles.ragSearch__spinner}
                aria-hidden
              />
            ) : (
              <Sparkles size={16} aria-hidden />
            )}

            {isLoading ? "Searching..." : "Search"}
          </button>
        </div>
      </form>

      {search.status === "error" && (
        <div className={styles.ragSearch__error} role="alert">
          {search.message}
        </div>
      )}

      {search.status === "loading" && (
        <div
          className={styles.ragSearch__loading}
          role="status"
        >
          <LoaderCircle
            size={20}
            className={styles.ragSearch__spinner}
            aria-hidden
          />

          <span>
            Searching {search.documents.length}{" "}
            {search.documents.length === 1
              ? "document"
              : "documents"}
            ...
          </span>
        </div>
      )}

      {search.status === "success" && (
        <div className={styles.ragSearch__results}>
          <div className={styles.ragSearch__scope}>
            <strong>Search: {search.query}</strong>

            <p>
              Searched {search.documents.length}{" "}
              {search.documents.length === 1
                ? "document"
                : "documents"}
              :
            </p>

            <ul className={styles.ragSearch__scopeList}>
              {search.documents.map((document) => (
                <li key={document.document_id}>
                  {document.title}
                </li>
              ))}
            </ul>
          </div>

          {search.results.length === 0 ? (
            <p
              className={styles.ragSearch__empty}
              role="status"
            >
              No matching passages found. Try different
              wording or select other documents.
            </p>
          ) : (
            <>
              <p
                className={styles.ragSearch__status}
                role="status"
              >
                {search.results.length}{" "}
                {search.results.length === 1
                  ? "passage"
                  : "passages"}{" "}
                found, most relevant first.
              </p>

              <ol className={styles.ragSearch__list}>
                {search.results.map((result) => {
                  const canOpen =
                    Number.isInteger(result.page_start) &&
                    result.page_start > 0 &&
                    availableDocuments.some(
                      (document) =>
                        document.document_id ===
                        result.document_id,
                    );

                  return (
                    <li
                      key={`${result.document_id}-${result.chunk_id}`}
                      className={styles.ragSearch__card}
                    >
                      <div className={styles.ragSearch__sourceTitle}>
                        <FileText size={16} aria-hidden />
                        <span>{result.document_title}</span>
                      </div>

                      <div className={styles.ragSearch__cardMeta}>
                        <span className={styles.ragSearch__pages}>
                          {formatPageRange(
                            result.page_start,
                            result.page_end,
                          )}
                        </span>

                        <span className={styles.ragSearch__score}>
                          Similarity score:{" "}
                          {Number.isFinite(result.score)
                            ? result.score.toFixed(3)
                            : "—"}
                        </span>
                      </div>

                      <p className={styles.ragSearch__excerpt}>
                        {result.excerpt}
                      </p>

                      <button
                        type="button"
                        className={styles.ragSearch__sourceButton}
                        disabled={!canOpen}
                        onClick={() =>
                          onOpenSource(
                            result.document_id,
                            result.page_start,
                          )
                        }
                      >
                        {canOpen
                          ? "Open source page"
                          : "Source page unavailable"}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </div>
      )}
    </section>
  );
}
