import { StatusCodes } from "http-status-codes";
import { runInBackground } from "../../../utils/background.js";
import {
  FORGOT_PASSWORD_RESPONSE,
  RESEND_VERIFICATION_RESPONSE,
} from "../auth.messages.js";
import {
  registerService,
  loginService,
  getCurrentUserService,
} from "../service/auth_service.js";
import {
  resendVerificationService,
  sendVerificationLink,
  verifyEmailService,
} from "../service/emailVerification.service.js";
import {
  requestPasswordResetService,
  resetPasswordService,
} from "../service/passwordReset.service.js";

/**
 * Handles user registration requests. JS code standard commenting
 *
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @param {import('express').NextFunction} next - The Express next function.
 * @returns {Promise<void>}
 */
export const registerController = async (req, res, next) => {
  try {
    // We grab the credentals that passed from the request body
    const { firstName, lastName, email, password } = req.body;

    const newUser = await registerService({
      firstName,
      lastName,
      email,
      password,
    });

    // The account exists from here on. A problem sending the email must not
    // undo that: the person can ask for another link.
    const verificationEmailSent = await sendVerificationLink({
      userId: newUser.id,
      email: newUser.email,
      firstName: newUser.firstName,
    });

    res.status(StatusCodes.CREATED).json({
      // CREATED is the name of statuscode 201
      success: true,
      message: "User registered successfully",
      user: newUser,
      verificationEmailSent,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Handles user login requests.
 *
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @param {import('express').NextFunction} next - The Express next function.
 * @returns {Promise<void>}
 */
export const loginController = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    const authResult = await loginService({ email, password });

    res.status(StatusCodes.OK).json({
      success: true,
      message: "Login successful",
      user: authResult.user,
      token: authResult.token,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Handles requests to get the current authenticated user.
 *
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @param {import('express').NextFunction} next - The Express next function.
 * @returns {Promise<void>}
 */
export const getCurrentUserController = async (req, res, next) => {
  try {
    const user = await getCurrentUserService(req.user.id);
    res.status(StatusCodes.OK).json({ success: true, user });
  } catch (error) {
    next(error);
  }
};

/**
 * Verifies an email address with the token from the emailed link.
 * The link opens a frontend page, which POSTs the token here: opening a link
 * never changes anything, so mail scanners that follow links cannot spend it.
 */
export const verifyEmailController = async (req, res, next) => {
  try {
    await verifyEmailService({ token: req.body?.token });
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Your email address is verified. You can now sign in.",
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Sends a new verification link. The answer is the same for every address, and
 * is sent before any lookup, so neither its content nor its timing says
 * whether an account exists.
 */
export const resendVerificationController = (req, res) => {
  runInBackground("resend-verification", () =>
    resendVerificationService({ email: req.body.email }),
  );
  res
    .status(StatusCodes.OK)
    .json({ success: true, message: RESEND_VERIFICATION_RESPONSE });
};

/** Sends a password-reset link; answers the same for every address (see above). */
export const forgotPasswordController = (req, res) => {
  runInBackground("forgot-password", () =>
    requestPasswordResetService({ email: req.body.email }),
  );
  res
    .status(StatusCodes.OK)
    .json({ success: true, message: FORGOT_PASSWORD_RESPONSE });
};

/** Sets a new password with the token from the emailed link. */
export const resetPasswordController = async (req, res, next) => {
  try {
    await resetPasswordService({
      token: req.body?.token,
      password: req.body.password,
    });
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Your password has been changed. Please sign in with it.",
    });
  } catch (error) {
    next(error);
  }
};
