import { safeExecute } from "../../../db/config.js";
import { BadRequestError, NotFoundError } from "../../utils/errors/index.js";

const TARGET_TYPES = ["question", "answer", "user"];
const REASONS = [
  "spam",
  "harassment",
  "inappropriate",
  "incorrect",
  "duplicate",
  "other",
];

export const createReportService = async ({
  reporterId,
  targetType,
  targetId,
  reason,
  description,
}) => {
  const parsedTargetId = Number(targetId);
  if (!TARGET_TYPES.includes(targetType))
    throw new BadRequestError("Invalid report target type");
  if (!Number.isInteger(parsedTargetId) || parsedTargetId < 1)
    throw new BadRequestError("Invalid report target ID");
  if (!REASONS.includes(reason))
    throw new BadRequestError("Invalid report reason");
  if (targetType === "user" && Number(reporterId) === parsedTargetId)
    throw new BadRequestError("You cannot report yourself");

  const lookup = {
    question: ["questions", "question_id", "user_id"],
    answer: ["answers", "answer_id", "user_id"],
    user: ["users", "user_id", null],
  }[targetType];

  const [table, key, ownerKey] = lookup;
  const selectColumns = ownerKey ? `${key}, ${ownerKey}` : key;
  // Questions and answers can only be reported while they are public: hidden
  // or removed content has already been dealt with.
  const visibleOnly =
    targetType === "user"
      ? ""
      : " AND moderation_status = 'visible' AND is_deleted = FALSE";
  const targets = await safeExecute(
    `SELECT ${selectColumns} FROM ${table} WHERE ${key} = ?${visibleOnly} LIMIT 1`,
    [parsedTargetId],
  );
  if (!targets.length) throw new NotFoundError("Reported content not found");

  if (
    (targetType === "question" || targetType === "answer") &&
    Number(targets[0][ownerKey]) === Number(reporterId)
  ) {
    throw new BadRequestError("You cannot report your own content.");
  }

  try {
    const result = await safeExecute(
      `INSERT INTO reports (reporter_id, target_type, target_id, reason, description, status)
       VALUES (?, ?, ?, ?, ?, 'pending')`,
      [
        reporterId,
        targetType,
        parsedTargetId,
        reason,
        String(description || "")
          .trim()
          .slice(0, 1000),
      ],
    );
    return {
      reportId: result.insertId,
      targetType,
      targetId: parsedTargetId,
      reason,
      status: "pending",
    };
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY")
      throw new BadRequestError("You already reported this content");
    throw error;
  }
};

export const listMyReportsService = async (reporterId) =>
  safeExecute(
    `SELECT report_id, target_type, target_id, reason, description, status,
          resolution_action, resolution_note, created_at, resolved_at
   FROM reports WHERE reporter_id = ? ORDER BY created_at DESC`,
    [Number(reporterId)],
  );
