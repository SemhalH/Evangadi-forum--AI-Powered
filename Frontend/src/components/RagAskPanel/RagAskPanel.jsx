
import { useRef, useState } from "react";
import { FileText, Sparkles, LoaderCircle } from "lucide-react";
import RagAnswerBody from "../RagAnswerBody/RagAnswerBody.jsx";
import { ragService } from "../../services/rag/rag.service.js";
import styles from "./RagAskPanel.module.css";

const MAX_QUESTION_LENGTH = 2000;

function getAskErrorMessage(error) {
  if (
    error?.code === "ECONNABORTED" ||
    error?.code === "ETIMEDOUT"
  ) {
    return "Could not get an answer. The AI took too long to respond. Please try again.";
  }

  const detail =
    error?.response?.data?.msg ||
    error?.response?.data?.message ||
    error?.message ||
    "";

  return detail
    ? `Could not get an answer. ${detail}`
    : "Could not get an answer. Please try again.";
}

function formatPageRange(start, end) {
  if (start == null) return "Page unknown";
  if (end == null || end === start) return `Page ${start}`;
  return `Pages ${start}–${end}`;
}

export default function RagAskPanel({
  documents = [],
  availableDocuments = [],
  onOpenSource,
  disabled = false,
}) {
  const [question, setQuestion] = useState("");
  const [ask, setAsk] = useState({ status: "idle" });
  const [validationError, setValidationError] = useState("");

  const latestRequestRef = useRef(0);
  const inFlightRef = useRef(false);

  const isLoading = ask.status === "loading";
  const hasDocuments = documents.length > 0;

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (inFlightRef.current || disabled) return;

    if (!hasDocuments) {
      setValidationError("Select at least one ready document.");
      return;
    }

    const trimmed = question.trim();

    if (!trimmed) {
      setValidationError("Enter a question.");
      return;
    }

    if (trimmed.length > MAX_QUESTION_LENGTH) {
      setValidationError(
        `The question can be at most ${MAX_QUESTION_LENGTH.toLocaleString("en-US")} characters.`,
      );
      return;
    }

    setValidationError("");

    // Preserve the document scope used for this question.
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

    setAsk({
      status: "loading",
      question: trimmed,
      documents: submittedDocuments,
    });

    try {
      const response = isMultiDocument
        ? await ragService.queryAcrossDocuments(
            documentIds,
            trimmed,
          )
        : await ragService.queryDocument(
            documentIds[0],
            trimmed,
          );

      const answer = response?.data?.answer;
      const citations = response?.data?.citations;

      if (
        typeof answer !== "string" ||
        !answer.trim() ||
        !Array.isArray(citations)
      ) {
        throw new Error(
          "The server returned an unexpected answer.",
        );
      }

      // Normalize source information for both API types.
      const normalizedCitations = citations.map((citation) => {
        const sourceId = isMultiDocument
          ? citation.document_id
          : documentIds[0];

        const source = submittedDocuments.find(
          (document) => document.document_id === sourceId,
        );

        if (!source) {
          throw new Error(
            "The server returned an unexpected citation source.",
          );
        }

        return {
          ...citation,
          document_id: sourceId,
          document_title: source.title,
        };
      });

      if (latestRequestRef.current !== requestId) return;

      setAsk({
        status: "answered",
        question: trimmed,
        documents: submittedDocuments,
        answer,
        citations: normalizedCitations,
      });

      // Clear the question only after a successful response.
      setQuestion("");
    } catch (error) {
      if (latestRequestRef.current !== requestId) return;

      setAsk({
        status: "error",
        message: getAskErrorMessage(error),
      });
    } finally {
      if (latestRequestRef.current === requestId) {
        inFlightRef.current = false;
      }
    }
  };

  return (
    <section
      className={styles.ragAsk}
      aria-labelledby="rag-ask-title"
    >
      <header className={styles.ragAsk__header}>
        <h2
          className={styles.ragAsk__title}
          id="rag-ask-title"
        >
          Ask with AI
        </h2>

        <p className={styles.ragAsk__subtitle}>
          Ask questions across your selected documents.
          Answers are generated using retrieved passages,
          with citations to the source documents.
        </p>
      </header>

      <div className={styles.ragAsk__scope}>
        <strong>
          AI analysis scope: {documents.length}{" "}
          {documents.length === 1 ? "document" : "documents"}
        </strong>

        {hasDocuments ? (
          <ul className={styles.ragAsk__scopeList}>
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
        className={styles.ragAsk__form}
        onSubmit={handleSubmit}
        noValidate
      >
        <label
          className={styles.ragAsk__label}
          htmlFor="rag-ask-question"
        >
          Question
        </label>

        <textarea
          id="rag-ask-question"
          className={styles.ragAsk__textarea}
          placeholder="Ask a clear question about your selected documents."
          rows={3}
          value={question}
          disabled={isLoading || disabled || !hasDocuments}
          onChange={(event) => {
            setQuestion(event.target.value);
            if (validationError) setValidationError("");
          }}
          aria-invalid={Boolean(validationError)}
          aria-describedby={
            validationError ? "rag-ask-validation" : undefined
          }
        />

        {validationError && (
          <p
            className={styles.ragAsk__validation}
            id="rag-ask-validation"
            role="alert"
          >
            {validationError}
          </p>
        )}

        <div>
          <button
            type="submit"
            className={styles.ragAsk__button}
            disabled={
              isLoading || disabled || !hasDocuments
            }
            aria-busy={isLoading}
          >
            {isLoading ? (
              <LoaderCircle
                size={16}
                className={styles.ragAsk__spinner}
                aria-hidden
              />
            ) : (
              <Sparkles size={16} aria-hidden />
            )}

            {isLoading ? "Asking..." : "Ask"}
          </button>
        </div>
      </form>

      {ask.status === "error" && (
        <div className={styles.ragAsk__error} role="alert">
          {ask.message}
        </div>
      )}

      {ask.status === "loading" && (
        <div
          className={styles.ragAsk__loading}
          role="status"
        >
          <LoaderCircle
            size={20}
            className={styles.ragAsk__spinner}
            aria-hidden
          />

          <div>
            <strong>Generating your answer...</strong>

            <p>
              Retrieving relevant passages from{" "}
              {ask.documents.length}{" "}
              {ask.documents.length === 1
                ? "document"
                : "documents"}{" "}
              and generating a response.
            </p>
          </div>
        </div>
      )}

      {ask.status === "answered" && (
        <div
          className={`${styles.ragAsk__answer} ${
            ask.citations.length === 0
              ? styles["ragAsk__answer--noSources"]
              : ""
          }`}
        >
          <div className={styles.ragAsk__scope}>
            <strong>Question: {ask.question}</strong>

            <p>
              Analysis scope: {ask.documents.length}{" "}
              {ask.documents.length === 1
                ? "document"
                : "documents"}
            </p>

            <ul className={styles.ragAsk__scopeList}>
              {ask.documents.map((document) => (
                <li key={document.document_id}>
                  {document.title}
                </li>
              ))}
            </ul>
          </div>

          <p className={styles.ragAsk__answerLabel}>
            Answer
          </p>

          <RagAnswerBody>{ask.answer}</RagAnswerBody>

          {ask.citations.length > 0 ? (
            <div className={styles.ragAsk__sources}>
              <p className={styles.ragAsk__sourcesLabel}>
                Sources
              </p>

              <ul className={styles.ragAsk__sourceList}>
                {ask.citations.map((citation) => {

                  // Format the source page range for display.
                  const pages = formatPageRange(
                    citation.page_start,
                    citation.page_end,
                  );
                  // Prefer the precise citation page when available.
                  // Otherwise, open the first page of the retrieved chunk.

                    const targetPage =
                      Number.isInteger(citation.page) && citation.page > 0
                        ? citation.page
                        : citation.page_start;

                       // Verify that the source document and page are available.
                    const canOpen =
                      Number.isInteger(targetPage) &&
                      targetPage > 0 &&
                      availableDocuments.some(
                        (document) =>
                          document.document_id === citation.document_id,
                      );
                  return (
                    <li
                      key={`${citation.ref}-${citation.document_id}-${citation.chunk_id}`}
                    >
                      <button
                        type="button"
                        className={styles.ragAsk__sourceCard}
                        onClick={() =>
                          onOpenSource(
                            citation.document_id,
                            targetPage,
                          )
                        }
                        title={
                          canOpen
                            ? `Open source document at page ${targetPage}`
                            : "Source page unavailable"
                        }
                      >
                        <FileText size={17} aria-hidden />

                        <span className={styles.ragAsk__sourceDetails}>
                          <strong>
                            [{citation.ref}]{" "}
                            {citation.document_title}
                          </strong>

                          <span>{pages}</span>

                          {!canOpen && (
                            <span>Source page unavailable</span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className={styles.ragAsk__noSources}>
              No sources were cited. The answer may not
              be sufficiently supported by the selected
              documents.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
