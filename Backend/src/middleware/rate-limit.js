import { body } from "express-validator";
import { TooManyRequestsError, ERROR_CODES } from "../utils/errors/index.js";

/**
 * Rate limiting for the public auth endpoints (verification and password
 * reset), where there is no signed-in user to count against: requests are
 * counted per client address and per email address instead.
 *
 * Counts live in this process's memory, like the chatbot limiter: no extra
 * service or package. With several server processes each counts on its own,
 * so the effective limit is `limit x processes`; move the counts to a shared
 * store before running more than one. Memory is bounded: old entries are
 * swept once per window and the table never holds more than `maxKeys`.
 *
 * `now` can be replaced in tests so they do not have to wait.
 */

const positiveInteger = (value, fallback) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
};

/**
 * @param {object} options
 * @param {number} options.limit            Requests allowed per window per key.
 * @param {number} options.windowMs         Window length in milliseconds.
 * @param {(req) => string | null | Promise<string | null>} options.key
 *        Who this request counts against. Return null/"" to not count it.
 * @param {string} [options.message]        429 message written for the client.
 * @param {(req, res, next, retryAfterSeconds: number) => void} [options.onExceeded]
 *        Replaces the default 429 answer, e.g. so "forgot password" can reply
 *        with its normal generic success instead of revealing a limit.
 * @param {() => number} [options.now]
 * @param {number} [options.maxKeys]
 */
export const createRateLimiter = ({
  limit,
  windowMs,
  key,
  message = "Too many requests. Please wait a while and try again.",
  onExceeded,
  now = Date.now,
  maxKeys = 10_000,
}) => {
  /** key -> request times (ms) still inside the window, oldest first. */
  const hits = new Map();
  let lastSweep = now();

  const sweep = (current) => {
    const due = current - lastSweep >= windowMs;
    if (!due && hits.size <= maxKeys) return;
    lastSweep = current;
    for (const [name, times] of hits) {
      if (times[times.length - 1] <= current - windowMs) hits.delete(name);
    }
    // Still too many live keys (e.g. someone cycling email addresses): forget
    // the oldest first rather than grow without bound.
    for (const name of hits.keys()) {
      if (hits.size <= maxKeys) break;
      hits.delete(name);
    }
  };

  return async (req, res, next) => {
    let name;
    try {
      name = await key(req);
    } catch (error) {
      return next(error);
    }

    // Everything below runs without waiting, so concurrent requests cannot
    // interleave between the count and the update.
    const current = now();
    sweep(current);
    if (!name) return next();

    const times = (hits.get(name) || []).filter(
      (time) => time > current - windowMs,
    );

    if (times.length >= limit) {
      hits.set(name, times);
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((times[0] + windowMs - current) / 1000),
      );
      res.set("Retry-After", String(retryAfterSeconds));
      if (onExceeded) return onExceeded(req, res, next, retryAfterSeconds);
      return next(new TooManyRequestsError(message, ERROR_CODES.RATE_LIMITED));
    }

    times.push(current);
    hits.set(name, times);
    return next();
  };
};

/** The caller's address as Express sees it (honours TRUST_PROXY, see index.js). */
export const clientIp = (req) => req.ip || req.socket?.remoteAddress || null;

/** Key by client address. */
export const ipKey = (prefix) => (req) => {
  const ip = clientIp(req);
  return ip ? `${prefix}:ip:${ip}` : null;
};

// The exact steps the login validator applies to an email (trim, then
// normalizeEmail with its defaults), so a key and an account identity can
// never disagree. Run on a throwaway object: the request body is not touched.
const loginEmailNormalizer = body("email").trim().normalizeEmail();

/**
 * Key by the email in the request body, in the same normalized form the
 * accounts are stored and looked up by (`John.Doe+x@Gmail.com` and
 * `johndoe@gmail.com` are one address, and one bucket). This holds whether the
 * limiter runs before or after the validation chain. The key exists whether or
 * not an account has that address, so a limit never reveals who is registered.
 */
export const emailKey = (prefix) => async (req) => {
  const email = req.body?.email;
  if (typeof email !== "string") return null;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 320) return null;

  const probe = { body: { email } };
  await loginEmailNormalizer.run(probe);
  // normalizeEmail gives up (false) on something that is not an email; the
  // service then lowercases whatever it was given, and so do we.
  const normalized = typeof probe.body.email === "string" ? probe.body.email : trimmed;
  return `${prefix}:email:${normalized.trim().toLowerCase()}`;
};

/**
 * The limiters the verification and password-reset endpoints will use. Built
 * from the environment (names in .env.example); nothing mounts them yet.
 *
 *   emailLinkByIp / emailLinkByEmail  asking for a link (forgot password,
 *                                     resend verification)
 *   tokenSubmitByIp                   submitting a token (verify, reset)
 *
 * Mounting both emailLink limiters on one route counts a request against each.
 *
 * `emailLinkExceeded` replaces the 429 the per-email limiter would send, so
 * "forgot password" can answer exactly as it always does. Otherwise anyone
 * could use up a victim's quota, and a 429 would show that the address has
 * been asked about. (The per-address limiter still answers 429: it says
 * nothing about any account.)
 */
export const createAuthRateLimiters = (
  env = process.env,
  now = Date.now,
  { emailLinkExceeded } = {},
) => {
  const emailLinkWindowMs = positiveInteger(
    env.AUTH_RATE_LIMIT_WINDOW_MS,
    60 * 60 * 1000,
  );
  const tokenWindowMs = positiveInteger(
    env.AUTH_RATE_LIMIT_TOKEN_WINDOW_MS,
    15 * 60 * 1000,
  );
  return {
    emailLinkByIp: createRateLimiter({
      limit: positiveInteger(env.AUTH_RATE_LIMIT_IP_MAX, 10),
      windowMs: emailLinkWindowMs,
      key: ipKey("email-link"),
      now,
    }),
    emailLinkByEmail: createRateLimiter({
      limit: positiveInteger(env.AUTH_RATE_LIMIT_EMAIL_MAX, 3),
      windowMs: emailLinkWindowMs,
      key: emailKey("email-link"),
      onExceeded: emailLinkExceeded,
      now,
    }),
    tokenSubmitByIp: createRateLimiter({
      limit: positiveInteger(env.AUTH_RATE_LIMIT_TOKEN_MAX, 20),
      windowMs: tokenWindowMs,
      key: ipKey("token-submit"),
      now,
    }),
  };
};
