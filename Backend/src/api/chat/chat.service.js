import {
  BadRequestError,
  NotFoundError,
  ServiceUnavailableError,
} from "../../utils/errors/index.js";
import { db, safeExecute } from "../../../db/config.js";
import { generateChatbotReply } from "./chatbot.service.js";

const MAX_MESSAGE_LENGTH = 2000;
const MAX_TITLE_LENGTH = 255;
const HISTORY_MESSAGES = 12;
const MAX_MESSAGES_RETURNED = 500;

const normalizeUserId = (user) => {
  const id = Number(user?.id);
  if (!Number.isInteger(id) || id < 1) {
    throw new BadRequestError("Authenticated user is required");
  }
  return id;
};

const normalizeSessionId = (sessionId) => {
  if (sessionId === null || sessionId === undefined || sessionId === "")
    return null;
  const id = Number(sessionId);
  if (!Number.isInteger(id) || id < 1) {
    throw new BadRequestError("sessionId must be a positive integer");
  }
  return id;
};

/** One line, no stray spaces: line breaks in a title break the history list. */
const toSingleLine = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** Cuts by characters (not UTF-16 units) so an emoji is never split in half. */
const truncate = (value, max) => Array.from(value).slice(0, max).join("");

const ensureOwnership = async (sessionId, userId) => {
  const rows = await safeExecute(
    `SELECT session_id FROM chat_sessions
     WHERE session_id = ? AND user_id = ? LIMIT 1`,
    [sessionId, userId],
  );
  if (!rows.length) throw new NotFoundError("Chat session not found");
};

/** The last saved messages of a conversation, oldest first. */
const loadHistory = async (sessionId, userId) => {
  const rows = await safeExecute(
    `SELECT role, content
     FROM chat_messages
     WHERE session_id = ? AND user_id = ?
     ORDER BY created_at DESC, message_id DESC
     LIMIT ${HISTORY_MESSAGES}`,
    [sessionId, userId],
  );
  return rows.reverse();
};

/**
 * Saves a finished exchange in one transaction: the new conversation (if there
 * is none yet), the user's message and the assistant's reply. Either all of it
 * is saved or none of it, so a conversation never holds half an exchange.
 */
const saveExchange = async ({
  getConnection,
  userId,
  sessionId,
  text,
  aiResult,
}) => {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();

    let activeSessionId = sessionId;
    if (!activeSessionId) {
      const [created] = await connection.execute(
        `INSERT INTO chat_sessions (user_id, title) VALUES (?, ?)`,
        [userId, truncate(toSingleLine(text), MAX_TITLE_LENGTH)],
      );
      activeSessionId = created.insertId;
    }

    await connection.execute(
      `INSERT INTO chat_messages (session_id, user_id, role, content)
       VALUES (?, ?, 'user', ?)`,
      [activeSessionId, userId, text],
    );
    await connection.execute(
      `INSERT INTO chat_messages (session_id, user_id, role, content, model_name)
       VALUES (?, ?, 'assistant', ?, ?)`,
      [activeSessionId, userId, aiResult.reply, aiResult.model || null],
    );
    await connection.execute(
      `UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP
       WHERE session_id = ? AND user_id = ?`,
      [activeSessionId, userId],
    );

    await connection.commit();
    return activeSessionId;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // The original error is the one worth reporting.
    }
    // The conversation was deleted while the assistant was answering.
    if (error?.code === "ER_NO_REFERENCED_ROW_2") {
      throw new NotFoundError("Chat session not found");
    }
    throw error;
  } finally {
    connection.release();
  }
};

export const generateChatReplyService = async (
  { user, sessionId, message },
  dependencies = {},
) => {
  const userId = normalizeUserId(user);
  const text = String(message || "").trim();
  if (!text) throw new BadRequestError("Message is required");
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw new BadRequestError(
      `Message must be ${MAX_MESSAGE_LENGTH} characters or less`,
    );
  }

  const existingSessionId = normalizeSessionId(sessionId);
  let history = [];
  if (existingSessionId) {
    await ensureOwnership(existingSessionId, userId);
    history = await loadHistory(existingSessionId, userId);
  }

  // Ask the assistant first and save afterwards. If it fails, nothing was
  // written: no empty conversation, and no unanswered message that would be
  // sent to the assistant as context on the next try.
  let aiResult;
  try {
    const generate = dependencies.generateReply || generateChatbotReply;
    aiResult = await generate({ message: text, history });
  } catch (error) {
    if (error instanceof ServiceUnavailableError) throw error;
    console.error("Chat assistant failed:", error?.name || "Error");
    throw new ServiceUnavailableError(
      "The AI assistant is temporarily unavailable. Please try again later.",
    );
  }

  const activeSessionId = await saveExchange({
    getConnection: dependencies.getConnection || (() => db.getConnection()),
    userId,
    sessionId: existingSessionId,
    text,
    aiResult,
  });

  return {
    sessionId: activeSessionId,
    reply: aiResult.reply,
    model: aiResult.model,
  };
};

export const listChatSessionsService = async ({
  user,
  includeArchived = false,
}) => {
  const userId = normalizeUserId(user);
  const showArchived = includeArchived === true || includeArchived === "true";
  const rows = await safeExecute(
    `SELECT session_id, title, is_archived, created_at, updated_at
     FROM chat_sessions
     WHERE user_id = ? AND (? = TRUE OR is_archived = FALSE)
     ORDER BY updated_at DESC, session_id DESC
     LIMIT 50`,
    [userId, showArchived],
  );
  return { sessions: rows, total: rows.length };
};

export const getChatSessionMessagesService = async ({ user, sessionId }) => {
  const userId = normalizeUserId(user);
  const id = normalizeSessionId(sessionId);
  if (!id) throw new BadRequestError("sessionId is required");
  await ensureOwnership(id, userId);

  // Newest 500, shown oldest first, so a long conversation keeps its end.
  const rows = await safeExecute(
    `SELECT message_id, role, content, model_name, created_at
     FROM chat_messages
     WHERE session_id = ? AND user_id = ?
     ORDER BY created_at DESC, message_id DESC
     LIMIT ${MAX_MESSAGES_RETURNED}`,
    [id, userId],
  );
  rows.reverse();
  return { sessionId: id, messages: rows, total: rows.length };
};

export const updateChatSessionService = async ({
  user,
  sessionId,
  title,
  isArchived,
}) => {
  const userId = normalizeUserId(user);
  const id = normalizeSessionId(sessionId);
  if (!id) throw new BadRequestError("sessionId is required");
  await ensureOwnership(id, userId);

  const updates = [];
  const params = [];
  if (title !== undefined) {
    const normalizedTitle = toSingleLine(title);
    if (
      !normalizedTitle ||
      Array.from(normalizedTitle).length > MAX_TITLE_LENGTH
    ) {
      throw new BadRequestError("title must be between 1 and 255 characters");
    }
    updates.push("title = ?");
    params.push(normalizedTitle);
  }
  if (isArchived !== undefined) {
    updates.push("is_archived = ?");
    params.push(isArchived === true || isArchived === "true");
  }
  if (!updates.length)
    throw new BadRequestError("At least one field must be provided");

  params.push(id, userId);
  await safeExecute(
    `UPDATE chat_sessions SET ${updates.join(", ")}, updated_at = CURRENT_TIMESTAMP
     WHERE session_id = ? AND user_id = ?`,
    params,
  );

  const rows = await safeExecute(
    `SELECT session_id, title, is_archived, created_at, updated_at
     FROM chat_sessions WHERE session_id = ? AND user_id = ? LIMIT 1`,
    [id, userId],
  );
  return rows[0];
};

export const deleteChatSessionService = async ({ user, sessionId }) => {
  const userId = normalizeUserId(user);
  const id = normalizeSessionId(sessionId);
  if (!id) throw new BadRequestError("sessionId is required");
  const result = await safeExecute(
    `DELETE FROM chat_sessions WHERE session_id = ? AND user_id = ?`,
    [id, userId],
  );
  if (!result.affectedRows) throw new NotFoundError("Chat session not found");
  return { sessionId: id, deleted: true };
};
