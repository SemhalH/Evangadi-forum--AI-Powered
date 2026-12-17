// The translation route's per-user limit, with a small limit so it can be hit.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import express from "express";
import { createChatMemoryDb } from "../test-support/chat-memory-db.js";
import { startFakeGemini } from "../test-support/fake-gemini.js";

process.env.JWT_SECRET ||= "translation-limit-test-secret";
process.env.TRANSLATION_RATE_LIMIT_MAX = "2";
process.env.TRANSLATION_RATE_LIMIT_WINDOW_MS = "3600000";
process.env.GEMINI_API_KEY = "fake-key-for-tests";

const fake = await startFakeGemini();
process.env.GOOGLE_GEMINI_BASE_URL = fake.url;

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const jwt = (await import("jsonwebtoken")).default;

const mem = createChatMemoryDb({ users: [1, 2] });
mem.install(db);

const app = express();
app.use(express.json());
app.use("/api", mainRouter);
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const translateAs = async (id) => {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/translations`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET)}`,
    },
    body: JSON.stringify({ text: "Hello", targetLanguage: "am" }),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
};

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fake.close();
  await db.end();
});

test("a user over the limit gets 429 with Retry-After and no Gemini call", async () => {
  assert.equal((await translateAs(1)).status, 200);
  assert.equal((await translateAs(1)).status, 200);
  assert.equal(fake.requests.length, 2);

  const blocked = await translateAs(1);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  assert.match(blocked.body.msg, /translating too quickly/);
  assert.equal(fake.requests.length, 2, "the blocked request was not sent to Gemini");

  assert.equal((await translateAs(2)).status, 200, "another user is not affected");
});
