import { createContext, useContext, useEffect, useState } from "react";
import { authService } from "./../services/auth/auth.service";
import { useNavigate } from "react-router-dom";
import { mergeSessionUser } from "../lib/sessionUser.js";
import { isTokenExpired } from "../lib/authRedirect.js";

const AuthContext = createContext(undefined);

/**
 * Restores the session saved in localStorage (token + user) on first render.
 * A token that has already expired is dropped, so the visitor starts signed
 * out (the landing page then offers Sign in / Create account) instead of
 * being bounced to the sign-in page when the server refuses it.
 */
function getInitialUser() {
  const token = authService.getStoredToken();
  if (!token) return null;
  if (isTokenExpired(token)) {
    authService.logout();
    return null;
  }
  const storedUser = authService.getStoredUser();
  return storedUser || null;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(getInitialUser);
  const [loading, setLoading] = useState(false);
  // "logout" after the person signed out themselves. Protected pages then do
  // not remember where they were, so the next sign-in opens Home.
  const [signedOutBy, setSignedOutBy] = useState(null);
  const navigate = useNavigate();

  const login = async (credentials) => {
    setLoading(true);
    try {
      const { user } = await authService.login(credentials);
      setUser(user);
      setSignedOutBy(null);
      return { success: true };
    } finally {
      setLoading(false);
    }
  };

  async function register(userData) {
    setLoading(true);
    try {
      const { user: registeredUser, verificationEmailSent } =
        await authService.register(userData);
      return { success: true, user: registeredUser, verificationEmailSent };
    } finally {
      setLoading(false);
    }
  }

  function logout() {
    authService.logout();
    // Set together with the user so that a protected page re-drawn before the
    // navigation below already knows this was a logout (see ProtectedRoute).
    setSignedOutBy("logout");
    setUser(null);
    navigate("/auth", { state: { loggedOut: true } });
  }

  // Forgets the signed-in user without leaving the page. Used after a password
  // reset, which ends every session the account had (the saved one included).
  function clearSession() {
    authService.logout();
    setUser(null);
  }

  function updateUser(nextUser) {
    setUser(nextUser);
    localStorage.setItem("user", JSON.stringify(nextUser));
  }

  useEffect(() => {
    if (!authService.getStoredToken()) return;

    authService
      .getCurrentUser()
      .then((liveUser) => {
        if (!liveUser) return;
        // Keeps saved fields the live copy leaves out (see mergeSessionUser).
        const nextUser = mergeSessionUser(authService.getStoredUser(), liveUser);
        setUser(nextUser);
        localStorage.setItem("user", JSON.stringify(nextUser));
      })
      .catch((error) => {
        // The server no longer accepts the saved session (revoked or
        // expired). The API client has cleared it; show the signed-out view.
        if (error?.status === 401) setUser(null);
      });
  }, []);

  // Refresh the stored user role from the backend whenever an authenticated session is restored.

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthenticated: Boolean(user),
        signedOutBy,
        login,
        register,
        logout,
        clearSession,
        updateUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// The hook lives next to its provider by design; fast refresh still works for the provider.
// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);

  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
