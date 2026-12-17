import test from "node:test";
import assert from "node:assert/strict";

import { describeChatError } from "../src/services/chat/chatErrors.js";

test("no connection and timeouts are told apart", () => {
  assert.match(describeChatError({ status: null }, "send"), /Cannot reach the server/);
  assert.match(
    describeChatError({ status: null, code: "ECONNABORTED" }, "send"),
    /took too long to answer/,
  );
  assert.match(
    describeChatError({ status: null, code: "ECONNABORTED" }, "sessions"),
    /server took too long/,
  );
});

test("the rate limit message from the server (with the wait time) is shown", () => {
  const serverMessage = "You are sending messages too quickly. Please wait 42 seconds and try again.";
  assert.equal(describeChatError({ status: 429, serverMessage }, "send"), serverMessage);
  assert.match(describeChatError({ status: 429 }, "send"), /too quickly/);
});

test("assistant problems from the server are shown as written", () => {
  assert.equal(
    describeChatError({ status: 503, serverMessage: "The assistant returned an empty answer. Please try again." }, "send"),
    "The assistant returned an empty answer. Please try again.",
  );
  assert.match(describeChatError({ status: 503 }, "send"), /temporarily unavailable/);
});

test("a missing conversation is explained", () => {
  assert.match(describeChatError({ status: 404 }, "messages"), /no longer exists/);
  assert.match(describeChatError({ status: 404 }, "send"), /Start a new chat/);
  assert.match(describeChatError({ status: 404 }, "delete"), /already deleted/);
});

test("an expired session asks the person to sign in", () => {
  assert.match(describeChatError({ status: 401 }, "sessions"), /sign in again/);
});

test("unexpected server errors never show raw server text", () => {
  const message = describeChatError(
    { status: 500, serverMessage: "ER_BAD_FIELD_ERROR at db.js:12 password=abc" },
    "sessions",
  );
  assert.match(message, /Something went wrong on our side/);
  assert.ok(!message.includes("ER_BAD_FIELD_ERROR") && !message.includes("password"));
});

test("each action has its own plain fallback", () => {
  assert.match(describeChatError({ status: 418 }, "sessions"), /load your conversations/);
  assert.match(describeChatError({ status: 418 }, "messages"), /open this conversation/);
  assert.match(describeChatError({ status: 418 }, "delete"), /delete this conversation/);
  assert.match(describeChatError({ status: 418 }, "send"), /could not respond/);
  assert.match(describeChatError(), /Cannot reach the server/);
});
