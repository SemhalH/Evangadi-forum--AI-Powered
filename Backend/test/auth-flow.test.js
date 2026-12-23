import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import express from "express";
import { createAuthMemoryDb } from "../test-support/auth-memory-db.js";
import { setMailTransportForTests } from "../src/utils/mail/mailer.js";

// ---------------------------------------------------------------------------
// Environment and fake SMTP transport. Email is captured locally and never
// sent to a real email provider during tests.
// ---------------------------------------------------------------------------
const FRONTEND = "https://forum.example.test";

const fake = {
  messages: [],
  attempts: [],
  mode: "ok",

  reset() {
    this.messages = [];
    this.attempts = [];
    this.mode = "ok";
  },

  setMode(mode) {
    this.mode = mode;
  },

  get requests() {
    return this.messages.map((message) => ({
      body: {
        to: [
          {
            email:
              typeof message.to === "string" ? message.to : message.to?.address,
          },
        ],
        subject: message.subject,
        textContent: message.text || "",
        htmlContent: message.html || "",
      },
    }));
  },

  async sendMail(message) {
    // Record every attempt, including failed attempts.
    this.attempts.push(message);

    if (this.mode === "hang") {
      return new Promise(() => {});
    }

    if (this.mode !== "ok") {
      const error = new Error("Fake SMTP failure");

      if (this.mode === "401") {
        error.responseCode = 535;
      } else if (this.mode === "429") {
        error.responseCode = 450;
      } else {
        error.responseCode = 550;
      }

      throw error;
    }

    // Only successful deliveries are recorded as messages.
    this.messages.push(message);

    return {
      messageId: `<${this.messages.length}@fake-smtp.test>`,
    };
  },
};

Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_SECRET: "auth-flow-test-secret",
  EMAIL_USER: "test-sender@example.com",
  EMAIL_PASSWORD: "test-password",
  MAIL_FROM_EMAIL: "test-sender@example.com",
  MAIL_FROM_NAME: "Evangadi Forum",
  FRONTEND_URL: FRONTEND,
  MAIL_TIMEOUT_MS: "2000",
  AUTH_RATE_LIMIT_IP_MAX: "100000",
  AUTH_RATE_LIMIT_EMAIL_MAX: "100000",
  AUTH_RATE_LIMIT_TOKEN_MAX: "100000",
});

delete process.env.TRUST_PROXY;

// Register the fake before importing the application routes.
setMailTransportForTests(fake);

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { authenticateUser, authorizeAdmin, authorizeModeratorOrAdmin } = await import(
  "../src/middleware/authentication.js"
);
const { hashToken } = await import("../src/api/auth/service/authToken.service.js");
const { waitForBackgroundWork } = await import("../src/utils/background.js");
const jwt = (await import("jsonwebtoken")).default;
const bcrypt = (await import("bcryptjs")).default;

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

// Everything the server logs, so we can prove no secret ever appears in it.
// `logged` is per test (for tests that inspect it); `allLogged` is the whole run.
let logged = [];
const allLogged = [];
const consoleOriginals = {};
const secretsSeen = new Set(["test-password"]);
before(() => {
  for (const name of ["error", "warn", "log", "info"]) {
    consoleOriginals[name] = console[name];
    console[name] = (...args) => {
      const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
      logged.push(line);
      allLogged.push(line);
    };
  }
});
after(async () => {
  // Shut everything down first, so a failed check below can never leave the
  // process hanging; then check the whole run's logs once.
  const everything = allLogged.join("\n");
  Object.assign(console, consoleOriginals);
  Object.assign(db, original);
  await new Promise((resolve) => server.close(resolve));
  setMailTransportForTests(null);
  await db.end();

  // The check is only meaningful if a lot was logged and many secrets were seen.
  assert.ok(allLogged.length >= 15, `only ${allLogged.length} log lines were captured`);
  assert.ok(secretsSeen.size >= 20, `only ${secretsSeen.size} secrets were tracked`);
  for (const secret of secretsSeen) {
    assert.ok(!everything.includes(secret), `a log line contained a secret (${secret.slice(0, 6)}…)`);
  }
});
beforeEach(() => {
  mem.reset();
  fake.reset();
  logged = [];
});
afterEach(() => fake.setMode("ok"));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const call = async (path, { method = "POST", body, token, raw } = {}) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(raw === undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { unparsed: text };
  }
  return { status: response.status, headers: response.headers, body: json };
};

const settle = () => waitForBackgroundWork();

/** Emails the fake Brevo received for an address, oldest first. */
const emailsTo = (address) => fake.requests.filter((r) => r.body?.to?.[0]?.email === address);

/** The token in the link of an email the fake received. */
const tokenIn = (request) => {
  const match = /token=([A-Za-z0-9_-]{43})/.exec(request.body.textContent);
  assert.ok(match, "the email has no token link");
  secretsSeen.add(match[1]);
  return match[1];
};

const lastTokenFor = (address) => tokenIn(emailsTo(address).at(-1));

const register = (overrides = {}) =>
  call("/auth/register", {
    body: {
      firstName: "Abdisa",
      lastName: "Waritu",
      email: "learner@example.com",
      password: "a-good-password",
      ...overrides,
    },
  });

const login = (email, password) => call("/auth/login", { body: { email, password } });

const GENERIC_INVALID = "This link is invalid or has expired. Please request a new one.";

const signedToken = (user, extra = {}) =>
  jwt.sign(
    {
      id: user.user_id,
      firstName: user.first_name,
      lastName: user.last_name,
      email: user.email,
      role: user.role,
      accountStatus: "active",
      ...extra,
    },
    process.env.JWT_SECRET,
    { expiresIn: "1d" },
  );

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// ---------------------------------------------------------------------------
describe("registration", () => {
  test("creates an unverified account and emails a verification link", async () => {
    const response = await register();

    assert.equal(response.status, 201);
    assert.equal(response.body.success, true);
    assert.equal(response.body.verificationEmailSent, true);
    assert.deepEqual(
      { ...response.body.user, id: undefined },
      {
        id: undefined,
        firstName: "Abdisa",
        lastName: "Waritu",
        email: "learner@example.com",
        role: "user",
        accountStatus: "active",
        emailVerified: false,
        avatarUrl: null,
      },
    );
    assert.equal(response.body.token, undefined, "registration must not sign anyone in");

    const user = mem.byEmail("learner@example.com");
    assert.equal(user.email_verified_at, null);
    assert.equal(user.token_version, 0);
    assert.ok(await bcrypt.compare("a-good-password", user.password_hash));

    const [email, ...others] = emailsTo("learner@example.com");
    assert.equal(others.length, 0);
    assert.equal(email.body.subject, "Verify your email address for Evangadi Forum");
    assert.match(email.body.textContent, new RegExp(`${FRONTEND}/verify-email\\?token=`));
  });

  test("stores only the token's hash, which expires in 24 hours", async () => {
    await register();
    const token = lastTokenFor("learner@example.com");

    const [row] = mem.tokens.tokens;
    assert.equal(row.token_hash, hashToken(token));
    assert.equal(row.purpose, "verify_email");
    assert.equal(row.expires_at - row.created_at, 24 * HOUR);
    assert.ok(!JSON.stringify(mem.tokens.tokens).includes(token));
  });

  test("keeps the existing email normalization: the account and the email use the same address", async () => {
    const response = await register({ email: "John.Doe+news@Gmail.com" });

    assert.equal(response.status, 201);
    assert.equal(response.body.user.email, "johndoe@gmail.com");
    assert.ok(mem.byEmail("johndoe@gmail.com"));
    assert.equal(emailsTo("johndoe@gmail.com").length, 1);
  });

  test("an unverified person cannot sign in before verifying", async () => {
    await register();

    const attempt = await login("learner@example.com", "a-good-password");

    assert.equal(attempt.status, 403);
    assert.equal(attempt.body.code, "EMAIL_NOT_VERIFIED");
    assert.equal(attempt.body.token, undefined);
  });

  describe("password policy: 8 characters up to 72 bytes", () => {
    const cases = [
      ["7 characters", "abcdefg", 400, /at least 8 characters/],
      ["empty", "", 400, /Password is required/],
      ["8 characters", "abcdefgh", 201],
      ["exactly 72 bytes", "a".repeat(72), 201],
      ["73 bytes", "a".repeat(73), 400, /at most 72 bytes/],
      ["many accented letters (37 chars = 74 bytes)", "é".repeat(37), 400, /at most 72 bytes/],
      ["accented letters within 72 bytes (36 chars = 72 bytes)", "é".repeat(36), 201],
      ["emoji within 72 bytes (18 x 4 bytes)", "😀".repeat(18), 201],
      ["emoji over 72 bytes (19 x 4 bytes)", "😀".repeat(19), 400, /at most 72 bytes/],
      ["a number instead of text", 12345678, 400, /Password is required/],
      ["a list instead of text", ["abcdefgh"], 400, /Password is required/],
    ];
    for (const [name, password, status, message] of cases) {
      test(name, async () => {
        const response = await register({ password });
        assert.equal(response.status, status, JSON.stringify(response.body));
        if (message) assert.match(response.body.msg, message);
        if (status === 400) assert.equal(mem.state.users.size, 0, "no account may be created");
      });
    }
  });

  test("rejects invalid input without creating an account or sending email", async () => {
    const bad = [
      { firstName: "Ab" },
      { lastName: "" },
      { email: "not-an-email" },
      { email: "" },
      { firstName: undefined },
      { password: undefined },
    ];
    for (const overrides of bad) {
      const response = await register(overrides);
      assert.equal(response.status, 400, JSON.stringify(overrides));
    }
    assert.equal(mem.state.users.size, 0);
    assert.equal(fake.requests.length, 0);
  });

  test("a second registration with the same address is refused as before", async () => {
    await register();
    const again = await register();

    assert.equal(again.status, 400);
    assert.equal(again.body.msg, "User already exists with this email.");
    assert.equal(mem.state.users.size, 1);
  });

  describe("email delivery problems never fail registration", () => {
    for (const mode of ["500", "401", "429", "400", "redirect"]) {
      test(`provider answers ${mode}`, async () => {
        fake.setMode(mode);
        const response = await register();

        assert.equal(response.status, 201);
        assert.equal(response.body.verificationEmailSent, false);
        assert.ok(mem.byEmail("learner@example.com"), "the account exists");
        assert.equal(mem.tokens.tokens.length, 1, "a token exists, so a resend can replace it");
      });
    }

    test("provider never answers: gives up within five seconds", async () => {
      fake.setMode("hang");
      const started = Date.now();
      const response = await register();

      assert.equal(response.status, 201);
      assert.equal(response.body.verificationEmailSent, false);
      assert.ok(Date.now() - started < 4000, "the configured 2 s timeout applies");
    });

    test("email not configured at all", async () => {
      const savedUser = process.env.EMAIL_USER;
      const savedPassword = process.env.EMAIL_PASSWORD;

      process.env.EMAIL_USER = "";
      process.env.EMAIL_PASSWORD = "";

      try {
        const response = await register();

        assert.equal(response.status, 201);
        assert.equal(response.body.verificationEmailSent, false);
        assert.equal(fake.requests.length, 0);
      } finally {
        process.env.EMAIL_USER = savedUser;
        process.env.EMAIL_PASSWORD = savedPassword;
      }
    });

    test("the database failing while creating the token", async () => {
      mem.failNext("FOR UPDATE", new Error("lock wait timeout"));
      const response = await register();

      assert.equal(response.status, 201);
      assert.equal(response.body.verificationEmailSent, false);
      assert.equal(fake.requests.length, 0);
      assert.ok(mem.byEmail("learner@example.com"));
    });
  });
});

// ---------------------------------------------------------------------------
describe("verifying an email address", () => {
  const verify = (token) => call("/auth/verify-email", { body: { token } });

  test("a valid link verifies the account, then the person can sign in", async () => {
    await register();
    const token = lastTokenFor("learner@example.com");

    const response = await verify(token);

    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.notEqual(mem.byEmail("learner@example.com").email_verified_at, null);
    const session = await login("learner@example.com", "a-good-password");
    assert.equal(session.status, 200);
    assert.equal(session.body.user.emailVerified, true);
  });

  test("the same link cannot be used twice", async () => {
    await register();
    const token = lastTokenFor("learner@example.com");

    assert.equal((await verify(token)).status, 200);
    const second = await verify(token);

    assert.equal(second.status, 400);
    assert.deepEqual(second.body, { msg: GENERIC_INVALID, code: "TOKEN_INVALID" });
  });

  test("an expired link is refused and leaves the account unverified", async () => {
    await register();
    const token = lastTokenFor("learner@example.com");
    mem.advance(24 * HOUR);

    const response = await verify(token);

    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { msg: GENERIC_INVALID, code: "TOKEN_INVALID" });
    assert.equal(mem.byEmail("learner@example.com").email_verified_at, null);
  });

  test("a link is still good just before it expires", async () => {
    await register();
    const token = lastTokenFor("learner@example.com");
    mem.advance(24 * HOUR - 1);

    assert.equal((await verify(token)).status, 200);
  });

  test("every kind of bad token gets the identical answer", async () => {
    await register();
    const real = lastTokenFor("learner@example.com");
    const bad = [
      "x".repeat(43), // right shape, never issued
      real.slice(0, -1), // truncated
      `${real}A`, // extended
      "",
      "%$#@",
      12345,
      null,
      ["a"],
      { token: real },
      undefined,
    ];
    for (const token of bad) {
      const response = await verify(token);
      assert.equal(response.status, 400, JSON.stringify(token));
      assert.deepEqual(response.body, { msg: GENERIC_INVALID, code: "TOKEN_INVALID" });
    }
    // A request with no JSON body at all is a 400 too, never a 500.
    const noBody = await call("/auth/verify-email", { raw: "" });
    assert.deepEqual([noBody.status, noBody.body.code], [400, "TOKEN_INVALID"]);
    assert.equal(mem.byEmail("learner@example.com").email_verified_at, null);
  });

  test("a password-reset link cannot verify an email address", async () => {
    await register();
    await call("/auth/forgot-password", { body: { email: "learner@example.com" } });
    await settle();
    const resetToken = lastTokenFor("learner@example.com");

    const response = await verify(resetToken);

    assert.equal(response.status, 400);
    assert.equal(mem.byEmail("learner@example.com").email_verified_at, null);
  });

  test("simultaneous clicks: exactly one succeeds", async () => {
    await register();
    const token = lastTokenFor("learner@example.com");

    const responses = await Promise.all(Array.from({ length: 6 }, () => verify(token)));

    assert.equal(responses.filter((r) => r.status === 200).length, 1);
    assert.equal(responses.filter((r) => r.status === 400).length, 5);
  });

  test("if saving fails, nothing changes and the link still works", async () => {
    await register();
    const token = lastTokenFor("learner@example.com");
    mem.failNext("UPDATE users SET email_verified_at", new Error("connection lost"));

    const failed = await verify(token);

    assert.equal(failed.status, 500);
    assert.equal(mem.log.rollbacks, 1);
    assert.equal(mem.byEmail("learner@example.com").email_verified_at, null);
    assert.equal(mem.tokens.tokens[0].used_at, null, "the token must not be spent");
    assert.equal((await verify(token)).status, 200);
  });

  test("a new link replaces the old one", async () => {
    await register();
    const oldToken = lastTokenFor("learner@example.com");
    await call("/auth/resend-verification", { body: { email: "learner@example.com" } });
    await settle();
    const newToken = lastTokenFor("learner@example.com");

    assert.notEqual(oldToken, newToken);
    assert.equal((await verify(oldToken)).status, 400);
    assert.equal((await verify(newToken)).status, 200);
  });

  test("an already-verified account is unharmed by an old valid link", async () => {
    await register();
    const token = lastTokenFor("learner@example.com");
    const user = mem.byEmail("learner@example.com");
    user.email_verified_at = new Date(12345);

    assert.equal((await verify(token)).status, 200);
    assert.equal(user.email_verified_at.getTime(), 12345, "the original time is kept");
  });
});

// ---------------------------------------------------------------------------
describe("asking for another verification email", () => {
  const resend = (email) => call("/auth/resend-verification", { body: { email } });

  test("an unverified account gets a new working link", async () => {
    await mem.addUser({ email: "late@example.com", verified: false });

    const response = await resend("late@example.com");
    await settle();

    assert.equal(response.status, 200);
    assert.equal(emailsTo("late@example.com").length, 1);
    const token = lastTokenFor("late@example.com");
    assert.equal((await call("/auth/verify-email", { body: { token } })).status, 200);
  });

  test("the answer is identical for every kind of address", async () => {
    await mem.addUser({ email: "unverified@example.com", verified: false });
    await mem.addUser({ email: "verified@example.com", verified: true });
    await mem.addUser({ email: "banned@example.com", verified: false, status: "banned" });

    const answers = [];
    for (const email of [
      "unverified@example.com",
      "verified@example.com",
      "banned@example.com",
      "nobody@example.com",
    ]) {
      const response = await resend(email);
      answers.push({ status: response.status, body: response.body });
    }
    await settle();

    for (const answer of answers) assert.deepEqual(answer, answers[0]);
    assert.equal(answers[0].status, 200);
    // ...but only the account that needs it receives mail.
    assert.equal(emailsTo("unverified@example.com").length, 1);
    for (const address of ["verified@example.com", "banned@example.com", "nobody@example.com"]) {
      assert.equal(emailsTo(address).length, 0, address);
    }
  });

  test("a suspended, unverified account can still be sent a link", async () => {
    await mem.addUser({
      email: "suspended@example.com",
      verified: false,
      status: "suspended",
      suspendedUntil: new Date(Date.now() + 1000 * HOUR),
    });
    await resend("suspended@example.com");
    await settle();
    assert.equal(emailsTo("suspended@example.com").length, 1);
  });

  test("finds the account the same way login does (Gmail dots and tags)", async () => {
    await mem.addUser({ email: "johndoe@gmail.com", verified: false });
    await resend("John.Doe+anything@Gmail.com");
    await settle();
    assert.equal(emailsTo("johndoe@gmail.com").length, 1);
  });

  test("a malformed address is a 400, and nothing is looked up", async () => {
    for (const email of ["", "nope", undefined, 5, ["a@b.co"], "a@b"]) {
      const response = await resend(email);
      assert.equal(response.status, 400, JSON.stringify(email));
    }
    assert.equal(fake.requests.length, 0);
  });

  test("a mail outage does not change the answer", async () => {
    await mem.addUser({ email: "late@example.com", verified: false });
    const healthy = await resend("late@example.com");
    fake.setMode("500");
    const outage = await resend("late@example.com");
    await settle();

    assert.deepEqual(outage, { ...outage, status: 200, body: healthy.body });
  });

  test("the answer does not wait for the mail provider (no timing difference)", async () => {
    await mem.addUser({ email: "late@example.com", verified: false });
    fake.setMode("hang");
    const started = Date.now();

    const real = await resend("late@example.com");
    const realTook = Date.now() - started;
    const unknownStarted = Date.now();
    const unknown = await resend("nobody@example.com");
    const unknownTook = Date.now() - unknownStarted;

    assert.deepEqual(real.body, unknown.body);
    assert.ok(realTook < 500, `answered after ${realTook} ms although the provider hangs`);
    assert.ok(unknownTook < 500);
    await settle();
  });

  test("a failure behind the scenes is logged without secrets and never reaches the caller", async () => {
    await mem.addUser({ email: "late@example.com", verified: false });
    mem.failNext("FOR UPDATE", new Error("boom with late@example.com inside"));

    const response = await resend("late@example.com");
    await settle();

    assert.equal(response.status, 200);
    const joined = logged.join("\n");
    assert.ok(!joined.includes("late@example.com"), "the address leaked into a log");
    assert.ok(!joined.includes("boom"), "the error text leaked into a log");
  });
});

// ---------------------------------------------------------------------------
describe("signing in", () => {
  test("a verified account signs in; the token carries its version", async () => {
    const user = await mem.addUser({ email: "ok@example.com", password: "right-password-1" });

    const response = await login("ok@example.com", "right-password-1");

    assert.equal(response.status, 200);
    assert.equal(response.body.user.emailVerified, true);
    assert.equal(response.body.user.role, "user");
    const payload = jwt.decode(response.body.token);
    assert.equal(payload.id, user.user_id);
    assert.equal(payload.tokenVersion, 0);
  });

  test("unverified with the right password: 403 EMAIL_NOT_VERIFIED, never 401, no token", async () => {
    await mem.addUser({ email: "new@example.com", password: "right-password-1", verified: false });

    const response = await login("new@example.com", "right-password-1");

    assert.equal(response.status, 403);
    assert.equal(response.body.code, "EMAIL_NOT_VERIFIED");
    assert.match(response.body.msg, /verify your email/i);
    assert.equal(response.body.token, undefined);
    assert.equal(response.body.user, undefined);
  });

  test("unverified with the WRONG password: the usual 401, so nothing is revealed", async () => {
    await mem.addUser({ email: "new@example.com", password: "right-password-1", verified: false });

    const wrong = await login("new@example.com", "wrong-password");
    const unknown = await login("nobody@example.com", "wrong-password");

    assert.deepEqual([wrong.status, wrong.body], [401, { msg: "Invalid email or password" }]);
    assert.deepEqual(wrong, { ...unknown, headers: wrong.headers });
  });

  test("a banned account is refused with the existing message, verified or not", async () => {
    await mem.addUser({ email: "b1@example.com", password: "right-password-1", status: "banned" });
    await mem.addUser({ email: "b2@example.com", password: "right-password-1", status: "banned", verified: false });

    for (const email of ["b1@example.com", "b2@example.com"]) {
      const response = await login(email, "right-password-1");
      assert.deepEqual([response.status, response.body.msg], [401, "Your account has been banned"]);
    }
  });

  test("suspension behaves as before: active suspension refused, expired one cleared", async () => {
    await mem.addUser({
      email: "s1@example.com",
      password: "right-password-1",
      status: "suspended",
      suspendedUntil: new Date(Date.now() + HOUR),
    });
    await mem.addUser({
      email: "s2@example.com",
      password: "right-password-1",
      status: "suspended",
      suspendedUntil: new Date(Date.now() - HOUR),
    });

    const still = await login("s1@example.com", "right-password-1");
    const over = await login("s2@example.com", "right-password-1");

    assert.deepEqual([still.status, still.body.msg], [401, "Your account is temporarily suspended"]);
    assert.equal(over.status, 200);
    assert.equal(mem.byEmail("s2@example.com").account_status, "active");

    // The automatic reactivation is recorded, once, against the account.
    const s2 = mem.byEmail("s2@example.com").user_id;
    assert.equal(mem.state.audit.length, 1);
    const [entry] = mem.state.audit;
    assert.deepEqual(
      [entry.actor_id, entry.target_type, entry.target_id, entry.action_type],
      [s2, "user", s2, "account_active"],
    );
    assert.equal(entry.metadata.automatic, true);
    assert.equal(entry.metadata.reason, "suspension_expired");

    // A second sign-in finds the account already active: nothing more is recorded.
    assert.equal((await login("s2@example.com", "right-password-1")).status, 200);
    assert.equal(mem.state.audit.length, 1);
  });

  test("administrators and moderators (verified by the migration) sign in with their role intact", async () => {
    await mem.addUser({ email: "admin@example.com", password: "right-password-1", role: "admin" });
    await mem.addUser({ email: "mod@example.com", password: "right-password-1", role: "moderator" });

    const admin = await login("admin@example.com", "right-password-1");
    const moderator = await login("mod@example.com", "right-password-1");

    assert.equal(admin.body.user.role, "admin");
    assert.equal(moderator.body.user.role, "moderator");
  });

  test("an account with a short legacy password (6 characters) can still sign in", async () => {
    await mem.addUser({ email: "legacy@example.com", password: "sixsix" });
    assert.equal((await login("legacy@example.com", "sixsix")).status, 200);
  });
});

// ---------------------------------------------------------------------------
describe("forgotten password", () => {
  const forgot = (email) => call("/auth/forgot-password", { body: { email } });

  test("an existing account gets a link that lasts 30 minutes", async () => {
    await mem.addUser({ email: "me@example.com" });

    const response = await forgot("me@example.com");
    await settle();

    assert.equal(response.status, 200);
    const [email] = emailsTo("me@example.com");
    assert.equal(email.body.subject, "Reset your Evangadi Forum password");
    assert.match(email.body.textContent, new RegExp(`${FRONTEND}/reset-password\\?token=`));
    assert.match(email.body.textContent, /30 minutes/);
    const token = tokenIn(email);
    const [row] = mem.tokens.tokens;
    assert.equal(row.token_hash, hashToken(token));
    assert.equal(row.purpose, "reset_password");
    assert.equal(row.expires_at - row.created_at, 30 * MINUTE);
  });

  test("the answer is identical whether or not the account exists, and mail goes only to real accounts", async () => {
    await mem.addUser({ email: "real@example.com" });
    await mem.addUser({ email: "banned@example.com", status: "banned" });
    await mem.addUser({ email: "unverified@example.com", verified: false });
    await mem.addUser({
      email: "suspended@example.com",
      status: "suspended",
      suspendedUntil: new Date(Date.now() + 10 * HOUR),
    });

    const answers = [];
    for (const email of [
      "real@example.com",
      "nobody@example.com",
      "banned@example.com",
      "unverified@example.com",
      "suspended@example.com",
    ]) {
      const response = await forgot(email);
      answers.push({ status: response.status, body: response.body });
    }
    await settle();

    for (const answer of answers) assert.deepEqual(answer, answers[0]);
    assert.equal(answers[0].status, 200);
    for (const address of ["real@example.com", "unverified@example.com", "suspended@example.com"]) {
      assert.equal(emailsTo(address).length, 1, address);
    }
    for (const address of ["nobody@example.com", "banned@example.com"]) {
      assert.equal(emailsTo(address).length, 0, address);
    }
  });

  test("finds the account the same way login does (Gmail dots and tags)", async () => {
    await mem.addUser({ email: "johndoe@gmail.com" });
    await forgot("J.ohn.Doe+x@Gmail.com");
    await settle();
    assert.equal(emailsTo("johndoe@gmail.com").length, 1);
  });

  test("a new request replaces the earlier link", async () => {
    await mem.addUser({ email: "me@example.com" });
    await forgot("me@example.com");
    await settle();
    const first = lastTokenFor("me@example.com");
    await forgot("me@example.com");
    await settle();
    const second = lastTokenFor("me@example.com");

    const attempt = (token) =>
      call("/auth/reset-password", { body: { token, password: "brand-new-pass-1" } });
    assert.equal((await attempt(first)).status, 400);
    assert.equal((await attempt(second)).status, 200);
  });

  test("a malformed address is a 400", async () => {
    for (const email of ["", "nope", undefined, 7]) {
      assert.equal((await forgot(email)).status, 400, JSON.stringify(email));
    }
  });

  test("a mail outage or a database error changes nothing the caller can see", async () => {
    await mem.addUser({ email: "me@example.com" });
    const healthy = await forgot("me@example.com");
    await settle();

    fake.setMode("500");
    const outage = await forgot("me@example.com");
    await settle();
    fake.setMode("ok");
    mem.failNext("FOR UPDATE", new Error("deadlock"));
    const dbError = await forgot("me@example.com");
    await settle();

    for (const response of [outage, dbError]) {
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, healthy.body);
    }
  });

  test("the answer does not wait for the mail provider", async () => {
    await mem.addUser({ email: "me@example.com" });
    fake.setMode("hang");
    const started = Date.now();

    const response = await forgot("me@example.com");

    assert.equal(response.status, 200);
    assert.ok(Date.now() - started < 500);
    await settle();
  });
});

// ---------------------------------------------------------------------------
describe("resetting a password", () => {
  const reset = (token, password) => call("/auth/reset-password", { body: { token, password } });

  /** A verified user who has asked for a reset link; returns the user and token. */
  const withResetLink = async (extra = {}) => {
    const user = await mem.addUser({
      email: "me@example.com",
      password: "the-old-password-1",
      ...extra,
    });
    await call("/auth/forgot-password", { body: { email: "me@example.com" } });
    await settle();
    return { user, token: lastTokenFor("me@example.com") };
  };

  test("sets the new password; the old one stops working", async () => {
    const { token } = await withResetLink();

    const response = await reset(token, "the-new-password-2");

    assert.equal(response.status, 200);
    assert.equal(response.body.token, undefined, "reset must not sign anyone in");
    assert.equal((await login("me@example.com", "the-new-password-2")).status, 200);
    const old = await login("me@example.com", "the-old-password-1");
    assert.deepEqual([old.status, old.body.msg], [401, "Invalid email or password"]);
  });

  test("a session signed before the reset is ended; a new one works", async () => {
    const { user, token } = await withResetLink();
    const before = (await login("me@example.com", "the-old-password-1")).body.token;
    assert.equal((await call("/auth/me", { method: "GET", token: before })).status, 200);

    await reset(token, "the-new-password-2");

    const after = await call("/auth/me", { method: "GET", token: before });
    assert.equal(after.status, 401);
    assert.match(after.body.msg, /session has ended/i);
    assert.equal(mem.find(user.user_id).token_version, 1);
    const fresh = (await login("me@example.com", "the-new-password-2")).body.token;
    assert.equal((await call("/auth/me", { method: "GET", token: fresh })).status, 200);
    assert.equal(jwt.decode(fresh).tokenVersion, 1);
  });

  test("other people's sessions are not touched", async () => {
    const { token } = await withResetLink();
    const other = await mem.addUser({ email: "other@example.com", password: "other-password-1" });
    const otherSession = (await login("other@example.com", "other-password-1")).body.token;

    await reset(token, "the-new-password-2");

    assert.equal((await call("/auth/me", { method: "GET", token: otherSession })).status, 200);
    assert.equal(mem.find(other.user_id).token_version, 0);
  });

  test("the same link cannot be used twice", async () => {
    const { token } = await withResetLink();

    assert.equal((await reset(token, "the-new-password-2")).status, 200);
    const second = await reset(token, "another-password-3");

    assert.deepEqual([second.status, second.body], [400, { msg: GENERIC_INVALID, code: "TOKEN_INVALID" }]);
    assert.equal((await login("me@example.com", "the-new-password-2")).status, 200);
  });

  test("an expired link (30 minutes) is refused and nothing changes", async () => {
    const { user, token } = await withResetLink();
    mem.advance(30 * MINUTE);

    const response = await reset(token, "the-new-password-2");

    assert.deepEqual([response.status, response.body.code], [400, "TOKEN_INVALID"]);
    assert.equal(mem.find(user.user_id).token_version, 0);
    assert.equal((await login("me@example.com", "the-old-password-1")).status, 200);
  });

  test("a link works just before the 30 minutes are up", async () => {
    const { token } = await withResetLink();
    mem.advance(30 * MINUTE - 1);
    assert.equal((await reset(token, "the-new-password-2")).status, 200);
  });

  test("invalid and malformed tokens all get the identical answer", async () => {
    const { token } = await withResetLink();
    for (const bad of ["y".repeat(43), token.slice(1), "", null, 99, ["x"], undefined]) {
      const response = await reset(bad, "the-new-password-2");
      assert.deepEqual([response.status, response.body], [400, { msg: GENERIC_INVALID, code: "TOKEN_INVALID" }]);
    }
    assert.equal((await login("me@example.com", "the-old-password-1")).status, 200);
  });

  test("an email-verification link cannot reset a password", async () => {
    await mem.addUser({ email: "new@example.com", password: "the-old-password-1", verified: false });
    await call("/auth/resend-verification", { body: { email: "new@example.com" } });
    await settle();
    const verifyToken = lastTokenFor("new@example.com");

    const response = await reset(verifyToken, "the-new-password-2");

    assert.equal(response.status, 400);
    assert.equal((await login("new@example.com", "the-old-password-1")).status, 403);
  });

  test("a weak password is refused and does not spend the link", async () => {
    const { token } = await withResetLink();

    for (const [password, message] of [
      ["short", /at least 8 characters/],
      ["", /Password is required/],
      [undefined, /Password is required/],
      ["a".repeat(73), /at most 72 bytes/],
      ["é".repeat(37), /at most 72 bytes/],
      [12345678, /Password is required/],
    ]) {
      const response = await reset(token, password);
      assert.equal(response.status, 400, String(password));
      assert.match(response.body.msg, message);
    }

    assert.equal((await reset(token, "a".repeat(72))).status, 200, "the link still works");
  });

  test("simultaneous attempts with one link: exactly one wins", async () => {
    const { user, token } = await withResetLink();

    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) => reset(token, `racing-password-${i}`)),
    );

    assert.equal(responses.filter((r) => r.status === 200).length, 1);
    assert.equal(responses.filter((r) => r.status === 400).length, 5);
    assert.equal(mem.find(user.user_id).token_version, 1, "the version is raised exactly once");
  });

  test("if saving fails, the password and sessions are unchanged and the link still works", async () => {
    const { user, token } = await withResetLink();
    const session = (await login("me@example.com", "the-old-password-1")).body.token;
    mem.failNext("UPDATE users SET password_hash", new Error("connection lost"));

    const failed = await reset(token, "the-new-password-2");

    assert.equal(failed.status, 500);
    assert.equal(mem.find(user.user_id).token_version, 0);
    assert.equal(mem.tokens.tokens.find((t) => t.purpose === "reset_password").used_at, null);
    assert.equal((await call("/auth/me", { method: "GET", token: session })).status, 200);
    assert.equal((await login("me@example.com", "the-old-password-1")).status, 200);
    assert.equal((await reset(token, "the-new-password-2")).status, 200);
  });

  test("proving control of the mailbox verifies an unverified account", async () => {
    const user = await mem.addUser({
      email: "me@example.com",
      password: "the-old-password-1",
      verified: false,
    });
    await call("/auth/forgot-password", { body: { email: "me@example.com" } });
    await settle();
    const token = lastTokenFor("me@example.com");

    assert.equal((await reset(token, "the-new-password-2")).status, 200);

    assert.notEqual(mem.find(user.user_id).email_verified_at, null);
    assert.equal((await login("me@example.com", "the-new-password-2")).status, 200);
  });

  test("a verified account keeps its original verification time", async () => {
    const { user, token } = await withResetLink();
    await reset(token, "the-new-password-2");
    assert.equal(mem.find(user.user_id).email_verified_at.getTime(), 0);
  });

  test("resetting does not lift a ban", async () => {
    const { user, token } = await withResetLink();
    mem.find(user.user_id).account_status = "banned";

    assert.equal((await reset(token, "the-new-password-2")).status, 200);

    const attempt = await login("me@example.com", "the-new-password-2");
    assert.deepEqual([attempt.status, attempt.body.msg], [401, "Your account has been banned"]);
  });

  test("roles are preserved", async () => {
    const { user, token } = await withResetLink({ role: "admin" });
    await reset(token, "the-new-password-2");
    assert.equal(mem.find(user.user_id).role, "admin");
    assert.equal((await login("me@example.com", "the-new-password-2")).body.user.role, "admin");
  });

  test("the passwords are never logged", async () => {
    const { token } = await withResetLink();
    secretsSeen.add("the-new-password-2");
    secretsSeen.add("the-old-password-1");
    await reset(token, "the-new-password-2");
    await reset(token, "the-new-password-2"); // refused
  });
});

// ---------------------------------------------------------------------------
describe("sessions and existing access rules", () => {
  test("/auth/me reports the verification status", async () => {
    const user = await mem.addUser({ email: "me@example.com" });
    const response = await call("/auth/me", { method: "GET", token: signedToken(user) });

    assert.equal(response.status, 200);
    assert.equal(response.body.user.emailVerified, true);
  });

  test("sign-in and /auth/me return the profile picture, so it survives a reload", async () => {
    const avatarUrl = "/uploads/avatars/9/1700000000000-abc.png";
    const user = await mem.addUser({ email: "pic@example.com", avatarUrl });

    const signIn = await login("pic@example.com", "correct-password-1");
    assert.equal(signIn.status, 200);
    assert.equal(signIn.body.user.avatarUrl, avatarUrl);
    // The picture changes independently of the session, so it is not a claim.
    assert.equal(jwt.decode(signIn.body.token).avatarUrl, undefined);

    const me = await call("/auth/me", { method: "GET", token: signIn.body.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.avatarUrl, avatarUrl);

    // A removed picture is reported as null, which clears it in the browser.
    user.avatar_url = null;
    const after = await call("/auth/me", { method: "GET", token: signIn.body.token });
    assert.equal(after.body.user.avatarUrl, null);
    assert.ok(Object.hasOwn(after.body.user, "avatarUrl"));
  });

  test("accounts without a picture get avatarUrl null on sign-in and /auth/me", async () => {
    const user = await mem.addUser({ email: "nopic@example.com" });
    const signIn = await login("nopic@example.com", "correct-password-1");
    assert.equal(signIn.body.user.avatarUrl, null);
    const me = await call("/auth/me", { method: "GET", token: signedToken(user) });
    assert.equal(me.body.user.avatarUrl, null);
  });

  test("a token signed before this feature (no version claim) keeps working", async () => {
    const user = await mem.addUser({ email: "old@example.com" });
    const legacy = signedToken(user); // no tokenVersion claim at all
    assert.equal(jwt.decode(legacy).tokenVersion, undefined);

    assert.equal((await call("/auth/me", { method: "GET", token: legacy })).status, 200);
  });

  test("a token with the wrong version is refused with 401", async () => {
    const user = await mem.addUser({ email: "me@example.com", tokenVersion: 2 });

    const stale = await call("/auth/me", { method: "GET", token: signedToken(user, { tokenVersion: 1 }) });
    const legacy = await call("/auth/me", { method: "GET", token: signedToken(user) });
    const current = await call("/auth/me", { method: "GET", token: signedToken(user, { tokenVersion: 2 }) });

    assert.equal(stale.status, 401);
    assert.equal(legacy.status, 401);
    assert.equal(current.status, 200);
  });

  test("an account that became unverified is stopped with 403 (never 401), whatever route", async () => {
    const user = await mem.addUser({ email: "me@example.com", verified: false });
    const token = signedToken(user);

    for (const path of ["/auth/me", "/questions", "/rag/documents", "/chat/sessions", "/report"]) {
      const response = await call(path, { method: "GET", token });
      assert.equal(response.status, 403, path);
      assert.equal(response.body.code, "EMAIL_NOT_VERIFIED", path);
    }
  });

  test("banned and suspended accounts are still stopped by the existing rules", async () => {
    const banned = await mem.addUser({ email: "b@example.com", status: "banned" });
    const suspended = await mem.addUser({
      email: "s@example.com",
      status: "suspended",
      suspendedUntil: new Date(Date.now() + HOUR),
    });

    const a = await call("/auth/me", { method: "GET", token: signedToken(banned) });
    const b = await call("/auth/me", { method: "GET", token: signedToken(suspended) });

    assert.deepEqual([a.status, a.body.msg], [401, "Your account has been banned"]);
    assert.deepEqual([b.status, b.body.msg], [401, "Your account is temporarily suspended"]);
  });

  test("missing, malformed and forged tokens are refused as before", async () => {
    const user = await mem.addUser({ email: "me@example.com" });
    assert.equal((await call("/auth/me", { method: "GET" })).status, 401);
    assert.equal((await call("/auth/me", { method: "GET", token: "garbage" })).status, 401);
    const forged = jwt.sign({ id: user.user_id }, "some-other-secret");
    assert.equal((await call("/auth/me", { method: "GET", token: forged })).status, 401);
  });

  test("the public answers endpoints are still public", async () => {
    for (const path of ["/answers", "/answers/1"]) {
      const response = await call(path, { method: "GET" });
      assert.notEqual(response.status, 401, path);
      assert.notEqual(response.status, 403, path);
    }
  });

  test("admin and moderator checks are unchanged", async () => {
    const run = async (middleware, req) => {
      let status = 200;
      let answer;
      const res = {
        status(code) {
          status = code;
          return this;
        },
        json(body) {
          answer = body;
          return this;
        },
      };
      let forwarded;
      await middleware(req, res, (error) => {
        forwarded = error;
      });
      return { status, answer, forwarded, req };
    };
    const asUser = async (user) => {
      const req = { headers: { authorization: `Bearer ${signedToken(user)}` } };
      const result = await run(authenticateUser, req);
      return { req, auth: result };
    };

    const admin = await mem.addUser({ email: "a@example.com", role: "admin" });
    const moderator = await mem.addUser({ email: "m@example.com", role: "moderator" });
    const member = await mem.addUser({ email: "u@example.com", role: "user" });
    const bannedAdmin = await mem.addUser({ email: "x@example.com", role: "admin", status: "banned" });

    const a = await asUser(admin);
    assert.equal(a.auth.forwarded, undefined);
    assert.equal((await run(authorizeAdmin, a.req)).status, 200);
    assert.equal((await run(authorizeModeratorOrAdmin, a.req)).status, 200);

    const m = await asUser(moderator);
    assert.equal((await run(authorizeAdmin, m.req)).status, 403);
    assert.equal((await run(authorizeModeratorOrAdmin, m.req)).status, 200);

    const u = await asUser(member);
    assert.equal((await run(authorizeAdmin, u.req)).status, 403);
    assert.equal((await run(authorizeModeratorOrAdmin, u.req)).status, 403);

    const b = await asUser(bannedAdmin);
    assert.equal(b.auth.forwarded.statusCode, 401, "a banned admin never gets past authentication");
  });
});

// ---------------------------------------------------------------------------
describe("complete journeys", () => {
  test("Journey 1: a new user registers, verifies from the email, and signs in", async () => {
    const registered = await register();
    assert.equal(registered.status, 201);
    assert.equal((await login("learner@example.com", "a-good-password")).status, 403);

    const [email] = emailsTo("learner@example.com");
    const link = /(https:\/\/\S+)/.exec(email.body.textContent)[1];
    assert.ok(link.startsWith(`${FRONTEND}/verify-email?token=`));
    const token = new URL(link).searchParams.get("token");
    secretsSeen.add(token);

    assert.equal((await call("/auth/verify-email", { body: { token } })).status, 200);

    const session = await login("learner@example.com", "a-good-password");
    assert.equal(session.status, 200);
    assert.equal((await call("/auth/me", { method: "GET", token: session.body.token })).body.user.emailVerified, true);
  });

  test("Journey 2: an unverified user is told to verify, asks again, verifies, signs in", async () => {
    await mem.addUser({ email: "existing@example.com", password: "old-account-pass", verified: false });

    const blocked = await login("existing@example.com", "old-account-pass");
    assert.deepEqual([blocked.status, blocked.body.code], [403, "EMAIL_NOT_VERIFIED"]);

    const asked = await call("/auth/resend-verification", { body: { email: "existing@example.com" } });
    await settle();
    assert.equal(asked.status, 200);
    const token = lastTokenFor("existing@example.com");
    assert.equal((await call("/auth/verify-email", { body: { token } })).status, 200);

    assert.equal((await login("existing@example.com", "old-account-pass")).status, 200);
  });

  test("Journey 3: forgot password, reset, sign in with the new one; old password and old session are dead", async () => {
    await mem.addUser({ email: "me@example.com", password: "the-old-password-1" });
    const oldSession = (await login("me@example.com", "the-old-password-1")).body.token;

    await call("/auth/forgot-password", { body: { email: "me@example.com" } });
    await settle();
    const token = lastTokenFor("me@example.com");
    const reset = await call("/auth/reset-password", { body: { token, password: "the-new-password-2" } });
    assert.equal(reset.status, 200);

    const fresh = await login("me@example.com", "the-new-password-2");
    assert.equal(fresh.status, 200);
    assert.equal((await login("me@example.com", "the-old-password-1")).status, 401);
    assert.equal((await call("/auth/me", { method: "GET", token: oldSession })).status, 401);
    assert.equal((await call("/auth/me", { method: "GET", token: fresh.body.token })).status, 200);
  });

  test("Journey 4: expired, reused and invalid tokens; an email outage; permissions intact", async () => {
    await mem.addUser({ email: "admin@example.com", password: "admin-password-1", role: "admin" });

    fake.setMode("500");
    await call("/auth/forgot-password", { body: { email: "admin@example.com" } });
    await settle();
   assert.equal(fake.attempts.length, 1, "one attempt, no retry");
    fake.setMode("ok");

    await call("/auth/forgot-password", { body: { email: "admin@example.com" } });
    await settle();
    const token = lastTokenFor("admin@example.com");
    mem.advance(31 * MINUTE);
    const expired = await call("/auth/reset-password", { body: { token, password: "never-applied-1" } });
    assert.equal(expired.body.code, "TOKEN_INVALID");

    await call("/auth/forgot-password", { body: { email: "admin@example.com" } });
    await settle();
    const live = lastTokenFor("admin@example.com");
    assert.equal((await call("/auth/reset-password", { body: { token: live, password: "admin-new-pass-2" } })).status, 200);
    assert.equal((await call("/auth/reset-password", { body: { token: live, password: "reused-pass-3" } })).body.code, "TOKEN_INVALID");
    assert.equal((await call("/auth/reset-password", { body: { token: "z".repeat(43), password: "invented-pass-4" } })).body.code, "TOKEN_INVALID");

    const session = await login("admin@example.com", "admin-new-pass-2");
    assert.equal(session.body.user.role, "admin");
    assert.equal(mem.byEmail("admin@example.com").role, "admin");
    assert.equal(mem.byEmail("admin@example.com").account_status, "active");
  });
});
