// Wording shared by the auth endpoints and their rate limiters.

/** Same answer whether or not the address has an account (no enumeration). */
export const RESEND_VERIFICATION_RESPONSE =
  "If that address belongs to an account that still needs verifying, we have sent a new link. Please check your inbox.";

export const FORGOT_PASSWORD_RESPONSE =
  "If that address belongs to an account, we have sent a link to reset the password. Please check your inbox.";

/** Every reason a link cannot be used looks the same on purpose. */
export const INVALID_LINK_MESSAGE =
  "This link is invalid or has expired. Please request a new one.";
