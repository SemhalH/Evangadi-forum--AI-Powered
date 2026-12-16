import { StatusCodes } from "http-status-codes";
import {
  deleteChatSessionService,
  generateChatReplyService,
  getChatSessionMessagesService,
  listChatSessionsService,
  updateChatSessionService,
} from "./chat.service.js";

export const generateChatReplyController = async (req, res, next) => {
  try {
    const result = await generateChatReplyService({
      user: req.user,
      sessionId: req.body.sessionId,
      message: req.body.message,
    });
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Chat reply generated successfully",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const listChatSessionsController = async (req, res, next) => {
  try {
    const result = await listChatSessionsService({
      user: req.user,
      includeArchived: req.query.includeArchived,
    });
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Chat sessions fetched successfully",
      data: result.sessions,
      meta: { total: result.total },
    });
  } catch (error) {
    next(error);
  }
};

export const getChatSessionMessagesController = async (req, res, next) => {
  try {
    const result = await getChatSessionMessagesService({
      user: req.user,
      sessionId: req.params.sessionId,
    });
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Chat messages fetched successfully",
      data: result.messages,
      meta: { sessionId: result.sessionId, total: result.total },
    });
  } catch (error) {
    next(error);
  }
};

export const updateChatSessionController = async (req, res, next) => {
  try {
    const result = await updateChatSessionService({
      user: req.user,
      sessionId: req.params.sessionId,
      title: req.body.title,
      isArchived: req.body.isArchived,
    });
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Chat session updated successfully",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteChatSessionController = async (req, res, next) => {
  try {
    const result = await deleteChatSessionService({
      user: req.user,
      sessionId: req.params.sessionId,
    });
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Chat session deleted successfully",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};
