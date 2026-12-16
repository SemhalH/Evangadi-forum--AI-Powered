import { body, param, query } from "express-validator";

export const generateChatReplyValidation = [
  body("sessionId")
    .optional({ nullable: true })
    .isInt({ min: 1 })
    .withMessage("sessionId must be a positive integer")
    .toInt(),
  body("message")
    .isString()
    .withMessage("Message must be a string")
    .bail()
    .trim()
    .isLength({ min: 1, max: 2000 })
    .withMessage("Message must be between 1 and 2000 characters"),
];

export const chatSessionIdValidation = [
  param("sessionId")
    .isInt({ min: 1 })
    .withMessage("sessionId must be a positive integer")
    .toInt(),
];

export const listChatSessionsValidation = [
  query("includeArchived")
    .optional()
    .isBoolean()
    .withMessage("includeArchived must be a boolean")
    .toBoolean(),
];

export const updateChatSessionValidation = [
  ...chatSessionIdValidation,
  body("title")
    .optional()
    .isString()
    .withMessage("title must be a string")
    .bail()
    .trim()
    .isLength({ min: 1, max: 255 })
    .withMessage("title must be between 1 and 255 characters"),
  body("isArchived")
    .optional()
    .isBoolean()
    .withMessage("isArchived must be a boolean")
    .toBoolean(),
];
