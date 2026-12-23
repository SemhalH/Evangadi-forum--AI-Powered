import nodemailer from "nodemailer";
import { ERROR_CODES, ServiceUnavailableError } from "../errors/index.js";
import {
  renderPasswordResetEmail,
  renderVerificationEmail,
} from "./mail.templates.js";

const DEFAULT_FROM_NAME = "Evangadi Forum";
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 5000;
const RECIPIENT_SHAPE = /^[^\s@,;<>]+@[^\s@,;<>]+$/;

let testTransporter = null;

export class MailDeliveryError extends ServiceUnavailableError {
  constructor(reason, providerStatus) {
    super(
      "We could not send the email right now. Please try again later.",
      ERROR_CODES.EMAIL_DELIVERY_FAILED,
    );

    this.reason = reason;

    if (providerStatus) {
      this.providerStatus = providerStatus;
    }
  }
}

const isTestRun = (env = process.env) =>
  env.NODE_ENV === "test" || Boolean(env.NODE_TEST_CONTEXT);

export const setMailTransportForTests = (transporter) => {
  if (!isTestRun()) {
    throw new Error("Test mail transport can only be set during tests.");
  }

  if (transporter !== null && typeof transporter?.sendMail !== "function") {
    throw new TypeError("Test transporter must provide sendMail().");
  }

  testTransporter = transporter;
};

const positiveInteger = (value, fallback, max) => {
  const number = Number(value);

  return Number.isInteger(number) && number > 0
    ? Math.min(number, max)
    : fallback;
};

const normalizeBaseUrl = (value) => {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  try {
    const url = new URL(value.trim());
    const secure = url.protocol === "https:";

    const localHttp =
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

    if (!secure && !localHttp) return null;
    if (url.username || url.password) return null;

    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
};

export const getMailConfig = (env = process.env) => ({
  emailUser: (env.EMAIL_USER || "").trim(),
  emailPassword: (env.EMAIL_PASSWORD || "").trim(),
  fromEmail: (env.MAIL_FROM_EMAIL || env.EMAIL_USER || "").trim(),
  fromName:
    (env.MAIL_FROM_NAME || DEFAULT_FROM_NAME).trim() || DEFAULT_FROM_NAME,
  frontendUrl: normalizeBaseUrl(env.FRONTEND_URL),
  timeoutMs: positiveInteger(
    env.MAIL_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  ),
});

export const findMailConfigProblem = (config) => {
  if (!config.emailUser || !config.emailPassword || !config.fromEmail) {
    return "not_configured";
  }

  if (
    !RECIPIENT_SHAPE.test(config.emailUser) ||
    !RECIPIENT_SHAPE.test(config.fromEmail)
  ) {
    return "misconfigured";
  }

  if (!config.frontendUrl) {
    return "misconfigured";
  }

  return null;
};

export const buildActionLink = (config, path, token) =>
  `${config.frontendUrl}${path}?token=${encodeURIComponent(token)}`;

export const verificationLink = (config, token) =>
  buildActionLink(config, "/verify-email", token);

export const passwordResetLink = (config, token) =>
  buildActionLink(config, "/reset-password", token);

const createTransporter = (config) =>
  nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: config.emailUser,
      pass: config.emailPassword,
    },
    connectionTimeout: config.timeoutMs,
    greetingTimeout: config.timeoutMs,
    socketTimeout: config.timeoutMs,
    pool: false,
  });

const getFailureReason = (error) => {
  if (
    error?.code === "ETIMEDOUT" ||
    error?.code === "ESOCKET" ||
    error?.code === "ECONNECTION"
  ) {
    return "timeout";
  }

  if (error?.responseCode === 535 || error?.responseCode === 534) {
    return "rejected_credentials";
  }

  if (error?.responseCode === 421 || error?.responseCode === 450) {
    return "provider_rate_limited";
  }

  if (error?.responseCode >= 500) {
    return "provider_error";
  }

  return "network";
};

export const sendMail = async (
  { to, toName, subject, html, text },
  { config = getMailConfig(), transporter: injectedTransporter } = {},
) => {
  const problem = findMailConfigProblem(config);

  if (problem) {
    throw new MailDeliveryError(problem);
  }

  if (typeof to !== "string" || !RECIPIENT_SHAPE.test(to)) {
    throw new MailDeliveryError("invalid_recipient");
  }

  const transporter = isTestRun()
    ? injectedTransporter || testTransporter
    : injectedTransporter || createTransporter(config);

  if (!transporter) {
    throw new MailDeliveryError("blocked_in_tests");
  }

  let timeout;

  try {
    const result = await Promise.race([
      transporter.sendMail({
        from: {
          name: config.fromName,
          address: config.fromEmail,
        },
        to: toName ? { name: toName, address: to } : to,
        subject,
        html,
        text,
      }),

      new Promise((_, reject) => {
        timeout = setTimeout(() => {
          const error = new Error("Email delivery timed out");
          error.code = "ETIMEDOUT";
          reject(error);
        }, config.timeoutMs);
      }),
    ]);

    return {
      messageId:
        typeof result?.messageId === "string" ? result.messageId : null,
    };
  } catch (error) {
    throw new MailDeliveryError(getFailureReason(error));
  } finally {
    clearTimeout(timeout);
  }
};

const deliver = async (
  purpose,
  buildMessage,
  { config = getMailConfig(), transporter } = {},
) => {
  try {
    const problem = findMailConfigProblem(config);

    if (problem) {
      throw new MailDeliveryError(problem);
    }

    const { to, toName, subject, html, text } = buildMessage(config);

    const { messageId } = await sendMail(
      { to, toName, subject, html, text },
      { config, transporter },
    );

    return {
      delivered: true,
      messageId,
    };
  } catch (error) {
    const reason =
      error instanceof MailDeliveryError ? error.reason : "unexpected";

    console.error("[mail] email not delivered", {
      purpose,
      reason,
      status: error?.providerStatus ?? null,
    });

    return {
      delivered: false,
      reason,
    };
  }
};

export const sendVerificationEmail = (
  { to, firstName, token, expiresInMinutes },
  deps,
) =>
  deliver(
    "verify_email",
    (config) => ({
      to,
      toName: firstName,
      ...renderVerificationEmail({
        firstName,
        link: verificationLink(config, token),
        expiresInMinutes,
      }),
    }),
    deps,
  );

export const sendPasswordResetEmail = (
  { to, firstName, token, expiresInMinutes },
  deps,
) =>
  deliver(
    "reset_password",
    (config) => ({
      to,
      toName: firstName,
      ...renderPasswordResetEmail({
        firstName,
        link: passwordResetLink(config, token),
        expiresInMinutes,
      }),
    }),
    deps,
  );
