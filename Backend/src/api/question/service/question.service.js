import crypto from "crypto";
import { db, safeExecute } from "../../../../db/config.js";
import {
  BadRequestError,
  NotFoundError,
  ServiceUnavailableError,
} from "../../../utils/errors/index.js";
import {
  cosineSimilarity,
  generateRequiredTextEmbedding,
  isValidEmbedding,
  normalizeQuestionText,
  normalizeVectorSearchOptions,
  parseStoredEmbedding,
} from "./vector.service.js";
import {
  buildPaginationMeta,
  normalizePagination,
} from "../../../utils/pagination.js";

export {
  cosineSimilarity,
  generateRequiredTextEmbedding,
  isValidEmbedding,
  normalizeQuestionText,
  normalizeVectorSearchOptions,
  parseStoredEmbedding,
};

// Query embeddings are kept briefly so paging through one search, or repeating
// it, does not call Gemini again. Only the vector of the search text is kept.
const QUERY_EMBEDDING_TTL_MS = 10 * 60 * 1000;
const QUERY_EMBEDDING_MAX_ENTRIES = 200;
const queryEmbeddingCache = new Map();

export const clearQueryEmbeddingCache = () => queryEmbeddingCache.clear();

const getQueryEmbedding = async (queryText, embeddingGenerator) => {
  const now = Date.now();
  const cached = queryEmbeddingCache.get(queryText);
  if (cached && cached.expiresAt > now) return cached.vector;
  queryEmbeddingCache.delete(queryText);

  const { vector } = await embeddingGenerator(queryText, "RETRIEVAL_QUERY");

  if (queryEmbeddingCache.size >= QUERY_EMBEDDING_MAX_ENTRIES) {
    // Maps keep insertion order, so the first key is the oldest entry.
    queryEmbeddingCache.delete(queryEmbeddingCache.keys().next().value);
  }
  queryEmbeddingCache.set(queryText, {
    vector,
    expiresAt: now + QUERY_EMBEDDING_TTL_MS,
  });
  return vector;
};

/**
 * Creates a new question and automatically generates its vector embedding.
 */
export const createQuestionWithVectorService = async (
  { title, content, userId },
  embeddingGenerator = generateRequiredTextEmbedding,
) => {
  const questionHash = crypto.randomBytes(8).toString("hex");
  const sourceText = normalizeQuestionText({ title, content });

  const insertQuestionSql = `
    INSERT INTO questions (question_hash, user_id, title, content)
    VALUES (?, ?, ?, ?)
  `;
  const insertVectorSql = `
    INSERT INTO question_vectors (question_id, source_text, embedding, status)
    VALUES (?, ?, ?, ?)
  `;

  let embedding;
  try {
    const result = await embeddingGenerator(sourceText, "RETRIEVAL_DOCUMENT");
    if (result?.status !== "ready" || !isValidEmbedding(result.vector)) {
      throw new Error("Gemini returned an invalid question embedding");
    }
    embedding = result.vector;
  } catch (error) {
    console.error("Failed to generate question embedding:", error.message);
    throw new ServiceUnavailableError(
      "Question embedding is unavailable; the question was not created.",
    );
  }

  const connection = await db.getConnection();
  let transactionStarted = false;
  let connectionUsable = true;

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    const [questionResult] = await connection.execute(insertQuestionSql, [
      questionHash,
      userId,
      title,
      content,
    ]);
    const questionId = questionResult.insertId;

    await connection.execute(insertVectorSql, [
      questionId,
      sourceText,
      JSON.stringify(embedding),
      "ready",
    ]);

    await connection.commit();
    transactionStarted = false;

    return {
      id: questionId,
      questionHash,
      title,
      content,
      userId,
    };
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        connectionUsable = false;
        connection.destroy();
        throw new AggregateError(
          [error, rollbackError],
          "Question creation failed and its transaction could not be rolled back.",
        );
      }
    }
    if (error?.code === "ER_NO_REFERENCED_ROW_2") {
      throw new BadRequestError("User does not exist.");
    }
    throw error;
  } finally {
    if (connectionUsable) {
      connection.release();
    }
  }
};

const toFeedSummary = (row) => ({
  questions: Number(row?.questions) || 0,
  replies: Number(row?.replies) || 0,
  unanswered: Number(row?.unanswered) || 0,
  yours: Number(row?.yours) || 0,
});

/**
 * Lists questions with optional keyword search and 'mine' filter.
 */

export const getQuestionsService = async ({
  search,
  mine,
  userId,
  page,
  limit,
}) => {
  const pagination = normalizePagination({ page, limit });

  const whereClauses = [
    "q.moderation_status = 'visible'",
    "q.is_deleted = FALSE",
  ];

  const params = [];

  const isMine = mine === true || mine === "true" || mine === 1 || mine === "1";

  if (isMine && userId) {
    whereClauses.push("q.user_id = ?");
    params.push(userId);
  }

  if (search && search.trim()) {
    whereClauses.push("(q.title LIKE ? OR q.content LIKE ?)");
    const term = `%${search.trim()}%`;
    params.push(term, term);
  }

  const whereSql = `WHERE ${whereClauses.join(" AND ")}`;

  // Calculate feed totals.
  const summarySql = `
    SELECT
      COUNT(*) AS questions,
      COALESCE(SUM(t.answercount), 0) AS replies,
      COALESCE(
        SUM(CASE WHEN t.answercount = 0 THEN 1 ELSE 0 END),
        0
      ) AS unanswered,
      COALESCE(
        SUM(CASE WHEN t.user_id = ? THEN 1 ELSE 0 END),
        0
      ) AS yours
    FROM (
      SELECT
        q.question_id,
        q.user_id,
        (
          SELECT COUNT(*)
          FROM answers a
          WHERE a.question_id = q.question_id
            AND a.moderation_status = 'visible'
            AND a.is_deleted = FALSE
        ) AS answercount
      FROM questions q
      ${whereSql}
    ) t
  `;

  const summaryRows = await safeExecute(summarySql, [userId ?? 0, ...params]);

  const summary = toFeedSummary(summaryRows?.[0]);

  const totalItems = summary.questions;

  const meta = buildPaginationMeta({
    page: pagination.page,
    limit: pagination.limit,
    totalItems,
  });

  const offset = (meta.currentPage - 1) * meta.limit;

  // Fetch questions and their answer counts.
  const sql = `
    SELECT
      q.question_id AS id,
      q.question_hash AS "questionHash",
      q.title,
      q.content,
      q.created_at AS "createdAt",
      q.updated_at AS "updatedAt",
      u.user_id AS author_id,
      u.first_name AS author_firstName,
      u.last_name AS author_lastName,
      (
        SELECT COUNT(*)
        FROM answers a
        WHERE a.question_id = q.question_id
          AND a.moderation_status = 'visible'
          AND a.is_deleted = FALSE
      ) AS "answerCount"
    FROM questions q
    JOIN users u ON q.user_id = u.user_id
    ${whereSql}
    ORDER BY q.created_at DESC, q.question_id DESC
    LIMIT ? OFFSET ?
  `;

  const rows = await safeExecute(sql, [...params, meta.limit, offset]);

  const data = rows.map((r) => ({
    id: r.id,
    questionHash: r.questionHash,
    title: r.title,
    content: r.content,
    answerCount: Number(r.answerCount) || 0,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    author: {
      id: r.author_id,
      firstName: r.author_firstName,
      lastName: r.author_lastName,
    },
  }));

  return {
    data,
    meta: {
      ...meta,
      summary,
      sortBy: "newest",
      sortOrder: "desc",
    },
  };
};


/**
 * Fetches single question by questionHash along with all its answers.
 */

export const getSingleQuestionService = async (
  questionHash,
  { page, limit } = {},
) => {
  const pagination = normalizePagination({ page, limit });

  const questionSql = `
    SELECT
      q.question_id AS id,
      q.question_hash AS "questionHash",
      q.title,
      q.content,
      q.created_at AS "createdAt",
      q.updated_at AS "updatedAt",
      u.user_id AS author_id,
      u.first_name AS author_firstName,
      u.last_name AS author_lastName
    FROM questions q
    JOIN users u ON q.user_id = u.user_id
    WHERE
      q.question_hash = ?
      AND q.moderation_status = 'visible'
      AND q.is_deleted = FALSE
    LIMIT 1
  `;

  const questionRows = await safeExecute(questionSql, [questionHash]);

  if (!questionRows || questionRows.length === 0) {
    throw new NotFoundError("Question not found");
  }

  const q = questionRows[0];

  const answersCountSql = `
    SELECT COUNT(*) AS total
    FROM answers a
    WHERE
      a.question_id = ?
      AND a.moderation_status = 'visible'
      AND a.is_deleted = FALSE
  `;

  const countRows = await safeExecute(answersCountSql, [q.id]);
  const totalItems = Number(countRows?.[0]?.total || 0);

  const answersMeta = buildPaginationMeta({
    page: pagination.page,
    limit: pagination.limit,
    totalItems,
  });

  const offset = (answersMeta.currentPage - 1) * answersMeta.limit;

  const answersSql = `
    SELECT
      a.answer_id AS id,
      a.content,
      a.created_at AS "createdAt",
      a.updated_at AS "updatedAt",
      u.user_id AS author_id,
      u.first_name AS author_firstName,
      u.last_name AS author_lastName
    FROM answers a
    JOIN users u ON a.user_id = u.user_id
    WHERE
      a.question_id = ?
      AND a.moderation_status = 'visible'
      AND a.is_deleted = FALSE
    ORDER BY a.created_at ASC, a.answer_id ASC
    LIMIT ? OFFSET ?
  `;

  const answerRows = await safeExecute(answersSql, [
    q.id,
    answersMeta.limit,
    offset,
  ]);

  const answers = answerRows.map((a) => ({
    id: a.id,
    content: a.content,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    author: {
      id: a.author_id,
      firstName: a.author_firstName,
      lastName: a.author_lastName,
    },
  }));

  return {
    question: {
      id: q.id,
      questionHash: q.questionHash,
      title: q.title,
      content: q.content,
      answerCount: totalItems,
      createdAt: q.createdAt,
      updatedAt: q.updatedAt,
      author: {
        id: q.author_id,
        firstName: q.author_firstName,
        lastName: q.author_lastName,
      },
    },
    answers,
    answersMeta: {
      ...answersMeta,
      sortBy: "oldest",
      sortOrder: "asc",
    },
  };
};

/**
 * Semantic search across questions using vector cosine similarity.
 */
export const searchQuestionsSemanticService = async ({
  query,
  k,
  threshold,
  page,
  limit,
  userId,
  embeddingGenerator = generateRequiredTextEmbedding,
}) => {
  const options = normalizeVectorSearchOptions({ k, threshold });
  const pagination = normalizePagination({ page, limit });
  const queryText = query
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const queryVector = await getQueryEmbedding(queryText, embeddingGenerator);

  const vectorsSql = `
    SELECT qv.question_id, qv.embedding, qv.source_text, q.title, q.content
    FROM question_vectors qv
    JOIN questions q ON q.question_id = qv.question_id
    WHERE qv.status = 'ready' AND q.moderation_status = 'visible' AND q.is_deleted = FALSE
  `;
  const vectorRows = await safeExecute(vectorsSql, []);

  const scored = [];
  for (const row of vectorRows) {
    const storedVector = parseStoredEmbedding(row.embedding);
    const expectedSourceText = normalizeQuestionText({
      title: row.title,
      content: row.content,
    });
    if (!storedVector || row.source_text !== expectedSourceText) {
      console.warn(
        `Skipping question ${row.question_id}: invalid or stale stored embedding`,
      );
      continue;
    }
    const score = cosineSimilarity(queryVector, storedVector);
    if (score >= options.threshold) {
      scored.push({
        questionId: row.question_id,
        score,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const topHits = scored.slice(0, options.k);
  const meta = buildPaginationMeta({
    page: pagination.page,
    limit: pagination.limit,
    totalItems: topHits.length,
  });
  const offset = (meta.currentPage - 1) * meta.limit;

  if (topHits.length === 0) {
    return {
      data: [],
      meta: {
        ...meta,
        summary: toFeedSummary(null),
        total: topHits.length,
        ...options,
        query,
        questionHash: null,
      },
    };
  }

  // Details are read for every hit (at most 20) so the totals cover them all.
  const questionIds = topHits.map((h) => h.questionId);
  const placeholders = questionIds.map(() => "?").join(",");

  const detailsSql = `
  SELECT
    q.question_id AS id,
    q.question_hash AS "questionHash",
    q.title,
    q.content,
    q.created_at AS "createdAt",
    q.updated_at AS "updatedAt",
    u.user_id AS author_id,
    u.first_name AS author_firstName,
    u.last_name AS author_lastName,
    (
      SELECT COUNT(*)
      FROM answers a
      WHERE a.question_id = q.question_id
        AND a.moderation_status = 'visible'
        AND a.is_deleted = FALSE
    ) AS "answerCount"
  FROM questions q
  JOIN users u ON q.user_id = u.user_id
  WHERE
    q.question_id IN (${placeholders})
    AND q.moderation_status = 'visible'
    AND q.is_deleted = FALSE
`;

  const detailRows = await safeExecute(detailsSql, questionIds);
  const detailsMap = new Map();
  for (const r of detailRows) {
    detailsMap.set(r.id, r);
  }

  const allData = [];
  for (const hit of topHits) {
    const r = detailsMap.get(hit.questionId);
    if (r) {
      allData.push({
        id: r.id,
        questionHash: r.questionHash,
        title: r.title,
        content: r.content,
        answerCount: Number(r.answerCount) || 0,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        author: {
          id: r.author_id,
          firstName: r.author_firstName,
          lastName: r.author_lastName,
        },
        score: Number(hit.score.toFixed(6)),
      });
    }
  }

  const summary = toFeedSummary({
    questions: allData.length,
    replies: allData.reduce((sum, q) => sum + q.answerCount, 0),
    unanswered: allData.filter((q) => q.answerCount === 0).length,
    yours: allData.filter((q) => Number(q.author.id) === Number(userId)).length,
  });

  return {
    data: allData.slice(offset, offset + meta.limit),
    meta: {
      ...meta,
      summary,
      total: topHits.length,
      ...options,
      query,
      questionHash: null,
    },
  };
};

/**
 * Recommends similar questions based on an existing question's vector.
 */
export const getSimilarQuestionsService = async ({
  questionHash,
  k,
  threshold,
}) => {
  const options = normalizeVectorSearchOptions({ k, threshold });

  // Find source question
  const sourceSql = `
    SELECT
      q.question_id,
      q.title,
      q.content,
      qv.embedding,
      qv.status,
      qv.source_text
    FROM questions q
    LEFT JOIN question_vectors qv ON q.question_id = qv.question_id
    WHERE q.question_hash = ? AND q.moderation_status = 'visible' AND q.is_deleted = FALSE
    LIMIT 1
  `;
  const sourceRows = await safeExecute(sourceSql, [questionHash]);
  if (!sourceRows || sourceRows.length === 0) {
    throw new NotFoundError("Question not found");
  }

  const sourceQuestionId = sourceRows[0].question_id;
  const sourceVector =
    sourceRows[0].status === "ready" &&
    sourceRows[0].source_text ===
      normalizeQuestionText({
        title: sourceRows[0].title,
        content: sourceRows[0].content,
      })
      ? parseStoredEmbedding(sourceRows[0].embedding)
      : null;
  if (!sourceVector) {
    return {
      data: [],
      meta: {
        total: 0,
        ...options,
        query: null,
        questionHash,
      },
    };
  }

  // Retrieve other ready vectors
  const otherVectorsSql = `
    SELECT qv.question_id, qv.embedding, qv.source_text, q.title, q.content
    FROM question_vectors qv
    JOIN questions q ON q.question_id = qv.question_id
    WHERE qv.status = 'ready' AND qv.question_id != ?
      AND q.moderation_status = 'visible' AND q.is_deleted = FALSE
  `;
  const otherRows = await safeExecute(otherVectorsSql, [sourceQuestionId]);

  const scored = [];
  for (const row of otherRows) {
    const storedVector = parseStoredEmbedding(row.embedding);
    const expectedSourceText = normalizeQuestionText({
      title: row.title,
      content: row.content,
    });
    if (!storedVector || row.source_text !== expectedSourceText) {
      console.warn(
        `Skipping question ${row.question_id}: invalid or stale stored embedding`,
      );
      continue;
    }
    const score = cosineSimilarity(sourceVector, storedVector);
    if (score >= options.threshold) {
      scored.push({
        questionId: row.question_id,
        score,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const topHits = scored.slice(0, options.k);

  if (topHits.length === 0) {
    return {
      data: [],
      meta: {
        total: 0,
        ...options,
        query: null,
        questionHash,
      },
    };
  }

  const questionIds = topHits.map((h) => h.questionId);
  const placeholders = questionIds.map(() => "?").join(",");

  const detailsSql = `
  SELECT
    q.question_id AS id,
    q.question_hash AS "questionHash",
    q.title,
    q.content,
    q.created_at AS "createdAt",
    q.updated_at AS "updatedAt",
    u.user_id AS author_id,
    u.first_name AS author_firstName,
    u.last_name AS author_lastName,
    (
      SELECT COUNT(*)
      FROM answers a
      WHERE a.question_id = q.question_id
        AND a.moderation_status = 'visible'
        AND a.is_deleted = FALSE
    ) AS "answerCount"
  FROM questions q
  JOIN users u ON q.user_id = u.user_id
  WHERE
    q.question_id IN (${placeholders})
    AND q.moderation_status = 'visible'
    AND q.is_deleted = FALSE
`;
  const detailRows = await safeExecute(detailsSql, questionIds);
  const detailsMap = new Map();
  for (const r of detailRows) {
    detailsMap.set(r.id, r);
  }

  const data = [];
  for (const hit of topHits) {
    const r = detailsMap.get(hit.questionId);
    if (r) {
      data.push({
        id: r.id,
        questionHash: r.questionHash,
        title: r.title,
        content: r.content,
        answerCount: Number(r.answerCount) || 0,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        author: {
          id: r.author_id,
          firstName: r.author_firstName,
          lastName: r.author_lastName,
        },
        score: Number(hit.score.toFixed(6)),
      });
    }
  }

  return {
    data,
    meta: {
      total: data.length,
      ...options,
      query: null,
      questionHash,
    },
  };
};

export const updateQuestionService = async ({
  questionHash,
  userId,
  title,
  content,
}) => {
  const rows = await safeExecute(
    `SELECT question_id, user_id, is_deleted
     FROM questions
     WHERE question_hash = ? LIMIT 1`,
    [questionHash],
  );
  if (!rows.length) throw new NotFoundError("Question not found");

  const question = rows[0];
  if (question.is_deleted) throw new NotFoundError("Question not found");
  if (Number(question.user_id) !== Number(userId)) {
    throw new BadRequestError("You are not authorized to edit this question.");
  }

  await safeExecute(
    `UPDATE questions SET title = ?, content = ?, updated_at = CURRENT_TIMESTAMP
     WHERE question_id = ? AND is_deleted = FALSE`,
    [title, content, question.question_id],
  );

  return { questionId: question.question_id, questionHash, title, content };
};

/**
 * Soft-delete only the question. Existing answers remain in the database,
 * preserving their foreign-key relationship and discussion history.
 */
export const deleteQuestionService = async ({ questionHash, userId }) => {
  const rows = await safeExecute(
    `SELECT question_id, user_id, is_deleted
     FROM questions
     WHERE question_hash = ? LIMIT 1`,
    [questionHash],
  );
  if (!rows.length) throw new NotFoundError("Question not found");

  const question = rows[0];
  if (question.is_deleted) throw new NotFoundError("Question not found");
  if (Number(question.user_id) !== Number(userId)) {
    throw new BadRequestError(
      "You are not authorized to delete this question.",
    );
  }

  await safeExecute(
    `UPDATE questions
     SET is_deleted = TRUE, deleted_at = CURRENT_TIMESTAMP,
         moderation_status = 'deleted', updated_at = CURRENT_TIMESTAMP
     WHERE question_id = ?`,
    [question.question_id],
  );

  return { message: "Question deleted successfully." };
};
