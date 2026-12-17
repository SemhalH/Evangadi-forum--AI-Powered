import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

// Node has no localStorage or window; the API client reads them per request.
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
globalThis.window = { location: { href: "/" } };

const { apiClient } = await import("../src/services/core/api.client.js");
const { translatePost, translateTexts } = await import(
  "../src/services/translation/translation.service.js"
);

// Replaces the network: records each request and answers from `reply`.
let sent = [];
let reply = () => ({ status: 200, data: {} });
apiClient.defaults.adapter = async (config) => {
  sent.push({
    method: config.method,
    url: config.url,
    body: config.data ? JSON.parse(config.data) : undefined,
    timeout: config.timeout,
    signal: config.signal,
  });
  const { status, data } = reply(config);
  const response = { status, data, headers: {}, config, statusText: String(status) };
  if (status >= 200 && status < 300) return response;
  const error = new Error(`Request failed with status code ${status}`);
  error.isAxiosError = true;
  error.config = config;
  error.response = response;
  throw error;
};

beforeEach(() => {
  sent = [];
});

test("translatePost sends one text and returns the translation data", async () => {
  reply = () => ({
    status: 200,
    data: { data: { translatedText: "ሰላም", targetLanguage: "am", machineTranslated: true } },
  });
  const result = await translatePost("Hello", "am");

  assert.deepEqual(result, { translatedText: "ሰላም", targetLanguage: "am", machineTranslated: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "post");
  assert.equal(sent[0].url, "/api/translations");
  assert.deepEqual(sent[0].body, { text: "Hello", targetLanguage: "am" });
  assert.equal(sent[0].timeout, 30000);
});

test("translateTexts sends the batch and returns the translated strings", async () => {
  reply = () => ({
    status: 200,
    data: { data: { translatedTexts: ["Akkam", "Addunyaa"], targetLanguage: "om", machineTranslated: true } },
  });
  const controller = new AbortController();
  const result = await translateTexts(["Hello", "World"], "om", { signal: controller.signal });

  assert.deepEqual(result, ["Akkam", "Addunyaa"]);
  assert.deepEqual(sent[0].body, { texts: ["Hello", "World"], targetLanguage: "om" });
  assert.equal(sent[0].timeout, 180000);
  assert.equal(sent[0].signal, controller.signal);
});

test("a refused or unavailable translation is passed on to the caller", async () => {
  for (const [status, msg] of [
    [400, "targetLanguage must be one of: en, am, om"],
    [503, "Translation is temporarily unavailable"],
  ]) {
    reply = () => ({ status, data: { msg } });
    await assert.rejects(translatePost("Hello", "fr"), (error) => {
      assert.equal(error.response.status, status);
      assert.equal(error.response.data.msg, msg);
      return true;
    });
    await assert.rejects(translateTexts(["Hello"], "am"), (error) => error.response.status === status);
  }
});
