import { body } from 'express-validator';
import { validationErrorHandler } from '../../../middleware/validation-handler.js';

export const MIN_PASSWORD_LENGTH = 8;
// bcrypt only uses the first 72 bytes of a password, so anything longer would
// be silently cut. Counted in bytes: one emoji or accented letter is several.
export const MAX_PASSWORD_BYTES = 72;

/** The password policy shared by registration and password reset. */
const passwordRules = field =>
  body(field)
    .isString()
    .withMessage('Password is required')
    .bail()
    .notEmpty()
    .withMessage('Password is required')
    .bail()
    .isLength({ min: MIN_PASSWORD_LENGTH })
    .withMessage(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
    )
    .bail()
    .custom(value => Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES)
    .withMessage(
      `Password must be at most ${MAX_PASSWORD_BYTES} bytes long (accented letters and emoji use more than one byte each)`,
    );

export const registerValidation = [
  body('firstName')
    .isString()
    .withMessage('First name must be a string')
    .bail()
    .trim()
    .notEmpty()
    .withMessage('First name is required')
    .bail()
    .isLength({ min: 3 })
    .withMessage('First name must be at least 3 characters long'),
  body('lastName')
    .isString()
    .withMessage('Last name must be a string')
    .bail()
    .trim()
    .notEmpty()
    .withMessage('Last name is required')
    .bail()
    .isLength({ min: 3 })
    .withMessage('Last name must be at least 3 characters long'),

  body('email')
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage('A valid email address is required')
    .normalizeEmail(),
  passwordRules('password'),

  validationErrorHandler,
];

export const loginValidation = [
  body('email')
    .notEmpty()
    .withMessage('Email is required')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .bail()
    .isEmail()
    .withMessage('A valid email address is required')
    .normalizeEmail(),
  body('password').notEmpty().withMessage('Password is required'),

  validationErrorHandler,
];

/**
 * Just an email, for "resend verification" and "forgot password". The email
 * steps are identical to loginValidation's, so the address is normalized to
 * the same form the account is stored under.
 */
export const emailOnlyValidation = [
  body('email')
    // Text only: a list of addresses would pass isEmail() one by one.
    .isString()
    .withMessage('A valid email address is required')
    .bail()
    .notEmpty()
    .withMessage('Email is required')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .bail()
    .isEmail()
    .withMessage('A valid email address is required')
    .normalizeEmail(),

  validationErrorHandler,
];

export const resetPasswordValidation = [
  // The token is judged by the service, not here: anything that is not a live
  // token gets one and the same "invalid or expired link" answer.
  passwordRules('password'),
  validationErrorHandler,
];
