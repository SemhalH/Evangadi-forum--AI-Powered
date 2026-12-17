import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ArrowLeft,
  Bold,
  Check,
  Code2,
  Copy,
  Italic,
  Link2,
  MessageSquare,
  Send,
  Sparkles,
  Flag,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { isAuthoredByUser } from "../../lib/utils";
import Pagination from "../../components/Pagination/Pagination.jsx";
import {
  PAGE_SIZE_OPTIONS,
  lastPageFor,
  metaWithoutOneItem,
  parseLimit,
  parsePage,
  withPageParams,
} from "../../lib/pagination.js";
import { answerService } from "../../services/answer/answer.service.js";
import {
  ANSWER_FIT_TIMEOUT_MS,
  questionService,
} from "../../services/question/question.service.js";
import { reportService } from "../../services/report/report.service.js";
import styles from "./QuestionDetails.module.css";
import TranslatePost from "../../components/TranslatePost/TranslatePost.jsx";
import useActionDialog from "../../components/ActionDialog/useActionDialog.jsx";
import {
  ANSWER_MIN_LENGTH,
  QUESTION_CONTENT_MIN,
  QUESTION_TITLE_MAX,
  QUESTION_TITLE_MIN,
  validateAnswerEdit,
  validateQuestionEdit,
} from "./editValidation.js";

// The reasons the report API accepts, with the wording shown to people.
const REPORT_REASONS = [
  { value: "spam", label: "Spam" },
  { value: "harassment", label: "Harassment" },
  { value: "inappropriate", label: "Inappropriate content" },
  { value: "incorrect", label: "Incorrect information" },
  { value: "duplicate", label: "Duplicate" },
  { value: "other", label: "Other" },
];
const REPORT_DETAILS_MAX_LENGTH = 1000;

// A success or error note shown next to the part of the page it is about.
function ActionStatus({ status }) {
  if (!status?.text) return null;
  return status.tone === "error" ? (
    <p
      className={`${styles.questionDetails__formError} ${styles.questionDetails__actionStatus}`}
      role="alert"
    >
      {status.text}
    </p>
  ) : (
    <p
      className={`${styles.questionDetails__successMessage} ${styles.questionDetails__actionStatus}`}
      role="status"
    >
      {status.text}
    </p>
  );
}

const QUESTION_HASH_PATTERN = /^[a-f0-9]{16}$/;
// The answers page is kept in the address, so a refresh or a shared link
// opens the same page (e.g. /question/<hash>?answersPage=2&answersLimit=20).
const ANSWERS_PAGE_KEY = "answersPage";
const ANSWERS_LIMIT_KEY = "answersLimit";

function getErrorMessage(error, fallback = "Unable to load question details.") {
  return (
    error?.response?.data?.msg ||
    error?.response?.data?.message ||
    error?.message ||
    fallback
  );
}

function getAnswerFitMessage(error) {
  if (error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT") {
    const timeoutSeconds = Math.round(ANSWER_FIT_TIMEOUT_MS / 1000);
    return `AI Answer Fit took longer than ${timeoutSeconds} seconds and timed out. Your answer draft is unchanged. Please retry, or submit it without AI evaluation.`;
  }
  if (!error?.response) {
    return "Could not reach the server for AI Answer Fit. Check your connection and try again. Your answer draft is unchanged, and you can still submit it.";
  }
  if (error.response.status === 503) {
    return `AI Answer Fit is unavailable right now. ${getErrorMessage(
      error,
    )} Your answer draft is unchanged, and you can still submit it.`;
  }
  if (error.response.status === 429) {
    return "AI Answer Fit is rate limited or over quota right now. Please try again later. Your answer draft is unchanged, and you can still submit it.";
  }
  return `${getErrorMessage(error)} Your answer draft is unchanged, and you can still submit it.`;
}

function getAuthorName(author) {
  return [author?.firstName, author?.lastName].filter(Boolean).join(" ");
}

function getInitials(author) {
  return [author?.firstName, author?.lastName]
    .filter(Boolean)
    .map((name) => name.trim().charAt(0))
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
}

export default function QuestionDetails() {
  const { questionHash = "" } = useParams();
  return (
    <QuestionDetailsContent key={questionHash} questionHash={questionHash} />
  );
}

function QuestionDetailsContent({ questionHash }) {
  const { user } = useAuth();
  const [requestState, setRequestState] = useState({
    hash: questionHash,
    status: "loading",
  });
  const [searchParams, setSearchParams] = useSearchParams();
  const answersPage = parsePage(searchParams.get(ANSWERS_PAGE_KEY));
  const answersLimit = parseLimit(searchParams.get(ANSWERS_LIMIT_KEY));
  const answersKey = `${answersPage}:${answersLimit}`;
  // Bumped to read the answers again when the page itself did not change.
  const [reloadToken, setReloadToken] = useState(0);
  // A click on a page adds a history entry; corrections replace the current one.
  const goToAnswersPage = useCallback(
    (page, { limit, replace = false } = {}) => {
      setSearchParams(
        (current) =>
          withPageParams(current, {
            page,
            limit,
            pageKey: ANSWERS_PAGE_KEY,
            limitKey: ANSWERS_LIMIT_KEY,
          }),
        { replace },
      );
    },
    [setSearchParams],
  );
  const [similarState, setSimilarState] = useState({
    hash: questionHash,
    status: "loading",
    questions: [],
  });
  const [answerDraft, setAnswerDraft] = useState("");
  const [answerError, setAnswerError] = useState("");
  const [answerSuccess, setAnswerSuccess] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [answerFitState, setAnswerFitState] = useState(null);
  const [isCopying, setIsCopying] = useState(false);
  const [copyError, setCopyError] = useState("");
  // Kept apart so a note about the question is shown with the question and a
  // note about an answer is shown with the answers.
  const [questionStatus, setQuestionStatus] = useState(null);
  const [answersStatus, setAnswersStatus] = useState(null);
  const [dialog, askDialog] = useActionDialog();
  const navigate = useNavigate();
  const [isEditingQuestion, setIsEditingQuestion] = useState(false);
  const [editQuestionTitle, setEditQuestionTitle] = useState("");
  const [editQuestionContent, setEditQuestionContent] = useState("");
  const [editingAnswerId, setEditingAnswerId] = useState(null);
  const [editAnswerContent, setEditAnswerContent] = useState("");
  // Messages shown next to the edit fields (see editValidation.js).
  const [questionEditErrors, setQuestionEditErrors] = useState({});
  const [answerEditError, setAnswerEditError] = useState("");
  const editFormId = useId();
  const editTitleRef = useRef(null);
  const editContentRef = useRef(null);
  const editAnswerRef = useRef(null);
  const submitLockRef = useRef(false);
  const answerFitLockRef = useRef(false);
  const answerFitRequestRef = useRef(0);
  const answerInputRef = useRef(null);
  const isValidHash = QUESTION_HASH_PATTERN.test(questionHash);

  useEffect(() => {
    if (!isValidHash) return undefined;

    let isCurrentRequest = true;

    questionService
      .getQuestionByHash(questionHash, {
        page: answersPage,
        limit: answersLimit,
      })
      .then((response) => {
        if (!response?.question || !Array.isArray(response.answers)) {
          throw new Error(
            "The server returned an unexpected question response.",
          );
        }

        if (isCurrentRequest) {
          setRequestState({
            hash: questionHash,
            status: "success",
            question: response.question,
            answers: response.answers,
            answersMeta: response.answersMeta || null,
            answersKey,
            answersError: "",
          });
          // The server moves a page past the end to the last page.
          const currentPage = Number(
            response?.answersMeta?.currentPage || answersPage,
          );
          if (currentPage !== answersPage) {
            goToAnswersPage(currentPage, { replace: true });
          }
        }
      })
      .catch((error) => {
        if (!isCurrentRequest) return;
        const message = getErrorMessage(
          error,
          "Unable to load question details. Please try again.",
        );
        // Changing the page must not throw the whole question away: keep what
        // is on screen and say that the new page could not be loaded.
        setRequestState((current) =>
          current.hash === questionHash && current.status === "success"
            ? {
                ...current,
                answersKey,
                answersError: `Unable to load these answers. ${message}`,
              }
            : { hash: questionHash, status: "error", message },
        );
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [
    isValidHash,
    questionHash,
    answersPage,
    answersLimit,
    answersKey,
    reloadToken,
    goToAnswersPage,
  ]);

  useEffect(() => {
    if (!isValidHash) return undefined;

    let isCurrentRequest = true;

    questionService
      .getSimilarQuestions(questionHash)
      .then((response) => {
        if (!Array.isArray(response?.data)) {
          throw new Error(
            "The server returned an unexpected similar-questions response.",
          );
        }

        if (isCurrentRequest) {
          setSimilarState({
            hash: questionHash,
            status: "success",
            questions: response.data,
          });
        }
      })
      .catch((error) => {
        if (isCurrentRequest) {
          setSimilarState({
            hash: questionHash,
            status: "error",
            message: getErrorMessage(
              error,
              "Unable to load related questions.",
            ),
            questions: [],
          });
        }
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [isValidHash, questionHash]);

  function updateAnswerDraft(value) {
    setAnswerDraft(value);
    setAnswerError("");
    setAnswerSuccess("");
    answerFitRequestRef.current += 1;
    answerFitLockRef.current = false;
    setAnswerFitState(null);
  }

  function insertMarkdown(prefix, suffix = prefix) {
    const editor = answerInputRef.current;
    if (!editor || isSubmitting) return;

    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const selectedText = answerDraft.slice(start, end);
    const insertion = selectedText
      ? `${prefix}${selectedText}${suffix}`
      : `${prefix}${suffix}`;
    const nextDraft =
      answerDraft.slice(0, start) + insertion + answerDraft.slice(end);

    updateAnswerDraft(nextDraft);
    requestAnimationFrame(() => {
      editor.focus();
      const selectionStart = start + prefix.length;
      const selectionEnd = selectedText
        ? selectionStart + selectedText.length
        : selectionStart;
      editor.setSelectionRange(selectionStart, selectionEnd);
    });
  }

  async function handleAnswerFit() {
    if (answerFitLockRef.current) return;

    const answerText = answerDraft.trim();
    if (answerText.length < ANSWER_MIN_LENGTH) {
      setAnswerError(
        `Enter at least ${ANSWER_MIN_LENGTH} characters before checking answer fit.`,
      );
      answerInputRef.current?.focus();
      return;
    }

    const requestId = answerFitRequestRef.current + 1;
    answerFitLockRef.current = true;
    answerFitRequestRef.current = requestId;
    setAnswerError("");
    setAnswerFitState({ status: "loading" });

    try {
      const response = await questionService.assessAnswerFit(
        questionHash,
        answerText,
      );
      if (answerFitRequestRef.current !== requestId) return;

      const evaluation = response?.data;
      if (
        !["strong", "partial", "weak"].includes(evaluation?.level) ||
        typeof evaluation.note !== "string" ||
        evaluation.note.trim().length === 0
      ) {
        throw new Error(
          "The AI returned an unexpected evaluation. Your draft is unchanged.",
        );
      }

      setAnswerFitState({
        status: "success",
        evaluation: {
          level: evaluation.level,
          note: evaluation.note.trim(),
        },
      });
    } catch (error) {
      if (answerFitRequestRef.current !== requestId) return;
      setAnswerFitState({
        status: "error",
        message: getAnswerFitMessage(error),
      });
    } finally {
      if (answerFitRequestRef.current === requestId) {
        answerFitLockRef.current = false;
      }
    }
  }

  async function handleAnswerSubmit(event) {
    event.preventDefault();
    const content = answerDraft.trim();

    if (!content) {
      setAnswerError("Answer content is required.");
      answerInputRef.current?.focus();
      return;
    }
    if (content.length < ANSWER_MIN_LENGTH) {
      setAnswerError(
        `Answer content must be at least ${ANSWER_MIN_LENGTH} characters.`,
      );
      answerInputRef.current?.focus();
      return;
    }
    if (submitLockRef.current) return;

    const question = requestState.question;
    if (!question || isAuthoredByUser({ author: question.author }, user)) {
      setAnswerError("You cannot answer your own question.");
      return;
    }

    submitLockRef.current = true;
    answerFitRequestRef.current += 1;
    answerFitLockRef.current = false;
    setAnswerFitState(null);
    setAnswerError("");
    setAnswerSuccess("");
    setIsSubmitting(true);

    try {
      const response = await answerService.createAnswer({
        questionId: question.id,
        content,
      });
      const createdAnswer = response?.data;
      if (createdAnswer?.id == null || createdAnswer.content !== content) {
        throw new Error("The server returned an unexpected answer response.");
      }
      setAnswerDraft("");
      setAnswerSuccess("Your answer was posted successfully.");

      // Answers are listed oldest first, so the new one is on the last page.
      // Open that page (and read it again) so the answer is visible at once.
      const answersAfterPost =
        Number(
          requestState.answersMeta?.totalItems ?? requestState.answers.length,
        ) + 1;
      goToAnswersPage(lastPageFor(answersAfterPost, answersLimit), {
        replace: true,
      });
      setReloadToken((token) => token + 1);
    } catch (error) {
      setAnswerError(
        getErrorMessage(error, "Failed to post answer. Please try again."),
      );
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  }

  async function handleCopyLink() {
    setCopyError("");
    try {
      await navigator.clipboard.writeText(window.location.href);
      setIsCopying(true);
      window.setTimeout(() => setIsCopying(false), 1800);
    } catch {
      setCopyError("Unable to copy the link in this browser.");
    }
  }

  async function handleReport(targetType, targetId) {
    const setStatus =
      targetType === "question" ? setQuestionStatus : setAnswersStatus;
    setStatus(null);
    const submitted = await askDialog({
      title:
        targetType === "question"
          ? "Report this question"
          : "Report this answer",
      message:
        "Moderators will review your report and decide whether any action is needed.",
      confirmLabel: "Submit report",
      busyLabel: "Submitting...",
      fields: [
        {
          name: "reason",
          label: "Reason",
          type: "select",
          required: true,
          placeholder: "Choose a reason",
          options: REPORT_REASONS,
        },
        {
          name: "description",
          label: "Details",
          type: "textarea",
          maxLength: REPORT_DETAILS_MAX_LENGTH,
          placeholder: "Anything that helps a moderator understand the problem",
        },
      ],
      action: async ({ reason, description = "" }) => {
        try {
          await reportService.create({
            targetType,
            targetId,
            reason,
            description,
          });
        } catch (error) {
          throw new Error(getErrorMessage(error, "Unable to submit report."), {
            cause: error,
          });
        }
      },
    });
    if (submitted) {
      setStatus({ tone: "success", text: "Report submitted for review." });
    }
  }

  async function saveQuestionEdit(question) {
    try {
      await questionService.updateQuestion(questionHash, {
        title: editQuestionTitle.trim(),
        content: editQuestionContent.trim(),
      });
      setRequestState((current) => ({
        ...current,
        question: {
          ...question,
          title: editQuestionTitle.trim(),
          content: editQuestionContent.trim(),
        },
      }));
      setIsEditingQuestion(false);
      setQuestionStatus({
        tone: "success",
        text: "Question updated successfully.",
      });
    } catch (error) {
      setQuestionStatus({
        tone: "error",
        text: getErrorMessage(error, "Unable to update question."),
      });
    }
  }

  // Checks the edit first; the save itself (saveQuestionEdit) is unchanged.
  function handleSaveQuestion(question) {
    const errors = validateQuestionEdit({
      title: editQuestionTitle,
      content: editQuestionContent,
    });
    setQuestionEditErrors(errors);
    if (errors.title) return editTitleRef.current?.focus();
    if (errors.content) return editContentRef.current?.focus();
    return saveQuestionEdit(question);
  }

  function cancelQuestionEdit() {
    setQuestionEditErrors({});
    setIsEditingQuestion(false);
  }

  function handleSaveAnswer(answerId) {
    const message = validateAnswerEdit(editAnswerContent);
    setAnswerEditError(message);
    if (message) return editAnswerRef.current?.focus();
    return saveAnswerEdit(answerId);
  }

  function cancelAnswerEdit() {
    setAnswerEditError("");
    setEditingAnswerId(null);
  }

  async function deleteOwnQuestion() {
    setQuestionStatus(null);
    const deleted = await askDialog({
      title: "Delete this question?",
      message:
        "It will be hidden from the forum, but existing answers will be preserved for discussion history.",
      confirmLabel: "Delete question",
      busyLabel: "Deleting...",
      tone: "danger",
      action: async () => {
        try {
          await questionService.deleteQuestion(questionHash);
        } catch (error) {
          throw new Error(
            getErrorMessage(error, "Unable to delete question."),
            { cause: error },
          );
        }
      },
    });
    if (deleted) {
      // In-app navigation; the deleted question's page is replaced in history.
      navigate("/my-questions", { replace: true });
    }
  }

  async function saveAnswerEdit(answerId) {
    // The server trims answers, so send and show the same trimmed text.
    const content = editAnswerContent.trim();
    setAnswersStatus(null);
    try {
      await answerService.updateAnswer(answerId, content);
      setRequestState((current) => ({
        ...current,
        answers: current.answers.map((answer) =>
          answer.id === answerId ? { ...answer, content } : answer,
        ),
      }));
      setEditingAnswerId(null);
      setEditAnswerContent("");
      setAnswersStatus({
        tone: "success",
        text: "Answer updated successfully.",
      });
    } catch (error) {
      setAnswersStatus({
        tone: "error",
        text: getErrorMessage(error, "Unable to update answer."),
      });
    }
  }

  async function deleteOwnAnswer(answerId) {
    setAnswersStatus(null);
    const deleted = await askDialog({
      title: "Delete this answer?",
      message: "It will be hidden from the forum.",
      confirmLabel: "Delete answer",
      busyLabel: "Deleting...",
      tone: "danger",
      action: async () => {
        try {
          await answerService.deleteAnswer(answerId);
        } catch (error) {
          throw new Error(getErrorMessage(error, "Unable to delete answer."), {
            cause: error,
          });
        }
      },
    });
    if (!deleted) return;

    // The answer is gone on the server, so remove it here straight away. If
    // the list cannot be read again afterwards, the screen is still correct.
    setRequestState((current) =>
      current.status === "success"
        ? {
            ...current,
            question: {
              ...current.question,
              answerCount: Math.max(
                0,
                Number(current.question.answerCount ?? current.answers.length) -
                  1,
              ),
            },
            answers: current.answers.filter(
              (answer) => String(answer.id) !== String(answerId),
            ),
            answersMeta: metaWithoutOneItem(current.answersMeta),
          }
        : current,
    );
    setAnswersStatus({ tone: "success", text: "Answer deleted successfully." });

    // Then read the page again; if it is now past the end, step back one page.
    const answersAfterDelete = Math.max(
      0,
      Number(
        requestState.answersMeta?.totalItems ?? requestState.answers.length,
      ) - 1,
    );
    goToAnswersPage(
      Math.min(answersPage, lastPageFor(answersAfterDelete, answersLimit)),
      { replace: true },
    );
    setReloadToken((token) => token + 1);
  }

  if (!isValidHash) {
    return (
      <div className={styles.questionDetails__state}>
        <p className={styles.questionDetails__loadError} role="alert">
          This question link is invalid.
        </p>
        <Link className={styles.questionDetails__returnLink} to="/dashboard">
          Return to the question feed
        </Link>
      </div>
    );
  }

  const currentState = requestState.hash === questionHash ? requestState : null;
  const currentSimilarState =
    similarState.hash === questionHash ? similarState : null;

  if (!currentState || currentState.status === "loading") {
    return (
      <div className={styles.questionDetails__state} role="status">
        Loading question details...
      </div>
    );
  }

  if (currentState.status === "error") {
    return (
      <div className={styles.questionDetails__state}>
        <p className={styles.questionDetails__loadError} role="alert">
          Failed to load question details.
        </p>
        <p className={styles.questionDetails__loadErrorDetail}>
          {currentState.message}
        </p>
        <Link className={styles.questionDetails__returnLink} to="/dashboard">
          Return to Dashboard
        </Link>
      </div>
    );
  }

  const { question, answers, answersMeta, answersError } = currentState;
  // Another page of answers is on its way; the old one stays visible, dimmed.
  const isAnswersLoading = currentState.answersKey !== answersKey;
  const answerCount = Number(question.answerCount ?? answers.length);
  const authorName = getAuthorName(question.author) || "Community member";
  const isOwnQuestion = isAuthoredByUser({ author: question.author }, user);

  return (
    <div className={styles.questionDetails}>
      <Link className={styles.questionDetails__backLink} to="/dashboard">
        <ArrowLeft size={17} aria-hidden />
        Back to feed
      </Link>

      <div className={styles.questionDetails__topGrid}>
        <article className={styles.questionDetails__questionCard}>
          <header className={styles.questionDetails__author}>
            <span className={styles.questionDetails__avatar} aria-hidden>
              {getInitials(question.author) || "?"}
            </span>
            <span className={styles.questionDetails__authorInfo}>
              <span className={styles.questionDetails__authorName}>
                {authorName}
              </span>
              {formatDate(question.createdAt) && (
                <span className={styles.questionDetails__date}>
                  Posted {formatDate(question.createdAt)}
                </span>
              )}
            </span>
          </header>

          {isEditingQuestion ? (
            <form
              className={styles.questionDetails__editForm}
              aria-label="Edit question"
              onSubmit={(event) => {
                event.preventDefault();
                handleSaveQuestion(question);
              }}
              noValidate
            >
              <div className={styles.questionDetails__editField}>
                <label
                  htmlFor={`${editFormId}-title`}
                  className={styles.questionDetails__editLabel}
                >
                  Title
                </label>
                <p
                  id={`${editFormId}-title-help`}
                  className={styles.questionDetails__editHelp}
                >
                  A short, specific summary ({QUESTION_TITLE_MIN} to{" "}
                  {QUESTION_TITLE_MAX} characters).
                </p>
                <input
                  id={`${editFormId}-title`}
                  ref={editTitleRef}
                  className={`${styles.questionDetails__editInput} ${
                    questionEditErrors.title
                      ? styles["questionDetails__editInput--invalid"]
                      : ""
                  }`}
                  value={editQuestionTitle}
                  maxLength={QUESTION_TITLE_MAX}
                  onChange={(event) => {
                    setEditQuestionTitle(event.target.value);
                    setQuestionEditErrors((current) => ({
                      ...current,
                      title: undefined,
                    }));
                  }}
                  aria-invalid={Boolean(questionEditErrors.title)}
                  aria-describedby={`${editFormId}-title-help${
                    questionEditErrors.title ? ` ${editFormId}-title-error` : ""
                  }`}
                />
                {questionEditErrors.title && (
                  <p
                    id={`${editFormId}-title-error`}
                    className={styles.questionDetails__editError}
                    role="alert"
                  >
                    {questionEditErrors.title}
                  </p>
                )}
              </div>

              <div className={styles.questionDetails__editField}>
                <label
                  htmlFor={`${editFormId}-content`}
                  className={styles.questionDetails__editLabel}
                >
                  Details
                </label>
                <p
                  id={`${editFormId}-content-help`}
                  className={styles.questionDetails__editHelp}
                >
                  Describe the problem and what you tried. Markdown is
                  supported (at least {QUESTION_CONTENT_MIN} characters).
                </p>
                <div
                  className={`${styles.questionDetails__editor} ${
                    questionEditErrors.content
                      ? styles["questionDetails__editor--invalid"]
                      : ""
                  }`}
                >
                  <textarea
                    id={`${editFormId}-content`}
                    ref={editContentRef}
                    className={styles.questionDetails__editTextarea}
                    value={editQuestionContent}
                    onChange={(event) => {
                      setEditQuestionContent(event.target.value);
                      setQuestionEditErrors((current) => ({
                        ...current,
                        content: undefined,
                      }));
                    }}
                    aria-invalid={Boolean(questionEditErrors.content)}
                    aria-describedby={`${editFormId}-content-help${
                      questionEditErrors.content
                        ? ` ${editFormId}-content-error`
                        : ""
                    }`}
                  />
                </div>
                {questionEditErrors.content && (
                  <p
                    id={`${editFormId}-content-error`}
                    className={styles.questionDetails__editError}
                    role="alert"
                  >
                    {questionEditErrors.content}
                  </p>
                )}
              </div>

              <div className={styles.questionDetails__editActions}>
                <button
                  type="button"
                  className={styles.questionDetails__editCancel}
                  onClick={cancelQuestionEdit}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={styles.questionDetails__submitAnswer}
                >
                  Save changes
                </button>
              </div>
            </form>
          ) : (
            <>
              <h1 className={styles.questionDetails__title}>
                {question.title}
              </h1>
              <div className={styles.questionDetails__content}>
                <ReactMarkdown>{question.content || ""}</ReactMarkdown>
              </div>
            </>
          )}

          <TranslatePost title={question.title} text={question.content} />
          <footer className={styles.questionDetails__questionActions}>
            {isOwnQuestion && !isEditingQuestion && (
              <>
                <button
                  type="button"
                  className={styles.questionDetails__secondaryButton}
                  onClick={() => {
                    setEditQuestionTitle(question.title);
                    setEditQuestionContent(question.content);
                    setQuestionEditErrors({});
                    setIsEditingQuestion(true);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={styles.questionDetails__secondaryButton}
                  onClick={deleteOwnQuestion}
                >
                  Delete
                </button>
              </>
            )}
            <button
              className={styles.questionDetails__secondaryButton}
              onClick={handleCopyLink}
              type="button"
            >
              {isCopying ? (
                <Check size={15} aria-hidden />
              ) : (
                <Copy size={15} aria-hidden />
              )}
              {isCopying ? "Copied" : "Share"}
            </button>
            <a
              className={styles.questionDetails__secondaryButton}
              href="#answers"
            >
              <MessageSquare size={15} aria-hidden />
              {answerCount} {answerCount === 1 ? "Answer" : "Answers"}
            </a>
            {!isOwnQuestion && (
              <button
                className={styles.questionDetails__secondaryButton}
                onClick={() => handleReport("question", question.id)}
                type="button"
              >
                <Flag size={15} aria-hidden />
                Report
              </button>
            )}
            {copyError && (
              <span className={styles.questionDetails__copyError} role="status">
                {copyError}
              </span>
            )}
            <ActionStatus status={questionStatus} />
          </footer>
        </article>

        <aside
          className={styles.questionDetails__related}
          aria-labelledby="related-questions-title"
        >
          <h2
            className={styles.questionDetails__sectionTitle}
            id="related-questions-title"
          >
            Related Questions
          </h2>
          {!currentSimilarState || currentSimilarState.status === "loading" ? (
            <p className={styles.questionDetails__relatedState} role="status">
              Finding similar questions...
            </p>
          ) : currentSimilarState.status === "error" ? (
            <p
              className={styles.questionDetails__relatedError}
              role="alert"
              title={currentSimilarState.message}
            >
              Related questions are temporarily unavailable.
            </p>
          ) : currentSimilarState.questions.length === 0 ? (
            <p className={styles.questionDetails__relatedState}>
              No similar questions found.
            </p>
          ) : (
            <div className={styles.questionDetails__relatedList}>
              {currentSimilarState.questions.map((similarQuestion) => (
                <Link
                  className={styles.questionDetails__relatedCard}
                  key={similarQuestion.id || similarQuestion.questionHash}
                  to={`/question/${encodeURIComponent(
                    similarQuestion.questionHash,
                  )}`}
                >
                  <span
                    className={styles.questionDetails__relatedQuestionTitle}
                  >
                    {similarQuestion.title}
                  </span>
                  <span className={styles.questionDetails__relatedMeta}>
                    {Number(similarQuestion.answerCount || 0)} answers
                    {similarQuestion.createdAt
                      ? ` · ${formatDate(similarQuestion.createdAt)}`
                      : ""}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </aside>
      </div>

      <section
        className={styles.questionDetails__answers}
        id="answers"
        aria-labelledby="answers-title"
      >
        <h2 className={styles.questionDetails__sectionTitle} id="answers-title">
          Community Answers ({answerCount})
        </h2>
        <ActionStatus status={answersStatus} />
        {answers.length === 0 ? (
          <div className={styles.questionDetails__emptyAnswers} role="status">
            <MessageSquare size={28} aria-hidden />
            <p className={styles.questionDetails__emptyTitle}>
              Be the first to help!
            </p>
            <p className={styles.questionDetails__emptyText}>
              This question is waiting for an expert like you. Share your
              knowledge and help the community.
            </p>
          </div>
        ) : (
          <>
            {answersError && (
              <p className={styles.questionDetails__loadError} role="alert">
                {answersError}
              </p>
            )}
            <div
              className={styles.questionDetails__answerList}
              aria-busy={isAnswersLoading}
            >
              {answers.map((answer) => (
                <article
                  className={styles.questionDetails__answerCard}
                  key={answer.id}
                >
                  <header className={styles.questionDetails__author}>
                    <span
                      className={`${styles.questionDetails__avatar} ${styles["questionDetails__avatar--answer"]}`}
                      aria-hidden
                    >
                      {getInitials(answer.author) || "?"}
                    </span>
                    <span className={styles.questionDetails__authorInfo}>
                      <span className={styles.questionDetails__authorName}>
                        {getAuthorName(answer.author) || "Community member"}
                      </span>
                      <span className={styles.questionDetails__date}>
                        {formatDate(answer.createdAt)}
                      </span>
                    </span>
                  </header>
                  {editingAnswerId === answer.id ? (
                    <form
                      className={styles.questionDetails__editForm}
                      onSubmit={(event) => {
                        event.preventDefault();
                        handleSaveAnswer(answer.id);
                      }}
                      noValidate
                    >
                      <div className={styles.questionDetails__editField}>
                        <label
                          htmlFor={`${editFormId}-answer-${answer.id}`}
                          className={styles.questionDetails__editLabel}
                        >
                          Edit answer
                        </label>
                        <p
                          id={`${editFormId}-answer-${answer.id}-help`}
                          className={styles.questionDetails__editHelp}
                        >
                          Markdown is supported (at least {ANSWER_MIN_LENGTH}{" "}
                          characters).
                        </p>
                        <div
                          className={`${styles.questionDetails__editor} ${
                            answerEditError
                              ? styles["questionDetails__editor--invalid"]
                              : ""
                          }`}
                        >
                          <textarea
                            id={`${editFormId}-answer-${answer.id}`}
                            ref={editAnswerRef}
                            className={styles.questionDetails__editTextarea}
                            value={editAnswerContent}
                            onChange={(event) => {
                              setEditAnswerContent(event.target.value);
                              setAnswerEditError("");
                            }}
                            aria-invalid={Boolean(answerEditError)}
                            aria-describedby={`${editFormId}-answer-${answer.id}-help${
                              answerEditError
                                ? ` ${editFormId}-answer-${answer.id}-error`
                                : ""
                            }`}
                          />
                        </div>
                        {answerEditError && (
                          <p
                            id={`${editFormId}-answer-${answer.id}-error`}
                            className={styles.questionDetails__editError}
                            role="alert"
                          >
                            {answerEditError}
                          </p>
                        )}
                      </div>
                      <div className={styles.questionDetails__editActions}>
                        <button
                          type="button"
                          className={styles.questionDetails__editCancel}
                          onClick={cancelAnswerEdit}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className={styles.questionDetails__submitAnswer}
                        >
                          Save changes
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className={styles.questionDetails__content}>
                      <ReactMarkdown>{answer.content || ""}</ReactMarkdown>
                    </div>
                  )}
                  <TranslatePost text={answer.content} />
                  <footer className={styles.questionDetails__questionActions}>
                    {!isAuthoredByUser({ author: answer.author }, user) && (
                      <button
                        className={styles.questionDetails__secondaryButton}
                        onClick={() => handleReport("answer", answer.id)}
                        type="button"
                      >
                        <Flag size={15} aria-hidden />
                        Report
                      </button>
                    )}
                    {isAuthoredByUser({ author: answer.author }, user) &&
                      editingAnswerId !== answer.id && (
                        <>
                          <button
                            type="button"
                            className={styles.questionDetails__secondaryButton}
                            onClick={() => {
                              setEditingAnswerId(answer.id);
                              setEditAnswerContent(answer.content);
                              setAnswerEditError("");
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className={styles.questionDetails__secondaryButton}
                            onClick={() => deleteOwnAnswer(answer.id)}
                          >
                            Delete
                          </button>
                        </>
                      )}
                  </footer>
                  <AnswerComments answerId={answer.id} />
                </article>
              ))}
            </div>
            <Pagination
              currentPage={answersMeta?.currentPage || answersPage}
              totalPages={answersMeta?.totalPages || 0}
              totalItems={answersMeta?.totalItems || 0}
              limit={answersLimit}
              limitOptions={PAGE_SIZE_OPTIONS}
              isLoading={isAnswersLoading}
              onChange={(nextPage) => goToAnswersPage(nextPage)}
              onLimitChange={(nextLimit) =>
                goToAnswersPage(1, { limit: parseLimit(nextLimit) })
              }
            />
          </>
        )}
      </section>

      <section
        className={styles.questionDetails__answerFormCard}
        aria-labelledby="answer-form-title"
      >
        <h2
          className={styles.questionDetails__sectionTitle}
          id="answer-form-title"
        >
          {isOwnQuestion ? "Your question" : "Contribute an answer"}
        </h2>

        {isOwnQuestion ? (
          <p
            className={styles.questionDetails__ownQuestionNotice}
            role="status"
          >
            You cannot answer your own question. You can still review the
            discussion and related questions.
          </p>
        ) : (
          <>
            {answerSuccess && (
              <p
                className={styles.questionDetails__successMessage}
                role="status"
              >
                {answerSuccess}
              </p>
            )}
            {answerError && (
              <p className={styles.questionDetails__formError} role="alert">
                {answerError}
              </p>
            )}

            <form
              className={styles.questionDetails__answerForm}
              onSubmit={handleAnswerSubmit}
              noValidate
            >
              <div className={styles.questionDetails__editor}>
                <div className={styles.questionDetails__toolbar}>
                  <div
                    className={styles.questionDetails__toolbarActions}
                    role="group"
                    aria-label="Answer Markdown formatting"
                  >
                    <button
                      aria-label="Bold selected text"
                      className={styles.questionDetails__toolbarButton}
                      disabled={isSubmitting}
                      onClick={() => insertMarkdown("**")}
                      title="Bold"
                      type="button"
                    >
                      <Bold size={16} aria-hidden />
                    </button>
                    <button
                      aria-label="Italicize selected text"
                      className={styles.questionDetails__toolbarButton}
                      disabled={isSubmitting}
                      onClick={() => insertMarkdown("*")}
                      title="Italic"
                      type="button"
                    >
                      <Italic size={16} aria-hidden />
                    </button>
                    <button
                      aria-label="Format selected text as code"
                      className={styles.questionDetails__toolbarButton}
                      disabled={isSubmitting}
                      onClick={() => insertMarkdown("`")}
                      title="Code"
                      type="button"
                    >
                      <Code2 size={16} aria-hidden />
                    </button>
                    <button
                      aria-label="Insert a Markdown link"
                      className={styles.questionDetails__toolbarButton}
                      disabled={isSubmitting}
                      onClick={() => insertMarkdown("[", "](url)")}
                      title="Link"
                      type="button"
                    >
                      <Link2 size={16} aria-hidden />
                    </button>
                  </div>
                  <span
                    className={styles.questionDetails__characterCount}
                    aria-live="polite"
                  >
                    {answerDraft.length} characters
                  </span>
                </div>
                <textarea
                  aria-label="Your answer"
                  className={styles.questionDetails__answerTextarea}
                  disabled={isSubmitting}
                  onChange={(event) => updateAnswerDraft(event.target.value)}
                  placeholder="Type your answer here... You can use Markdown to format your code!"
                  ref={answerInputRef}
                  rows={9}
                  value={answerDraft}
                />
              </div>

              {answerFitState?.status === "loading" && (
                <p className={styles.questionDetails__fitLoading} role="status">
                  Checking whether your answer addresses this question...
                </p>
              )}
              {answerFitState?.status === "error" && (
                <p className={styles.questionDetails__fitError} role="alert">
                  {answerFitState.message}
                </p>
              )}
              {answerFitState?.status === "success" && (
                <div
                  className={styles.questionDetails__fitResult}
                  role="status"
                  aria-live="polite"
                >
                  <strong
                    className={`${styles.questionDetails__fitLevel} ${
                      styles[
                        `questionDetails__fitLevel--${answerFitState.evaluation.level}`
                      ]
                    }`}
                  >
                    {answerFitState.evaluation.level} fit
                  </strong>
                  <span>{answerFitState.evaluation.note}</span>
                </div>
              )}

              <div className={styles.questionDetails__answerFormActions}>
                <div className={styles.questionDetails__fitActions}>
                  <button
                    className={styles.questionDetails__fitButton}
                    disabled={
                      isSubmitting || answerFitState?.status === "loading"
                    }
                    onClick={handleAnswerFit}
                    type="button"
                  >
                    <Sparkles size={16} aria-hidden />
                    {answerFitState?.status === "loading"
                      ? "Checking..."
                      : "Check draft fit"}
                  </button>
                  <p className={styles.questionDetails__fitHint}>
                    Relevance only, not grading. You need at least 20
                    characters.
                  </p>
                </div>
                <button
                  className={styles.questionDetails__submitAnswer}
                  disabled={isSubmitting}
                  type="submit"
                >
                  {isSubmitting ? (
                    "Posting..."
                  ) : (
                    <>
                      Post Your Answer
                      <Send size={15} aria-hidden />
                    </>
                  )}
                </button>
              </div>
            </form>
          </>
        )}
      </section>

      {dialog}
    </div>
  );
}
