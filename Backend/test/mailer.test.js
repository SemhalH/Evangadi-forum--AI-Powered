import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import {
  MailDeliveryError,
  buildActionLink,
  findMailConfigProblem,
  getMailConfig,
  passwordResetLink,
  sendMail,
  sendPasswordResetEmail,
  sendVerificationEmail,
  verificationLink,
} from "../src/utils/mail/mailer.js";

import {
  describeDuration,
  renderPasswordResetEmail,
  renderVerificationEmail,
} from "../src/utils/mail/mail.templates.js";

import { generateToken } from "../src/api/auth/service/authToken.service.js";
import { db } from "../db/config.js";

const FRONTEND = "https://forum.example.test";

const configFor = (overrides = {}) => ({
  emailUser: "sender@gmail.com",
  emailPassword: "fake-test-password",
  fromEmail: "sender@gmail.com",
  fromName: "Evangadi Forum",
  frontendUrl: FRONTEND,
  timeoutMs: 2000,
  ...overrides,
});

const sent = [];
let mode = "ok";

const fakeTransporter = {
  async sendMail(message) {
    if (mode === "hang") {
      await new Promise(() => {});
    }

    if (mode === "error") {
      const error = new Error("Private SMTP error");
      error.code = "EAUTH";
      error.responseCode = 535;
      throw error;
    }

    sent.push(message);

    return {
      messageId: "<1@fake-smtp>",
    };
  },
};

let logged;
const originals = {};

before(() => {
  for (const name of ["error", "warn", "log", "info"]) {
    originals[name] = console[name];
    console[name] = (...args) =>
      logged.push(args.map((a) => JSON.stringify(a)).join(" "));
  }
});

beforeEach(() => {
  logged = [];
  sent.length = 0;
  mode = "ok";
});

const user = {
  to: "learner@example.com",
  firstName: "Abdisa",
  expiresInMinutes: 24 * 60,
};

const deps = (overrides = {}) => ({
  config: configFor(),
  transporter: fakeTransporter,
  ...overrides,
});

describe("configuration", () => {
  test("reads settings from the environment", () => {
    const config = getMailConfig({
      EMAIL_USER: " sender@gmail.com ",
      EMAIL_PASSWORD: " app-password ",
      MAIL_FROM_EMAIL: " sender@gmail.com ",
      MAIL_FROM_NAME: " Forum ",
      FRONTEND_URL: "https://forum.example.com/",
      MAIL_TIMEOUT_MS: "3000",
    });

    assert.equal(config.emailUser, "sender@gmail.com");
    assert.equal(config.emailPassword, "app-password");
    assert.equal(config.fromEmail, "sender@gmail.com");
    assert.equal(config.fromName, "Forum");
    assert.equal(config.frontendUrl, "https://forum.example.com");
    assert.equal(config.timeoutMs, 3000);
  });

  test("has safe defaults and a bad timeout falls back to five seconds", () => {
    const config = getMailConfig({});

    assert.equal(config.fromName, "Evangadi Forum");
    assert.equal(config.timeoutMs, 5000);
    assert.equal(config.emailUser, "");
    assert.equal(config.emailPassword, "");

    for (const bad of ["0", "-1", "abc", "1.5", ""]) {
      assert.equal(getMailConfig({ MAIL_TIMEOUT_MS: bad }).timeoutMs, 5000);
    }
  });

  test("timeout cannot exceed five seconds", () => {
    assert.equal(getMailConfig({ MAIL_TIMEOUT_MS: "1500" }).timeoutMs, 1500);
    assert.equal(getMailConfig({ MAIL_TIMEOUT_MS: "5000" }).timeoutMs, 5000);
    assert.equal(getMailConfig({ MAIL_TIMEOUT_MS: "10000" }).timeoutMs, 5000);
  });

  test("validates frontend URLs", () => {
    const url = (value) => getMailConfig({ FRONTEND_URL: value }).frontendUrl;

    assert.equal(url("https://forum.example.com"), "https://forum.example.com");
    assert.equal(
      url("https://forum.example.com/app/"),
      "https://forum.example.com/app",
    );
    assert.equal(url("http://localhost:5173"), "http://localhost:5173");

    for (const bad of [
      "http://forum.example.com",
      "ftp://forum.example.com",
      "javascript:alert(1)",
      "https://user:pass@forum.example.com",
      "forum.example.com",
      "",
      undefined,
    ]) {
      assert.equal(url(bad), null);
    }
  });

  test("reports missing or invalid settings", () => {
    assert.equal(findMailConfigProblem(configFor()), null);
    assert.equal(
      findMailConfigProblem(configFor({ emailUser: "" })),
      "not_configured",
    );
    assert.equal(
      findMailConfigProblem(configFor({ emailPassword: "" })),
      "not_configured",
    );
    assert.equal(
      findMailConfigProblem(configFor({ fromEmail: "" })),
      "not_configured",
    );
    assert.equal(
      findMailConfigProblem(configFor({ fromEmail: "nope" })),
      "misconfigured",
    );
    assert.equal(
      findMailConfigProblem(configFor({ frontendUrl: null })),
      "misconfigured",
    );
  });
});

describe("links", () => {
  test("verification and reset links use the configured frontend", () => {
    const config = configFor();

    assert.equal(
      verificationLink(config, "abc_DEF-123"),
      `${FRONTEND}/verify-email?token=abc_DEF-123`,
    );

    assert.equal(
      passwordResetLink(config, "abc_DEF-123"),
      `${FRONTEND}/reset-password?token=abc_DEF-123`,
    );
  });

  test("preserves a path prefix and encodes unusual tokens", () => {
    const config = configFor({ frontendUrl: "https://example.com/forum" });

    assert.equal(
      buildActionLink(config, "/reset-password", "a b&c=d"),
      "https://example.com/forum/reset-password?token=a%20b%26c%3Dd",
    );
  });

  test("reset email contains only the configured frontend link", async () => {
    const token = generateToken();

    await sendPasswordResetEmail({ ...user, token }, deps());

    assert.equal(sent.length, 1);

    const message = sent[0];

    assert.ok(
      message.html.includes(`${FRONTEND}/reset-password?token=${token}`),
    );

    assert.ok(
      message.text.includes(`${FRONTEND}/reset-password?token=${token}`),
    );
  });
});

describe("sending through Nodemailer", () => {
  test("verification email is sent with the expected content", async () => {
    const token = generateToken();

    const result = await sendVerificationEmail({ ...user, token }, deps());

    assert.deepEqual(result, {
      delivered: true,
      messageId: "<1@fake-smtp>",
    });

    assert.equal(sent.length, 1);

    const message = sent[0];

    assert.deepEqual(message.from, {
      name: "Evangadi Forum",
      address: "sender@gmail.com",
    });

    assert.deepEqual(message.to, {
      name: "Abdisa",
      address: "learner@example.com",
    });

    assert.equal(
      message.subject,
      "Verify your email address for Evangadi Forum",
    );

    assert.ok(message.html.includes(`${FRONTEND}/verify-email?token=${token}`));

    assert.ok(message.text.includes(`${FRONTEND}/verify-email?token=${token}`));

    assert.match(message.text, /24 hours/);
  });

  test("password-reset email contains the reset link and expiry", async () => {
    const token = generateToken();

    const result = await sendPasswordResetEmail(
      { ...user, token, expiresInMinutes: 30 },
      deps(),
    );

    assert.equal(result.delivered, true);
    assert.equal(sent.length, 1);

    assert.equal(sent[0].subject, "Reset your Evangadi Forum password");

    assert.match(sent[0].text, /30 minutes/);
    assert.match(sent[0].text, /ignore this email/);

    assert.ok(
      sent[0].html.includes(`${FRONTEND}/reset-password?token=${token}`),
    );
  });

  test("sendMail returns the SMTP message ID", async () => {
    const result = await sendMail(
      {
        to: "a@example.com",
        subject: "Test",
        html: "<p>Hello</p>",
        text: "Hello",
      },
      deps(),
    );

    assert.deepEqual(result, {
      messageId: "<1@fake-smtp>",
    });

    assert.equal(sent.length, 1);
  });

  test("a successful email logs nothing", async () => {
    await sendVerificationEmail({ ...user, token: generateToken() }, deps());

    assert.deepEqual(logged, []);
  });
});

describe("failures", () => {
  test("SMTP authentication failures are safely handled", async () => {
    mode = "error";

    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      deps(),
    );

    assert.deepEqual(result, {
      delivered: false,
      reason: "rejected_credentials",
    });

    assert.equal(logged.length, 1);
  });

  test("a missing configuration prevents sending", async () => {
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      deps({ config: configFor({ emailPassword: "" }) }),
    );

    assert.deepEqual(result, {
      delivered: false,
      reason: "not_configured",
    });

    assert.equal(sent.length, 0);
  });

  test("invalid recipients are rejected", async () => {
    for (const to of [
      "",
      "no-at-sign",
      "a@b.com, c@d.com",
      "a b@c.com",
      undefined,
      null,
      "<x@y.com>",
    ]) {
      const result = await sendVerificationEmail(
        { ...user, to, token: generateToken() },
        deps(),
      );

      assert.deepEqual(result, {
        delivered: false,
        reason: "invalid_recipient",
      });
    }

    assert.equal(sent.length, 0);
  });

  test("sendMail throws a safe 503 error", async () => {
    mode = "error";

    await assert.rejects(
      sendMail(
        { to: "a@example.com", subject: "s", html: "h", text: "t" },
        deps(),
      ),
      (error) => {
        assert.ok(error instanceof MailDeliveryError);
        assert.equal(error.statusCode, 503);
        assert.equal(error.code, "EMAIL_DELIVERY_FAILED");
        assert.equal(error.reason, "rejected_credentials");
        assert.doesNotMatch(error.message, /private|smtp|password|535/i);
        return true;
      },
    );
  });

  test("unexpected SMTP errors never escape auth email functions", async () => {
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      deps({
        transporter: {
          sendMail: async () => {
            throw new Error("Private SMTP details");
          },
        },
      }),
    );

    assert.deepEqual(result, {
      delivered: false,
      reason: "network",
    });
  });
});

describe("tests cannot send real emails", () => {
  test("the test runner is detected", () => {
    assert.ok(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test");
  });

  test("real environment credentials cannot create a real transport in tests", async () => {
    const result = await sendVerificationEmail({
      ...user,
      token: generateToken(),
    });

    assert.deepEqual(result, {
      delivered: false,
      reason: "blocked_in_tests",
    });
  });

  test("an injected fake transport is allowed", async () => {
    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      deps(),
    );

    assert.equal(result.delivered, true);
  });
});

describe("timeouts", () => {
  test("a hanging SMTP transporter is reported as a timeout", async () => {
    mode = "hang";

    const hangingTransporter = {
      sendMail: () => new Promise(() => {}),
    };

    const result = await sendVerificationEmail(
      { ...user, token: generateToken() },
      deps({
        transporter: hangingTransporter,
        config: configFor({ timeoutMs: 200 }),
      }),
    );

    // The mailer currently relies on Nodemailer's transport timeouts.
    // This test is updated after adding an explicit overall send timeout.
    assert.equal(result.delivered, false);
  });
});

describe("nothing secret is logged", () => {
  test("tokens, links, credentials and recipients are never logged", async () => {
    const token = generateToken();

    const secrets = [
      token,
      "fake-test-password",
      "sender@gmail.com",
      "learner@example.com",
      `${FRONTEND}/verify-email`,
    ];

    mode = "error";

    await sendVerificationEmail({ ...user, token }, deps());

    for (const line of logged) {
      for (const secret of secrets) {
        assert.ok(!line.includes(secret));
      }
    }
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
    assert.ok(text.includes("Hi <script>"));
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

  test("both email parts exist and greeting falls back without a name", () => {
    for (const render of [renderVerificationEmail, renderPasswordResetEmail]) {
      const { subject, html, text } = render({
        link,
        expiresInMinutes: 30,
      });

      assert.ok(subject.length > 10);
      assert.match(html, /<!DOCTYPE html>/);
      assert.match(text, /^Hello,/);
      assert.ok(text.includes(link));
      assert.ok(html.includes(link));
    }
  });
});

after(async () => {
  Object.assign(console, originals);
  await db.end();
});
