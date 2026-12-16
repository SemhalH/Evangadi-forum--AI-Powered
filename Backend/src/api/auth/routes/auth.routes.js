import express from "express";
import {
  registerController,
  loginController,
  getCurrentUserController,
  verifyEmailController,
  resendVerificationController,
  forgotPasswordController,
  resetPasswordController,
} from "../controller/auth.controller.js";
import {
  registerValidation,
  loginValidation,
  emailOnlyValidation,
  resetPasswordValidation,
} from "../validations/auth.validation.js";
import { authenticateUser } from "../../../middleware/authentication.js";
import { createAuthRateLimiters } from "../../../middleware/rate-limit.js";
import {
  FORGOT_PASSWORD_RESPONSE,
  RESEND_VERIFICATION_RESPONSE,
} from "../auth.messages.js";

const router = express.Router();

// Limits for the public endpoints that send mail or accept a token. Each
// endpoint counts on its own. Counted in this process's memory (see
// rate-limit.js); limits come from AUTH_RATE_LIMIT_* in the environment.
const answerGenerically = (message) => (req, res) =>
  res.status(200).json({ success: true, message });
const registerLimits = createAuthRateLimiters();
const resendLimits = createAuthRateLimiters(process.env, Date.now, {
  emailLinkExceeded: answerGenerically(RESEND_VERIFICATION_RESPONSE),
});
const forgotLimits = createAuthRateLimiters(process.env, Date.now, {
  emailLinkExceeded: answerGenerically(FORGOT_PASSWORD_RESPONSE),
});
const verifyLimits = createAuthRateLimiters();
const resetLimits = createAuthRateLimiters();

/**
 * @route POST /api/auth/register
 * @desc Register a new user
 * @access Public
 */
router.post(
  "/register",
  registerLimits.emailLinkByIp, // registering sends an email to any address given
  registerValidation,
  registerController,
);

/**
 * @route POST /api/auth/login
 * @desc Authenticate user and get token
 * @access Public
 */
router.post("/login", loginValidation, loginController);

/**
 * @route POST /api/auth/verify-email
 * @desc Verify an email address with the token from the emailed link
 * @access Public
 */
router.post("/verify-email", verifyLimits.tokenSubmitByIp, verifyEmailController);

/**
 * @route POST /api/auth/resend-verification
 * @desc Send a new verification link (same answer for every address)
 * @access Public
 */
router.post(
  "/resend-verification",
  emailOnlyValidation,
  resendLimits.emailLinkByIp,
  resendLimits.emailLinkByEmail,
  resendVerificationController,
);

/**
 * @route POST /api/auth/forgot-password
 * @desc Send a password-reset link (same answer for every address)
 * @access Public
 */
router.post(
  "/forgot-password",
  emailOnlyValidation,
  forgotLimits.emailLinkByIp,
  forgotLimits.emailLinkByEmail,
  forgotPasswordController,
);

/**
 * @route POST /api/auth/reset-password
 * @desc Set a new password with the token from the emailed link
 * @access Public
 */
router.post(
  "/reset-password",
  resetLimits.tokenSubmitByIp,
  resetPasswordValidation,
  resetPasswordController,
);

/**
 * @route GET /api/auth/me
 * @desc Get current user information
 * @access Private
 */
router.get("/me", authenticateUser, getCurrentUserController);

/**
 * @route GET /api/auth/current-user
 * @desc Get current user information (alias for /me)
 * @access Private
 */
router.get("/current-user", authenticateUser, getCurrentUserController);

export default router;
