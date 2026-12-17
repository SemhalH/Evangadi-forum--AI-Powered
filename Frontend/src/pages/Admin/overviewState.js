// State of the admin statistics cards, kept apart from the page so the
// loading, failure, retry and refresh rules can be unit-tested.

export const OVERVIEW_INITIAL = {
  status: "loading", // "loading" | "error" | "ready"
  data: null,
  error: "",
  refreshing: false,
};

/**
 * start:   a request began. With values on screen they stay while it runs.
 * success: new values arrived.
 * failure: the request failed. Values already on screen are kept and the
 *          error is shown beside them; with none, the cards show the error.
 */
export function overviewReducer(state, event) {
  switch (event.type) {
    case "start":
      return state.data
        ? { ...state, refreshing: true }
        : { ...OVERVIEW_INITIAL };
    case "success":
      return {
        status: "ready",
        data: event.data ?? {},
        error: "",
        refreshing: false,
      };
    case "failure":
      return state.data
        ? { ...state, status: "ready", error: event.error, refreshing: false }
        : {
            status: "error",
            data: null,
            error: event.error,
            refreshing: false,
          };
    default:
      return state;
  }
}

const httpStatus = (error) => error?.response?.status ?? error?.status;

/** A dropped connection, a timeout or a server error may pass on its own. */
export function isRetryableError(error) {
  const status = httpStatus(error);
  if (status === undefined || status === null) return true;
  return status >= 500 || status === 408 || status === 429;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `load`, and once more after a short pause if a retryable error stops it. */
export async function loadWithRetry(
  load,
  { retries = 1, delayMs = 1500, wait = sleep } = {},
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (error) {
      if (attempt >= retries || !isRetryableError(error)) throw error;
      await wait(delayMs);
    }
  }
}

/** Words for a failed statistics request that say what happened. */
export function overviewErrorMessage(error) {
  const status = httpStatus(error);
  const serverMessage = error?.response?.data?.msg;
  if (status === undefined || status === null) {
    return "Could not reach the server to load the statistics. Check your connection and try again.";
  }
  if (status === 401 || status === 403) {
    return "You do not have permission to view these statistics.";
  }
  if (status === 429) {
    return "Too many requests right now. Wait a moment, then try again.";
  }
  if (status >= 500) {
    return `The server could not load the statistics (error ${status}). Try again in a moment.`;
  }
  return serverMessage || `Unable to load the statistics (error ${status}).`;
}

/** Whether a refresh when the page regains focus is due yet. */
export function shouldRefreshOnFocus(lastStartedAt, now, minIntervalMs) {
  return !lastStartedAt || now - lastStartedAt >= minIntervalMs;
}
