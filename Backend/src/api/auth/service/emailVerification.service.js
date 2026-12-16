import { safeExecute, withTransaction } from "../../../../db/config.js";
import { BadRequestError, ERROR_CODES } from "../../../utils/errors/index.js";
import { sendVerificationEmail } from "../../../utils/mail/mailer.js";
import { INVALID_LINK_MESSAGE } from "../auth.messages.js";
import { normalizeEmail } from "./auth_service.js";
import {
  TOKEN_PURPOSES,
  consumeToken,
  issueToken,
  purgeStaleTokens,
} from "./authToken.service.js";

// Old tokens are swept now and then, from the requests that create new ones.
const PURGE_EVERY_MS = 60 * 60 * 1000;
let lastPurge = 0;
const purgeOccasionally = () => {
  if (Date.now() - lastPurge < PURGE_EVERY_MS) return;
  lastPurge = Date.now();
  purgeStaleTokens().catch((error) =>
    console.error("[auth] token clean-up failed", { code: error?.code ?? "unknown" }),
  );
};
export { purgeOccasionally };

/**
 * Creates a verification token and emails it. Never throws: registration must
 * not fail because the database hiccuped or the mail provider is down (the
 * person can ask for another link). Returns whether the email was handed to
 * the provider.
 */
export const sendVerificationLink = async ({ userId, email, firstName }) => {
  try {
    const { token, expiresInMinutes } = await issueToken({
      userId,
      purpose: TOKEN_PURPOSES.VERIFY_EMAIL,
    });
    const result = await sendVerificationEmail({
      to: email,
      firstName,
      token,
      expiresInMinutes,
    });
    purgeOccasionally();
    return result.delivered;
  } catch (error) {
    console.error("[auth] could not create a verification link", {
      code: error?.code ?? error?.name ?? "unknown",
    });
    return false;
  }
};

/**
 * Marks the address as verified and spends the token, in one transaction: if
 * either step fails, neither happens and the link still works.
 *
 * @throws {BadRequestError} (code TOKEN_INVALID) for any token that is not live.
 */
export const verifyEmailService = async ({ token }) => {
  const verified = await withTransaction(async (tx) => {
    const consumed = await consumeToken(
      { token, purpose: TOKEN_PURPOSES.VERIFY_EMAIL },
      tx,
    );
    if (!consumed) return false;
    await tx.execute(
      "UPDATE users SET email_verified_at = NOW() WHERE user_id = ? AND email_verified_at IS NULL",
      [consumed.userId],
    );
    return true;
  });

  if (!verified) {
    throw new BadRequestError(INVALID_LINK_MESSAGE, ERROR_CODES.TOKEN_INVALID);
  }
};

/**
 * Sends a fresh link to an account that exists, is not banned, and is not
 * verified yet; does nothing otherwise. Runs after the response is sent (see
 * runInBackground), and its outcome is never shown to the caller.
 */
export const resendVerificationService = async ({ email }) => {
  const [user] = await safeExecute(
    `SELECT user_id, first_name, email, account_status, email_verified_at
     FROM users WHERE email = ? LIMIT 1`,
    [normalizeEmail(email)],
  );
  if (!user || user.email_verified_at || user.account_status === "banned") return;

  await sendVerificationLink({
    userId: user.user_id,
    email: user.email,
    firstName: user.first_name,
  });
};
