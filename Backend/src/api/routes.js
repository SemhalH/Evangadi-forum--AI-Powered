import express from "express";
import authRoutes from "./auth/routes/auth.routes.js";
import questionRoutes from "./question/routes/question.routes.js";
import answerRoutes from "./answer/routes/answer.routes.js";
import ragRoutes from "./rag/routes/rag.routes.js";
import translationRoutes from "./translation/routes/translation.routes.js";
import adminRoutes from "./admin/routes/admin.routes.js";
import reportRoutes from "./report/report.routes.js";
import chatRoutes from "./chat/chat.routes.js";
import profileRoutes from "./profile/routes/profile.routes.js";
import { NotFoundError } from "../utils/errors/index.js";

export const mainRouter = express.Router();

// Authentication routes
mainRouter.use("/auth", authRoutes);

// Questions routes
mainRouter.use("/questions", questionRoutes);

// Answers routes
mainRouter.use("/answers", answerRoutes);

// RAG routes
mainRouter.use("/rag", ragRoutes);

// translation routes
mainRouter.use("/translations", translationRoutes);
// Admin routes
mainRouter.use("/admin", adminRoutes);

// Report routes
mainRouter.use("/report", reportRoutes);

// Chatbot routes
mainRouter.use("/chat", chatRoutes);

// Profile routes
mainRouter.use("/profile", profileRoutes);

// Any other /api path: answer in JSON like every other API error, instead of
// Express's default HTML "Cannot GET" page.
mainRouter.use((req, res, next) => {
  next(
    new NotFoundError(
      `API route not found: ${req.method} ${req.baseUrl}${req.path}`,
    ),
  );
});
