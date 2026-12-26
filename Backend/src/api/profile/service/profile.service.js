import { safeExecute } from "../../../../db/config.js";
import { BadRequestError, NotFoundError } from "../../../utils/errors/index.js";
import path from "path";
import {
  AVATAR_PUBLIC_PATH,
  avatarUploadRoot,
  removeAvatarFile,
} from "../avatar.upload.config.js";

// Deletes an uploaded avatar file once no account uses it any more. Called
// after the account's avatar_url has been changed, so the count leaves that
// account out. External URLs and anything outside the avatar folder are never
// touched (removeAvatarFile checks the folder).
const removeAvatarFileIfUnused = async (avatarUrl) => {
  if (!avatarUrl?.startsWith(`${AVATAR_PUBLIC_PATH}/`)) return;
  const [usage] = await safeExecute(
    "SELECT COUNT(*) AS total FROM users WHERE avatar_url = ?",
    [avatarUrl],
  );
  if (Number(usage?.total || 0) > 0) return;
  await removeAvatarFile(avatarUrl);
};

export const getProfileService = async (userId) => {
  const users = await safeExecute(
    `SELECT user_id, first_name, last_name, role, account_status,
            email_verified_at, avatar_url, bio, created_at
     FROM users WHERE user_id = ? LIMIT 1`,
    [userId],
  );
  if (!users.length) throw new NotFoundError("User profile not found");

  const user = users[0];
  const [questionStats] = await safeExecute(
    `SELECT COUNT(*) AS total
     FROM questions
     WHERE user_id = ? AND moderation_status = 'visible' AND is_deleted = FALSE`,
    [userId],
  );
  const [answerStats] = await safeExecute(
    `SELECT COUNT(*) AS total
     FROM answers
     WHERE user_id = ? AND moderation_status = 'visible' AND is_deleted = FALSE`,
    [userId],
  );
  const questions = await safeExecute(
    `SELECT q.question_id AS id, q.question_hash AS questionHash,
            q.title, q.content, q.created_at AS createdAt,
            (SELECT COUNT(*) FROM answers a
             WHERE a.question_id = q.question_id
               AND a.moderation_status = 'visible' AND a.is_deleted = FALSE) AS answerCount
     FROM questions q
     WHERE q.user_id = ? AND q.moderation_status = 'visible' AND q.is_deleted = FALSE
     ORDER BY q.created_at DESC, q.question_id DESC
     LIMIT 50`,
    [userId],
  );
  const answers = await safeExecute(
    `SELECT a.answer_id AS id, a.content, a.created_at AS createdAt,
            q.question_id AS questionId, q.question_hash AS questionHash,
            q.title AS questionTitle
     FROM answers a
     JOIN questions q ON q.question_id = a.question_id
     WHERE a.user_id = ? AND a.moderation_status = 'visible' AND a.is_deleted = FALSE
       AND q.moderation_status = 'visible' AND q.is_deleted = FALSE
     ORDER BY a.created_at DESC, a.answer_id DESC
     LIMIT 50`,
    [userId],
  );

  return {
    profile: {
      id: user.user_id,
      firstName: user.first_name,
      lastName: user.last_name,
      avatarUrl: user.avatar_url || null,
      bio: user.bio || "",
      role: user.role || "user",
      accountStatus: user.account_status || "active",
      emailVerified: Boolean(user.email_verified_at),
      memberSince: user.created_at,
    },
    stats: {
      questions: Number(questionStats?.total || 0),
      answers: Number(answerStats?.total || 0),
    },
    questions: questions.map((row) => ({
      id: row.id,
      questionHash: row.questionHash,
      title: row.title,
      content: row.content,
      answerCount: Number(row.answerCount || 0),
      createdAt: row.createdAt,
    })),
    answers: answers.map((row) => ({
      id: row.id,
      content: row.content,
      createdAt: row.createdAt,
      question: {
        id: row.questionId,
        questionHash: row.questionHash,
        title: row.questionTitle,
      },
    })),
  };
};

export const updateProfileService = async (userId, payload) => {
  const allowed = {};
  if (Object.prototype.hasOwnProperty.call(payload, "firstName"))
    allowed.first_name = payload.firstName.trim();
  if (Object.prototype.hasOwnProperty.call(payload, "lastName"))
    allowed.last_name = payload.lastName.trim();
  if (Object.prototype.hasOwnProperty.call(payload, "avatarUrl")) {
    allowed.avatar_url =
      typeof payload.avatarUrl === "string" && payload.avatarUrl.trim()
        ? payload.avatarUrl.trim()
        : null;
  }
  if (Object.prototype.hasOwnProperty.call(payload, "bio")) {
    allowed.bio =
      typeof payload.bio === "string" && payload.bio.trim()
        ? payload.bio.trim()
        : null;
  }

  if (Object.keys(allowed).length === 0) {
    throw new BadRequestError("Provide at least one profile field to update");
  }

  // When the picture changes, an uploaded file it replaces is cleaned up below.
  let previousAvatarUrl = null;
  if (Object.prototype.hasOwnProperty.call(allowed, "avatar_url")) {
    const users = await safeExecute(
      "SELECT avatar_url FROM users WHERE user_id = ? LIMIT 1",
      [userId],
    );
    previousAvatarUrl = users[0]?.avatar_url || null;
  }

  const assignments = Object.keys(allowed)
    .map((column) => `${column} = ?`)
    .join(", ");
  await safeExecute(`UPDATE users SET ${assignments} WHERE user_id = ?`, [
    ...Object.values(allowed),
    userId,
  ]);
  if (previousAvatarUrl && previousAvatarUrl !== allowed.avatar_url) {
    await removeAvatarFileIfUnused(previousAvatarUrl);
  }
  return getProfileService(userId);
};

export const uploadAvatarService = async (userId, file) => {
  if (!file?.path) throw new BadRequestError("An image file is required");

  const users = await safeExecute(
    "SELECT avatar_url FROM users WHERE user_id = ? LIMIT 1",
    [userId],
  );
  if (!users.length) throw new NotFoundError("User profile not found");

  // The public URL mirrors the file's place inside the avatar folder (which
  // may be moved with AVATAR_UPLOAD_DIR).
  const relativePath = path
    .relative(avatarUploadRoot(), path.resolve(file.path))
    .split(path.sep)
    .join("/");
  if (
    !relativePath ||
    relativePath.startsWith("..") ||
    path.isAbsolute(relativePath)
  ) {
    throw new BadRequestError("Upload was not stored in the avatar folder");
  }

  const avatarUrl = `${AVATAR_PUBLIC_PATH}/${relativePath}`;
  await safeExecute("UPDATE users SET avatar_url = ? WHERE user_id = ?", [
    avatarUrl,
    userId,
  ]);

  await removeAvatarFileIfUnused(users[0].avatar_url);
  return getProfileService(userId);
};

export const removeAvatarService = async (userId) => {
  const users = await safeExecute(
    "SELECT avatar_url FROM users WHERE user_id = ? LIMIT 1",
    [userId],
  );
  if (!users.length) throw new NotFoundError("User profile not found");

  await safeExecute("UPDATE users SET avatar_url = NULL WHERE user_id = ?", [
    userId,
  ]);
  await removeAvatarFileIfUnused(users[0].avatar_url);
  return getProfileService(userId);
};
