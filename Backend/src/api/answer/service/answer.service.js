import { safeExecute } from "../../../../db/config.js";
import { BadRequestError, NotFoundError } from "../../../utils/errors/index.js";
import {
  buildPaginationMeta,
  normalizePagination,
} from "../../../utils/pagination.js";

const mapAnswer = (row) => ({
  id: row.id,
  questionId: row.questionId,
  content: row.content,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  author: {
    id: row.userId,
    firstName: row.firstName,
    lastName: row.lastName,
  },
});

// A hidden or removed question takes no new answers and lists none.
const getQuestionOwner = async (questionId) => {
  const rows = await safeExecute(
    "SELECT question_id, user_id FROM questions WHERE question_id = ? AND moderation_status = 'visible' AND is_deleted = FALSE LIMIT 1",
    [questionId],
  );
  if (rows.length === 0) {
    throw new NotFoundError("Question not found");
  }
  return rows[0];
};

/**
 * Creates a new answer for a specific question.
 * Validates that the user is not answering their own question.
 * @param {Object} params - The answer creation parameters.
 * @param {number|string} params.questionId - The ID of the question being answered.
 * @param {number|string} params.userId - The ID of the user creating the answer.
 * @param {string} params.content - The content of the answer.
 * @returns {Promise<Object>} The newly created answer object.
 * @throws {BadRequestError} If the user attempts to answer their own question.
 */
export const createAnswerService = async ({ questionId, userId, content }) => {
  const question = await getQuestionOwner(questionId);
  if (Number(question.user_id) === Number(userId)) {
    throw new BadRequestError("You cannot answer your own question");
  }

  const insertSql =
    "INSERT INTO answers (question_id, user_id, content) VALUES (?, ?, ?)";
  const result = await safeExecute(insertSql, [questionId, userId, content]);

  return getSingleAnswerService(result.insertId);
};

/**
 * Generates the SQL ORDER BY clause for answers based on the sort criteria.
 * @param {string} sortBy - The sort criteria ('newest' or 'oldest').
 * @returns {string} The SQL ORDER BY string.
 */
const getAnswersSortSql = (sortBy) => {
  if (sortBy === "oldest") {
    return "a.created_at ASC";
  }
  return "a.created_at DESC";
};

// Now, let us prepare a way we can delete an answer securely

/**
 * Delete an existing answer
 * verifies that the answer exists but the user is authorized to delete it
 * @param {number|string} answerId - the ID of the answer to delete
 * @param {number|string} userID - the ID of the user attempting the deletion.
 */

export const deleteAnswerService = async (answerId, userID) => {
  // 1. Check if the answer exists
  const rows = await safeExecute(
    `SELECT answer_id, user_id, is_deleted FROM answers WHERE answer_id = ? LIMIT 1`,
    [answerId],
  );

  if (rows.length === 0) {
    throw new NotFoundError("Answer not found.");
  }

  const answer = rows[0];

  // 2. Verify authorization
  if (Number(answer.user_id) !== Number(userID)) {
    throw new BadRequestError("You are not authorized to delete this answer.");
  }

  // 3. Soft-delete the answer while preserving the question relationship
  await safeExecute(
    `UPDATE answers
     SET is_deleted = TRUE, deleted_at = CURRENT_TIMESTAMP,
         moderation_status = 'deleted', updated_at = CURRENT_TIMESTAMP
     WHERE answer_id = ?`,
    [answerId],
  );

  return { message: "Answer deleted successfully." };
};

// lets prepare a function that takes the questionId and checks if the question exists...

/**
 * Retrieves all answers for a specific question.
 * @param {number|string} questionId - The ID of the question whose answers are being fetched.
 */

export const getAnswersService = async ({
  questionId,
  sortBy,
  page,
  limit,
}) => {
  const pagination = normalizePagination({ page, limit });
  // 1. Verify that the question exists first
  await getQuestionOwner(questionId);

  const countRows = await safeExecute(
    `SELECT COUNT(*) AS total
     FROM answers a
     WHERE a.question_id = ? AND a.moderation_status = 'visible' AND a.is_deleted = FALSE`,
    [questionId],
  );
  const totalItems = Number(countRows?.[0]?.total || 0);
  const meta = buildPaginationMeta({
    page: pagination.page,
    limit: pagination.limit,
    totalItems,
  });
  const offset = (meta.currentPage - 1) * meta.limit;

  // 2. Fetch all answers for this question
  const sql = `
    SELECT
      a.answer_id AS id,
      a.question_id AS questionId,
      a.content,
      a.created_at AS createdAt,
      a.updated_at AS updatedAt,
      u.user_id AS userId,
      u.first_name AS firstName,
      u.last_name AS lastName
    FROM answers a
    JOIN users u ON u.user_id = a.user_id
    WHERE a.question_id = ? AND a.moderation_status = 'visible' AND a.is_deleted = FALSE
    ORDER BY ${getAnswersSortSql(sortBy)}, a.answer_id ${
      sortBy === "oldest" ? "ASC" : "DESC"
    }
    LIMIT ? OFFSET ?
  `;
  const rows = await safeExecute(sql, [questionId, meta.limit, offset]);

  return {
    data: rows.map(mapAnswer),
    meta: {
      ...meta,
      sortBy: sortBy === "oldest" ? "oldest" : "newest",
      sortOrder: sortBy === "oldest" ? "asc" : "desc",
    },
  };
};

// the next function looks up the answer using its answerID...

/**
 * Retrieves a single answer by its unique ID
 * @param {number|string} answerId - the ID of the answer to fetch.
 */

export const getSingleAnswerService = async (answerId) => {
  const sql = `
    SELECT
      a.answer_id AS id,
      a.question_id AS questionId,
      a.content,
      a.created_at AS createdAt,
      a.updated_at AS updatedAt,
      u.user_id AS userId,
      u.first_name AS firstName,
      u.last_name AS lastName
    FROM answers a
    JOIN users u ON u.user_id = a.user_id
    WHERE a.answer_id = ? AND a.moderation_status = 'visible' AND a.is_deleted = FALSE
    LIMIT 1
  `;
  const rows = await safeExecute(sql, [answerId]);

  if (rows.length === 0) {
    throw new NotFoundError("Answer not found.");
  }

  return mapAnswer(rows[0]);
};

// updating an existing answer
/**
 * Updates an existing answer's content
 * verifies existence and user authorization before upadting
 * @param {number|string} answerId - The ID fo the answer to update.
 * @param {number|string} UserId - the ID of the user performing the update
 * @param {object} updateData - An object containing the new content.
 */
export const updateAnswerService = async (answerId, userId, updateData) => {
  // 1. Check if the answer exists and get its owner
  const rows = await safeExecute(
    `SELECT answer_id, user_id, is_deleted FROM answers WHERE answer_id = ? LIMIT 1`,
    [answerId],
  );

  if (rows.length === 0) {
    throw new NotFoundError("Answer not found.");
  }

  const answer = rows[0];

  // 2. Verify authorization (user must own the answer)
  if (Number(answer.user_id) !== Number(userId)) {
    throw new BadRequestError("You are not authorized to update this answer.");
  }

  // Reject operations on soft-deleted answers.
  if (answer.is_deleted) {
    throw new NotFoundError("Answer not found.");
  }

  // 3. Extract the new content and execute the update
  const { content } = updateData;
  if (!content) {
    throw new BadRequestError("Updated content cannot be empty.");
  }

  await safeExecute(`UPDATE answers SET content = ? WHERE answer_id = ?`, [
    content,
    answerId,
  ]);

  // 4. Return the updated answer details
  return {
    answer_id: answerId,
    user_id: userId,
    content,
    updatedAt: new Date(),
  };
};
