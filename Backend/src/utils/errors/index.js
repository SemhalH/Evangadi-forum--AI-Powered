import { StatusCodes } from "http-status-codes";

/**
 * Machine-readable reasons the frontend can act on without parsing messages.
 * Sent as `code` next to `msg`, and only by errors that set one, so existing
 * responses keep their `{ msg }` shape.
 */
export const ERROR_CODES = Object.freeze({
  EMAIL_NOT_VERIFIED: "EMAIL_NOT_VERIFIED",
  TOKEN_INVALID: "TOKEN_INVALID",
  RATE_LIMITED: "RATE_LIMITED",
  EMAIL_DELIVERY_FAILED: "EMAIL_DELIVERY_FAILED",
});

class CustomAPIError extends Error {
  /**
   * @param {string} message Written for the client.
   * @param {string} [code] One of ERROR_CODES.
   */
  constructor(message, code) {
    super(message);
    if (code) this.code = code;
  }
}

export class BadRequestError extends CustomAPIError {
  constructor(message, code) {
    super(message, code);
    this.statusCode = StatusCodes.BAD_REQUEST; // 400
  }
}

export class ForbiddenError extends CustomAPIError {
  constructor(message, code) {
    super(message, code);
    this.statusCode = StatusCodes.FORBIDDEN; // 403
  }
}

export class NotFoundError extends CustomAPIError {
  constructor(message, code) {
    super(message, code);
    this.statusCode = StatusCodes.NOT_FOUND; // 404
  }
}

export class UnauthenticatedError extends CustomAPIError {
  constructor(message, code) {
    super(message, code);
    this.statusCode = StatusCodes.UNAUTHORIZED; // 401
  }
}

export class TooManyRequestsError extends CustomAPIError {
  constructor(message, code) {
    super(message, code);
    this.statusCode = StatusCodes.TOO_MANY_REQUESTS; // 429
  }
}

export class ServiceUnavailableError extends CustomAPIError {
  constructor(message, code) {
    super(message, code);
    this.statusCode = StatusCodes.SERVICE_UNAVAILABLE; // 503
  }
}

export class ConflictError extends CustomAPIError {
  constructor(message, code) {
    super(message, code);
    this.statusCode = StatusCodes.CONFLICT;
  }
}

export default CustomAPIError;
