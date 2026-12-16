import { body, query, param } from "express-validator";
import { validationErrorHandler } from "../../../middleware/validation-handler.js";
import { paginationQueryRules } from "../../../utils/pagination.js";

export const createQuestionValidation = [
  body("title")
    .trim()
    .notEmpty()
    .withMessage("Title is required")
    .isLength({ min: 5, max: 255 })
    .withMessage("Title must be between 5 and 255 characters"),
  body("content")
    .trim()
    .notEmpty()
    .withMessage("Content is required")
    .isLength({ min: 10 })
    .withMessage("Content must be at least 10 characters long"),
  validationErrorHandler,
];

export const getQuestionsValidation = [
  query("search").optional().isString(),
  query("mine").optional(),
  ...paginationQueryRules(),
  validationErrorHandler,
];

export const getSingleQuestionValidation = [
  param("questionHash")
    .matches(/^[a-f0-9]{16}$/)
    .withMessage("Invalid question hash format"),
  ...paginationQueryRules(),
  validationErrorHandler,
];

export const searchQuestionsSemanticValidation = [
  query("query")
    .trim()
    .notEmpty()
    .withMessage("Query is required")
    .isLength({ min: 5 })
    .withMessage("Query must be at least 5 characters long"),
  query("k")
    .optional()
    .isInt({ min: 1, max: 20 })
    .withMessage("k must be between 1 and 20"),
  query("threshold")
    .optional()
    .isFloat({ min: 0, max: 1 })
    .withMessage("threshold must be between 0 and 1"),
  ...paginationQueryRules(),
  validationErrorHandler,
];

export const getSimilarQuestionsValidation = [
  param("questionHash")
    .matches(/^[a-f0-9]{16}$/)
    .withMessage("Invalid question hash format"),
  query("k")
    .optional()
    .isInt({ min: 1, max: 20 })
    .withMessage("k must be between 1 and 20"),
  query("threshold")
    .optional()
    .isFloat({ min: 0, max: 1 })
    .withMessage("threshold must be between 0 and 1"),
  validationErrorHandler,
];

export const generateQuestionDraftCoachValidation = [
  body("title").optional().isString(),
  body("content")
    .trim()
    .notEmpty()
    .withMessage("Content is required")
    .isLength({ min: 10 })
    .withMessage("Content must be at least 10 characters long"),
  validationErrorHandler,
];

export const assessAnswerAgainstQuestionValidation = [
  param("questionHash")
    .matches(/^[a-f0-9]{16}$/)
    .withMessage("Invalid question hash format"),
  body("answerText")
    .trim()
    .notEmpty()
    .withMessage("Answer text is required")
    .isLength({ min: 20 })
    .withMessage("Answer must be at least 20 characters long"),
  validationErrorHandler,
];

export const updateQuestionValidation = [
  param("questionHash")
    .matches(/^[a-f0-9]{16}$/)
    .withMessage("Invalid question hash format"),
  body("title")
    .trim()
    .notEmpty()
    .withMessage("Title is required")
    .isLength({ min: 5, max: 255 })
    .withMessage("Title must be between 5 and 255 characters"),
  body("content")
    .trim()
    .notEmpty()
    .withMessage("Content is required")
    .isLength({ min: 10 })
    .withMessage("Content must be at least 10 characters long"),
  validationErrorHandler,
];

export const deleteQuestionValidation = [
  param("questionHash")
    .matches(/^[a-f0-9]{16}$/)
    .withMessage("Invalid question hash format"),
  validationErrorHandler,
];
