// The translator's storage and wording rules, kept free of React and the
// browser so they can be unit-tested.

export const SIGN_IN_MESSAGE = 'Please sign in to use the translator.';
const GENERIC_MESSAGE = 'Could not translate this page. Select Retry to try again.';
const NETWORK_MESSAGE = 'Could not reach the translation service. Check your connection and select Retry.';

/**
 * Where a dragged panel is remembered. The panel's default spot moved from the
 * bottom-right to the top-right, so positions saved under the old key (which
 * would keep the panel at its old place) are dropped once. The "v2" key starts
 * empty for everyone, and a position dragged from now on is saved under it.
 */
export const POSITION_KEY = 'siteTranslatorPosition.v2';
export const LEGACY_POSITION_KEYS = ['siteTranslatorPosition'];

/**
 * Removes only the old saved positions. Safe to run on every load: once they
 * are gone it does nothing, and no other key is read or touched.
 */
export function dropLegacyPositions(storage) {
  try {
    LEGACY_POSITION_KEYS.forEach((key) => storage.removeItem(key));
  } catch {
    // Storage may be blocked; the panel then simply starts at its default spot.
  }
}

export function readSavedPosition(storage) {
  try {
    const saved = JSON.parse(storage.getItem(POSITION_KEY));
    return Number.isFinite(saved?.x) && Number.isFinite(saved?.y)
      ? { x: saved.x, y: saved.y }
      : null;
  } catch {
    return null;
  }
}

/** A page header the panel sits under (set as data-translator-anchor). */
export const ANCHOR_SELECTOR = '[data-translator-anchor]';
const GAP_PX = 12;

/**
 * The default `top` (px) of the panel: just under the page header, so it never
 * covers the navigation. `anchorBottom` is where that header ends on screen, or
 * null when the page has none (the panel then sits near the top edge).
 */
export function defaultTop(anchorBottom) {
  return Number.isFinite(anchorBottom) && anchorBottom > 0
    ? Math.round(anchorBottom) + GAP_PX
    : null;
}

const retryAfterSeconds = (error) => {
  const headers = error?.response?.headers;
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
};

/**
 * What to show when a translation request fails. 401 means the visitor is not
 * (or no longer) signed in, 429 means they hit the limit. Technical messages
 * such as "Request failed with status code 500" are never shown.
 */
export function translationErrorMessage(error) {
  const status = error?.response?.status;
  if (status === 401) return SIGN_IN_MESSAGE;
  if (status === 429) {
    const seconds = retryAfterSeconds(error);
    return seconds
      ? `You are translating too quickly. Please wait ${seconds} seconds, then select Retry.`
      : 'You are translating too quickly. Please wait a moment, then select Retry.';
  }
  if (!error?.response) return error?.request ? NETWORK_MESSAGE : GENERIC_MESSAGE;
  const message = error.response.data?.msg;
  return status >= 500 && typeof message === 'string' && message ? message : GENERIC_MESSAGE;
}
