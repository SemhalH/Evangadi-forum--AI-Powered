// Plain functions behind the chat widget. They have no React in them, so they
// can be tested with `node --test` (which cannot render JSX).

export const MAX_MESSAGES_SHOWN = 500;

/**
 * A conversation id is always a positive whole number, never a string.
 * (A <select> hands back strings; comparing "5" with 5 is what once made
 * deleting from the history list silently do nothing.)
 * Returns null for "no conversation".
 */
export const toSessionId = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** Makes every row's session_id a number. */
export const normalizeSessions = (rows) =>
  (Array.isArray(rows) ? rows : [])
    .map((row) => ({ ...row, session_id: toSessionId(row?.session_id) }))
    .filter((row) => row.session_id !== null);

/** One line of text, so a title with line breaks cannot break the list. */
export const toSingleLine = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();

export const sessionLabel = (session) =>
  toSingleLine(session?.title) || `Conversation ${session?.session_id}`;

export const removeSession = (sessions, sessionId) => {
  const id = toSessionId(sessionId);
  return sessions.filter((row) => toSessionId(row.session_id) !== id);
};

/**
 * A reply may be shown only if the person is still looking at the
 * conversation they sent the message from. `token` is a counter that goes up
 * every time the visible conversation changes (new chat, switch, delete, close).
 */
export const isCurrentConversation = (tokenAtSend, tokenNow) =>
  tokenAtSend === tokenNow;

export const withoutMessage = (messages, localId) =>
  messages.filter((message) => message.localId !== localId);

/** Messages from the server, in the shape the widget shows. */
export const toDisplayMessages = (rows) =>
  (Array.isArray(rows) ? rows : []).map((row) => ({
    key: `saved-${row.message_id}`,
    role: row.role === "assistant" ? "assistant" : "user",
    content: String(row.content ?? ""),
  }));

/** Text for the screen-reader announcement of a new reply. */
export const toAnnouncement = (reply, max = 500) => {
  const text = toSingleLine(reply);
  const shortened = text.length > max ? `${text.slice(0, max)}…` : text;
  return `Assistant replied: ${shortened}`;
};

/**
 * Keeps Tab inside a dialog: which of `count` focusable items gets focus
 * next. `index` is the current one (-1 if focus is somewhere else).
 */
export const nextFocusIndex = (count, index, backwards) => {
  if (count <= 0) return -1;
  if (index < 0) return backwards ? count - 1 : 0;
  if (backwards) return index === 0 ? count - 1 : index - 1;
  return index === count - 1 ? 0 : index + 1;
};
