import { body, param, query } from "express-validator";
import { validationErrorHandler } from "../../../middleware/validation-handler.js";
import { paginationQueryRules } from "../../../utils/pagination.js";

export const createAnswerValidation = [
  body("questionId")
    .notEmpty()
    .withMessage("Question id is required")
    .isInt({ min: 1 }) //it must be an integer that is not 0
    .withMessage("Question id must be a positive integer")
    .toInt(), //change to integer
  body("content")
    .notEmpty() //content should not be empty
    .withMessage("Answer content is required")
    .isString()
    .withMessage("Answer content must be a string")
    .isLength({ min: 20 })
    .withMessage("Answer content must be at least 20 characters")
    .trim(),
  validationErrorHandler,
];

export const getAnswersValidation = [
  query("questionId")
    .notEmpty()
    .withMessage("questionId is required")
    .isInt({ min: 1 })
    .withMessage("questionId must be a positive integer")
    .toInt(),
  query("sortBy")
    .optional()
    .isIn(["newest", "oldest"])
    .withMessage("sortBy must be one of newest, oldest"),
  ...paginationQueryRules(),
  validationErrorHandler,
];

export const updateAnswerValidation = [
  param("answerId")
    .notEmpty()
    .withMessage("Answer ID is required")
    .isInt({ min: 1 })
    .withMessage("Answer ID must be a positive integer")
    .toInt(),
  body("content")
    .isString()
    .withMessage("Answer content must be a string")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("Answer content cannot be empty")
    .bail()
    .isLength({ min: 20 })
    .withMessage("Answer content must be at least 20 characters"),
  validationErrorHandler,
];

export const answerIdValidation = [
  param("answerId")
    .notEmpty()
    .withMessage("Answer ID is required")
    .isInt()
    .withMessage("Answer ID must be a valid integer"),
  validationErrorHandler,
];
