// Pure helpers for the Admin page: who may do what with a report, readable
// labels for audit actions and statuses, and audit metadata as text. Kept out
// of the component so they can be tested on their own.

/** A claim older than this is shown as stale (it still belongs to its reviewer). */
export const STALE_CLAIM_HOURS = 24;

const ACTION_LABELS = {
  account_active: "Account restored",
  account_suspended: "Account suspended",
  account_banned: "Account banned",
  role_changed: "Role changed",
  question_visible: "Question restored",
  question_hidden: "Question hidden",
  question_deleted: "Question removed",
  question_permanently_deleted: "Question permanently deleted",
  answer_visible: "Answer restored",
  answer_hidden: "Answer hidden",
  answer_deleted: "Answer removed",
  answer_permanently_deleted: "Answer permanently deleted",
  report_claimed: "Report review started",
  report_released: "Report claim released",
  report_resolved: "Report resolved",
  report_dismissed: "Report dismissed",
};

/** A readable name for an audit action (unknown actions are shown as stored). */
export const actionLabel = (actionType) =>
  ACTION_LABELS[actionType] || actionType || "Unknown action";

/** Every known action, for filter menus: [value, label]. */
export const ACTION_OPTIONS = Object.entries(ACTION_LABELS);

/** Actions only administrators see in the audit log (account administration). */
export const isAccountAdministration = (actionType) =>
  actionType === "role_changed" || String(actionType).startsWith("account_");

export const CONTENT_STATUS_LABELS = {
  visible: "Visible",
  hidden: "Hidden",
  deleted: "Removed",
};

export const contentStatusLabel = (status) =>
  CONTENT_STATUS_LABELS[status || "visible"] || status;

/** Whether a question or answer row can be opened on the public question page. */
export const isPublicContent = (row) =>
  (row.moderation_status || "visible") === "visible" &&
  !Number(row.is_deleted) &&
  (row.question_moderation_status ?? "visible") === "visible";

/**
 * The account state as people should read it: a suspension whose end date
 * has passed no longer restricts the account.
 */
export const accountStatusLabel = (row, now = Date.now()) => {
  const status = row.account_status || "active";
  if (
    status === "suspended" &&
    row.suspended_until &&
    new Date(row.suspended_until).getTime() <= now
  )
    return "suspended (expired)";
  return status;
};

/** A claim older than STALE_CLAIM_HOURS. */
export const isStaleClaim = (report, now = Date.now()) =>
  report.status === "under_review" &&
  Boolean(report.under_review_at) &&
  now - new Date(report.under_review_at).getTime() >
    STALE_CLAIM_HOURS * 60 * 60 * 1000;

/**
 * Who may do what with a report, mirroring the server's rules:
 * - anyone may start reviewing a pending report, except a moderator who
 *   filed it (an administrator may, after confirming);
 * - the reviewer decides or releases their own claim;
 * - an active administrator may override someone else's claim.
 */
export const reportAccess = (report, { userId, isAdmin }) => {
  const ownReport = Number(report.reporter_id) === Number(userId);
  const blocked = ownReport && !isAdmin;
  const claimedByMe =
    report.status === "under_review" &&
    Number(report.under_review_by) === Number(userId);
  const claimedByOther = report.status === "under_review" && !claimedByMe;
  return {
    ownReport,
    claimedByMe,
    claimedByOther,
    canClaim: report.status === "pending" && !blocked,
    canDecide:
      !blocked &&
      (report.status === "pending" ||
        claimedByMe ||
        (claimedByOther && isAdmin)),
    canRelease: claimedByMe || (claimedByOther && isAdmin),
  };
};

/**
 * Whether report actions may suspend or ban the reported account: regular
 * users for everyone; moderators only for an administrator; never another
 * administrator from a report.
 */
export const canActOnAccount = (targetRole, { isAdmin }) =>
  (targetRole || "user") === "user" || (isAdmin && targetRole === "moderator");

const METADATA_LABELS = {
  reason: "Reason",
  reportId: "Report",
  action: "Action",
  suspensionDays: "Suspension days",
  suspensionEndsAt: "Suspended until",
  overriddenClaimBy: "Overrode claim of user",
  releasedClaimOf: "Released claim of user",
  override: "Administrator override",
  ownReport: "Reviewer filed this report",
  automatic: "Automatic",
  deletedCommentCount: "Comments deleted with it",
  authorId: "Author (user)",
};

// Shown elsewhere, or internal detail.
const HIDDEN_METADATA = new Set([
  "previousValue",
  "newValue",
  "actorRole",
  "performedBy",
  "state",
  "role",
  "previousRole",
  "suspensionStartedAt",
  "confirmation",
  "previousIsDeleted",
]);

const formatValue = (value) => {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value))
    return new Date(value).toLocaleString();
  return String(value);
};

/** Audit metadata as readable lines: the change first, then the details. */
export const formatMetadata = (input) => {
  let metadata = input;
  if (typeof metadata === "string") {
    try {
      metadata = JSON.parse(metadata);
    } catch {
      return [metadata];
    }
  }
  if (!metadata || typeof metadata !== "object") return [];
  const lines = [];
  if (metadata.previousValue !== undefined || metadata.newValue !== undefined)
    lines.push(
      `Change: ${formatValue(metadata.previousValue ?? "—")} → ${formatValue(metadata.newValue ?? "—")}`,
    );
  for (const [key, value] of Object.entries(metadata)) {
    if (HIDDEN_METADATA.has(key) || value === null || value === undefined)
      continue;
    if (key === "override" && value === false) continue;
    lines.push(`${METADATA_LABELS[key] || key}: ${formatValue(value)}`);
  }
  return lines;
};
