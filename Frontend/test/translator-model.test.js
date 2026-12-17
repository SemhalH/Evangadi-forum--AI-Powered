import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANCHOR_SELECTOR,
  LEGACY_POSITION_KEYS,
  POSITION_KEY,
  SIGN_IN_MESSAGE,
  defaultTop,
  dropLegacyPositions,
  readSavedPosition,
  translationErrorMessage,
} from "../src/components/SiteTranslator/translatorModel.js";

const memoryStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
};

test("the old saved position is dropped once and nothing else is touched", () => {
  const storage = memoryStorage({
    siteTranslatorPosition: JSON.stringify({ x: 10, y: 600 }),
    siteTranslationLanguage: "am",
    token: "secret-token",
    user: '{"id":1}',
    sidebarCollapsed: "true",
  });
  assert.deepEqual(LEGACY_POSITION_KEYS, ["siteTranslatorPosition"]);

  dropLegacyPositions(storage);
  assert.equal(storage.getItem("siteTranslatorPosition"), null);
  assert.deepEqual(
    [...storage.data.keys()].sort(),
    ["siteTranslationLanguage", "sidebarCollapsed", "token", "user"].sort(),
  );
  assert.equal(storage.getItem("token"), "secret-token");

  // A position saved after the move survives later page loads.
  storage.setItem(POSITION_KEY, JSON.stringify({ x: 40, y: 120 }));
  dropLegacyPositions(storage);
  assert.deepEqual(readSavedPosition(storage), { x: 40, y: 120 });
});

test("the old position is never read as the new one", () => {
  const storage = memoryStorage({ siteTranslatorPosition: JSON.stringify({ x: 10, y: 600 }) });
  assert.equal(readSavedPosition(storage), null);
});

test("unreadable saved positions fall back to the default spot", () => {
  for (const value of ["not json", "null", '{"x":"a","y":1}', '{"x":1}', "[]"]) {
    assert.equal(readSavedPosition(memoryStorage({ [POSITION_KEY]: value })), null, value);
  }
  const blocked = {
    getItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(readSavedPosition(blocked), null);
  assert.doesNotThrow(() => dropLegacyPositions(blocked));
});

const failure = (status, { data, headers } = {}) => ({
  message: `Request failed with status code ${status}`,
  response: { status, data, headers: headers ?? {} },
});

test("401 asks the person to sign in", () => {
  assert.equal(SIGN_IN_MESSAGE, "Please sign in to use the translator.");
  assert.equal(translationErrorMessage(failure(401, { data: { msg: "Authentication invalid" } })), SIGN_IN_MESSAGE);
});

test("429 says how long to wait, from Retry-After", () => {
  assert.equal(
    translationErrorMessage(failure(429, { headers: { "retry-after": "42" } })),
    "You are translating too quickly. Please wait 42 seconds, then select Retry.",
  );
  const withGet = failure(429, { headers: { get: (name) => (name === "retry-after" ? "7" : null) } });
  assert.match(translationErrorMessage(withGet), /wait 7 seconds/);
  assert.match(translationErrorMessage(failure(429)), /wait a moment/);
  assert.match(translationErrorMessage(failure(429, { headers: { "retry-after": "abc" } })), /wait a moment/);
});

test("other failures never show technical wording", () => {
  assert.equal(
    translationErrorMessage(failure(503, { data: { msg: "Translation is temporarily unavailable" } })),
    "Translation is temporarily unavailable",
  );
  assert.equal(
    translationErrorMessage(failure(400, { data: { msg: "text is required" } })),
    "Could not translate this page. Select Retry to try again.",
  );
  assert.equal(translationErrorMessage(failure(500)), "Could not translate this page. Select Retry to try again.");
  assert.match(translationErrorMessage({ message: "Network Error", request: {} }), /Could not reach the translation service/);
  assert.equal(translationErrorMessage(new Error("boom")), "Could not translate this page. Select Retry to try again.");
  for (const error of [failure(500), new Error("boom"), { message: "Network Error", request: {} }]) {
    assert.ok(!/status code|Network Error|boom/.test(translationErrorMessage(error)));
  }
});

test("the default top sits a little below the page header, or is left to the CSS", () => {
  assert.equal(ANCHOR_SELECTOR, "[data-translator-anchor]");
  assert.equal(defaultTop(80), 92);
  assert.equal(defaultTop(167.6), 180);
  for (const none of [null, undefined, 0, -20, NaN, Infinity]) {
    assert.equal(defaultTop(none), null, String(none));
  }
});
