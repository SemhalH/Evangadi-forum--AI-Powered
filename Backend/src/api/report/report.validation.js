import { body } from "express-validator";
import { validationErrorHandler } from "../../middleware/validation-handler.js";

export const createReportValidation = [
  body("targetType")
    .isIn(["question", "answer", "user"])
    .withMessage("Invalid report target type"),
  body("targetId").isInt({ min: 1 }).withMessage("Invalid report target ID"),
  body("reason")
    .isIn([
      "spam",
      "harassment",
      "inappropriate",
      "incorrect",
      "duplicate",
      "other",
    ])
    .withMessage("Invalid report reason"),
  body("description")
    .optional()
    .isString()
    .trim()
    .isLength({ max: 1000 })
    .withMessage("Description is too long"),
  validationErrorHandler,
];
