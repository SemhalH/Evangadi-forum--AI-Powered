import express from "express";
import {
  authenticateUser,
  authorizeAdmin,
  authorizeModeratorOrAdmin,
} from "../../../middleware/authentication.js";
import {
  roleValidation,
  accountStateValidation,
  moderationValidation,
  positiveIdValidation,
  adminListValidation,
  adminContentListValidation,
  reportReviewValidation,
  reportReleaseValidation,
  reportListValidation,
  adminUserListValidation,
  permanentDeleteValidation,
  auditLogListValidation,
  userDetailValidation,
} from "../validations/admin.validation.js";
import {
  getAdminOverviewController,
  listAdminUsersController,
  updateAdminUserRoleController,
  updateAdminUserAccountStateController,
  listAdminQuestionsController,
  listAdminAnswersController,
  moderateQuestionController,
  moderateAnswerController,
  listAdminAuditLogsController,
  listAdminReportsController,
  resolveAdminReportController,
  deleteAdminQuestionController,
  deleteAdminAnswerController,
  getAdminUserDetailController,
  releaseAdminReportClaimController,
  listAdminDocumentsController,
} from "../controller/admin.controller.js";

const router = express.Router();
router.use(authenticateUser);

// Role checks run before input validation on every route, so a caller
// without access gets 403 whatever they send.
router.get("/overview", authorizeModeratorOrAdmin, getAdminOverviewController);
// Every user's documents (the RAG library lists only your own).
router.get(
  "/documents",
  authorizeAdmin,
  adminListValidation,
  listAdminDocumentsController,
);
router.get(
  "/users",
  authorizeAdmin,
  adminUserListValidation,
  listAdminUsersController,
);
router.patch(
  "/users/:userId/role",
  authorizeAdmin,
  roleValidation,
  updateAdminUserRoleController,
);
router.patch(
  "/users/:userId/account-state",
  authorizeAdmin,
  accountStateValidation,
  updateAdminUserAccountStateController,
);
router.get(
  "/users/:userId",
  authorizeAdmin,
  positiveIdValidation,
  userDetailValidation,
  getAdminUserDetailController,
);

router.get(
  "/questions",
  authorizeModeratorOrAdmin,
  adminContentListValidation,
  listAdminQuestionsController,
);
router.patch(
  "/questions/:questionId/moderation",
  authorizeModeratorOrAdmin,
  positiveIdValidation,
  moderationValidation,
  moderateQuestionController,
);
router.get(
  "/answers",
  authorizeModeratorOrAdmin,
  adminContentListValidation,
  listAdminAnswersController,
);
router.patch(
  "/answers/:answerId/moderation",
  authorizeModeratorOrAdmin,
  positiveIdValidation,
  moderationValidation,
  moderateAnswerController,
);
router.get(
  "/audit-logs",
  authorizeModeratorOrAdmin,
  auditLogListValidation,
  listAdminAuditLogsController,
);
router.get(
  "/reports",
  authorizeModeratorOrAdmin,
  reportListValidation,
  listAdminReportsController,
);
router.patch(
  "/reports/:reportId/review",
  authorizeModeratorOrAdmin,
  reportReviewValidation,
  resolveAdminReportController,
);
// Gives up a claim (status under_review back to pending). The service allows
// the claiming reviewer, or an active administrator as an override.
router.patch(
  "/reports/:reportId/release",
  authorizeModeratorOrAdmin,
  reportReleaseValidation,
  releaseAdminReportClaimController,
);
router.delete(
  "/questions/:questionId",
  authorizeAdmin,
  positiveIdValidation,
  permanentDeleteValidation,
  deleteAdminQuestionController,
);
router.delete(
  "/answers/:answerId",
  authorizeAdmin,
  positiveIdValidation,
  permanentDeleteValidation,
  deleteAdminAnswerController,
);

export default router;
