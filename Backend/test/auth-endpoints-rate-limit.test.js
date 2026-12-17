import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import express from "express";
import { createAuthMemoryDb } from "../test-support/auth-memory-db.js";
import { startFakeBrevo } from "../test-support/fake-brevo.js";

// Small limits, set BEFORE the app is imported (the limiters read them once).
// Email goes to a local fake of Brevo, never the real service.
const fake = await startFakeBrevo({ apiKey: "test-brevo-key" });
Object.assign(process.env, {
  JWT_SECRET: "rate-limit-test-secret",
  BREVO_API_KEY: "test-brevo-key",
  BREVO_API_URL: fake.url,
  MAIL_FROM_EMAIL: "no-reply@forum.example.test",
  FRONTEND_URL: "https://forum.example.test",
  MAIL_TIMEOUT_MS: "2000",
  AUTH_RATE_LIMIT_EMAIL_MAX: "2", // per email address
  AUTH_RATE_LIMIT_IP_MAX: "25", // per client address (forgot / resend / register)
  AUTH_RATE_LIMIT_TOKEN_MAX: "3", // per client address (verify / reset)
  AUTH_RATE_LIMIT_WINDOW_MS: "3600000",
  AUTH_RATE_LIMIT_TOKEN_WINDOW_MS: "3600000",
});
delete process.env.TRUST_PROXY;

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { waitForBackgroundWork } = await import("../src/utils/background.js");

const mem = createAuthMemoryDb();
const original = { execute: db.execute, getConnection: db.getConnection };
mem.install(db);

const app = express();
app.use(express.json());
app.use("/api", mainRouter);
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}/api`;

const quiet = {};
before(() => {
  for (const name of ["error", "warn"]) {
    quiet[name] = console[name];
    console[name] = () => {};
  }
});
after(async () => {
  Object.assign(console, quiet);
  Object.assign(db, original);
  await new Promise((resolve) => server.close(resolve));
  await fake.close();
  await db.end();
});
// Accounts and mail are cleared between tests; the limiters deliberately are
// not (they live in the app), so each test uses an endpoint of its own.
beforeEach(() => {
  mem.reset();
  fake.reset();
});

const post = async (path, body, headers = {}) => {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
};
const emailsTo = (address) => fake.requests.filter((r) => r.body?.to?.[0]?.email === address);

describe("forgot-password limits", () => {
  const forgot = (email, headers) => post("/auth/forgot-password", { email }, headers);

  test("per email: over the limit it still answers exactly the same, but sends nothing", async () => {
    await mem.addUser({ email: "victim@example.com" });

    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await forgot("victim@example.com"));
    await waitForBackgroundWork();

    for (const answer of answers) {
      assert.equal(answer.status, 200);
      assert.deepEqual(answer.body, answers[0].body);
    }
    assert.ok(Number(answers[3].headers.get("retry-after")) > 0, "the limit really was reached");
    assert.equal(emailsTo("victim@example.com").length, 2, "only the first two are sent");
  });

  test("a stranger cannot use up the quota to lock the owner out of an unknown address either", async () => {
    // The limit counts requests for the address whether or not an account exists,
    // so the answers for a real and an invented address stay identical.
    await mem.addUser({ email: "real@example.com" });
    const real = [];
    const invented = [];
    for (let i = 0; i < 3; i++) {
      real.push(await forgot("real@example.com"));
      invented.push(await forgot("invented@example.com"));
    }
    await waitForBackgroundWork();

    for (const answer of [...real, ...invented]) assert.equal(answer.status, 200);
    assert.deepEqual(real.map((a) => a.body), invented.map((a) => a.body));
    // Both addresses hit their limit on the third request, the same way.
    assert.ok(real[2].headers.get("retry-after") && invented[2].headers.get("retry-after"));
    assert.ok(!real[1].headers.get("retry-after") && !invented[1].headers.get("retry-after"));
  });

  test("addresses that are one account share one limit (Gmail dots and tags)", async () => {
    await mem.addUser({ email: "johndoe@gmail.com" });

    const first = await forgot("johndoe@gmail.com");
    const second = await forgot("J.ohn.doe+one@Gmail.com");
    const third = await forgot("john.doe+two@GMAIL.com"); // the third for one account
    await waitForBackgroundWork();

    assert.deepEqual([first.status, second.status, third.status], [200, 200, 200]);
    assert.ok(third.headers.get("retry-after"), "the third was limited");
    assert.equal(emailsTo("johndoe@gmail.com").length, 2);
  });

  test("per address: after 25 requests it answers 429 RATE_LIMITED with Retry-After", async () => {
    // The earlier tests in this file used 13 of this address's 25. Top it up
    // with fresh email addresses until it says stop: that must be the 26th.
    let blocked = null;
    let accepted = 0;
    for (let i = 0; i < 30 && !blocked; i++) {
      const response = await forgot(`someone${i}@example.com`);
      if (response.status === 429) blocked = response;
      else accepted += 1;
    }

    assert.ok(blocked, "never limited");
    assert.equal(accepted, 25 - 13);
    assert.equal(blocked.body.code, "RATE_LIMITED");
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.equal(emailsTo(`someone${accepted}@example.com`).length, 0);
  });

  test("a forged X-Forwarded-For does not help (TRUST_PROXY is off)", async () => {
    const response = await forgot("another@example.com", { "x-forwarded-for": "203.0.113.77" });
    assert.equal(response.status, 429);
  });
});

describe("resend-verification limits", () => {
  const resend = (email) => post("/auth/resend-verification", { email });

  test("each endpoint counts on its own: forgot-password being limited does not limit this", async () => {
    await mem.addUser({ email: "late@example.com", verified: false });
    const response = await resend("late@example.com");
    await waitForBackgroundWork();
    assert.equal(response.status, 200);
    assert.equal(emailsTo("late@example.com").length, 1);
  });

  test("per email: the third request gets the same answer and no email", async () => {
    await mem.addUser({ email: "later@example.com", verified: false });
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await resend("later@example.com"));
    await waitForBackgroundWork();

    for (const answer of answers) assert.deepEqual([answer.status, answer.body], [200, answers[0].body]);
    assert.ok(answers[2].headers.get("retry-after") && !answers[1].headers.get("retry-after"));
    assert.equal(emailsTo("later@example.com").length, 2, "only the first two are sent");
  });
});

describe("token endpoints", () => {
  test("verify-email: the fourth try from one address is 429, even with a forged forwarding header", async () => {
    const tries = [];
    for (let i = 0; i < 3; i++) {
      tries.push(await post("/auth/verify-email", { token: "q".repeat(43) }));
    }
    for (const t of tries) assert.deepEqual([t.status, t.body.code], [400, "TOKEN_INVALID"]);

    const blocked = await post("/auth/verify-email", { token: "q".repeat(43) });
    assert.deepEqual([blocked.status, blocked.body.code], [429, "RATE_LIMITED"]);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);

    const forged = await post("/auth/verify-email", { token: "q".repeat(43) }, { "x-forwarded-for": "198.51.100.9" });
    assert.equal(forged.status, 429);
  });

  test("reset-password: limited the same way, and a limited request changes nothing", async () => {
    await mem.addUser({ email: "me@example.com", password: "the-old-password-1" });
    await post("/auth/forgot-password", { email: "me@example.com" }).catch(() => null);

    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await post("/auth/reset-password", { token: "r".repeat(43), password: "the-new-password-2" }));
    }

    assert.deepEqual(results.map((r) => r.status), [400, 400, 400, 429]);
    assert.equal(results[3].body.code, "RATE_LIMITED");
    assert.equal(mem.byEmail("me@example.com").token_version, 0);
  });

  test("verify-email and reset-password do not share a counter", async () => {
    // verify-email was exhausted above; reset-password was too, separately.
    // Neither blocked the other from reaching its own limit, which is why
    // each needed its own three tries above.
    const verify = await post("/auth/verify-email", { token: "q".repeat(43) });
    const reset = await post("/auth/reset-password", { token: "r".repeat(43), password: "the-new-password-2" });
    assert.deepEqual([verify.status, reset.status], [429, 429]);
  });
});

describe("registration limit", () => {
  test("one address can register only so often; a refused attempt creates nothing", async () => {
    const attempt = (i) =>
      post("/auth/register", {
        firstName: "Abdisa",
        lastName: "Waritu",
        email: `person${i}@example.com`,
        password: "a-good-password",
      });

    const statuses = [];
    for (let i = 0; i < 28; i++) statuses.push((await attempt(i)).status);

    assert.deepEqual(statuses, [...Array(25).fill(201), 429, 429, 429]);
    assert.equal(mem.state.users.size, 25);
    assert.equal(fake.requests.length, 25, "one email per account, none for refused attempts");
  });
});
