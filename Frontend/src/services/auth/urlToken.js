// Reads the one-time token from an emailed link (`?token=...`).
// The pages read it once, keep it in memory, and remove it from the address bar
// straight away so it does not stay in the URL, the history entry that replaces
// it, or a screenshot.

// The server makes tokens of 43 URL-safe characters. Anything else cannot be a
// token, so there is no point sending it to the server.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;

/**
 * @param {string} search a location.search string, e.g. "?token=abc"
 * @returns {string|null} the token, or null when it is missing or malformed
 */
export const readTokenFromSearch = (search) => {
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  const values = params.getAll("token");
  if (values.length !== 1) return null;
  const token = values[0].trim();
  return TOKEN_PATTERN.test(token) ? token : null;
};

/** True when the address carries a token parameter at all (valid or not). */
export const hasTokenParam = (search) =>
  new URLSearchParams(typeof search === "string" ? search : "").has("token");
