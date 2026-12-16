import { safeExecute, withTransaction } from "../../../../db/config.js";
import { BadRequestError, ERROR_CODES } from "../../../utils/errors/index.js";
import { sendPasswordResetEmail } from "../../../utils/mail/mailer.js";
import { INVALID_LINK_MESSAGE } from "../auth.messages.js";
import { hashPassword, normalizeEmail } from "./auth_service.js";
import { purgeOccasionally } from "./emailVerification.service.js";
import {
  TOKEN_PURPOSES,
  consumeToken,
  issueToken,
} from "./authToken.service.js";

/**
 * Emails a reset link to an account that exists and is not banned; does
 * nothing otherwise. A suspended account may reset its password (it still
 * cannot sign in). Runs after the response is sent (see runInBackground), and
 * its outcome is never shown to the caller, so it cannot reveal which
 * addresses have accounts.
 */
export const requestPasswordResetService = async ({ email }) => {
  const [user] = await safeExecute(
    "SELECT user_id, first_name, email, account_status FROM users WHERE email = ? LIMIT 1",
    [normalizeEmail(email)],
  );
  if (!user || user.account_status === "banned") return;

  const { token, expiresInMinutes } = await issueToken({
    userId: user.user_id,
    purpose: TOKEN_PURPOSES.RESET_PASSWORD,
  });
  await sendPasswordResetEmail({
    to: user.email,
    firstName: user.first_name,
    token,
    expiresInMinutes,
  });
  purgeOccasionally();
};

/**
 * Sets a new password with a reset token. In ONE transaction: spend the token,
 * hash the password, save it, and raise `token_version` so every session
 * signed before now stops working. If any step fails nothing changes and the
 * link still works.
 *
 * Following a link that arrived by email also proves the person controls the
 * mailbox, so a still-unverified address becomes verified. (Otherwise someone
 * who forgot their password before verifying would be stuck.)
 *
 * The password is hashed only after the token is known to be live, so garbage
 * tokens cost nothing.
 *
 * @throws {BadRequestError} (code TOKEN_INVALID) for any token that is not live.
 */
export const resetPasswordService = async ({ token, password }) => {
  const changed = await withTransaction(async (tx) => {
    const consumed = await consumeToken(
      { token, purpose: TOKEN_PURPOSES.RESET_PASSWORD },
      tx,
    );
    if (!consumed) return false;

    const passwordHash = await hashPassword(password);
    await tx.execute(
      `UPDATE users
       SET password_hash = ?, token_version = token_version + 1,
           email_verified_at = COALESCE(email_verified_at, NOW())
       WHERE user_id = ?`,
      [passwordHash, consumed.userId],
    );
    return true;
  });

  if (!changed) {
    throw new BadRequestError(INVALID_LINK_MESSAGE, ERROR_CODES.TOKEN_INVALID);
  }
};
