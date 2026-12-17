import { NavLink, useNavigate } from "react-router-dom";
import {
  LayoutDashboard,
  MessageSquare,
  FileText,
  Plus,
  X,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import { avatarSource, roleLabel } from "../../lib/userDisplay.js";
import styles from "./Sidebar.module.css";

/**
 * Primary navigation: paths must match `App.jsx` routes.
 * Add rows here when you ship new sections (e.g. Admin, Bookmarks).
 */
const NAV_ITEMS = [
  { icon: LayoutDashboard, label: "Home", path: "/dashboard" },
  { icon: MessageSquare, label: "Your Topics", path: "/my-questions" },
  { icon: FileText, label: "Knowledge Base", path: "/rag-documents" },
];

/**
 * `collapsed`: desktop icon-only rail. `mobileOpen`: phone drawer is showing.
 * `onNavigate` fires after any navigation so the phone drawer can close.
 * `onToggle` collapses/expands the desktop rail (corner button on the sidebar edge).
 */
export default function Sidebar({
  collapsed = false,
  mobileOpen = false,
  onNavigate,
  onClose,
  onToggle,
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const navItems =
    user?.role === "admin" || user?.role === "moderator"
      ? [
          ...NAV_ITEMS,
          {
            icon: ShieldCheck,
            label: user?.role === "moderator" ? "Moderation" : "Administration",
            path: "/admin",
          },
        ]
      : NAV_ITEMS;

  return (
    <>
      <aside
        id="app-sidebar"
        className={`${styles.sidebar} ${
          collapsed ? styles["sidebar--collapsed"] : ""
        } ${mobileOpen ? styles["sidebar--open"] : ""}`}
      >
        <div className={styles.sidebar__header}>
          <div
            className={styles.sidebar__branding}
            onClick={() => {
              navigate("/");
              onNavigate?.();
            }}
            title="Go to Home"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                navigate("/");
                onNavigate?.();
              }
            }}
          >
            <div className={styles.sidebar__logo} aria-hidden>
              <MessageSquare
                className={styles["sidebar__logo-icon"]}
                size={20}
              />
            </div>
            <div className={styles.sidebar__brandCopy}>
              <p className={styles.sidebar__title}>Evangadi Forum</p>
              <p className={styles.sidebar__tagline}>
                Learn together. Ask with context.
              </p>
            </div>
          </div>
          <button
            type="button"
            className={styles.sidebar__close}
            onClick={onClose}
            aria-label="Close menu"
          >
            <X size={18} />
          </button>
        </div>

        <nav className={styles.sidebar__nav} aria-label="Main navigation">
          <p className={styles.sidebar__navLabel}>Navigate</p>
          {navItems.map((item) => (
            <div
              key={item.path}
              className={styles["sidebar__nav-item-wrapper"]}
            >
              <NavLink
                to={item.path}
                onClick={onNavigate}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) =>
                  `${styles.sidebar__link} ${
                    isActive
                      ? styles["sidebar__link--active"]
                      : styles["sidebar__link--inactive"]
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <span className={styles.sidebar__iconBox}>
                      <item.icon
                        size={20}
                        className={`${styles.sidebar__icon} ${
                          isActive
                            ? styles["sidebar__icon--active"]
                            : styles["sidebar__icon--inactive"]
                        }`}
                      />
                    </span>
                    <span className={styles.sidebar__label}>{item.label}</span>
                  </>
                )}
              </NavLink>
            </div>
          ))}
        </nav>

        <div className={styles.sidebar__footer}>
          <button
            type="button"
            onClick={() => {
              navigate("/questions/ask");
              onNavigate?.();
            }}
            className={styles.sidebar__button}
            aria-label="New question"
            title={collapsed ? "New question" : undefined}
          >
            <Plus size={18} className={styles.sidebar__buttonIcon} />
            <span className={styles.sidebar__label}>New Question</span>
          </button>

          <button
            type="button"
            className={styles.sidebar__profile}
            onClick={() => {
              navigate("/profile");
              onNavigate?.();
            }}
            aria-label="Open your profile"
            title="Open profile"
          >
            <div className={styles.sidebar__avatar}>
              <img
                src={avatarSource(user)}
                alt={`${user?.firstName} ${user?.lastName}`}
                className={styles["sidebar__avatar-image"]}
                referrerPolicy="no-referrer"
              />
            </div>
            <div className={styles.sidebar__info}>
              <p className={styles.sidebar__name}>
                {user?.firstName} {user?.lastName}
              </p>
              <p className={styles.sidebar__role}>{roleLabel(user?.role)}</p>
            </div>
          </button>
        </div>
      </aside>
      {onToggle && (
        <button
          type="button"
          className={styles.sidebar__toggle}
          onClick={onToggle}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          aria-controls="app-sidebar"
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      )}
    </>
  );
}
