import { StatusCodes } from "http-status-codes";
import {
  createQuestionWithVectorService,
  getQuestionsService,
  getSingleQuestionService,
  searchQuestionsSemanticService,
  getSimilarQuestionsService,
  updateQuestionService,
  deleteQuestionService,
} from "../service/question.service.js";
import {
  generateQuestionDraftCoachService,
  assessAnswerAgainstQuestionService,
} from "../service/geminiTextCoach.service.js";

export const createQuestionController = async (req, res, next) => {
  try {
    const { title, content } = req.body;
    const userId = req.user.id;

    const data = await createQuestionWithVectorService({
      title,
      content,
      userId,
    });

    res.status(StatusCodes.CREATED).json({
      success: true,
      message: "Question posted successfully.",
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const getQuestionsController = async (req, res, next) => {
  try {
    const { search, mine, page, limit } = req.query;
    const userId = req.user?.id;

    const { data, meta } = await getQuestionsService({
      search,
      mine,
      userId,
      page,
      limit,
    });

    res.status(StatusCodes.OK).json({
      success: true,
      message: "Questions fetched successfully.",
      data,
      meta,
    });
  } catch (error) {
    next(error);
  }
};

export const getSingleQuestionController = async (req, res, next) => {
  try {
    const { questionHash } = req.params;
    const { page, limit } = req.query;
    const result = await getSingleQuestionService(questionHash, {
      page,
      limit,
    });

    res.status(StatusCodes.OK).json({
      success: true,
      message: "Question fetched successfully",
      question: result.question,
      answers: result.answers,
      answersMeta: result.answersMeta,
    });
  } catch (error) {
    next(error);
  }
};

export const searchQuestionsSemanticController = async (req, res, next) => {
  try {
    const { query, k, threshold, page, limit } = req.query;
    const result = await searchQuestionsSemanticService({
      query,
      k,
      threshold,
      page,
      limit,
      userId: req.user?.id,
    });

    res.status(StatusCodes.OK).json({
      success: true,
      message: "Semantic search completed successfully",
      data: result.data,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};

export const getSimilarQuestionsController = async (req, res, next) => {
  try {
    const { questionHash } = req.params;
    const { k, threshold } = req.query;

    const result = await getSimilarQuestionsService({
      questionHash,
      k,
      threshold,
    });

    res.status(StatusCodes.OK).json({
      success: true,
      message: "Similar questions fetched successfully",
      data: result.data,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};

export const generateQuestionDraftCoachController = async (req, res, next) => {
  try {
    const { title, content } = req.body;
    const result = await generateQuestionDraftCoachService({ title, content });

    res.status(StatusCodes.OK).json({
      success: true,
      message: "Draft suggestions generated",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const assessAnswerAgainstQuestionController = async (req, res, next) => {
  try {
    const { questionHash } = req.params;
    const { answerText } = req.body;

    const q = await getSingleQuestionService(questionHash);
    const result = await assessAnswerAgainstQuestionService({
      questionTitle: q.question.title,
      questionContent: q.question.content,
      answerText,
    });

    res.status(StatusCodes.OK).json({
      success: true,
      message: "Answer fit assessed",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const updateQuestionController = async (req, res, next) => {
  try {
    const data = await updateQuestionService({
      questionHash: req.params.questionHash,
      userId: req.user.id,
      title: req.body.title,
      content: req.body.content,
    });
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Question updated successfully.",
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteQuestionController = async (req, res, next) => {
  try {
    const data = await deleteQuestionService({
      questionHash: req.params.questionHash,
      userId: req.user.id,
    });
    res.status(StatusCodes.OK).json({
      success: true,
      message: data.message,
    });
  } catch (error) {
    next(error);
  }
};
