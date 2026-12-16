import { TooManyRequestsError } from "../../utils/errors/index.js";

const DEFAULT_LIMIT = 20;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;

const positiveNumber = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

/**
 * Per-user limit on chatbot messages: `limit` requests in any `windowMs`.
 * Every message costs a Gemini call, so this protects the shared API quota.
 *
 * It is kept in this process's memory (no extra service or package). That is
 * enough for one server; with several servers each one counts on its own.
 * `now` can be replaced in tests so they do not have to wait.
 */
export const createChatRateLimiter = ({
  limit = positiveNumber(process.env.CHAT_RATE_LIMIT_MAX, DEFAULT_LIMIT),
  windowMs = positiveNumber(
    process.env.CHAT_RATE_LIMIT_WINDOW_MS,
    DEFAULT_WINDOW_MS,
  ),
  now = Date.now,
  // Wording of the 429 answer; other routes reuse this limiter with their own.
  message = (seconds) =>
    `You are sending messages too quickly. Please wait ${seconds} seconds and try again.`,
} = {}) => {
  /** userId -> request times (ms) still inside the window, oldest first. */
  const hits = new Map();
  let lastSweep = now();

  // Forget users who have been quiet for a whole window, so the map cannot
  // grow forever. Runs on requests; no timer keeps the process alive.
  const sweep = (current) => {
    if (current - lastSweep < windowMs) return;
    lastSweep = current;
    for (const [key, times] of hits) {
      if (times[times.length - 1] <= current - windowMs) hits.delete(key);
    }
  };

  return (req, res, next) => {
    const current = now();
    sweep(current);

    const key = String(req.user?.id ?? "");
    if (!key) return next();

    const times = (hits.get(key) || []).filter(
      (time) => time > current - windowMs,
    );

    if (times.length >= limit) {
      hits.set(key, times);
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((times[0] + windowMs - current) / 1000),
      );
      res.set("Retry-After", String(retryAfterSeconds));
      return next(new TooManyRequestsError(message(retryAfterSeconds)));
    }

    times.push(current);
    hits.set(key, times);
    return next();
  };
};

/** The limiter used by the chat route. */
export const chatRateLimit = createChatRateLimiter();
