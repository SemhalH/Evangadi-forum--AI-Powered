import {
  ERROR_CODES,
  ServiceUnavailableError,
} from "../errors/index.js";
import {
  renderPasswordResetEmail,
  renderVerificationEmail,
} from "./mail.templates.js";

/**
 * Sends the auth emails through Brevo's transactional email API
 * (POST /v3/smtp/email) using Node's built-in fetch: no extra package.
 *
 * Rules this module keeps:
 * - Links are built from FRONTEND_URL only, never from a request header, so a
 *   forged Host header cannot point a reset link at another site.
 * - Nothing secret is ever logged or returned: not the API key, not the token,
 *   not the link, not the recipient, not the provider's response body. A log
 *   line carries only the purpose, a short reason and the HTTP status.
 * - `sendVerificationEmail` / `sendPasswordResetEmail` never throw. They return
 *   `{ delivered, reason?, messageId? }`, so a mail outage cannot fail
 *   registration or reveal (through an error) whether an address exists.
 * - One attempt, no retries: a retry after a timeout could send twice.
 * - The call is cut off after MAIL_TIMEOUT_MS: 5 s by default and never more
 *   (a larger value is capped), under the browser's 10 s limit. A redirect is
 *   refused so the API key is never forwarded to another host.
 * - Under a test runner (NODE_ENV=test, or node --test) nothing is ever sent
 *   to a provider outside this machine, even if real credentials are in .env:
 *   tests must point BREVO_API_URL (or `config.apiUrl`) at a local fake.
 */

const DEFAULT_API_URL = "https://api.brevo.com/v3/smtp/email";
const DEFAULT_FROM_NAME = "Evangadi Forum";
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = DEFAULT_TIMEOUT_MS; // approved ceiling: five seconds
const RECIPIENT_SHAPE = /^[^\s@,;<>]+@[^\s@,;<>]+$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Why a message was not delivered. Short, fixed, safe to log. */
export class MailDeliveryError extends ServiceUnavailableError {
  constructor(reason, providerStatus) {
    super(
      "We could not send the email right now. Please try again later.",
      ERROR_CODES.EMAIL_DELIVERY_FAILED,
    );
    this.reason = reason;
    if (providerStatus) this.providerStatus = providerStatus;
  }
}

/** True while a test runner is executing this code (see the file header). */
const isTestRun = (env = process.env) =>
  env.NODE_ENV === "test" || Boolean(env.NODE_TEST_CONTEXT);

const isLoopbackUrl = (value) => {
  try {
    return LOOPBACK_HOSTS.has(new URL(value).hostname);
  } catch {
    return false;
  }
};

/**
 * Accepts https URLs (http only for localhost, for development), without
 * credentials, and returns them without query, fragment or trailing slash.
 * Returns null for anything else.
 */
const normalizeBaseUrl = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const secure = url.protocol === "https:";
  const localHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (!secure && !localHttp) return null;
  if (url.username || url.password) return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
};

const positiveInteger = (value, fallback, max) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? Math.min(number, max) : fallback;
};

/**
 * Mail settings, read from the environment on every call so a change (or a
 * test) never needs a restart-time import order.
 */
export const getMailConfig = (env = process.env) => ({
  apiKey: (env.BREVO_API_KEY || "").trim(),
  // Overridable so tests can point at a local fake; it gets the same
  // https-or-localhost rule as FRONTEND_URL, since the API key is sent there.
  apiUrl: normalizeBaseUrl(env.BREVO_API_URL || DEFAULT_API_URL),
  fromEmail: (env.MAIL_FROM_EMAIL || "").trim(),
  fromName: (env.MAIL_FROM_NAME || DEFAULT_FROM_NAME).trim() || DEFAULT_FROM_NAME,
  frontendUrl: normalizeBaseUrl(env.FRONTEND_URL),
  timeoutMs: positiveInteger(env.MAIL_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS),
});

/** The first thing missing from the settings, or null if mail can be sent. */
export const findMailConfigProblem = (config) => {
  if (!config.apiKey || !config.fromEmail) return "not_configured";
  if (!RECIPIENT_SHAPE.test(config.fromEmail)) return "misconfigured";
  if (!config.apiUrl || !config.frontendUrl) return "misconfigured";
  return null;
};

/**
 * A link into the frontend: `<FRONTEND_URL>/<path>?token=<token>`. The page
 * must POST the token to the API; the email link itself never changes state,
 * so mail scanners that open links cannot spend a token.
 */
export const buildActionLink = (config, path, token) =>
  `${config.frontendUrl}${path}?token=${encodeURIComponent(token)}`;

export const verificationLink = (config, token) =>
  buildActionLink(config, "/verify-email", token);

export const passwordResetLink = (config, token) =>
  buildActionLink(config, "/reset-password", token);

/**
 * Sends one email. Throws MailDeliveryError (HTTP 503, code
 * EMAIL_DELIVERY_FAILED) with a short `reason`: not_configured, misconfigured,
 * invalid_recipient, blocked_in_tests, timeout, network, redirected,
 * rejected_credentials, provider_rate_limited, rejected, provider_error.
 *
 * @param {{ to: string, toName?: string, subject: string, html: string, text: string }} message
 * @param {{ config?: object, fetchImpl?: typeof fetch }} [deps]
 * @returns {Promise<{ messageId: string | null }>}
 */
export const sendMail = async (
  { to, toName, subject, html, text },
  { config = getMailConfig(), fetchImpl = fetch } = {},
) => {
  const problem = findMailConfigProblem(config);
  if (problem) throw new MailDeliveryError(problem);
  if (typeof to !== "string" || !RECIPIENT_SHAPE.test(to)) {
    throw new MailDeliveryError("invalid_recipient");
  }
  // Last line of defence against a test mailing real people with the real key.
  if (isTestRun() && !isLoopbackUrl(config.apiUrl)) {
    throw new MailDeliveryError("blocked_in_tests");
  }

  const recipient = { email: to };
  if (typeof toName === "string" && toName.trim()) recipient.name = toName.trim();

  let response;
  let payload = null;
  try {
    response = await fetchImpl(config.apiUrl, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "api-key": config.apiKey,
      },
      body: JSON.stringify({
        sender: { name: config.fromName, email: config.fromEmail },
        to: [recipient],
        subject,
        htmlContent: html,
        textContent: text,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(config.timeoutMs, MAX_TIMEOUT_MS)),
    });
    // Read the body inside the same timeout so a stalled body cannot hang us.
    const raw = await response.text();
    try {
      payload = raw ? JSON.parse(raw) : null;
    } catch {
      payload = null;
    }
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new MailDeliveryError("timeout");
    }
    // A refused redirect surfaces as a TypeError whose cause names it.
    if (/redirect/i.test(`${error?.message} ${error?.cause?.message}`)) {
      throw new MailDeliveryError("redirected");
    }
    throw new MailDeliveryError("network");
  }

  if (!response.ok) {
    const status = response.status;
    if (status === 401 || status === 403) {
      throw new MailDeliveryError("rejected_credentials", status);
    }
    if (status === 429) throw new MailDeliveryError("provider_rate_limited", status);
    if (status >= 500) throw new MailDeliveryError("provider_error", status);
    throw new MailDeliveryError("rejected", status);
  }

  const messageId = typeof payload?.messageId === "string" ? payload.messageId : null;
  return { messageId };
};

/**
 * Builds, sends and reports one auth email without ever throwing. The log line
 * is deliberately poor in detail: purpose, reason, status. See the top of this
 * file for what is never logged.
 */
const deliver = async (purpose, buildMessage, { config = getMailConfig(), fetchImpl } = {}) => {
  try {
    const problem = findMailConfigProblem(config);
    if (problem) throw new MailDeliveryError(problem);
    const { to, toName, subject, html, text } = buildMessage(config);
    const { messageId } = await sendMail(
      { to, toName, subject, html, text },
      { config, fetchImpl },
    );
    return { delivered: true, messageId };
  } catch (error) {
    const reason = error instanceof MailDeliveryError ? error.reason : "unexpected";
    console.error("[mail] email not delivered", {
      purpose,
      reason,
      status: error?.providerStatus ?? null,
    });
    return { delivered: false, reason };
  }
};

/**
 * @param {{ to: string, firstName?: string, token: string, expiresInMinutes: number }} data
 * @param {{ config?: object, fetchImpl?: typeof fetch }} [deps]
 * @returns {Promise<{ delivered: boolean, reason?: string, messageId?: string | null }>}
 */
export const sendVerificationEmail = ({ to, firstName, token, expiresInMinutes }, deps) =>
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

/**
 * @param {{ to: string, firstName?: string, token: string, expiresInMinutes: number }} data
 * @param {{ config?: object, fetchImpl?: typeof fetch }} [deps]
 * @returns {Promise<{ delivered: boolean, reason?: string, messageId?: string | null }>}
 */
export const sendPasswordResetEmail = ({ to, firstName, token, expiresInMinutes }, deps) =>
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
