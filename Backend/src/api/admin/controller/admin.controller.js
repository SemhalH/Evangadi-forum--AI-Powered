import { StatusCodes } from "http-status-codes";
import {
  getAdminOverviewService,
  listAdminUsersService,
  updateAdminUserRoleService,
  updateAdminUserAccountStateService,
  listAdminQuestionsService,
  listAdminAnswersService,
  moderateQuestionService,
  moderateAnswerService,
  listAdminAuditLogsService,
  listAdminReportsService,
  resolveAdminReportService,
  deleteAdminQuestionService,
  deleteAdminAnswerService,
  getAdminUserDetailService,
  releaseAdminReportClaimService,
  listAdminDocumentsService,
} from "../service/admin.service.js";

// Email addresses are account data: administrators see them, moderators
// work with names only.
const EMAIL_FIELDS = ["email", "target_email"];
const forViewer = (req, rows) =>
  req.user.role === "admin"
    ? rows
    : rows.map((row) => {
        const visible = { ...row };
        for (const field of EMAIL_FIELDS) delete visible[field];
        return visible;
      });

const listOptions = (req) => ({
  page: req.query.page,
  limit: req.query.limit,
  search: req.query.search,
  role: req.query.role,
  status: req.query.status,
  actionType: req.query.actionType,
  targetType: req.query.targetType,
  actorId: req.query.actorId,
});

export const getAdminOverviewController = async (req, res, next) => {
  try {
    const data = await getAdminOverviewService({
      actorRole: req.user.role,
      actorId: req.user.id,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const listAdminUsersController = async (req, res, next) => {
  try {
    const { data, meta } = await listAdminUsersService({
      ...listOptions(req),
      state: req.query.state,
    });
    res.status(StatusCodes.OK).json({ success: true, data, meta });
  } catch (error) {
    next(error);
  }
};

export const updateAdminUserRoleController = async (req, res, next) => {
  try {
    const data = await updateAdminUserRoleService({
      userId: req.params.userId,
      role: req.body.role,
      actingAdminId: req.user.id,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const updateAdminUserAccountStateController = async (req, res, next) => {
  try {
    const data = await updateAdminUserAccountStateService({
      userId: req.params.userId,
      state: req.body.state,
      suspensionDays: req.body.suspensionDays,
      reason: req.body.reason,
      actingAdminId: req.user.id,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const listAdminQuestionsController = async (req, res, next) => {
  try {
    const { data, meta } = await listAdminQuestionsService(listOptions(req));
    res
      .status(StatusCodes.OK)
      .json({ success: true, data: forViewer(req, data), meta });
  } catch (error) {
    next(error);
  }
};

export const listAdminAnswersController = async (req, res, next) => {
  try {
    const { data, meta } = await listAdminAnswersService(listOptions(req));
    res
      .status(StatusCodes.OK)
      .json({ success: true, data: forViewer(req, data), meta });
  } catch (error) {
    next(error);
  }
};

export const listAdminDocumentsController = async (req, res, next) => {
  try {
    const { data, meta } = await listAdminDocumentsService(listOptions(req));
    res.status(StatusCodes.OK).json({ success: true, data, meta });
  } catch (error) {
    next(error);
  }
};

export const moderateQuestionController = async (req, res, next) => {
  try {
    const data = await moderateQuestionService({
      questionId: req.params.questionId,
      action: req.body.action,
      actorId: req.user.id,
      note: req.body.note,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const moderateAnswerController = async (req, res, next) => {
  try {
    const data = await moderateAnswerService({
      answerId: req.params.answerId,
      action: req.body.action,
      actorId: req.user.id,
      note: req.body.note,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const listAdminAuditLogsController = async (req, res, next) => {
  try {
    const { data, meta } = await listAdminAuditLogsService({
      ...listOptions(req),
      actorRole: req.user.role,
    });
    res
      .status(StatusCodes.OK)
      .json({ success: true, data: forViewer(req, data), meta });
  } catch (error) {
    next(error);
  }
};

export const listAdminReportsController = async (req, res, next) => {
  try {
    const { data, meta } = await listAdminReportsService({
      ...listOptions(req),
      targetType: req.query.targetType,
      reportId: req.query.reportId,
    });
    res
      .status(StatusCodes.OK)
      .json({ success: true, data: forViewer(req, data), meta });
  } catch (error) {
    next(error);
  }
};

export const resolveAdminReportController = async (req, res, next) => {
  try {
    const data = await resolveAdminReportService({
      reportId: req.params.reportId,
      status: req.body.status,
      action: req.body.action,
      note: req.body.note,
      suspensionDays: req.body.suspensionDays,
      actorId: req.user.id,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const releaseAdminReportClaimController = async (req, res, next) => {
  try {
    const data = await releaseAdminReportClaimService({
      reportId: req.params.reportId,
      note: req.body?.note,
      actorId: req.user.id,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const deleteAdminQuestionController = async (req, res, next) => {
  try {
    const data = await deleteAdminQuestionService({
      questionId: req.params.questionId,
      actorId: req.user.id,
      confirmation: req.body?.confirmation,
      note: req.body?.note,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const deleteAdminAnswerController = async (req, res, next) => {
  try {
    const data = await deleteAdminAnswerService({
      answerId: req.params.answerId,
      actorId: req.user.id,
      confirmation: req.body?.confirmation,
      note: req.body?.note,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const getAdminUserDetailController = async (req, res, next) => {
  try {
    const data = await getAdminUserDetailService({
      userId: req.params.userId,
      historyPage: req.query.historyPage,
      historyLimit: req.query.historyLimit,
      historyFilter: req.query.historyFilter,
      reportPage: req.query.reportPage,
      reportLimit: req.query.reportLimit,
    });
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};
