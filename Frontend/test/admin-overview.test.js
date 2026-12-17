import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OVERVIEW_INITIAL,
  isRetryableError,
  loadWithRetry,
  overviewErrorMessage,
  overviewReducer,
  shouldRefreshOnFocus,
} from "../src/pages/Admin/overviewState.js";

const httpError = (status, msg) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: msg ? { msg } : {} },
  });
const networkError = () => new Error("Network Error");
const DATA = { counts: { userCount: 5 } };

test("the cards start loading, with no values yet", () => {
  assert.deepEqual(OVERVIEW_INITIAL, { status: "loading", data: null, error: "", refreshing: false });
});

test("loading, then success shows the values", () => {
  const loading = overviewReducer(OVERVIEW_INITIAL, { type: "start" });
  assert.equal(loading.status, "loading");
  const ready = overviewReducer(loading, { type: "success", data: DATA });
  assert.deepEqual(ready, { status: "ready", data: DATA, error: "", refreshing: false });
});

test("a failure with no values yet becomes the error state", () => {
  const failed = overviewReducer(OVERVIEW_INITIAL, { type: "failure", error: "Server down." });
  assert.deepEqual(failed, { status: "error", data: null, error: "Server down.", refreshing: false });
  // Retry goes back to loading and clears the error.
  assert.deepEqual(overviewReducer(failed, { type: "start" }), OVERVIEW_INITIAL);
});

test("a refresh keeps the last values on screen while it runs and if it fails", () => {
  const ready = overviewReducer(OVERVIEW_INITIAL, { type: "success", data: DATA });
  const refreshing = overviewReducer(ready, { type: "start" });
  assert.equal(refreshing.status, "ready");
  assert.equal(refreshing.refreshing, true);
  assert.equal(refreshing.data, DATA);

  const failed = overviewReducer(refreshing, { type: "failure", error: "Server down." });
  assert.deepEqual(failed, { status: "ready", data: DATA, error: "Server down.", refreshing: false });

  const NEW = { counts: { userCount: 6 } };
  const recovered = overviewReducer(overviewReducer(failed, { type: "start" }), { type: "success", data: NEW });
  assert.deepEqual(recovered, { status: "ready", data: NEW, error: "", refreshing: false });
});

test("an empty answer still counts as loaded", () => {
  assert.deepEqual(overviewReducer(OVERVIEW_INITIAL, { type: "success", data: null }).data, {});
  assert.equal(overviewReducer(OVERVIEW_INITIAL, { type: "unknown" }), OVERVIEW_INITIAL);
});

test("network failures, timeouts, rate limits and server errors are retried; refusals are not", () => {
  assert.equal(isRetryableError(networkError()), true);
  for (const status of [500, 502, 503, 408, 429]) assert.equal(isRetryableError(httpError(status)), true, status);
  for (const status of [400, 401, 403, 404]) assert.equal(isRetryableError(httpError(status)), false, status);
});

test("loadWithRetry retries once after a temporary failure", async () => {
  const waits = [];
  let calls = 0;
  const result = await loadWithRetry(
    async () => {
      calls += 1;
      if (calls === 1) throw httpError(503);
      return DATA;
    },
    { wait: async (ms) => waits.push(ms) },
  );
  assert.equal(result, DATA);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [1500]);
});

test("loadWithRetry gives up after one retry", async () => {
  let calls = 0;
  await assert.rejects(
    loadWithRetry(
      async () => {
        calls += 1;
        throw networkError();
      },
      { wait: async () => {} },
    ),
    /Network Error/,
  );
  assert.equal(calls, 2);
});

test("loadWithRetry does not retry a refusal", async () => {
  let calls = 0;
  await assert.rejects(
    loadWithRetry(
      async () => {
        calls += 1;
        throw httpError(403);
      },
      { wait: async () => assert.fail("should not wait") },
    ),
  );
  assert.equal(calls, 1);
});

test("loadWithRetry returns the first success without waiting", async () => {
  const result = await loadWithRetry(async () => DATA, { wait: async () => assert.fail("no wait") });
  assert.equal(result, DATA);
});

test("error messages say what happened", () => {
  assert.match(overviewErrorMessage(networkError()), /Could not reach the server/);
  assert.match(overviewErrorMessage(httpError(403)), /permission/);
  assert.match(overviewErrorMessage(httpError(401)), /permission/);
  assert.match(overviewErrorMessage(httpError(429)), /Too many requests/);
  assert.match(overviewErrorMessage(httpError(500)), /server could not load the statistics \(error 500\)/);
  assert.equal(overviewErrorMessage(httpError(400, "Bad filter")), "Bad filter");
  assert.match(overviewErrorMessage(httpError(404)), /error 404/);
});

test("focus refreshes are spaced out", () => {
  assert.equal(shouldRefreshOnFocus(0, 1000, 10_000), true);
  assert.equal(shouldRefreshOnFocus(1000, 5000, 10_000), false);
  assert.equal(shouldRefreshOnFocus(1000, 11_000, 10_000), true);
});
