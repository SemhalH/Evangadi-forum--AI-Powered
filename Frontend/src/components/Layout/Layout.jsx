import { useEffect, useState, useSyncExternalStore } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { MessageSquare } from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import { adminHeading } from "./adminHeading.js";
import Navbar from "../Navbar/Navbar.jsx";
import Sidebar from "../Sidebar/Sidebar.jsx";
import Chat from "../../pages/Chat/Chat.jsx";
import styles from "./Layout.module.css";

/** Below this width the sidebar becomes a slide-in drawer (keep in sync with the CSS). */
const MOBILE_QUERY = "(max-width: 767px)";
const COLLAPSED_KEY = "sidebar-collapsed";

/** Footer shortcuts: same destinations as the reference app footer. */
const FOOTER_LINKS = [
  { label: "Home", to: "/dashboard" },
  { label: "Your topics", to: "/my-questions" },
  { label: "Ask a question", to: "/questions/ask" },
  { label: "Public overview", to: "/" },
];

function readCollapsed() {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false; // storage unavailable (private mode, etc.)
  }
}

function useIsMobile() {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(MOBILE_QUERY);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(MOBILE_QUERY).matches,
    () => false,
  );
}

/**
 * Authenticated shell: fixed sidebar + scrollable main column + footer.
 * Add new `pathname` branches below when you introduce more protected routes.
 */
export default function Layout() {
  const location = useLocation();
  const { user, logout } = useAuth();

  // The dashboard runs edge to edge; other pages keep the capped content width.
  const isWide = location.pathname === "/dashboard";

  // Desktop: collapse to an icon rail (remembered). Phone: slide-in drawer.
  const isMobile = useIsMobile();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerOpen = isMobile && mobileOpen;
  const sidebarExpanded = isMobile ? drawerOpen : !collapsed;

  const toggleSidebar = () => {
    if (isMobile) {
      setMobileOpen((open) => !open);
      return;
    }
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      // ignore: the preference just won't persist
    }
  };
  const closeDrawer = () => setMobileOpen(false);

  // Escape closes the drawer.
  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  /** Navbar title: keep in sync with routes in `App.jsx`. */
  const getTitle = () => {
    const path = location.pathname;
    if (path === "/dashboard") return "Home";
    if (path === "/my-questions") return "Your topics";
    if (path === "/questions/ask") return "Ask a question";
    if (path.startsWith("/question/")) return "Discussion";
    if (path === "/rag-documents") return "Knowledge base";
    if (path === "/admin") return adminHeading(user?.role).title;
    if (path === "/profile") return "Profile";
    return "Forum";
  };

  /** One-line context under the title (helps students orient on each screen). */
  const getSubtitle = () => {
    const path = location.pathname;
    if (path === "/dashboard")
      return "Browse the feed, search by keyword, or run AI similarity search.";
    if (path === "/my-questions")
      return "Questions you have posted. Open any thread to read replies or edit context.";
    if (path === "/questions/ask")
      return "A clear title and reproducible steps get faster, more accurate answers.";
    if (path.startsWith("/question/"))
      return "Read the thread, review related topics, and reply with markdown if you can help.";
    if (path === "/rag-documents")
      return "Private PDF library: reader, semantic search, and AI answers with citations per document.";
    if (path === "/admin") return adminHeading(user?.role).subtitle;
    if (path === "/profile")
      return "View your community activity and update your public profile details.";
    return "";
  };

  return (
    <div
      className={`${styles.layout} ${
        collapsed ? styles["layout--collapsed"] : ""
      } ${isWide ? styles["layout--wide"] : ""}`}
    >
      <Sidebar
        collapsed={collapsed}
        mobileOpen={drawerOpen}
        onNavigate={closeDrawer}
        onClose={closeDrawer}
        onToggle={toggleSidebar}
      />
      {drawerOpen && (
        <div
          className={styles.layout__backdrop}
          onClick={closeDrawer}
          aria-hidden
        />
      )}
      <div className={styles.layout__content}>
        <Navbar
          title={getTitle()}
          subtitle={getSubtitle()}
          user={user}
          onLogout={logout}
          onToggleSidebar={toggleSidebar}
          sidebarExpanded={sidebarExpanded}
        />
        <main className={styles.layout__main}>
          <div className={styles.layout__mainInner}>
            <Outlet />
          </div>
        </main>

        <footer className={styles.layout__footer}>
          <div className={styles["layout__footer-content"]}>
            <div className={styles["layout__footer-branding"]}>
              <span className={styles["layout__footer-logo"]} aria-hidden>
                <MessageSquare size={12} />
              </span>
              <h4 className={styles["layout__footer-title"]}>Evangadi Forum</h4>
              <span className={styles["layout__footer-copyright"]}>
                © 2026 · For educational use
              </span>
              <p className={styles["layout__footer-tagline"]}>
                Technical Q&A, peer feedback and AI-assisted search for Evangadi
                learners.
              </p>
            </div>
            <nav
              className={styles["layout__footer-nav"]}
              aria-label="Footer links"
            >
              {FOOTER_LINKS.map(({ label, to }) => (
                <Link
                  key={to}
                  to={to}
                  className={styles["layout__footer-link"]}
                >
                  {label}
                </Link>
              ))}
            </nav>
          </div>
        </footer>
      </div>
      <Chat />
    </div>
  );
}
