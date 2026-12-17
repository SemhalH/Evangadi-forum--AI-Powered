import { useEffect, useState } from "react";
import { MessageSquare, Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { timeAgo } from "../../lib/utils";
import Pagination from "../../components/Pagination/Pagination.jsx";
import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  parseLimit,
} from "../../lib/pagination.js";
import { questionService } from "../../services/question/question.service.js";
import pageStates from "../../styles/pageStates.module.css";
import styles from "./MyQuestions.module.css";


function getErrorMessage(error) {
  return (
    error?.response?.data?.msg ||
    error?.response?.data?.message ||
    error?.message ||
    "Unable to load your questions. Please try again."
  );
}

function getInitials(author) {
  return [author?.firstName, author?.lastName]
    .filter(Boolean)
    .map((name) => name.trim().charAt(0))
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function getExcerpt(content) {
  return typeof content === "string" ? content.replace(/\s+/g, " ").trim() : "";
}

export default function MyQuestions() {
  const { user } = useAuth();
  const userKey = user?.id == null ? null : String(user.id);
  // The chosen page belongs to one signed-in user; a different user starts at
  // page 1 (derived here, so no effect has to reset it).
  const [pager, setPager] = useState({
    userKey,
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
  });
  const ownPager =
    pager.userKey === userKey
      ? pager
      : { userKey, page: 1, limit: DEFAULT_PAGE_SIZE };
  const { page, limit } = ownPager;
  const [requestState, setRequestState] = useState(null);
  const requestKey = `${userKey}:${page}:${limit}`;

  useEffect(() => {
    if (userKey === null) return undefined;

    let isCurrentRequest = true;

    questionService
      .getQuestions({ mine: true, page, limit })
      .then((response) => {
        if (!Array.isArray(response?.data)) {
          throw new Error(
            "The server returned an unexpected question response.",
          );
        }

        if (isCurrentRequest) {
          const currentPage = Number(response?.meta?.currentPage || page);
          setRequestState({
            key: requestKey,
            userKey,
            status: "success",
            data: response.data,
            meta: response?.meta || null,
          });
          if (currentPage !== page) {
            setPager({ userKey, page: currentPage, limit });
          }
        }
      })
      .catch((error) => {
        if (isCurrentRequest) {
          setRequestState({
            key: requestKey,
            userKey,
            status: "error",
            message: getErrorMessage(error),
          });
        }
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [page, limit, userKey, requestKey]);

  const currentResult = requestState?.userKey === userKey ? requestState : null;
  const isLoading = userKey !== null && currentResult === null;
  // Changing page keeps the old list on screen (dimmed) until the new one arrives.
  const isFetching = currentResult !== null && currentResult.key !== requestKey;
  const errorMessage =
    userKey === null
      ? "Unable to identify the signed-in user."
      : currentResult?.status === "error"
        ? currentResult.message
        : null;
  const questions =
    currentResult?.status === "success" ? currentResult.data : [];
  const paginationMeta =
    currentResult?.status === "success" ? currentResult.meta : null;

  return (
    <div className={styles.myQuestions}>
      <section
        className={styles.myQuestions__hero}
        aria-labelledby="my-questions-title"
      >
        <div className={styles.myQuestions__heroCopy}>
          <p className={styles.myQuestions__eyebrow}>Your workspace</p>
          <h1 className={styles.myQuestions__title} id="my-questions-title">
            Your topics
          </h1>
          <p className={styles.myQuestions__description}>
            Only questions you created. Open one to read answers or add
            follow-ups. Rows use the same left accent as your threads on Home.
          </p>
        </div>
        <Link className={styles.myQuestions__newQuestion} to="/questions/ask">
          <Plus size={18} aria-hidden />
          New question
        </Link>
      </section>

      {isLoading ? (
        <section className={styles.myQuestions__statePanel} role="status">
          <div
            className={`${pageStates.pageStates__message} ${pageStates["pageStates__message--loading"]} ${styles.myQuestions__stateMessage}`}
          >
            Loading your questions...
          </div>
        </section>
      ) : errorMessage ? (
        <section className={styles.myQuestions__statePanel}>
          <div
            className={`${pageStates.pageStates__message} ${pageStates["pageStates__message--error"]} ${styles.myQuestions__stateMessage}`}
            role="alert"
          >
            Failed to load your questions. {errorMessage}
          </div>
        </section>
      ) : questions.length === 0 ? (
        <section className={styles.myQuestions__statePanel} role="status">
          <div
            className={`${pageStates.pageStates__message} ${pageStates["pageStates__message--empty"]} ${styles.myQuestions__stateMessage}`}
          >
            You have not asked any questions yet. Start a thread for the
            community.
          </div>
          <Link className={styles.myQuestions__emptyAction} to="/questions/ask">
            <Plus size={16} aria-hidden />
            Ask your first question
          </Link>
        </section>
      ) : (
        <>
          <ul className={styles.myQuestions__list} aria-busy={isFetching}>
            {questions.map((question) => {
              const answerCount = Number(question.answerCount || 0);
              const excerpt = getExcerpt(question.content);
              const postedTime = timeAgo(question.createdAt);

              return (
                <li key={question.id || question.questionHash}>
                  <Link
                    className={styles.myQuestions__question}
                    to={`/question/${encodeURIComponent(question.questionHash)}`}
                  >
                    <span className={styles.myQuestions__avatar} aria-hidden>
                      {getInitials(question.author) || "?"}
                    </span>
                    <span className={styles.myQuestions__questionBody}>
                      <span className={styles.myQuestions__questionHeading}>
                        <span className={styles.myQuestions__questionTitle}>
                          {question.title}
                        </span>
                        <span className={styles.myQuestions__yoursBadge}>
                          Yours
                        </span>
                      </span>
                      {excerpt && (
                        <span className={styles.myQuestions__excerpt}>
                          {excerpt}
                        </span>
                      )}
                      <span className={styles.myQuestions__meta}>
                        <span className={styles.myQuestions__answerCount}>
                          <MessageSquare size={13} aria-hidden />
                          {answerCount}{" "}
                          {answerCount === 1 ? "reply" : "replies"}
                        </span>
                        {postedTime && <span>{postedTime} by You</span>}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <Pagination
            currentPage={paginationMeta?.currentPage || page}
            totalPages={paginationMeta?.totalPages || 0}
            totalItems={paginationMeta?.totalItems || 0}
            limit={limit}
            limitOptions={PAGE_SIZE_OPTIONS}
            isLoading={isFetching}
            onChange={(nextPage) =>
              setPager({ userKey, page: nextPage, limit })
            }
            onLimitChange={(nextLimit) =>
              setPager({
                userKey,
                page: 1,
                limit: parseLimit(nextLimit),
              })
            }
          />
        </>
      )}
    </div>
  );
}
