import express from "express";
import { authenticateUser } from "../../middleware/authentication.js";
import { validationErrorHandler } from "../../middleware/validation-handler.js";
import { chatRateLimit } from "./chat.rateLimit.js";
import {
  deleteChatSessionController,
  generateChatReplyController,
  getChatSessionMessagesController,
  listChatSessionsController,
  updateChatSessionController,
} from "./chat.controller.js";
import {
  chatSessionIdValidation,
  generateChatReplyValidation,
  listChatSessionsValidation,
  updateChatSessionValidation,
} from "./chat.validation.js";

const router = express.Router();
router.use(authenticateUser);

// Rename/archive (PATCH) and delete are complete, tested API endpoints. The
// widget currently uses delete only; rename and archive have no screen yet.

// Only this route calls Gemini, so only this route is rate limited. The limit
// runs after validation: a rejected message never reaches Gemini, so it does
// not use up the user's allowance.
router.post(
  "/",
  generateChatReplyValidation,
  validationErrorHandler,
  chatRateLimit,
  generateChatReplyController,
);
router.get(
  "/sessions",
  listChatSessionsValidation,
  validationErrorHandler,
  listChatSessionsController,
);
router.get(
  "/sessions/:sessionId/messages",
  chatSessionIdValidation,
  validationErrorHandler,
  getChatSessionMessagesController,
);
router.patch(
  "/sessions/:sessionId",
  updateChatSessionValidation,
  validationErrorHandler,
  updateChatSessionController,
);
router.delete(
  "/sessions/:sessionId",
  chatSessionIdValidation,
  validationErrorHandler,
  deleteChatSessionController,
);

export default router;
