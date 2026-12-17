// Turns a failed chat request into one plain sentence for the user.
// Pure function (no axios, no React) so it can be tested directly.

const FALLBACKS = {
  send: "The assistant could not respond. Please try again.",
  sessions: "Could not load your conversations.",
  messages: "Could not open this conversation.",
  delete: "Could not delete this conversation.",
};

/**
 * @param {{ status?: number|null, code?: string|null, serverMessage?: string|null }} failure
 *   status is the HTTP status, or null when no response came back.
 * @param {"send"|"sessions"|"messages"|"delete"} action
 */
export const describeChatError = (
  { status = null, code = null, serverMessage = null } = {},
  action = "send",
) => {
  const fallback = FALLBACKS[action] || FALLBACKS.send;
  const message = typeof serverMessage === "string" ? serverMessage.trim() : "";

  if (!status) {
    if (code === "ECONNABORTED" || code === "ETIMEDOUT") {
      return action === "send"
        ? "The assistant took too long to answer. Please try again."
        : "The server took too long to respond. Please try again.";
    }
    return "Cannot reach the server. Check your connection and try again.";
  }

  if (status === 401) return "Your session has expired. Please sign in again.";
  if (status === 404) {
    return action === "send" || action === "messages"
      ? "This conversation no longer exists. Start a new chat."
      : "That conversation was already deleted.";
  }
  // These messages are written for the user by the server.
  if ((status === 429 || status === 503 || status === 400) && message) {
    return message;
  }
  if (status === 429) {
    return "You are sending messages too quickly. Please wait a moment.";
  }
  if (status === 503) return "The assistant is temporarily unavailable. Please try again.";
  if (status >= 500) return `Something went wrong on our side. ${fallback}`;
  return fallback;
};
