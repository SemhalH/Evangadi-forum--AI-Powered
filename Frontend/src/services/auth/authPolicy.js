// Form rules for the auth pages. Pure functions (no React, no axios) so they
// can be tested directly. The server enforces the same rules; these only give
// quicker feedback.

export const MIN_PASSWORD_LENGTH = 8;
// bcrypt ignores everything after 72 bytes, so the server refuses longer
// passwords. It counts bytes, not characters ("é" is two bytes).
export const MAX_PASSWORD_BYTES = 72;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const normalizeEmailInput = (value) => String(value ?? "").trim().toLowerCase();

export const byteLength = (value) => new TextEncoder().encode(String(value ?? "")).length;

/** @returns {string|null} a message for the user, or null when the email is fine. */
export const validateEmail = (value) => {
  const email = normalizeEmailInput(value);
  if (!email) return "Email is required.";
  if (!EMAIL_PATTERN.test(email)) return "Please enter a valid email address.";
  return null;
};

/** @returns {string|null} a message for the user, or null when the password is fine. */
export const validateNewPassword = (value) => {
  const password = String(value ?? "");
  if (!password.trim()) return "Password is required.";
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (byteLength(password) > MAX_PASSWORD_BYTES) {
    return `Password is too long. Use at most ${MAX_PASSWORD_BYTES} bytes (about ${MAX_PASSWORD_BYTES} plain characters).`;
  }
  return null;
};

/** @returns {{ field: "password"|"confirm", message: string }|null} */
export const validateResetForm = ({ password, confirm }) => {
  const passwordProblem = validateNewPassword(password);
  if (passwordProblem) return { field: "password", message: passwordProblem };
  if (password !== confirm) {
    return { field: "confirm", message: "The two passwords do not match." };
  }
  return null;
};
