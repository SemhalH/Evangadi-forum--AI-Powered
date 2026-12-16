import { body, param, query } from "express-validator";
import { validationErrorHandler } from "../../../middleware/validation-handler.js";
import { paginationQueryRules } from "../../../utils/pagination.js";

export const positiveIdValidation = [
  param("userId")
    .optional()
    .isInt({ min: 1 })
    .withMessage("User ID must be a positive integer"),
  param("questionId")
    .optional()
    .isInt({ min: 1 })
    .withMessage("Question ID must be a positive integer"),
  param("answerId")
    .optional()
    .isInt({ min: 1 })
    .withMessage("Answer ID must be a positive integer"),
  param("reportId")
    .optional()
    .isInt({ min: 1 })
    .withMessage("Report ID must be a positive integer"),
  validationErrorHandler,
];

export const roleValidation = [
  param("userId")
    .isInt({ min: 1 })
    .withMessage("User ID must be a positive integer"),
  body("role")
    .isIn(["user", "moderator", "admin"])
    .withMessage("Role must be user, moderator, or admin"),
  validationErrorHandler,
];

export const accountStateValidation = [
  param("userId")
    .isInt({ min: 1 })
    .withMessage("User ID must be a positive integer"),
  body("state")
    .isIn(["active", "suspended", "banned"])
    .withMessage("Invalid account state"),
  body("suspensionDays")
    .optional()
    .isInt({ min: 1, max: 365 })
    .withMessage("Suspension days must be between 1 and 365"),
  body("reason")
    .optional()
    .isString()
    .trim()
    .isLength({ min: 1, max: 255 })
    .withMessage("Suspension reason must be 1 to 255 characters")
    .custom((reason, { req }) => {
      if (req.body.state !== "suspended") return true;
      if (typeof reason !== "string" || !reason.trim())
        throw new Error("Suspension reason is required");
      if (reason.trim().length > 255) throw new Error("Reason is too long");
      return true;
    }),
  validationErrorHandler,
];

export const moderationValidation = [
  param("questionId")
    .optional()
    .isInt({ min: 1 })
    .withMessage("Question ID must be a positive integer"),
  param("answerId")
    .optional()
    .isInt({ min: 1 })
    .withMessage("Answer ID must be a positive integer"),
  body("action")
    .isIn(["visible", "hidden", "deleted"])
    .withMessage("Invalid moderation action"),
  body("note")
    .optional()
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage("Note is too long"),
  validationErrorHandler,
];

/** `page`, `limit` and an optional `search` text for the admin lists. */
export const adminListValidation = [
  ...paginationQueryRules(),
  query("search")
    .optional()
    .isString()
    .withMessage("search must be text")
    .isLength({ max: 100 })
    .withMessage("search must be 100 characters or fewer"),
  validationErrorHandler,
];

/** The question and answer lists: search plus an optional moderation status. */
export const adminContentListValidation = [
  ...adminListValidation,
  query("status")
    .optional()
    .isIn(["visible", "hidden", "deleted"])
    .withMessage("Invalid moderation status"),
  validationErrorHandler,
];

export const adminUserListValidation = [
  ...adminListValidation,
  query("role")
    .optional()
    .isIn(["user", "moderator", "admin"])
    .withMessage("Invalid user role"),
  query("status")
    .optional()
    .isIn(["active", "suspended", "banned"])
    .withMessage("Invalid account status"),
  validationErrorHandler,
];

export const reportReviewValidation = [
  param("reportId")
    .isInt({ min: 1 })
    .withMessage("Report ID must be a positive integer"),
  body("status")
    .isIn(["under_review", "resolved", "dismissed"])
    .withMessage("Invalid report status"),
  body("action")
    .optional()
    .isIn(["none", "hide", "delete", "suspend", "ban"])
    .withMessage("Invalid moderation action"),
  body("action").default("none"),
  body("note")
    .optional()
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage("Note is too long"),
  body("suspensionDays")
    .optional()
    .isInt({ min: 1, max: 365 })
    .withMessage("Suspension days must be between 1 and 365")
    .custom((days, { req }) => {
      if (
        req.body.action === "suspend" &&
        (days === undefined || days === null)
      )
        throw new Error("Suspension days are required");
      return true;
    }),
  // For a suspension or ban the note becomes the account's stored reason.
  body("note").custom((note, { req }) => {
    const kind = { suspend: "Suspension", ban: "Ban" }[req.body.action];
    if (!kind) return true;
    if (typeof note !== "string" || !note.trim())
      throw new Error(`${kind} reason is required`);
    if (note.trim().length > 500) throw new Error(`${kind} reason is too long`);
    return true;
  }),
  validationErrorHandler,
];

export const reportReleaseValidation = [
  param("reportId")
    .isInt({ min: 1 })
    .withMessage("Report ID must be a positive integer"),
  body("note")
    .optional()
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage("Note is too long"),
  validationErrorHandler,
];

export const reportListValidation = [
  ...paginationQueryRules(),
  query("search")
    .optional()
    .isString()
    .withMessage("search must be text")
    .isLength({ max: 100 })
    .withMessage("search must be 100 characters or fewer"),
  // "open" = pending or under review (everything still awaiting a decision).
  query("status")
    .optional()
    .isIn(["open", "pending", "under_review", "resolved", "dismissed"])
    .withMessage("Invalid report status"),
  query("targetType")
    .optional()
    .isIn(["question", "answer", "user"])
    .withMessage("Invalid report target type"),
  query("reportId")
    .optional()
    .isInt({ min: 1 })
    .withMessage("Report ID must be a positive integer"),
  validationErrorHandler,
];

export const permanentDeleteValidation = [
  body("confirmation")
    .equals("PERMANENTLY DELETE")
    .withMessage("Type PERMANENTLY DELETE to confirm"),
  body("note")
    .isString()
    .trim()
    .isLength({ min: 1, max: 500 })
    .withMessage(
      "Permanent deletion reason is required and must be 500 characters or fewer",
    ),
  validationErrorHandler,
];

export const auditLogListValidation = [
  ...adminListValidation,
  query("actionType")
    .optional()
    .isString()
    .trim()
    .isLength({ max: 64 })
    .withMessage("Invalid action type"),
  query("targetType")
    .optional()
    .isIn(["question", "answer", "user", "role"])
    .withMessage("Invalid target type"),
  query("actorId")
    .optional()
    .isInt({ min: 1 })
    .withMessage("Actor ID must be a positive integer"),
  validationErrorHandler,
];

export const userDetailValidation = [
  ...paginationQueryRules(),
  query("historyPage")
    .optional()
    .isInt({ min: 1 })
    .withMessage("historyPage must be positive")
    .toInt(),
  query("historyLimit")
    .optional()
    .isIn(["10", "20", "50"])
    .withMessage("historyLimit must be 10, 20, or 50")
    .toInt(),
  query("historyFilter")
    .optional()
    .isIn([
      "all",
      "account",
      "role",
      "suspension",
      "ban",
      "restoration",
      "report",
      "content",
    ])
    .withMessage("Invalid moderation history filter"),
  query("reportPage")
    .optional()
    .isInt({ min: 1 })
    .withMessage("reportPage must be positive")
    .toInt(),
  query("reportLimit")
    .optional()
    .isIn(["10", "20", "50"])
    .withMessage("reportLimit must be 10, 20, or 50")
    .toInt(),
  validationErrorHandler,
];
