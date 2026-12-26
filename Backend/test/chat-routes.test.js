import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import express from "express";
import { createChatMemoryDb } from "../test-support/chat-memory-db.js";
import { startFakeGemini } from "../test-support/fake-gemini.js";

process.env.JWT_SECRET ||= "chat-routes-test-secret";
process.env.CHAT_RATE_LIMIT_MAX = "4";
process.env.CHAT_RATE_LIMIT_WINDOW_MS = "3600000";
process.env.GEMINI_API_KEY = "fake-key-for-route-tests";

const fake = await startFakeGemini();
process.env.GOOGLE_GEMINI_BASE_URL = fake.url;

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const jwt = (await import("jsonwebtoken")).default;

// Users 1 and 2 are active, 3 is banned. The real database is never used.
const mem = createChatMemoryDb({ users: [1, 2, 3, 4, 5, 6, 7, 8] });
mem.state.accounts.set(3, "banned");
mem.install(db);

const app = express();
app.use(express.json());
app.use("/api", mainRouter);
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const tokenFor = (id) =>
  jwt.sign({ id, firstName: `User${id}`, lastName: "Test" }, process.env.JWT_SECRET);

const call = async (path, { method = "GET", body, user = 1, auth = true } = {}) => {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/chat${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(auth ? { authorization: `Bearer ${tokenFor(user)}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
};

const quiet = console.error;
before(() => {
  console.error = () => {};
});
after(async () => {
  console.error = quiet;
  await new Promise((resolve) => server.close(resolve));
  await fake.close();
  await db.end();
});
beforeEach(() => {
  mem.reset();
  fake.requests.length = 0;
  fake.setMode("ok");
});

describe("who may use the chat API", () => {
  test("every route needs a signed-in user", async () => {
    for (const [method, path, body] of [
      ["POST", "", { message: "Hi" }],
      ["GET", "/sessions"],
      ["GET", "/sessions/1/messages"],
      ["PATCH", "/sessions/1", { title: "x" }],
      ["DELETE", "/sessions/1"],
    ]) {
      const { status } = await call(path, { method, body, auth: false });
      assert.equal(status, 401, `${method} /api/chat${path}`);
    }
    assert.equal(fake.requests.length, 0);
  });

  test("a banned account is refused, even with a valid token", async () => {
    const { status, body } = await call("", { method: "POST", body: { message: "Hi" }, user: 3 });
    assert.equal(status, 401);
    assert.match(body.msg, /banned/);
    assert.equal(fake.requests.length, 0);
  });

  test("one user cannot see or change another user's conversation", async () => {
    const created = await call("", { method: "POST", body: { message: "Mine only" }, user: 1 });
    const id = created.body.data.sessionId;

    assert.equal((await call(`/sessions/${id}/messages`, { user: 2 })).status, 404);
    assert.equal((await call(`/sessions/${id}`, { method: "PATCH", body: { title: "x" }, user: 2 })).status, 404);
    assert.equal((await call(`/sessions/${id}`, { method: "DELETE", user: 2 })).status, 404);
    const continued = await call("", { method: "POST", body: { message: "Hi", sessionId: id }, user: 2 });
    assert.equal(continued.status, 404);
    assert.equal(fake.requests.length, 1, "only the owner's first message reached Gemini");

    assert.deepEqual((await call("/sessions", { user: 2 })).body.data, []);
    assert.equal((await call(`/sessions/${id}/messages`, { user: 1 })).body.data.length, 2);
  });
});

describe("sending a message", () => {
  test("replies, saves the exchange and returns a numeric session id", async () => {
    const { status, body } = await call("", { method: "POST", body: { message: "How does Express work?" } });
    assert.equal(status, 200);
    assert.equal(typeof body.data.sessionId, "number");
    assert.equal(body.data.reply, "Here is a helpful answer.");

    const messages = (await call(`/sessions/${body.data.sessionId}/messages`)).body.data;
    assert.deepEqual(messages.map((m) => m.role), ["user", "assistant"]);
  });

  test("rejects bad input with 400 and never calls Gemini", async () => {
    for (const body of [{}, { message: "" }, { message: "x".repeat(2001) }, { message: "Hi", sessionId: "abc" }, { message: "Hi", sessionId: 0 }]) {
      assert.equal((await call("", { method: "POST", body })).status, 400, JSON.stringify(body).slice(0, 40));
    }
    assert.equal(fake.requests.length, 0);
  });

  test("a Gemini failure answers 503 and saves nothing", async () => {
    for (const mode of ["429", "500", "empty", "blocked"]) {
      fake.setMode(mode);
      const { status, body } = await call("", { method: "POST", body: { message: `try ${mode}` }, user: 4 });
      assert.equal(status, 503, mode);
      assert.ok(typeof body.msg === "string" && body.msg.length > 0);
      assert.ok(!/fake-key|quota detail|boom/.test(body.msg), "no provider internals in the response");
    }
    assert.equal(mem.state.sessions.length, 0);
    assert.equal(mem.state.messages.length, 0);
  });

  test("retrying after a failure works and the failed text never reached the model as context", async () => {
    fake.setMode("500");
    const failed = await call("", { method: "POST", body: { message: "FIRST ATTEMPT" }, user: 5 });
    assert.equal(failed.status, 503);

    fake.setMode("ok");
    fake.requests.length = 0;
    const retry = await call("", { method: "POST", body: { message: "FIRST ATTEMPT" }, user: 5 });
    assert.equal(retry.status, 200);
    assert.equal(fake.requests[0].body.contents.length, 1, "no history from the failed attempt");
    assert.equal(mem.state.sessions.filter((s) => s.user_id === 5).length, 1);
  });

  test("never returns the API key", async () => {
    const ok = await call("", { method: "POST", body: { message: "Hi" }, user: 6 });
    fake.setMode("500");
    const failed = await call("", { method: "POST", body: { message: "Hi again" }, user: 6 });
    for (const response of [ok, failed]) {
      assert.ok(!JSON.stringify(response.body).includes("fake-key-for-route-tests"));
    }
  });
});

describe("rename, archive and delete over HTTP", () => {
  test("PATCH renames to one line and archives; DELETE removes", async () => {
    const created = await call("", { method: "POST", body: { message: "Original" }, user: 1 });
    const id = created.body.data.sessionId;

    const renamed = await call(`/sessions/${id}`, { method: "PATCH", body: { title: "  Two\nlines " }, user: 1 });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.data.title, "Two lines");

    const archived = await call(`/sessions/${id}`, { method: "PATCH", body: { isArchived: true }, user: 1 });
    assert.equal(archived.body.data.is_archived, true);
    assert.equal((await call("/sessions", { user: 1 })).body.data.length, 0);
    assert.equal((await call("/sessions?includeArchived=true", { user: 1 })).body.data.length, 1);

    assert.equal((await call(`/sessions/${id}`, { method: "PATCH", body: {}, user: 1 })).status, 400);
    assert.equal((await call(`/sessions/${id}`, { method: "PATCH", body: { title: "" }, user: 1 })).status, 400);

    assert.equal((await call(`/sessions/${id}`, { method: "DELETE", user: 1 })).status, 200);
    assert.equal((await call(`/sessions/${id}/messages`, { user: 1 })).status, 404);
    assert.equal(mem.state.messages.length, 0);
  });
});

describe("rate limit", () => {
  test("limits messages per user (4 in this test), counts failures, ignores invalid input and other routes", async () => {
    const user = 7; // a user no other test has used, so the count starts at zero
    const send = (message) => call("", { method: "POST", body: { message }, user });

    // Invalid requests are rejected before the limiter and use none of the allowance.
    for (let i = 0; i < 6; i += 1) assert.equal((await call("", { method: "POST", body: { message: "" }, user })).status, 400);

    assert.equal((await send("one")).status, 200);
    fake.setMode("500");
    assert.equal((await send("two, fails")).status, 503, "a failed Gemini call still counts");
    fake.setMode("ok");
    assert.equal((await send("three")).status, 200);
    assert.equal((await send("four")).status, 200);

    const blocked = await send("five");
    assert.equal(blocked.status, 429);
    assert.match(blocked.body.msg, /too quickly/);
    const retryAfter = Number(blocked.headers.get("retry-after"));
    assert.ok(retryAfter > 0 && retryAfter <= 3600, `Retry-After ${retryAfter}`);

    const geminiCalls = fake.requests.length;
    assert.equal((await send("six")).status, 429);
    assert.equal(fake.requests.length, geminiCalls, "a blocked message never reaches Gemini");

    // Reading history is not limited, and other users are not affected.
    assert.equal((await call("/sessions", { user })).status, 200);
    assert.equal((await call("", { method: "POST", body: { message: "other user" }, user: 8 })).status, 200);
  });
});
