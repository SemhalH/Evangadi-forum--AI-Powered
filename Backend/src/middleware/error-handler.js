import { StatusCodes } from 'http-status-codes';
import CustomAPIError from '../utils/errors/index.js';

/**
 * Converts errors into `{ msg }` JSON responses.
 * Only messages written for clients are returned (custom API errors and
 * Express/body-parser client errors such as malformed JSON). Anything else is
 * logged on the server and answered with a generic 500 so internal details
 * (SQL, driver or stack information) never reach the browser.
 */
export const errorHandler = (err, req, res, next) => {
  if (err?.code === 'ER_DUP_ENTRY') {
    return res
      .status(StatusCodes.BAD_REQUEST)
      .json({ msg: 'Duplicate value entered for a unique field' });
  }

  if (err instanceof CustomAPIError && err.statusCode) {
    return res
      .status(err.statusCode)
      .json(err.code ? { msg: err.message, code: err.code } : { msg: err.message });
  }

  const clientStatus = err?.statusCode ?? err?.status;
  if (err?.expose && clientStatus >= 400 && clientStatus < 500) {
    return res.status(clientStatus).json({ msg: err.message });
  }

  console.error('Unhandled API error:', err);
  return res
    .status(StatusCodes.INTERNAL_SERVER_ERROR)
    .json({ msg: 'Something went wrong try again later' });
};
