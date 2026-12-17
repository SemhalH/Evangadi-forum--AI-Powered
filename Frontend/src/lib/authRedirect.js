// Where people go around signing in and out, kept free of React so it can be
// unit-tested.

/** The forum home, where a sign-in lands unless a protected link sent them. */
export const HOME_PATH = "/dashboard";

/** Pages anyone may see. A failed session check here never redirects. */
const PUBLIC_PAGES = new Set([
  "/",
  "/auth",
  "/verify-email",
  "/forgot-password",
  "/reset-password",
]);

export function isPublicPage(pathname) {
  return PUBLIC_PAGES.has(pathname);
}

/**
 * Which form the combined /auth page opens with: "register" when a link (such
 * as "Sign up" on Forgot Password) asked for it through the navigation state,
 * otherwise "login". Anything else is ignored.
 */
export function initialAuthMode(locationState) {
  return locationState?.mode === 'register' ? 'register' : 'login';
}

/**
 * The page to open after a successful sign-in.
 * - After a deliberate logout: always Home, never the page they logged out from.
 * - After opening a protected link while signed out: that page.
 * - Otherwise, or for anything that is not a plain in-app path: Home.
 */
export function postLoginPath(locationState) {
  if (!locationState || locationState.loggedOut) return HOME_PATH;
  const from = locationState.from?.pathname;
  if (
    typeof from !== "string" ||
    !from.startsWith("/") ||
    from.startsWith("//") ||
    from.includes("\\") ||
    isPublicPage(from)
  ) {
    return HOME_PATH;
  }
  return from;
}

/**
 * Whether a saved sign-in token has run out (or cannot be read), so the app
 * can start signed out instead of trusting it. Only the `exp` time is read;
 * the server still checks the signature on every request.
 */
export function isTokenExpired(token, now = Date.now()) {
  if (typeof token !== "string") return true;
  const parts = token.split(".");
  if (parts.length !== 3) return true;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded));
    // A token without an expiry is left to the server to judge.
    if (payload?.exp === undefined) return false;
    return typeof payload.exp !== "number" || payload.exp * 1000 <= now;
  } catch {
    return true;
  }
}
