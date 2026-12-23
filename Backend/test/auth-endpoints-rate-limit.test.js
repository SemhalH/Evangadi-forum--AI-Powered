import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import express from "express";
import { createAuthMemoryDb } from "../test-support/auth-memory-db.js";
import { setMailTransportForTests } from "../src/utils/mail/mailer.js";

// Configure the test environment before importing the application.
Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_SECRET: "rate-limit-test-secret",
  EMAIL_USER: "test-sender@example.test",
  EMAIL_PASSWORD: "test-password",
  MAIL_FROM_EMAIL: "test-sender@example.test",
  MAIL_FROM_NAME: "Evangadi Forum",
  FRONTEND_URL: "https://forum.example.test",
  MAIL_TIMEOUT_MS: "2000",
  AUTH_RATE_LIMIT_EMAIL_MAX: "2",
  AUTH_RATE_LIMIT_IP_MAX: "25",
  AUTH_RATE_LIMIT_TOKEN_MAX: "3",
  AUTH_RATE_LIMIT_WINDOW_MS: "3600000",
  AUTH_RATE_LIMIT_TOKEN_WINDOW_MS: "3600000",
});

delete process.env.TRUST_PROXY;

// Fake Nodemailer transport: no real emails are sent.
const fake = {
  messages: [],

  async sendMail(message) {
    this.messages.push(message);

    return {
      messageId: `test-message-${this.messages.length}`,
      accepted: [getAddress(message.to)],
      rejected: [],
    };
  },

  reset() {
    this.messages.length = 0;
  },
};

function getAddress(recipient) {
  if (typeof recipient === "string") return recipient;

  if (Array.isArray(recipient)) {
    return recipient.map(getAddress);
  }

  return recipient?.address || "";
}

setMailTransportForTests(fake);

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { waitForBackgroundWork } = await import("../src/utils/background.js");

const mem = createAuthMemoryDb();
const original = {
  execute: db.execute,
  getConnection: db.getConnection,
};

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

  setMailTransportForTests(null);

  await db.end();
});

// Accounts and mail are cleared between tests.
// The rate limiters deliberately remain active because they live in the app.
beforeEach(() => {
  mem.reset();
  fake.reset();
});

const post = async (path, body, headers = {}) => {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });

  return {
    status: response.status,
    headers: response.headers,
    body: await response.json(),
  };
};

const emailsTo = (address) =>
  fake.messages.filter((message) => {
    const recipient = getAddress(message.to);

    return Array.isArray(recipient)
      ? recipient.includes(address)
      : recipient === address;
  });

describe("forgot-password limits", () => {
  const forgot = (email, headers) =>
    post("/auth/forgot-password", { email }, headers);

  test("per email: over the limit it still answers exactly the same, but sends nothing", async () => {
    await mem.addUser({ email: "victim@example.com" });

    const answers = [];

    for (let i = 0; i < 4; i++) {
      answers.push(await forgot("victim@example.com"));
    }

    await waitForBackgroundWork();

    for (const answer of answers) {
      assert.equal(answer.status, 200);
      assert.deepEqual(answer.body, answers[0].body);
    }

    assert.ok(
      Number(answers[3].headers.get("retry-after")) > 0,
      "the limit really was reached",
    );

    assert.equal(
      emailsTo("victim@example.com").length,
      2,
      "only the first two are sent",
    );
  });

  test("a stranger cannot use up the quota to lock the owner out of an unknown address either", async () => {
    await mem.addUser({ email: "real@example.com" });

    const real = [];
    const invented = [];

    for (let i = 0; i < 3; i++) {
      real.push(await forgot("real@example.com"));
      invented.push(await forgot("invented@example.com"));
    }

    await waitForBackgroundWork();

    for (const answer of [...real, ...invented]) {
      assert.equal(answer.status, 200);
    }

    assert.deepEqual(
      real.map((answer) => answer.body),
      invented.map((answer) => answer.body),
    );

    assert.ok(
      real[2].headers.get("retry-after") &&
        invented[2].headers.get("retry-after"),
    );

    assert.ok(
      !real[1].headers.get("retry-after") &&
        !invented[1].headers.get("retry-after"),
    );
  });

  test("addresses that are one account share one limit (Gmail dots and tags)", async () => {
    await mem.addUser({ email: "johndoe@gmail.com" });

    const first = await forgot("johndoe@gmail.com");
    const second = await forgot("J.ohn.doe+one@Gmail.com");
    const third = await forgot("john.doe+two@GMAIL.com");

    await waitForBackgroundWork();

    assert.deepEqual(
      [first.status, second.status, third.status],
      [200, 200, 200],
    );

    assert.ok(third.headers.get("retry-after"), "the third was limited");

    assert.equal(emailsTo("johndoe@gmail.com").length, 2);
  });

  test("per address: after 25 requests it answers 429 RATE_LIMITED with Retry-After", async () => {
    let blocked = null;
    let accepted = 0;

    for (let i = 0; i < 30 && !blocked; i++) {
      const response = await forgot(`someone${i}@example.com`);

      if (response.status === 429) {
        blocked = response;
      } else {
        accepted += 1;
      }
    }

    assert.ok(blocked, "never limited");
    assert.equal(accepted, 25 - 13);
    assert.equal(blocked.body.code, "RATE_LIMITED");

    assert.ok(Number(blocked.headers.get("retry-after")) > 0);

    assert.equal(emailsTo(`someone${accepted}@example.com`).length, 0);
  });

  test("a forged X-Forwarded-For does not help (TRUST_PROXY is off)", async () => {
    const response = await forgot("another@example.com", {
      "x-forwarded-for": "203.0.113.77",
    });

    assert.equal(response.status, 429);
  });
});

describe("resend-verification limits", () => {
  const resend = (email) => post("/auth/resend-verification", { email });

  test("each endpoint counts on its own: forgot-password being limited does not limit this", async () => {
    await mem.addUser({
      email: "late@example.com",
      verified: false,
    });

    const response = await resend("late@example.com");

    await waitForBackgroundWork();

    assert.equal(response.status, 200);
    assert.equal(emailsTo("late@example.com").length, 1);
  });

  test("per email: the third request gets the same answer and no email", async () => {
    await mem.addUser({
      email: "later@example.com",
      verified: false,
    });

    const answers = [];

    for (let i = 0; i < 4; i++) {
      answers.push(await resend("later@example.com"));
    }

    await waitForBackgroundWork();

    for (const answer of answers) {
      assert.deepEqual([answer.status, answer.body], [200, answers[0].body]);
    }

    assert.ok(
      answers[2].headers.get("retry-after") &&
        !answers[1].headers.get("retry-after"),
    );

    assert.equal(
      emailsTo("later@example.com").length,
      2,
      "only the first two are sent",
    );
  });
});

describe("token endpoints", () => {
  test("verify-email: the fourth try from one address is 429, even with a forged forwarding header", async () => {
    const tries = [];

    for (let i = 0; i < 3; i++) {
      tries.push(
        await post("/auth/verify-email", {
          token: "q".repeat(43),
        }),
      );
    }

    for (const attempt of tries) {
      assert.deepEqual(
        [attempt.status, attempt.body.code],
        [400, "TOKEN_INVALID"],
      );
    }

    const blocked = await post("/auth/verify-email", {
      token: "q".repeat(43),
    });

    assert.deepEqual(
      [blocked.status, blocked.body.code],
      [429, "RATE_LIMITED"],
    );

    assert.ok(Number(blocked.headers.get("retry-after")) > 0);

    const forged = await post(
      "/auth/verify-email",
      { token: "q".repeat(43) },
      { "x-forwarded-for": "198.51.100.9" },
    );

    assert.equal(forged.status, 429);
  });

  test("reset-password: limited the same way, and a limited request changes nothing", async () => {
    await mem.addUser({
      email: "me@example.com",
      password: "the-old-password-1",
    });

    await post("/auth/forgot-password", {
      email: "me@example.com",
    }).catch(() => null);

    const results = [];

    for (let i = 0; i < 4; i++) {
      results.push(
        await post("/auth/reset-password", {
          token: "r".repeat(43),
          password: "the-new-password-2",
        }),
      );
    }

    assert.deepEqual(
      results.map((result) => result.status),
      [400, 400, 400, 429],
    );

    assert.equal(results[3].body.code, "RATE_LIMITED");
    assert.equal(mem.byEmail("me@example.com").token_version, 0);
  });

  test("verify-email and reset-password do not share a counter", async () => {
    const verify = await post("/auth/verify-email", {
      token: "q".repeat(43),
    });

    const reset = await post("/auth/reset-password", {
      token: "r".repeat(43),
      password: "the-new-password-2",
    });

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

    for (let i = 0; i < 28; i++) {
      statuses.push((await attempt(i)).status);
    }

    assert.deepEqual(statuses, [...Array(25).fill(201), 429, 429, 429]);

    assert.equal(mem.state.users.size, 25);

    assert.equal(
      fake.messages.length,
      25,
      "one email per account, none for refused attempts",
    );
  });
});
