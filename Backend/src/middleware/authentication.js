import jwt from "jsonwebtoken";
import {
  ERROR_CODES,
  ForbiddenError,
  UnauthenticatedError,
} from "../utils/errors/index.js";
import { safeExecute } from "../../db/config.js";

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required");
}

/**
 * Why this account may not be used right now, or null if it may.
 * Same rules as loginService; an expired suspension no longer restricts
 * (the next login clears it, so nothing is written here).
 */
const getAccountRestriction = ({ account_status, suspended_until }) => {
  if (account_status === "banned") return "Your account has been banned";
  if (
    account_status === "suspended" &&
    (!suspended_until || new Date(suspended_until) > new Date())
  ) {
    return "Your account is temporarily suspended";
  }
  return null;
};

export const authenticateUser = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return next(new UnauthenticatedError("Authentication invalid"));
  }

  const token = authHeader.split(" ")[1];

  try {
    const payload = jwt.verify(token, JWT_SECRET);

    // The token only proves who is calling. Whether that account may still be
    // used is read from the database, so a ban or suspension applies at once.
    // A failed lookup falls through to a 500: never let the request pass, and
    // do not answer 401, which would sign every client out.
    const [account] = await safeExecute(
      "SELECT account_status, suspended_until, email_verified_at, token_version FROM users WHERE user_id = ? LIMIT 1",
      [payload.id ?? null],
    );
    if (!account) {
      return next(new UnauthenticatedError("Authentication invalid"));
    }
    const restriction = getAccountRestriction(account);
    if (restriction) {
      return next(new UnauthenticatedError(restriction));
    }

    // A password reset raises token_version, which ends every session signed
    // before it. A token signed before this feature has no claim: version 0.
    if (Number(payload.tokenVersion ?? 0) !== Number(account.token_version ?? 0)) {
      return next(
        new UnauthenticatedError("Your session has ended. Please sign in again."),
      );
    }

    // Login already refuses unverified accounts; this keeps the rule true for
    // any token that outlives a change to the account. 403, never 401 (which
    // would sign the browser out).
    if (!account.email_verified_at) {
      return next(
        new ForbiddenError(
          "Please verify your email address to use this feature.",
          ERROR_CODES.EMAIL_NOT_VERIFIED,
        ),
      );
    }

    req.user = {
      id: payload.id,
      firstName: payload.firstName,
      lastName: payload.lastName,
      email: payload.email,
      role: payload.role || "user",
      accountStatus: "active",
    };

    next();
  } catch (error) {
    if (error instanceof UnauthenticatedError || error instanceof ForbiddenError) {
      return next(error);
    }
    if (
      error?.name === "JsonWebTokenError" ||
      error?.name === "TokenExpiredError"
    ) {
      return next(new UnauthenticatedError("Authentication invalid"));
    }
    return next(error);
  }
};

export const authorizeAdmin = async (req, res, next) => {
  try {
    const rows = await safeExecute(
      "SELECT role, account_status FROM users WHERE user_id = ? LIMIT 1",
      [req.user.id],
    );
    const [currentUser] = rows;
    if (
      !currentUser ||
      currentUser.role !== "admin" ||
      currentUser.account_status !== "active"
    ) {
      return res.status(403).json({ msg: "Administrator access required" });
    }
    req.user.role = currentUser.role;
    next();
  } catch (error) {
    next(error);
  }
};

export const authorizeModeratorOrAdmin = async (req, res, next) => {
  try {
    const rows = await safeExecute(
      "SELECT role, account_status FROM users WHERE user_id = ? LIMIT 1",
      [req.user.id],
    );
    const [currentUser] = rows;
    if (
      !currentUser ||
      !["moderator", "admin"].includes(currentUser.role) ||
      currentUser.account_status !== "active"
    ) {
      return res
        .status(403)
        .json({ msg: "Moderator or admin access required" });
    }
    req.user.role = currentUser.role;
    next();
  } catch (error) {
    next(error);
  }
};
