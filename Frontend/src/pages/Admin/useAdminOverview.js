import { useCallback, useEffect, useReducer, useRef } from "react";
import { adminService } from "../../services/admin/admin.service.js";
import {
  OVERVIEW_INITIAL,
  loadWithRetry,
  overviewErrorMessage,
  overviewReducer,
  shouldRefreshOnFocus,
} from "./overviewState.js";

// Statistics are read again on focus at most this often.
export const OVERVIEW_FOCUS_REFRESH_MS = 10_000;

/**
 * The admin statistics: loaded on mount, retried once on a temporary failure,
 * and read again when the page regains focus. Values on screen stay there
 * while a refresh runs and if it fails.
 * Returns [state, reload]; state is { status, data, error, refreshing }.
 */
export default function useAdminOverview(enabled) {
  const [state, dispatch] = useReducer(overviewReducer, OVERVIEW_INITIAL);
  // Only the newest request may update the cards.
  const requestIdRef = useRef(0);
  const startedAtRef = useRef(0);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const requestId = ++requestIdRef.current;
    startedAtRef.current = Date.now();
    dispatch({ type: "start" });
    try {
      const data = await loadWithRetry(() => adminService.getOverview());
      if (requestId === requestIdRef.current)
        dispatch({ type: "success", data });
    } catch (err) {
      if (requestId === requestIdRef.current)
        dispatch({ type: "failure", error: overviewErrorMessage(err) });
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    reload();
    const refreshOnFocus = () => {
      if (document.visibilityState === "hidden") return;
      if (
        shouldRefreshOnFocus(
          startedAtRef.current,
          Date.now(),
          OVERVIEW_FOCUS_REFRESH_MS,
        )
      )
        reload();
    };
    window.addEventListener("focus", refreshOnFocus);
    document.addEventListener("visibilitychange", refreshOnFocus);
    const requestIds = requestIdRef;
    return () => {
      window.removeEventListener("focus", refreshOnFocus);
      document.removeEventListener("visibilitychange", refreshOnFocus);
      // Answers to requests made before unmounting are ignored.
      requestIds.current += 1;
    };
  }, [enabled, reload]);

  return [state, reload];
}
