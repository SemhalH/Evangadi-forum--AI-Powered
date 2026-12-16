import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { safeExecute, withTransaction } from "../../../../db/config.js";
import {
  BadRequestError,
  ERROR_CODES,
  ForbiddenError,
  UnauthenticatedError,
} from "../../../utils/errors/index.js";

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "1d";

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required");
}

/** The form every email is stored and looked up in. */
export const normalizeEmail = (email) => email.trim().toLowerCase();

/** bcrypt, cost 10 (a fresh random salt each call). */
export const hashPassword = async (password) => {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(password, salt);
};

/**
 * Checks if a user exists by email.
 *
 * @param {string} email - The email to check.
 * @returns {Promise<boolean>} True if the user exists, false otherwise.
 */
export const checkUserExists = async (email) => {
  const normalizedEmail = normalizeEmail(email);
  const sql = "SELECT user_id FROM users WHERE email = ? LIMIT 1";
  const rows = await safeExecute(sql, [normalizedEmail]);
  return rows.length > 0;
};

/**
 * Registers a new user in the database.
 *
 * @param {Object} userData - The user data.
 * @param {string} userData.firstName - The first name.
 * @param {string} userData.lastName - The last name.
 * @param {string} userData.email - The email address.
 * @param {string} userData.password - The plain text password.
 * @returns {Promise<Object>} The created user object (without password).
 */
export const registerService = async ({
  firstName,
  lastName,
  email,
  password,
}) => {
  const normalizedEmail = normalizeEmail(email);
  const userExists = await checkUserExists(normalizedEmail); //check whether the user exists
  if (userExists) {
    throw new BadRequestError("User already exists with this email.");
  }

  const hashedPassword = await hashPassword(password);
  const sql =
    "INSERT INTO users (first_name, last_name, email, password_hash) VALUES (?, ?, ?, ?)";
  let result;
  try {
    result = await safeExecute(sql, [
      firstName,
      lastName,
      normalizedEmail,
      hashedPassword,
    ]);
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") {
      throw new BadRequestError("User already exists with this email.");
    }
    throw error;
  }

  return {
    id: result.insertId,
    firstName,
    lastName,
    email: normalizedEmail,
    role: "user",
    accountStatus: "active",
    emailVerified: false,
    avatarUrl: null,
  };
};

/**
 * Authenticates a user and generates a JWT token.
 *
 * @param {Object} credentials - The login credentials.
 * @param {string} credentials.email - The user's email.
 * @param {string} credentials.password - The user's plain text password.
 * @returns {Promise<Object>} An object containing the user and token.
 * @throws {UnauthenticatedError} If the email/password is wrong, or the account is banned or suspended.
 * @throws {ForbiddenError} (code EMAIL_NOT_VERIFIED) If the password is right but the email is not verified yet.
 */
export const loginService = async ({ email, password }) => {
  const normalizedEmail = normalizeEmail(email);
  const sql = `
    SELECT user_id, first_name, last_name, email, password_hash,
           role, account_status, suspended_until,
           email_verified_at, token_version, avatar_url
    FROM users
    WHERE email = ? LIMIT 1
  `;
  const rows = await safeExecute(sql, [normalizedEmail]);

  if (rows.length === 0) {
    throw new UnauthenticatedError("Invalid email or password");
  }

  const user = rows[0];
  const isMatch = await bcrypt.compare(password, user.password_hash);

  if (!isMatch) {
    throw new UnauthenticatedError("Invalid email or password");
  }

  if (user.account_status === "banned") {
    throw new UnauthenticatedError("Your account has been banned");
  }

  if (user.account_status === "suspended") {
    const suspendedUntil = user.suspended_until
      ? new Date(user.suspended_until)
      : null;
    if (!suspendedUntil || suspendedUntil > new Date()) {
      throw new UnauthenticatedError("Your account is temporarily suspended");
    }

    // The suspension has ended: reactivate the account and record it in the
    // moderation audit log. No one acted, so the entry names the account
    // itself and is marked automatic.
    await withTransaction(async (tx) => {
      const reactivated = await tx.execute(
        `UPDATE users
         SET account_status = 'active', suspended_until = NULL, suspension_reason = NULL
         WHERE user_id = ? AND account_status = 'suspended'`,
        [user.user_id],
      );
      if (!reactivated.affectedRows) return;
      await tx.execute(
        `INSERT INTO moderation_audit_logs
         (actor_id, target_type, target_id, action_type, note, metadata)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          user.user_id,
          "user",
          user.user_id,
          "account_active",
          "Suspension expired",
          JSON.stringify({
            previousValue: "suspended",
            newValue: "active",
            state: "active",
            automatic: true,
            reason: "suspension_expired",
            suspensionEndsAt: user.suspended_until,
          }),
        ],
      );
    });
  }

  // Checked only after the password is proven, so someone without the password
  // learns nothing about the account. 403, not 401: the browser signs a user
  // out on 401, and this person is simply not allowed in yet.
  if (!user.email_verified_at) {
    throw new ForbiddenError(
      "Please verify your email address before signing in. We sent you a link when you registered; you can ask for a new one.",
      ERROR_CODES.EMAIL_NOT_VERIFIED,
    );
  }

  const payload = {
    id: user.user_id,
    firstName: user.first_name,
    lastName: user.last_name,
    email: user.email,
    role: user.role || "user",
    accountStatus: user.account_status || "active",
    // Ends this session when the password is reset (see authenticateUser).
    tokenVersion: user.token_version ?? 0,
  };

  const token = jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });

  return {
    user: {
      id: user.user_id,
      firstName: user.first_name,
      lastName: user.last_name,
      email: user.email,
      role: user.role || "user",
      accountStatus: "active",
      emailVerified: true,
      // Not in the token: it changes whenever the picture does.
      avatarUrl: user.avatar_url ?? null,
    },
    token,
  };
};

/**
 * Retrieves the current user by their ID.
 *
 * @param {number} userId - The ID of the user to retrieve.
 * @returns {Promise<Object>} The user object.
 * @throws {UnauthenticatedError} If the user is not found.
 */
export const getCurrentUserService = async (userId) => {
  const rows = await safeExecute(
    `SELECT user_id, first_name, last_name, email, role, account_status,
            email_verified_at, avatar_url
     FROM users WHERE user_id = ? LIMIT 1`,
    [userId],
  );

  if (!rows.length) {
    throw new UnauthenticatedError("Authentication invalid");
  }

  const user = rows[0];
  return {
    id: user.user_id,
    firstName: user.first_name,
    lastName: user.last_name,
    email: user.email,
    role: user.role || "user",
    accountStatus: user.account_status || "active",
    emailVerified: Boolean(user.email_verified_at),
    avatarUrl: user.avatar_url ?? null,
  };
};
