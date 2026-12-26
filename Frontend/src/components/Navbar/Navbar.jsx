import { useState, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { Search, LogOut, Sparkles, PanelLeft, Type } from "lucide-react";
import { avatarSource } from "../../lib/userDisplay.js";
import styles from "./Navbar.module.css";

const MIN_SEMANTIC_LENGTH = 5;
const DEBOUNCE_MS = 500;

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
  const urlTerm = isDashboard
    ? urlParams.get("semantic") || urlParams.get("q") || ""
    : "";

  const urlKey = `${location.pathname}${location.search}`;

  const [draft, setDraft] = useState(null);
  const [searchMode, setSearchMode] = useState("keyword");

  const activeDraft = draft?.urlKey === urlKey ? draft.value : null;
  const searchTerm = activeDraft ?? urlTerm;

  // Keep the selected mode synchronized with the URL.
  useEffect(() => {
    setSearchMode(semanticInUrl ? "semantic" : "keyword");
  }, [semanticInUrl]);

  // Update the search input.
  const setSearchTerm = (value) => {
    setDraft({ urlKey, value });
  };

  // Debounced search using the selected search mode.
  useEffect(() => {
    if (activeDraft === null) return undefined;

    const trimmed = activeDraft.trim();

    const timer = setTimeout(() => {
      if (!trimmed) {
        if (isDashboard) {
          navigate("/dashboard", { replace: true });
        }
        return;
      }

      if (searchMode === "semantic" && trimmed.length < MIN_SEMANTIC_LENGTH) {
        return;
      }

      const param = searchMode === "semantic" ? "semantic" : "q";

      navigate(`/dashboard?${param}=${encodeURIComponent(trimmed)}`, {
        replace: isDashboard,
      });
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [activeDraft, searchMode, isDashboard, navigate]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();

    const term = searchTerm.trim();
    if (!term) return;

    if (searchMode === "semantic" && term.length < MIN_SEMANTIC_LENGTH) {
      return;
    }

    const param = searchMode === "semantic" ? "semantic" : "q";

    navigate(`/dashboard?${param}=${encodeURIComponent(term)}`);
  };

  const handleModeChange = (mode) => {
    setSearchMode(mode);

    const term = searchTerm.trim();

    if (!term) return;

    if (mode === "semantic" && term.length < MIN_SEMANTIC_LENGTH) {
      return;
    }

    const param = mode === "semantic" ? "semantic" : "q";

    navigate(`/dashboard?${param}=${encodeURIComponent(term)}`);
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
          placeholder="Search questions..."
          className={styles["navbar__search-input"]}
          aria-label="Search questions"
        />

        <button
          type="button"
          onClick={() => handleModeChange("keyword")}
          className={styles["navbar__semantic-button"]}
          aria-pressed={searchMode === "keyword"}
          title="Search by matching keywords"
        >
          <Type size={14} />
          <span>Keyword</span>
        </button>

        <button
          type="button"
          onClick={() => handleModeChange("semantic")}
          className={styles["navbar__semantic-button"]}
          aria-pressed={searchMode === "semantic"}
          disabled={searchTerm.trim().length < MIN_SEMANTIC_LENGTH}
          title="Search by meaning using AI"
        >
          <Sparkles size={14} />
          <span>Semantic</span>
        </button>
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
