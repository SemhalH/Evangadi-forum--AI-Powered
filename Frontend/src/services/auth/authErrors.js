// Turns a failed auth request into a small object the pages can act on.
// Pure (no axios, no React) so it can be tested directly. It never looks at
// the request, so a token or a password cannot end up in the result.

export const AUTH_ERROR_CODES = {
  EMAIL_NOT_VERIFIED: "EMAIL_NOT_VERIFIED",
  TOKEN_INVALID: "TOKEN_INVALID",
  RATE_LIMITED: "RATE_LIMITED",
  EMAIL_DELIVERY_FAILED: "EMAIL_DELIVERY_FAILED",
};

const clean = (value) => (typeof value === "string" ? value.trim() : "");

/** "Retry-After: 90" -> "2 minutes". Returns "" when there is no usable value. */
export const describeWait = (retryAfter) => {
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds <= 60) return "a minute";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"}`;
};

/**
 * @param {{ status?: number|null, code?: string|null, serverMessage?: string|null,
 *           networkCode?: string|null, retryAfter?: string|number|null }} failure
 *   status is the HTTP status, or null when no response came back.
 * @param {"login"|"register"|"verify"|"resend"|"forgot"|"reset"} action
 * @returns {{ message: string, kind: string }}
 *   kind: "network" | "unverified" | "invalidLink" | "rateLimited" | "unavailable"
 *         | "validation" | "credentials" | "server" | "unknown"
 */
export const describeAuthFailure = (
  { status = null, code = null, serverMessage = null, networkCode = null, retryAfter = null } = {},
  action = "login",
) => {
  const message = clean(serverMessage);

  if (!status) {
    if (networkCode === "ECONNABORTED" || networkCode === "ETIMEDOUT") {
      return { kind: "network", message: "The request took too long. Please try again." };
    }
    return {
      kind: "network",
      message: "Cannot reach the server. Check your connection and try again.",
    };
  }

  if (code === AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED) {
    return {
      kind: "unverified",
      message:
        message ||
        "Please verify your email address before signing in. You can ask for a new link below.",
    };
  }

  if (code === AUTH_ERROR_CODES.TOKEN_INVALID) {
    return {
      kind: "invalidLink",
      message: "This link is invalid, has expired, or has already been used.",
    };
  }

  if (status === 429 || code === AUTH_ERROR_CODES.RATE_LIMITED) {
    const wait = describeWait(retryAfter);
    return {
      kind: "rateLimited",
      message: wait
        ? `Too many attempts. Please wait about ${wait} and try again.`
        : "Too many attempts. Please wait a while and try again.",
    };
  }

  if (status === 503 || code === AUTH_ERROR_CODES.EMAIL_DELIVERY_FAILED) {
    return {
      kind: "unavailable",
      message: "We could not send the email right now. Please try again in a few minutes.",
    };
  }

  if (status === 400) {
    return { kind: "validation", message: message || "Please check what you entered and try again." };
  }

  if (status === 401) {
    return {
      kind: "credentials",
      message: action === "login" ? message || "Invalid email or password." : message || "Please sign in again.",
    };
  }

  if (status === 403) {
    return { kind: "unknown", message: message || "You are not allowed to do that." };
  }

  if (status >= 500) {
    return {
      kind: "server",
      message: "Something went wrong on our end. Please try again later.",
    };
  }

  return { kind: "unknown", message: message || "An unexpected error occurred." };
};

/** Pulls the fields `describeAuthFailure` needs out of an axios error, and nothing else. */
export const failureFromAxiosError = (error) => ({
  status: error?.response?.status ?? null,
  code: error?.response?.data?.code ?? null,
  serverMessage: error?.response?.data?.msg ?? error?.response?.data?.message ?? null,
  networkCode: error?.code ?? null,
  retryAfter: error?.response?.headers?.["retry-after"] ?? null,
});
