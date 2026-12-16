/**
 * Which websites may call this API from a browser (CORS).
 *
 * The frontend is served from its own address, so the browser asks this server
 * whether that address may read its answers. Only the addresses listed here get
 * a yes; every other site gets no CORS headers and the browser blocks it.
 *
 *   CORS_ALLOWED_ORIGINS   Comma-separated frontend addresses, for example
 *                          "https://forum.example.com,https://www.forum.example.com".
 *                          A path or trailing slash is ignored; "*" is refused.
 *   FRONTEND_URL           Used when CORS_ALLOWED_ORIGINS is not set, so a
 *                          deployment that already sets it (for email links)
 *                          needs nothing more.
 *   NODE_ENV               Outside "production", any http://localhost,
 *                          http://127.0.0.1 or http://[::1] address (any port)
 *                          is also allowed, so local development works with no
 *                          settings. In production those are NOT allowed.
 *
 * This only controls what browsers let other websites read. It is not a
 * login: every protected route still needs a valid token, and requests that
 * carry no Origin header (curl, server-to-server) are unaffected.
 */

import cors from "cors";

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** "https://Site.com:443/path/" -> "https://site.com", or null if not an http(s) address. */
export const toOrigin = (value) => {
  try {
    const url = new URL(String(value).trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
};

/** The approved frontend origins from the environment, as a list of origins. */
export const parseAllowedOrigins = (env = process.env) => {
  const listed = String(env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (listed.length === 0) {
    const fromFrontendUrl = toOrigin(env.FRONTEND_URL ?? "");
    return fromFrontendUrl ? [fromFrontendUrl] : [];
  }

  return [
    ...new Set(
      listed.map((entry) => {
        if (entry === "*") {
          throw new Error(
            'CORS_ALLOWED_ORIGINS must list the frontend address(es), not "*". ' +
              "Example: https://forum.example.com",
          );
        }
        const origin = toOrigin(entry);
        if (!origin) {
          throw new Error(
            `CORS_ALLOWED_ORIGINS has an entry that is not an http(s) address: "${entry}"`,
          );
        }
        return origin;
      }),
    ),
  ];
};

/** Options for the `cors` package. Throws on an invalid CORS_ALLOWED_ORIGINS. */
export const createCorsOptions = (env = process.env) => {
  const allowed = new Set(parseAllowedOrigins(env));
  const isProduction = String(env.NODE_ENV ?? "").toLowerCase() === "production";

  return {
    // Retry-After is not readable by the browser unless exposed; the frontend
    // uses it to tell people how long to wait after a rate-limit (429) answer.
    exposedHeaders: ["Retry-After"],
    origin: (origin, callback) => {
      // No Origin header: not a browser cross-site call (curl, same-site, server).
      if (!origin) return callback(null, true);
      if (allowed.has(origin)) return callback(null, true);
      if (!isProduction && LOCAL_ORIGIN.test(origin)) return callback(null, true);
      // Not allowed: answer normally but without CORS headers (never an error).
      return callback(null, false);
    },
  };
};

/**
 * The middleware for the app. The answer depends on the Origin header, so it
 * always says `Vary: Origin`: a cache in front of the API (such as the host's
 * web server) must not hand one site's CORS answer to another.
 */
export const createCorsMiddleware = (env = process.env) => {
  const handler = cors(createCorsOptions(env));
  return (req, res, next) => {
    res.vary("Origin");
    handler(req, res, next);
  };
};

/** True when nothing is approved and the app runs as production (worth a warning). */
export const hasNoApprovedOrigin = (env = process.env) =>
  String(env.NODE_ENV ?? "").toLowerCase() === "production" &&
  parseAllowedOrigins(env).length === 0;
