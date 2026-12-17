import { useState, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { Search, LogOut, Sparkles, PanelLeft } from "lucide-react";
import { avatarSource } from "../../lib/userDisplay.js";
import styles from "./Navbar.module.css";

/** The backend rejects semantic queries shorter than this (GET /api/questions/search). */
const MIN_SEMANTIC_LENGTH = 5;

/**
 * Top bar: page title, debounced text search → `/dashboard?q=…`, optional AI semantic search.
 * Search state is driven by the URL on the dashboard so bookmarks and refresh keep context.
 */
export default function Navbar({
  title,
  subtitle,
  user,
  onLogout,
  onToggleSidebar,
  sidebarExpanded = true,
}) {
  const navigate = useNavigate();
  const location = useLocation();

  const isDashboard = location.pathname === "/dashboard";
  const urlParams = new URLSearchParams(location.search);
  const semanticInUrl = isDashboard && Boolean(urlParams.get("semantic"));
  // The URL is the source of truth for the search box on the dashboard.
  const urlTerm = isDashboard
    ? urlParams.get("q") || urlParams.get("semantic") || ""
    : "";
  const urlKey = `${location.pathname}${location.search}`;

  // What the user is typing. It belongs to the URL it was typed on, so any
  // navigation (search, AI search, leaving the page) discards it automatically.
  const [draft, setDraft] = useState(null);
  const activeDraft = draft?.urlKey === urlKey ? draft.value : null;
  const searchTerm = activeDraft ?? urlTerm;
  const setSearchTerm = (value) => setDraft({ urlKey, value });

  // Debounced keyword search: updates `?q=` on the dashboard (500ms quiet period).
  // Only runs for typed input, so restoring a URL never rewrites it.
  useEffect(() => {
    if (activeDraft === null) return undefined;

    const delayDebounceFn = setTimeout(() => {
      if (activeDraft.trim() !== "") {
        navigate(`/dashboard?q=${encodeURIComponent(activeDraft)}`, {
          replace: isDashboard,
        });
      } else if (isDashboard && !semanticInUrl) {
        navigate("/dashboard", { replace: true });
      }
    }, 500);

    return () => clearTimeout(delayDebounceFn);
  }, [activeDraft, isDashboard, semanticInUrl, navigate]);

  const handleSemanticSearch = (e) => {
    e.preventDefault();
    if (searchTerm.trim().length >= MIN_SEMANTIC_LENGTH) {
      navigate(`/dashboard?semantic=${encodeURIComponent(searchTerm)}`);
    }
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    if (searchTerm.trim()) {
      navigate(`/dashboard?q=${encodeURIComponent(searchTerm)}`);
    }
  };

  return (
    <header className={styles.navbar} data-translator-anchor>
      <div className={styles.navbar__lead}>
        {onToggleSidebar && (
          <button
            type="button"
            className={styles.navbar__menu}
            onClick={onToggleSidebar}
            aria-label="Toggle sidebar"
            aria-expanded={sidebarExpanded}
            aria-controls="app-sidebar"
          >
            <PanelLeft size={20} />
          </button>
        )}
        <div className={styles.navbar__titleBlock}>
          <h2 className={styles.navbar__pageTitle}>{title}</h2>
          {subtitle ? (
            <p className={styles.navbar__pageSubtitle}>{subtitle}</p>
          ) : null}
        </div>
      </div>

      <form className={styles.navbar__search} onSubmit={handleSearchSubmit}>
        <div className={styles["navbar__search-icon"]}>
          <Search size={16} />
        </div>
        <input
          id="search"
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Search questions by keyword…"
          className={styles["navbar__search-input"]}
          aria-label="Search questions by keyword"
        />
        {searchTerm.trim().length >= MIN_SEMANTIC_LENGTH && (
          <button
            type="button"
            onClick={handleSemanticSearch}
            className={styles["navbar__semantic-button"]}
            title="Use AI Semantic Search"
          >
            <Sparkles size={14} />
            <span className={styles["navbar__semantic-text"]}>AI Search</span>
          </button>
        )}
      </form>

      <div className={styles.navbar__actions}>
        <button
          type="button"
          className={styles.navbar__user}
          onClick={() => navigate("/profile")}
          aria-label="Open your profile"
          title="Open profile"
        >
          <span className={styles["navbar__user-name"]}>
            {user ? `${user.firstName} ${user.lastName}` : "Guest"}
          </span>
          <div className={styles["navbar__user-avatar"]}>
            <img
              src={avatarSource(user)}
              alt="avatar"
              referrerPolicy="no-referrer"
            />
          </div>
        </button>
        {user && (
          <button
            type="button"
            className={styles.navbar__logout}
            onClick={onLogout}
            aria-label="Logout"
            title="Logout"
          >
            <LogOut size={20} />
          </button>
        )}
      </div>
    </header>
  );
}
