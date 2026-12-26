import { createHash, randomBytes } from "node:crypto";
import { safeExecute, withTransaction } from "../../../../db/config.js";
import { NotFoundError } from "../../../utils/errors/index.js";

/**
 * Single-use, expiring tokens that are sent by email (verify an address, reset
 * a password).
 *
 * - The emailed token is 32 random bytes from the operating system's CSPRNG.
 * - Only its SHA-256 hash is stored, so a database leak does not yield usable
 *   links. SHA-256 (not bcrypt) is right here: the token already has 256 bits
 *   of entropy, and the hash must be deterministic so it can be looked up.
 * - A token can be consumed once. Consuming is one atomic UPDATE whose WHERE
 *   clause checks "not used" and "not expired", so two simultaneous requests
 *   cannot both succeed. Expiry is compared by the database clock (NOW()),
 *   never by the application's clock, so there is no timezone drift.
 * - Issuing a new token ends every earlier unused token of the same purpose.
 *   Ended, consumed and expired tokens all look the same to a caller: null.
 */

export const TOKEN_PURPOSES = Object.freeze({
  VERIFY_EMAIL: "verify_email",
  RESET_PASSWORD: "reset_password",
});

// The approved lifetimes. They are also the ceiling: configuration may make a
// token live shorter, never longer.
const DEFAULT_TTL_MINUTES = Object.freeze({
  [TOKEN_PURPOSES.VERIFY_EMAIL]: 24 * 60,
  [TOKEN_PURPOSES.RESET_PASSWORD]: 30,
});

const TTL_ENV_NAMES = Object.freeze({
  [TOKEN_PURPOSES.VERIFY_EMAIL]: "VERIFY_TOKEN_TTL_MIN",
  [TOKEN_PURPOSES.RESET_PASSWORD]: "RESET_TOKEN_TTL_MIN",
});

const TOKEN_BYTES = 32;
// 32 bytes as base64url is always 43 characters from this alphabet.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const STALE_AFTER_DAYS = 7;

const assertPurpose = (purpose) => {
  if (!Object.values(TOKEN_PURPOSES).includes(purpose)) {
    throw new Error("Unknown token purpose");
  }
};

/**
 * How long a token of this purpose lives, in minutes: 24 hours to verify an
 * email, 30 minutes to reset a password. The environment can only shorten
 * that (a whole number of minutes, at least 1); a longer, missing or invalid
 * value gives the default, so a reset link can never outlive 30 minutes.
 */
export const getTokenTtlMinutes = (purpose, env = process.env) => {
  assertPurpose(purpose);
  const maximum = DEFAULT_TTL_MINUTES[purpose];
  const configured = Number(env[TTL_ENV_NAMES[purpose]]);
  return Number.isInteger(configured) &&
    configured >= 1 &&
    configured <= maximum
    ? configured
    : maximum;
};

/** A new random token, safe to put in a URL. */
export const generateToken = () =>
  randomBytes(TOKEN_BYTES).toString("base64url");

/** The value stored (and looked up) in the database: lowercase hex SHA-256. */
export const hashToken = (token) =>
  createHash("sha256").update(token, "utf8").digest("hex");

/**
 * Creates a token for a user and returns the plain token, which exists only
 * here and in the email. Earlier unused tokens of the same purpose stop
 * working. The user's row is locked first, so two simultaneous requests for
 * the same user take turns and only the last token stays valid.
 *
 * Pass `executor` (from `withTransaction`) to make this part of a larger
 * transaction; otherwise it runs in its own.
 *
 * @returns {Promise<{ token: string, expiresInMinutes: number }>}
 */
export const issueToken = async ({ userId, purpose }, executor) => {
  assertPurpose(purpose);
  if (!Number.isInteger(userId) || userId < 1) {
    throw new Error("A valid user id is required");
  }
  const expiresInMinutes = getTokenTtlMinutes(purpose);

  const run = async (tx) => {
    const users = await tx.execute(
      "SELECT user_id FROM users WHERE user_id = ? LIMIT 1 FOR UPDATE",
      [userId],
    );
    if (!users.length) throw new NotFoundError("User not found");

    await tx.execute(
      `UPDATE auth_tokens SET used_at = NOW()
       WHERE user_id = ? AND purpose = ? AND used_at IS NULL`,
      [userId, purpose],
    );

    const token = generateToken();
    await tx.execute(
      `INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at)
       VALUES (?, ?, ?, NOW() + (? * INTERVAL '1 second'))`,
      [userId, purpose, hashToken(token), expiresInMinutes * 60],
    );
    return { token, expiresInMinutes };
  };

  return executor ? run(executor) : withTransaction(run);
};

/**
 * Uses a token up. Returns `{ userId }` the first time a valid token of this
 * purpose is presented, and `null` for everything else (never issued, wrong
 * purpose, already used, replaced by a newer one, expired, or malformed), so a
 * caller cannot tell the cases apart and neither can an attacker.
 *
 * Pass `executor` (from `withTransaction`) to consume the token in the same
 * transaction as the change it authorises, e.g. setting the new password: if
 * that change fails, the token is not spent.
 *
 * @returns {Promise<{ userId: number } | null>}
 */
export const consumeToken = async (
  { token, purpose },
  executor = { execute: safeExecute },
) => {
  assertPurpose(purpose);
  if (typeof token !== "string" || !TOKEN_SHAPE.test(token)) return null;

  const tokenHash = hashToken(token);
  const result = await executor.execute(
    `UPDATE auth_tokens SET used_at = NOW()
     WHERE token_hash = ? AND purpose = ?
       AND used_at IS NULL AND expires_at > NOW()`,
    [tokenHash, purpose],
  );
  if (result?.affectedRows !== 1) return null;

  const rows = await executor.execute(
    "SELECT user_id FROM auth_tokens WHERE token_hash = ? LIMIT 1",
    [tokenHash],
  );
  return rows.length ? { userId: rows[0].user_id } : null;
};

/**
 * Deletes tokens that expired more than a week ago (used or not). Nothing
 * depends on them; this only keeps the table small. Returns how many went.
 */
export const purgeStaleTokens = async () => {
  const result = await safeExecute(
    "DELETE FROM auth_tokens WHERE expires_at < NOW() - (? * INTERVAL '1 day')",
    [STALE_AFTER_DAYS],
  );
  return result?.affectedRows ?? 0;
};
