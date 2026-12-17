/**
 * Dashboard: default home after login; question list, quick actions, URL-driven search.
 * Data: `questionService` (keyword `q`, semantic `semantic`, or full list).
 */

import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { BookOpen, Library, MessageSquare, PenSquare } from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import Pagination from "../../components/Pagination/Pagination.jsx";
import {
  PAGE_SIZE_OPTIONS,
  parseLimit,
  parsePage,
  withPageParams,
} from "../../lib/pagination.js";
import { questionService } from "../../services/question/question.service";
import { isAuthoredByUser, timeAgo } from "../../lib/utils";
import ui from "../../styles/pageStates.module.css";
import styles from "./Dashboard.module.css";

/** Forum shortcuts shown above the feed statistics (paths must match `App.jsx`). */
const QUICK_ACTIONS = [
  {
    to: "/questions/ask",
    icon: PenSquare,
    title: "New question",
    description: "Share context, errors, and what you already tried",
  },
  {
    to: "/my-questions",
    icon: Library,
    title: "Your topics",
    description: "Filtered list of threads you authored",
  },
  {
    to: "/rag-documents",
    icon: BookOpen,
    title: "Knowledge base",
    description:
      "Course library, uploads, and retrieval-backed context for threads",
  },
];

/** Initials for the avatar bubble, e.g. "Abebe Kebede" -> "AK". */
function getInitials(author) {
  const first = author?.firstName?.trim()?.[0] ?? "";
  const last = author?.lastName?.trim()?.[0] ?? "";
  return (first + last).toUpperCase() || "?";
}

/** Stable hue from the author id so each person keeps the same avatar color. */
function avatarColor(author) {
  const seed = String(author?.id ?? author?.firstName ?? "0");
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  // Golden-angle spread keeps neighbouring ids visibly different.
  return `hsl(${Math.round(hash * 137.508) % 360}, 70%, 75%)`;
}

function QuestionCard({ question, isMine }) {
  const { author, answerCount = 0 } = question;
  const authorName = isMine
    ? "You"
    : [author?.firstName, author?.lastName].filter(Boolean).join(" ") ||
      "Unknown";

  return (
    <li>
      <Link
        to={`/question/${encodeURIComponent(question.questionHash)}`}
        className={`${styles.card} ${isMine ? styles["card--mine"] : ""}`}
      >
        <span
          className={styles.card__avatar}
          style={{ backgroundColor: avatarColor(author) }}
          aria-hidden
        >
          {getInitials(author)}
        </span>
        <span className={styles.card__body}>
          <span className={styles.card__top}>
            <span className={styles.card__title}>{question.title}</span>
            {isMine && <span className={styles.card__badge}>Yours</span>}
          </span>
          <span className={styles.card__excerpt}>{question.content}</span>
          <span className={styles.card__meta}>
            <span className={styles.card__replies}>
              <MessageSquare size={12} aria-hidden />
              {answerCount} {answerCount === 1 ? "reply" : "replies"}
            </span>
            <span>
              {timeAgo(question.createdAt)} by {authorName}
            </span>
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Quick-action links wait this long so the click pop is seen before the page changes. */
const NAV_DELAY_MS = 320;
export default function Dashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();

  // Card "pop + icon twist" on click. Cleared when the animation ends.
  const [popped, setPopped] = useState(null);
  const navTimer = useRef(null);
  useEffect(() => () => clearTimeout(navTimer.current), []);
  const pop = useCallback((key) => setPopped((cur) => cur ?? key), []);
  const endPop = (e) => {
    if (e.target === e.currentTarget) setPopped(null);
  };
  const handleActionClick = (e, to, key) => {
    const modified = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
    if (e.defaultPrevented || e.button !== 0 || modified) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduced) return; // let the link navigate straight away
    e.preventDefault();
    if (navTimer.current) return; // already on its way
    pop(key);
    navTimer.current = setTimeout(() => {
      navTimer.current = null;
      navigate(to);
    }, NAV_DELAY_MS);
  };
  const [searchParams, setSearchParams] = useSearchParams();
  const keyword = searchParams.get("q")?.trim() || "";
  const semantic = searchParams.get("semantic")?.trim() || "";
  const page = parsePage(searchParams.get("page"));
  const limit = parseLimit(searchParams.get("limit"));
  const isSearching = Boolean(keyword || semantic);

  // One result per request key; loading is derived (no setState in the effect body).
  const requestKey = `${semantic ? "semantic" : "keyword"}:${semantic || keyword}:page=${page}:limit=${limit}`;
  const activeFiltersRef = useRef(`${semantic}|${keyword}`);
  const filtersKey = `${semantic}|${keyword}`;
  const [result, setResult] = useState({
    key: null,
    filters: null,
    questions: [],
    meta: null,
    error: "",
  });
  const isLoading = result.key !== requestKey;
  const questions = useMemo(
    () => (isLoading ? [] : result.questions),
    [isLoading, result.questions],
  );
  // The last known page info stays while the next page loads, so the controls
  // do not vanish and come back (they show "Loading…" and are disabled).
  // Only for the same search; a different search starts without controls.
  const paginationMeta = result.filters === filtersKey ? result.meta : null;
  // Totals for the whole feed (all pages), not just the page on screen.
  const summary = paginationMeta?.summary ?? null;
  const error = isLoading ? "" : result.error;

  // A click on a page adds a history entry. Corrections made on the user's
  // behalf (a page past the end, a new search) replace the current entry, so
  // the Back button never lands on an address that is corrected again.
  const setPageParam = useCallback(
    (nextPage, { replace = false } = {}) => {
      setSearchParams(withPageParams(searchParams, { page: nextPage }), {
        replace,
      });
    },
    [searchParams, setSearchParams],
  );

  const setLimitParam = useCallback(
    (nextLimit) => {
      setSearchParams(
        withPageParams(searchParams, {
          page: 1,
          limit: parseLimit(nextLimit),
        }),
      );
    },
    [searchParams, setSearchParams],
  );

  // Reset page when search filters change so every new filter starts from page 1.
  useEffect(() => {
    const activeFilters = `${semantic}|${keyword}`;
    if (activeFiltersRef.current === activeFilters) return;
    activeFiltersRef.current = activeFilters;
    if (page !== 1) {
      setPageParam(1, { replace: true });
    }
  }, [keyword, semantic, page, setPageParam]);

  // Refetch whenever the URL search changes; ignore stale responses.
  useEffect(() => {
    let cancelled = false;

    const request = semantic
      ? questionService.searchQuestionsSemantic(semantic, {
          page,
          limit,
        })
      : questionService.getQuestions({
          search: keyword,
          page,
          limit,
        });

    request
      .then((payload) => {
        if (cancelled) return;

        setResult({
          key: requestKey,
          filters: `${semantic}|${keyword}`,
          questions: payload?.data || [],
          meta: payload?.meta || null,
          error: "",
        });

        const serverPage = payload?.meta?.currentPage;
        if (Number.isInteger(serverPage) && serverPage !== page) {
          setPageParam(serverPage, { replace: true });
        }
      })
      .catch((err) => {
        if (!cancelled)
          setResult({
            key: requestKey,
            filters: `${semantic}|${keyword}`,
            questions: [],
            meta: null,
            // Semantic errors carry useful hints (e.g. minimum length); list errors stay generic.
            error: (semantic && err.message) || "Failed to load questions.",
          });
      });

    return () => {
      cancelled = true;
    };
  }, [keyword, semantic, page, limit, requestKey, setPageParam]);

  const stats = useMemo(
    () =>
      summary ?? {
        questions: questions.length,
        replies: questions.reduce((sum, q) => sum + (q.answerCount || 0), 0),
        unanswered: questions.filter((q) => !q.answerCount).length,
        yours: questions.filter((q) => isAuthoredByUser(q, user)).length,
      },
    [summary, questions, user],
  );

  // Computed from the questions the API returned for this feed (no fixed numbers).
  const statTiles = [
    { label: "Questions", value: stats.questions },
    { label: "Replies", value: stats.replies },
    { label: "Unanswered", value: stats.unanswered },
    { label: "Yours", value: stats.yours },
  ];

  const firstName = user?.firstName?.trim();
  const welcomeLine = firstName
    ? `Good to see you, ${firstName}.`
    : "Welcome to the forum.";

  let feedBadge = "Newest threads";
  let feedSubtitle = "Your threads use a slim left accent in this list.";
  if (semantic) {
    feedBadge = "AI matches";
    feedSubtitle = `Questions conceptually similar to “${semantic}”.`;
  } else if (keyword) {
    feedBadge = "Search results";
    feedSubtitle = `Questions matching “${keyword}”.`;
  }

  let feedContent;
  if (isLoading) {
    feedContent = (
      <div
        className={`${ui.pageStates__message} ${ui["pageStates__message--loading"]}`}
      >
        Loading recent questions...
      </div>
    );
  } else if (error) {
    feedContent = (
      <div className={styles.feed__state}>
        <div
          role="alert"
          className={`${ui.pageStates__message} ${ui["pageStates__message--error"]}`}
        >
          {error}
        </div>
      </div>
    );
  } else if (questions.length === 0) {
    feedContent = (
      <div className={styles.feed__state}>
        <div
          className={`${ui.pageStates__message} ${ui["pageStates__message--empty"]}`}
        >
          {isSearching
            ? "No questions found. Try different words or another search mode."
            : "No questions found. Be the first to ask!"}
        </div>
      </div>
    );
  } else {
    feedContent = (
      <ul className={styles.list}>
        {questions.map((q) => (
          <QuestionCard
            key={q.questionHash || q.id}
            question={q}
            isMine={isAuthoredByUser(q, user)}
          />
        ))}
      </ul>
    );
  }

  return (
    <div className={styles.dashboard}>
      <section className={`${styles.hero} ${styles.glass} ${styles.glassBlur}`}>
        <p className={styles.hero__eyebrow}>Forum home</p>
        <h1 className={styles.hero__title}>{welcomeLine}</h1>
        <p className={styles.hero__lead}>
          Start a topic, revisit your own threads, or skim the live feed. Search
          above works from any page once you are back on Home.
        </p>

        {/* 1. Forum shortcuts, always first. */}
        <nav className={styles.shortcuts} aria-label="Forum actions">
          {QUICK_ACTIONS.map(({ to, icon, title, description }) => (
            <Link
              key={to}
              to={to}
              className={`${styles.shortcut} ${
                popped === to ? styles.popped : ""
              }`}
              onClick={(e) => handleActionClick(e, to, to)}
              onAnimationEnd={endPop}
            >
              <span className={styles.shortcut__icon} aria-hidden>
                {createElement(icon, { size: 20 })}
              </span>
              <span className={styles.shortcut__copy}>
                <span className={styles.shortcut__title}>{title}</span>
                <span className={styles.shortcut__description}>
                  {description}
                </span>
              </span>
            </Link>
          ))}
        </nav>

        {/* 2. Feed statistics below the shortcuts (hidden while searching). */}
        {!isSearching &&
          (isLoading && !summary
            ? !error && (
                <p className={styles.hero__note} role="status">
                  Loading snapshot for the list below...
                </p>
              )
            : !error && (
                <div className={styles.snapshot}>
                  <p className={styles.hero__note}>
                    Figures below cover every question in this feed, not only
                    the page shown.
                  </p>
                  <dl className={styles.stats} data-home-stats>
                    {statTiles.map(({ label, value }) => (
                      <div
                        className={styles.stat}
                        key={label}
                        data-stat={label}
                      >
                        <dt className={styles.stat__label}>{label}</dt>
                        <dd className={styles.stat__value} data-stat-value>
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
      </section>

      <section
        className={`${styles.feed} ${styles.glass} ${styles.glassBlur}`}
        aria-live="polite"
      >
        <header className={styles.feed__header}>
          <div>
            <h2 className={styles.feed__title}>Discussion feed</h2>
            <p className={styles.feed__subtitle}>{feedSubtitle}</p>
          </div>
          <span className={styles.feed__badge}>{feedBadge}</span>
        </header>
        {feedContent}
        <Pagination
          currentPage={paginationMeta?.currentPage || page}
          totalPages={paginationMeta?.totalPages || 0}
          totalItems={paginationMeta?.totalItems || 0}
          limit={limit}
          limitOptions={PAGE_SIZE_OPTIONS}
          isLoading={isLoading}
          onChange={setPageParam}
          onLimitChange={setLimitParam}
        />
      </section>
    </div>
  );
}
