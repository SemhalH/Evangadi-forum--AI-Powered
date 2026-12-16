import express from "express";
import { authenticateUser } from "../../../middleware/authentication.js";
import {
  createQuestionController,
  getQuestionsController,
  getSingleQuestionController,
  searchQuestionsSemanticController,
  getSimilarQuestionsController,
  generateQuestionDraftCoachController,
  assessAnswerAgainstQuestionController,
  updateQuestionController,
  deleteQuestionController,
} from "../controller/question.controller.js";
import {
  createQuestionValidation,
  getQuestionsValidation,
  getSingleQuestionValidation,
  searchQuestionsSemanticValidation,
  getSimilarQuestionsValidation,
  generateQuestionDraftCoachValidation,
  assessAnswerAgainstQuestionValidation,
  updateQuestionValidation,
  deleteQuestionValidation,
} from "../validations/question.validation.js";

const router = express.Router();

// Specific routes first
router.get(
  "/search",
  authenticateUser,
  searchQuestionsSemanticValidation,
  searchQuestionsSemanticController,
);

router.post(
  "/draft-coach",
  authenticateUser,
  generateQuestionDraftCoachValidation,
  generateQuestionDraftCoachController,
);

router.get(
  "/",
  authenticateUser,
  getQuestionsValidation,
  getQuestionsController,
);

router.post(
  "/",
  authenticateUser,
  createQuestionValidation,
  createQuestionController,
);

router.get(
  "/:questionHash/similar",
  authenticateUser,
  getSimilarQuestionsValidation,
  getSimilarQuestionsController,
);

router.post(
  "/:questionHash/answer-fit",
  authenticateUser,
  assessAnswerAgainstQuestionValidation,
  assessAnswerAgainstQuestionController,
);

router.get(
  "/:questionHash",
  authenticateUser,
  getSingleQuestionValidation,
  getSingleQuestionController,
);

router.put(
  "/:questionHash",
  authenticateUser,
  updateQuestionValidation,
  updateQuestionController,
);

router.patch(
  "/:questionHash",
  authenticateUser,
  updateQuestionValidation,
  updateQuestionController,
);

router.delete(
  "/:questionHash",
  authenticateUser,
  deleteQuestionValidation,
  deleteQuestionController,
);

export default router;
