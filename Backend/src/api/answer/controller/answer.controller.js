import { StatusCodes } from "http-status-codes";
import {
  createAnswerService,
  deleteAnswerService,
  getAnswersService,
  getSingleAnswerService,
  updateAnswerService,
} from "../service/answer.service.js";

/**
 * Handles creating a new answer.
 *
 * @param {import('express').Request} req - The Express request object.
 * @param {import('express').Response} res - The Express response object.
 * @param {import('express').NextFunction} next - The Express next function.
 * @returns {Promise<void>}
 */
export const createAnswerController = async (req, res, next) => {
  try {
    const { questionId, content } = req.body;
    const answer = await createAnswerService({
      questionId,
      content,
      userId: req.user.id,
    });
    res.status(StatusCodes.CREATED).json({
      success: true,
      message: "Answer posted successfully.",
      data: answer,
    });
  } catch (error) {
    next(error);
  }
};

export const getAnswersController = async (req, res, next) => {
  try {
    const { questionId, sortBy, page, limit } = req.query;
    const result = await getAnswersService({
      questionId,
      sortBy,
      page,
      limit,
    });

    return res.status(StatusCodes.OK).json({
      success: true,
      count: result.data.length,
      data: result.data,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};

export const getSingleAnswerController = async (req, res, next) => {
  try {
    const { answerId } = req.params;
    const answer = await getSingleAnswerService(answerId);

    return res.status(StatusCodes.OK).json({
      success: true,
      data: answer,
    });
  } catch (error) {
    next(error);
  }
};

export const updateAnswerController = async (req, res, next) => {
  try {
    const { answerId } = req.params;
    const userId = req.user.id;
    const updatedAnswer = await updateAnswerService(answerId, userId, req.body);

    return res.status(StatusCodes.OK).json({
      success: true,
      message: "Answer updated successfully.",
      data: updatedAnswer,
    });
  } catch (error) {
    next(error);
  }
};

// Delete Answer Controller
export const deleteAnswerController = async (req, res, next) => {
  try {
    const { answerId } = req.params;
    const userId = req.user.id;
    const result = await deleteAnswerService(answerId, userId);

    return res.status(StatusCodes.OK).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    next(error);
  }
};
