import { apiClient } from "../core/api.client.js";

/**
 * Turns an axios error into a user-facing Error (prefers the backend message).
 * @param {unknown} error
 * @param {string} [fallback] Message used when the backend sends none.
 * @returns {Error}
 */
function handleQuestionError(error, fallback = "Failed to load questions.") {
  if (!error.response) {
    const normalizedError = new Error(
      error.code === "ECONNABORTED"
        ? "Request timed out. Please try again."
        : "Unable to connect to server. Please check your internet connection.",
    );
    normalizedError.code = error.code;

    return normalizedError;
  }

  const backendMessage =
    error.response.data?.msg || error.response.data?.message;
  const normalizedError = new Error(backendMessage || fallback);
  normalizedError.code = error.code;
  normalizedError.status = error.response.status;
  normalizedError.response = error.response;

  return normalizedError;
}

/**
 * Timeout for requests that wait on Gemini (embedding, draft coach, answer fit).
 * Longer than the client default so a slow AI call is not reported as failed
 * while the server is still completing it (which could lead to duplicate posts).
 */
export const AI_REQUEST_TIMEOUT_MS = 60_000;
export const ANSWER_FIT_TIMEOUT_MS = AI_REQUEST_TIMEOUT_MS;

/**
 * Creates a question. The backend generates its embedding before responding.
 * @param {{ title: string, content: string }} question
 * @returns {Promise<{ id: number, questionHash: string, title: string, content: string }>}
 */
async function createQuestion({ title, content }) {
  try {
    const response = await apiClient.post(
      "/api/questions",
      { title, content },
      { timeout: AI_REQUEST_TIMEOUT_MS },
    );
    return response.data?.data;
  } catch (error) {
    throw handleQuestionError(
      error,
      "Failed to post question. Please try again.",
    );
  }
}

/**
 * Asks the AI Draft Coach for suggestions on a question draft.
 * @param {{ title?: string, content: string }} draft
 * @returns {Promise<{ tips: string[] }>}
 */
async function generateQuestionDraftCoach({ title, content }) {
  try {
    const response = await apiClient.post(
      "/api/questions/draft-coach",
      { title, content },
      { timeout: AI_REQUEST_TIMEOUT_MS },
    );
    return response.data?.data;
  } catch (error) {
    throw handleQuestionError(
      error,
      "Draft Coach is unavailable. Please try again later.",
    );
  }
}

/**
 * Fetches one question and its answers using the backend's question-hash route.
 * @param {string} questionHash
 * @param {{ page?: number, limit?: number }} [options]
 */
async function getQuestionByHash(questionHash, { page, limit } = {}) {
  try {
    const params = {};
    if (page != null) params.page = page;
    if (limit != null) params.limit = limit;
    const response = await apiClient.get(
      `/api/questions/${encodeURIComponent(questionHash)}`,
      { params },
    );
    return response.data;
  } catch (error) {
    throw handleQuestionError(error);
  }
}

/**
 * Fetches similar questions using the stored question embedding.
 * @param {string} questionHash
 * @param {{ k?: number, threshold?: number }} [options]
 */
async function getSimilarQuestions(questionHash, { k, threshold } = {}) {
  try {
    const params = {};
    if (k != null) params.k = k;
    if (threshold != null) params.threshold = threshold;
    const response = await apiClient.get(
      `/api/questions/${encodeURIComponent(questionHash)}/similar`,
      { params },
    );
    return response.data;
  } catch (error) {
    throw handleQuestionError(error);
  }
}

/**
 * Evaluates an answer draft against a question. The backend returns a genuine
 * AI evaluation in the response envelope's `data` field.
 * @param {string} questionHash
 * @param {string} answerText
 */
async function assessAnswerFit(questionHash, answerText) {
  try {
    const response = await apiClient.post(
      `/api/questions/${encodeURIComponent(questionHash)}/answer-fit`,
      { answerText },
      { timeout: ANSWER_FIT_TIMEOUT_MS },
    );
    return response.data;
  } catch (error) {
    throw handleQuestionError(error);
  }
}

/**
 * Fetches questions (newest first), optionally filtered.
 * @param {{ search?: string, mine?: boolean, page?: number, limit?: number }} [params]
 * @returns {Promise<{ data: Array, meta: object }>} Paginated question list.
 */
async function getQuestions({ search, mine, page, limit } = {}) {
  try {
    const params = {};
    if (search?.trim()) params.search = search.trim();
    if (mine) params.mine = true;
    if (page != null) params.page = page;
    if (limit != null) params.limit = limit;
    const response = await apiClient.get("/api/questions", { params });
    return {
      data: response.data?.data ?? [],
      meta: response.data?.meta ?? null,
    };
  } catch (error) {
    throw handleQuestionError(error);
  }
}

/**
 * AI semantic search (vector cosine similarity). Backend requires >= 5 chars.
 * @param {string} query
 * @param {{ k?: number, threshold?: number, page?: number, limit?: number }} [options]
 * @returns {Promise<{ data: Array, meta: object }>} Questions ranked by `score`.
 */
async function searchQuestionsSemantic(
  query,
  { k, threshold, page, limit } = {},
) {
  try {
    const params = { query: query.trim() };
    if (k != null) params.k = k;
    if (threshold != null) params.threshold = threshold;
    if (page != null) params.page = page;
    if (limit != null) params.limit = limit;
    const response = await apiClient.get("/api/questions/search", { params });
    return {
      data: response.data?.data ?? [],
      meta: response.data?.meta ?? null,
    };
  } catch (error) {
    throw handleQuestionError(error);
  }
}

/**
 * Updates a question.
 * @param {string} questionHash
 * @param {{ title?: string, content?: string }} payload
 * @returns {Promise<{ id: number, questionHash: string, title: string, content: string }>}
 */
async function updateQuestion(questionHash, payload) {
  try {
    const response = await apiClient.patch(
      `/api/questions/${encodeURIComponent(questionHash)}`,
      payload,
    );
    return response.data?.data;
  } catch (error) {
    throw handleQuestionError(
      error,
      "Failed to update question. Please try again.",
    );
  }
}

/**
 * Deletes a question.
 * @param {string} questionHash
 * @returns {Promise<void>}
 */
async function deleteQuestion(questionHash) {
  try {
    const response = await apiClient.delete(
      `/api/questions/${encodeURIComponent(questionHash)}`,
    );
    return response.data;
  } catch (error) {
    throw handleQuestionError(
      error,
      "Failed to delete question. Please try again.",
    );
  }
}

export const questionService = {
  createQuestion,
  generateQuestionDraftCoach,
  getQuestions,
  getQuestionByHash,
  searchQuestionsSemantic,
  getSimilarQuestions,
  assessAnswerFit,
  updateQuestion,
  deleteQuestion,
};
export {
  createQuestion,
  generateQuestionDraftCoach,
  getQuestions,
  getQuestionByHash,
  searchQuestionsSemantic,
  getSimilarQuestions,
  assessAnswerFit,
  updateQuestion,
  deleteQuestion,
};
