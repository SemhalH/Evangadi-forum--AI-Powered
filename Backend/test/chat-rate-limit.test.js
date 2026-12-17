import assert from "node:assert/strict";
import { describe, test } from "node:test";

const { createChatRateLimiter } = await import("../src/api/chat/chat.rateLimit.js");
const { TooManyRequestsError } = await import("../src/utils/errors/index.js");

/** Runs the middleware once and reports what it did. */
const hit = (limiter, user) => {
  const headers = {};
  let outcome;
  limiter({ user }, { set: (name, value) => (headers[name] = value) }, (error) => {
    outcome = error || "next";
  });
  return { outcome, headers };
};

const clock = (start = 1_000_000) => {
  let now = start;
  return { now: () => now, advance: (ms) => (now += ms) };
};

describe("chat rate limiter", () => {
  test("allows up to the limit, then answers 429 with a wait time", () => {
    const time = clock();
    const limiter = createChatRateLimiter({ limit: 3, windowMs: 60_000, now: time.now });

    for (let i = 0; i < 3; i += 1) assert.equal(hit(limiter, { id: 1 }).outcome, "next");

    const blocked = hit(limiter, { id: 1 });
    assert.ok(blocked.outcome instanceof TooManyRequestsError);
    assert.equal(blocked.outcome.statusCode, 429);
    assert.equal(blocked.headers["Retry-After"], "60");
    assert.match(blocked.outcome.message, /wait 60 seconds/);
  });

  test("counts each user separately", () => {
    const limiter = createChatRateLimiter({ limit: 1, windowMs: 60_000, now: clock().now });
    assert.equal(hit(limiter, { id: 1 }).outcome, "next");
    assert.ok(hit(limiter, { id: 1 }).outcome instanceof TooManyRequestsError);
    assert.equal(hit(limiter, { id: 2 }).outcome, "next", "another user is not affected");
  });

  test("lets the user back in once the oldest request leaves the window", () => {
    const time = clock();
    const limiter = createChatRateLimiter({ limit: 2, windowMs: 60_000, now: time.now });
    hit(limiter, { id: 1 });
    time.advance(30_000);
    hit(limiter, { id: 1 });

    time.advance(20_000);
    const early = hit(limiter, { id: 1 });
    assert.ok(early.outcome instanceof TooManyRequestsError);
    assert.equal(early.headers["Retry-After"], "10", "10 s until the first request expires");

    time.advance(10_001);
    assert.equal(hit(limiter, { id: 1 }).outcome, "next");
  });

  test("a blocked request does not extend the wait", () => {
    const time = clock();
    const limiter = createChatRateLimiter({ limit: 1, windowMs: 60_000, now: time.now });
    hit(limiter, { id: 1 });
    for (let i = 0; i < 5; i += 1) {
      time.advance(1_000);
      assert.ok(hit(limiter, { id: 1 }).outcome instanceof TooManyRequestsError);
    }
    time.advance(55_001);
    assert.equal(hit(limiter, { id: 1 }).outcome, "next");
  });

  test("forgets users who have been quiet, so memory does not grow", () => {
    const time = clock();
    const limiter = createChatRateLimiter({ limit: 5, windowMs: 1_000, now: time.now });
    for (let id = 1; id <= 50; id += 1) hit(limiter, { id });
    time.advance(5_000);
    // A new request triggers the sweep; the 50 old users are dropped.
    hit(limiter, { id: 999 });
    // Indirect proof: an old user starts from zero again.
    for (let i = 0; i < 5; i += 1) assert.equal(hit(limiter, { id: 1 }).outcome, "next");
    assert.ok(hit(limiter, { id: 1 }).outcome instanceof TooManyRequestsError);
  });

  test("a request with no user is passed on to the auth checks", () => {
    const limiter = createChatRateLimiter({ limit: 1, windowMs: 1_000, now: clock().now });
    assert.equal(hit(limiter, undefined).outcome, "next");
    assert.equal(hit(limiter, undefined).outcome, "next");
  });
});
