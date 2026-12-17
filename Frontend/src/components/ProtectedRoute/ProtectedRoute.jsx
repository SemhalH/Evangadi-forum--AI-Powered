import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import styles from "./ProtectedRoute.module.css";

export default function ProtectedRoute({ children }) {
  const { loading, isAuthenticated, signedOutBy } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className={styles.protectedRoute__screen} role="status">
        <div className={styles.protectedRoute__spinner} aria-hidden />
        <span>Checking your session…</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    // A signed-out visitor who opened this page comes back to it after signing
    // in. Someone who just logged out from it does not: they go to Home.
    const state =
      signedOutBy === "logout" ? { loggedOut: true } : { from: location };
    return <Navigate to="/auth" state={state} replace />;
  }

  return children;
}
