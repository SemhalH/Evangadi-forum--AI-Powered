import { apiClient } from "../core/api.client.js";

function handleAnswerError(error) {
  const message =
    error.response?.data?.msg ||
    error.response?.data?.message ||
    error.message ||
    "Unable to submit your answer. Please try again.";
  const normalizedError = new Error(message);
  normalizedError.code = error.code;

  if (error.response) {
    normalizedError.status = error.response.status;
    normalizedError.response = error.response;
  }

  return normalizedError;
}

async function createAnswer({ questionId, content }) {
  try {
    const response = await apiClient.post("/api/answers", {
      questionId,
      content,
    });
    return response.data;
  } catch (error) {
    throw handleAnswerError(error);
  }
}

async function updateAnswer(answerId, content) {
  try {
    const response = await apiClient.patch(`/api/answers/${answerId}`, {
      content,
    });
    return response.data;
  } catch (error) {
    throw handleAnswerError(error);
  }
}

async function deleteAnswer(answerId) {
  try {
    const response = await apiClient.delete(`/api/answers/${answerId}`);
    return response.data;
  } catch (error) {
    throw handleAnswerError(error);
  }
}

export const answerService = { createAnswer, updateAnswer, deleteAnswer };
export { createAnswer, updateAnswer, deleteAnswer };
