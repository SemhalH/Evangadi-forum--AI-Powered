import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { startFakeBrevo } from "../test-support/fake-brevo.js";

const {
  MailDeliveryError,
  buildActionLink,
  findMailConfigProblem,
  getMailConfig,
  passwordResetLink,
  sendMail,
  sendPasswordResetEmail,
  sendVerificationEmail,
  verificationLink,
} = await import("../src/utils/mail/mailer.js");
const { describeDuration, renderPasswordResetEmail, renderVerificationEmail } = await import(
  "../src/utils/mail/mail.templates.js"
);
const { generateToken } = await import("../src/api/auth/service/authToken.service.js");
const { db } = await import("../db/config.js");

const fake = await startFakeBrevo({ apiKey: "test-brevo-key" });
const FRONTEND = "https://forum.example.test";

const configFor = (overrides = {}) => ({
  apiKey: "test-brevo-key",
  apiUrl: fake.url,
  fromEmail: "no-reply@forum.example.test",
  fromName: "Evangadi Forum",
  frontendUrl: FRONTEND,
  timeoutMs: 2000,
  ...overrides,
});

/** Captures everything the mailer writes to the console. */
let logged;
const originals = {};
before(() => {
  for (const name of ["error", "warn", "log", "info"]) {
    originals[name] = console[name];
    console[name] = (...args) => logged.push(args.map((a) => JSON.stringify(a)).join(" "));
  }
});
after(async () => {
  Object.assign(console, originals);
  await fake.close();
  await db.end();
});
beforeEach(() => {
  logged = [];
  fake.reset();
});
afterEach(() => fake.setMode("ok"));

const user = { to: "learner@example.com", firstName: "Abdisa", expiresInMinutes: 24 * 60 };

describe("configuration", () => {
  test("reads the settings from the environment", () => {
    const config = getMailConfig({
      BREVO_API_KEY: "  key  ",
      MAIL_FROM_EMAIL: " from@example.com ",
      MAIL_FROM_NAME: "Forum",
      FRONTEND_URL: "https://forum.example.com/",
      MAIL_TIMEOUT_MS: "3000",
    });
    assert.equal(config.apiKey, "key");
    assert.equal(config.apiUrl, "https://api.brevo.com/v3/smtp/email");
    assert.equal(config.fromEmail, "from@example.com");
    assert.equal(config.fromName, "Forum");
    assert.equal(config.frontendUrl, "https://forum.example.com");
    assert.equal(config.timeoutMs, 3000);
  });

  test("has safe defaults, and a bad timeout falls back to 5 seconds", () => {
    const config = getMailConfig({});
    assert.equal(config.fromName, "Evangadi Forum");
    assert.equal(config.timeoutMs, 5000);
    assert.equal(config.apiKey, "");
    for (const bad of ["0", "-1", "abc", "1.5", ""]) {
      assert.equal(getMailConfig({ MAIL_TIMEOUT_MS: bad }).timeoutMs, 5000, bad);
    }
  });

  test("the timeout can be shortened but never goes past the approved five seconds", async () => {
    assert.equal(getMailConfig({ MAIL_TIMEOUT_MS: "1500" }).timeoutMs, 1500);
    assert.equal(getMailConfig({ MAIL_TIMEOUT_MS: "5000" }).timeoutMs, 5000);
    for (const tooLong of ["5001", "10000", "30000", "999999"]) {
      assert.equal(getMailConfig({ MAIL_TIMEOUT_MS: tooLong }).timeoutMs, 5000, tooLong);
    }

    // A config object built by hand is held to the same limit when sending.
    fake.setMode("hang");
    const started = Date.now();
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      { config: configFor({ timeoutMs: 600_000 }) },
    );
    assert.deepEqual(result, { delivered: false, reason: "timeout" });
    const took = Date.now() - started;
    assert.ok(took >= 4500 && took < 7000, `gave up after ${took} ms, expected about 5000`);
  });

  test("FRONTEND_URL: https, or http only on localhost; no credentials, query or fragment", () => {
    const url = (value) => getMailConfig({ FRONTEND_URL: value }).frontendUrl;
    assert.equal(url("https://forum.example.com"), "https://forum.example.com");
    assert.equal(url("https://forum.example.com/app/"), "https://forum.example.com/app");
    assert.equal(url("https://forum.example.com/?a=1#x"), "https://forum.example.com");
    assert.equal(url("http://localhost:5173"), "http://localhost:5173");
    assert.equal(url("http://127.0.0.1:5173/"), "http://127.0.0.1:5173");
    for (const bad of [
      "http://forum.example.com",
      "ftp://forum.example.com",
      "javascript:alert(1)",
      "https://user:pass@forum.example.com",
      "forum.example.com",
      "",
      undefined,
    ]) {
      assert.equal(url(bad), null, String(bad));
    }
  });

  test("reports what is missing", () => {
    assert.equal(findMailConfigProblem(configFor()), null);
    assert.equal(findMailConfigProblem(configFor({ apiKey: "" })), "not_configured");
    assert.equal(findMailConfigProblem(configFor({ fromEmail: "" })), "not_configured");
    assert.equal(findMailConfigProblem(configFor({ fromEmail: "nope" })), "misconfigured");
    assert.equal(findMailConfigProblem(configFor({ frontendUrl: null })), "misconfigured");
    assert.equal(findMailConfigProblem(configFor({ apiUrl: null })), "misconfigured");
  });

  test("the provider URL gets the same https-or-localhost rule, because the API key goes there", () => {
    assert.equal(getMailConfig({ BREVO_API_URL: "http://evil.example.com/x" }).apiUrl, null);
    assert.equal(
      getMailConfig({ BREVO_API_URL: "http://127.0.0.1:9999/v3/smtp/email" }).apiUrl,
      "http://127.0.0.1:9999/v3/smtp/email",
    );
  });
});

describe("links", () => {
  test("verification and reset links point at the configured frontend", () => {
    const config = configFor();
    assert.equal(verificationLink(config, "abc_DEF-123"), `${FRONTEND}/verify-email?token=abc_DEF-123`);
    assert.equal(passwordResetLink(config, "abc_DEF-123"), `${FRONTEND}/reset-password?token=abc_DEF-123`);
  });

  test("keeps a path prefix and encodes anything unusual in the token", () => {
    const config = configFor({ frontendUrl: "https://example.com/forum" });
    assert.equal(
      buildActionLink(config, "/reset-password", "a b&c=d"),
      "https://example.com/forum/reset-password?token=a%20b%26c%3Dd",
    );
  });

  test("the link comes from configuration only, so a request header cannot change it", async () => {
    // The builders take no request at all: nothing a client sends can reach them.
    assert.equal(verificationLink.length, 2);
    assert.equal(passwordResetLink.length, 2);

    const token = generateToken();
    await sendPasswordResetEmail({ ...user, token }, { config: configFor() });
    const [{ body }] = fake.requests;
    const links = [...body.htmlContent.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(links.length >= 2);
    for (const link of links) assert.equal(link, `${FRONTEND}/reset-password?token=${token}`);
    assert.match(body.textContent, new RegExp(`${FRONTEND}/reset-password\\?token=${token}`));
  });
});

describe("sending through Brevo", () => {
  test("a verification email reaches the API in the format Brevo expects", async () => {
    const token = generateToken();
    const result = await sendVerificationEmail({ ...user, token }, { config: configFor() });

    assert.deepEqual(result, { delivered: true, messageId: "<1@fake-brevo>" });
    assert.equal(fake.requests.length, 1);
    const [request] = fake.requests;
    assert.equal(request.method, "POST");
    assert.equal(request.path, "/v3/smtp/email");
    assert.equal(request.headers["api-key"], "test-brevo-key");
    assert.equal(request.headers["content-type"], "application/json");
    assert.deepEqual(request.body.sender, {
      name: "Evangadi Forum",
      email: "no-reply@forum.example.test",
    });
    assert.deepEqual(request.body.to, [{ email: "learner@example.com", name: "Abdisa" }]);
    assert.equal(request.body.subject, "Verify your email address for Evangadi Forum");
    assert.ok(request.body.htmlContent.includes(`${FRONTEND}/verify-email?token=${token}`));
    assert.ok(request.body.textContent.includes(`${FRONTEND}/verify-email?token=${token}`));
    assert.match(request.body.textContent, /24 hours/);
  });

  test("a password-reset email says it expires in 30 minutes", async () => {
    const token = generateToken();
    const result = await sendPasswordResetEmail(
      { ...user, token, expiresInMinutes: 30 },
      { config: configFor() },
    );

    assert.equal(result.delivered, true);
    const [{ body }] = fake.requests;
    assert.equal(body.subject, "Reset your Evangadi Forum password");
    assert.match(body.textContent, /30 minutes/);
    assert.match(body.textContent, /ignore this email/);
    assert.ok(body.htmlContent.includes(`${FRONTEND}/reset-password?token=${token}`));
  });

  test("sendMail returns the provider's message id and sends exactly once", async () => {
    const result = await sendMail(
      { to: "a@example.com", subject: "s", html: "<p>h</p>", text: "t" },
      { config: configFor() },
    );
    assert.deepEqual(result, { messageId: "<1@fake-brevo>" });
    assert.equal(fake.requests.length, 1);
    assert.deepEqual(fake.requests[0].body.to, [{ email: "a@example.com" }]);
  });

  test("a delivered email logs nothing", async () => {
    await sendVerificationEmail({ ...user, token: generateToken() }, { config: configFor() });
    assert.deepEqual(logged, []);
  });
});

describe("failures", () => {
  const cases = [
    ["401", "rejected_credentials", 401],
    ["400", "rejected", 400],
    ["429", "provider_rate_limited", 429],
    ["500", "provider_error", 500],
  ];

  for (const [mode, reason, status] of cases) {
    test(`provider answers ${mode}: delivered false (${reason}), no exception`, async () => {
      fake.setMode(mode);
      const result = await sendVerificationEmail(
        { ...user, token: generateToken() },
        { config: configFor() },
      );

      assert.deepEqual(result, { delivered: false, reason });
      assert.equal(fake.requests.length, 1, "no retry");
      assert.equal(logged.length, 1);
      assert.match(logged[0], new RegExp(`"reason":"${reason}"`));
      assert.match(logged[0], new RegExp(`"status":${status}`));
    });
  }

  test("a wrong API key is rejected by the provider", async () => {
    const result = await sendPasswordResetEmail(
      { ...user, token: generateToken() },
      { config: configFor({ apiKey: "wrong-key" }) },
    );
    assert.deepEqual(result, { delivered: false, reason: "rejected_credentials" });
  });

  test("an unreadable success body still counts as delivered, without an id", async () => {
    fake.setMode("malformed");
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      { config: configFor() },
    );
    assert.deepEqual(result, { delivered: true, messageId: null });
  });

  test("an unreachable provider is reported as a network failure", async () => {
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      { config: configFor({ apiUrl: "http://127.0.0.1:1/v3/smtp/email" }) },
    );
    assert.deepEqual(result, { delivered: false, reason: "network" });
  });

  test("a redirect is refused and the API key is not forwarded", async () => {
    fake.setMode("redirect");
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      { config: configFor() },
    );

    assert.deepEqual(result, { delivered: false, reason: "redirected" });
    assert.equal(fake.redirectTargetHits, 0);
  });

  test("a missing key or sender means nothing is sent", async () => {
    for (const [overrides, reason] of [
      [{ apiKey: "" }, "not_configured"],
      [{ fromEmail: "" }, "not_configured"],
      [{ frontendUrl: null }, "misconfigured"],
      [{ fromEmail: "not-an-address" }, "misconfigured"],
    ]) {
      const result = await sendVerificationEmail(
        { ...user, token: generateToken() },
        { config: configFor(overrides) },
      );
      assert.deepEqual(result, { delivered: false, reason });
    }
    assert.equal(fake.requests.length, 0);
  });

  test("a bad recipient is refused without a request", async () => {
    for (const to of ["", "no-at-sign", "a@b.com, c@d.com", "a b@c.com", undefined, null, "<x@y.com>"]) {
      const result = await sendVerificationEmail(
        { ...user, to, token: generateToken() },
        { config: configFor() },
      );
      assert.deepEqual(result, { delivered: false, reason: "invalid_recipient" }, String(to));
    }
    assert.equal(fake.requests.length, 0);
  });

  test("sendMail itself throws a 503 error with a stable code and a safe message", async () => {
    fake.setMode("500");
    await assert.rejects(
      sendMail({ to: "a@example.com", subject: "s", html: "h", text: "t" }, { config: configFor() }),
      (error) => {
        assert.ok(error instanceof MailDeliveryError);
        assert.equal(error.statusCode, 503);
        assert.equal(error.code, "EMAIL_DELIVERY_FAILED");
        assert.equal(error.reason, "provider_error");
        assert.doesNotMatch(error.message, /boom|brevo|key|500/i);
        return true;
      },
    );
  });

  test("an unexpected error from the HTTP layer never escapes either", async () => {
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      {
        config: configFor(),
        fetchImpl: async () => {
          throw new Error("unexpected explosion");
        },
      },
    );
    assert.deepEqual(result, { delivered: false, reason: "network" });
  });
});

describe("tests can never reach the real Brevo", () => {
  const REAL_API = "https://api.brevo.com/v3/smtp/email";

  test("running under node --test is detected", () => {
    assert.ok(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test");
  });

  test("real credentials plus the default settings still send nothing", async () => {
    const saved = { fetch: globalThis.fetch, env: { ...process.env } };
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      throw new Error("a test tried to reach the network");
    };
    Object.assign(process.env, {
      BREVO_API_KEY: "pretend-real-key-not-a-secret",
      MAIL_FROM_EMAIL: "no-reply@real-domain.example",
      FRONTEND_URL: "https://forum.real-domain.example",
    });
    delete process.env.BREVO_API_URL;
    try {
      // No `config` and no `fetchImpl`: exactly what a careless Phase 4 test would do.
      const result = await sendVerificationEmail({ ...user, token: generateToken() });
      assert.deepEqual(result, { delivered: false, reason: "blocked_in_tests" });
      assert.equal(calls, 0, "fetch was called");
      assert.equal(getMailConfig().apiUrl, REAL_API, "the default really is the live API");
    } finally {
      globalThis.fetch = saved.fetch;
      for (const name of ["BREVO_API_KEY", "MAIL_FROM_EMAIL", "FRONTEND_URL"]) {
        if (saved.env[name] === undefined) delete process.env[name];
        else process.env[name] = saved.env[name];
      }
    }
  });

  test("an explicit real API URL is blocked too, with or without an injected fetch", async () => {
    let calls = 0;
    const spy = async () => {
      calls += 1;
      return new Response("{}", { status: 201 });
    };
    for (const deps of [
      { config: configFor({ apiUrl: REAL_API }) },
      { config: configFor({ apiUrl: REAL_API }), fetchImpl: spy },
      { config: configFor({ apiUrl: "https://example.com/mail" }), fetchImpl: spy },
    ]) {
      const result = await sendPasswordResetEmail({ ...user, token: generateToken() }, deps);
      assert.deepEqual(result, { delivered: false, reason: "blocked_in_tests" });
    }
    assert.equal(calls, 0);
    assert.equal(fake.requests.length, 0);
  });

  test("sendMail is guarded as well, and reports a 503 with a safe message", async () => {
    await assert.rejects(
      sendMail(
        { to: "a@example.com", subject: "s", html: "h", text: "t" },
        { config: configFor({ apiUrl: REAL_API }) },
      ),
      (error) => error instanceof MailDeliveryError && error.reason === "blocked_in_tests",
    );
  });

  test("a local fake is allowed, so the mailer itself stays testable", async () => {
    const result = await sendVerificationEmail({ ...user, token: generateToken() }, { config: configFor() });
    assert.equal(result.delivered, true);
  });
});

describe("timeouts", () => {
  test("a provider that never answers is cut off at MAIL_TIMEOUT_MS", async () => {
    fake.setMode("hang");
    const started = Date.now();

    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      { config: configFor({ timeoutMs: 200 }) },
    );
    const took = Date.now() - started;

    assert.deepEqual(result, { delivered: false, reason: "timeout" });
    assert.ok(took >= 150 && took < 1500, `took ${took} ms`);
    assert.equal(fake.requests.length, 1, "not retried");
  });

  test("a body that never finishes is cut off by the same timeout", async () => {
    fake.setMode("slow-body");
    const started = Date.now();

    const result = await sendPasswordResetEmail(
      { ...user, token: generateToken() },
      { config: configFor({ timeoutMs: 200 }) },
    );

    assert.deepEqual(result, { delivered: false, reason: "timeout" });
    assert.ok(Date.now() - started < 1500);
  });
});

describe("nothing secret is logged", () => {
  test("not the token, link, API key or recipient, whatever goes wrong", async () => {
    const token = generateToken();
    const secrets = [token, "test-brevo-key", "learner@example.com", `${FRONTEND}/verify-email`];

    for (const mode of ["401", "400", "429", "500", "redirect", "hang"]) {
      fake.setMode(mode);
      await sendVerificationEmail(
        { ...user, token },
        { config: configFor({ timeoutMs: mode === "hang" ? 100 : 2000 }) },
      );
      await sendPasswordResetEmail(
        { ...user, token },
        { config: configFor({ timeoutMs: mode === "hang" ? 100 : 2000 }) },
      );
    }
    await sendVerificationEmail({ ...user, token }, { config: configFor({ apiKey: "" }) });
    await sendVerificationEmail({ ...user, token }, { config: configFor({ apiUrl: "http://127.0.0.1:1/x" }) });

    assert.ok(logged.length >= 13, `expected a line per failure, got ${logged.length}`);
    for (const line of logged) {
      for (const secret of secrets) {
        assert.ok(!line.includes(secret), `a log line contains ${secret}: ${line}`);
      }
      // Only these keys, nothing else.
      const [entry] = JSON.parse(`[${line.slice(line.indexOf("{"))}]`);
      assert.deepEqual(Object.keys(entry).sort(), ["purpose", "reason", "status"]);
    }
  });

  test("the failure result carries only a short reason", async () => {
    fake.setMode("500");
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      { config: configFor() },
    );
    assert.deepEqual(Object.keys(result).sort(), ["delivered", "reason"]);
  });
});

describe("templates", () => {
  const link = `${FRONTEND}/verify-email?token=abc`;

  test("durations read naturally", () => {
    assert.equal(describeDuration(1440), "24 hours");
    assert.equal(describeDuration(60), "1 hour");
    assert.equal(describeDuration(30), "30 minutes");
    assert.equal(describeDuration(1), "1 minute");
    assert.equal(describeDuration(90), "90 minutes");
  });

  test("a user's name cannot inject markup", () => {
    const { html, text } = renderVerificationEmail({
      firstName: '<script>alert("x")</script>',
      link,
      expiresInMinutes: 60,
    });
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(text.includes("Hi <script>")); // plain text is not markup
  });

  test("the link is escaped inside the HTML attribute", () => {
    const { html } = renderPasswordResetEmail({
      firstName: "Abdisa",
      link: `${FRONTEND}/reset-password?token=a"onmouseover="x&y=1`,
      expiresInMinutes: 30,
    });
    assert.ok(!html.includes('"onmouseover="x'));
    assert.ok(html.includes("&quot;onmouseover=&quot;x&amp;y=1"));
  });

  test("both parts exist and the greeting falls back when there is no name", () => {
    for (const render of [renderVerificationEmail, renderPasswordResetEmail]) {
      const { subject, html, text } = render({ link, expiresInMinutes: 30 });
      assert.ok(subject.length > 10);
      assert.match(html, /<!DOCTYPE html>/);
      assert.match(text, /^Hello,/);
      assert.ok(text.includes(link));
      assert.ok(html.includes(link));
    }
  });
});
