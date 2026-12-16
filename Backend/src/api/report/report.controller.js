import { StatusCodes } from "http-status-codes";
import { createReportService, listMyReportsService } from "./report.service.js";

export const createReportController = async (req, res, next) => {
  try {
    const data = await createReportService({
      reporterId: req.user.id,
      targetType: req.body.targetType,
      targetId: req.body.targetId,
      reason: req.body.reason,
      description: req.body.description,
    });
    res
      .status(StatusCodes.CREATED)
      .json({ success: true, message: "Report submitted for review", data });
  } catch (error) {
    next(error);
  }
};

export const listMyReportsController = async (req, res, next) => {
  try {
    const data = await listMyReportsService(req.user.id);
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};
