import { createChatRateLimiter } from "../chat/chat.rateLimit.js";

// Translating a page sends one request per batch (up to 12,000 characters)
// and again when the page changes, so the allowance is wider than the chat's.
const DEFAULT_LIMIT = 60;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;

const positiveNumber = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

/**
 * Per-user limit on translation requests. Every request costs a Gemini call,
 * so this protects the shared API quota. Same in-memory limiter as the chat.
 */
export const createTranslationRateLimiter = (options = {}) =>
  createChatRateLimiter({
    limit: positiveNumber(process.env.TRANSLATION_RATE_LIMIT_MAX, DEFAULT_LIMIT),
    windowMs: positiveNumber(
      process.env.TRANSLATION_RATE_LIMIT_WINDOW_MS,
      DEFAULT_WINDOW_MS,
    ),
    message: (seconds) =>
      `You are translating too quickly. Please wait ${seconds} seconds and try again.`,
    ...options,
  });

/** The limiter used by the translation route. */
export const translationRateLimit = createTranslationRateLimiter();
