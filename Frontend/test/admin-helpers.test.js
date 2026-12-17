import test from "node:test";
import assert from "node:assert/strict";
import {
  STALE_CLAIM_HOURS,
  accountStatusLabel,
  actionLabel,
  canActOnAccount,
  contentStatusLabel,
  formatMetadata,
  isAccountAdministration,
  isPublicContent,
  isStaleClaim,
  reportAccess,
} from "../src/pages/Admin/adminHelpers.js";

const HOUR = 60 * 60 * 1000;

test("actionLabel names known actions and keeps unknown ones", () => {
  assert.equal(actionLabel("account_suspended"), "Account suspended");
  assert.equal(actionLabel("report_claimed"), "Report review started");
  assert.equal(actionLabel("something_new"), "something_new");
  assert.equal(actionLabel(undefined), "Unknown action");
});

test("isAccountAdministration covers role and account actions only", () => {
  assert.equal(isAccountAdministration("role_changed"), true);
  assert.equal(isAccountAdministration("account_banned"), true);
  assert.equal(isAccountAdministration("question_hidden"), false);
  assert.equal(isAccountAdministration("report_resolved"), false);
});

test("contentStatusLabel reads deleted as Removed and defaults to Visible", () => {
  assert.equal(contentStatusLabel("deleted"), "Removed");
  assert.equal(contentStatusLabel("hidden"), "Hidden");
  assert.equal(contentStatusLabel(null), "Visible");
});

test("isPublicContent is true only for visible, undeleted content on a visible question", () => {
  assert.equal(isPublicContent({ moderation_status: "visible", is_deleted: 0 }), true);
  assert.equal(isPublicContent({ moderation_status: "hidden", is_deleted: 0 }), false);
  assert.equal(isPublicContent({ moderation_status: "visible", is_deleted: 1 }), false);
  assert.equal(
    isPublicContent({
      moderation_status: "visible",
      is_deleted: 0,
      question_moderation_status: "deleted",
    }),
    false,
  );
});

test("accountStatusLabel marks a suspension whose end has passed", () => {
  const now = Date.parse("2026-06-01T12:00:00Z");
  assert.equal(
    accountStatusLabel(
      { account_status: "suspended", suspended_until: "2026-05-01T00:00:00Z" },
      now,
    ),
    "suspended (expired)",
  );
  assert.equal(
    accountStatusLabel(
      { account_status: "suspended", suspended_until: "2026-07-01T00:00:00Z" },
      now,
    ),
    "suspended",
  );
  assert.equal(accountStatusLabel({ account_status: "banned" }, now), "banned");
  assert.equal(accountStatusLabel({}, now), "active");
});

test("isStaleClaim flags claims older than the threshold", () => {
  const now = Date.parse("2026-06-01T12:00:00Z");
  const at = (hoursAgo) => new Date(now - hoursAgo * HOUR).toISOString();
  assert.equal(
    isStaleClaim({ status: "under_review", under_review_at: at(STALE_CLAIM_HOURS + 1) }, now),
    true,
  );
  assert.equal(
    isStaleClaim({ status: "under_review", under_review_at: at(1) }, now),
    false,
  );
  assert.equal(
    isStaleClaim({ status: "pending", under_review_at: at(100) }, now),
    false,
  );
  assert.equal(isStaleClaim({ status: "under_review" }, now), false);
});

test("reportAccess: a moderator cannot claim or decide a report they filed", () => {
  const access = reportAccess(
    { status: "pending", reporter_id: 7 },
    { userId: 7, isAdmin: false },
  );
  assert.equal(access.ownReport, true);
  assert.equal(access.canClaim, false);
  assert.equal(access.canDecide, false);
});

test("reportAccess: an administrator may review their own report", () => {
  const access = reportAccess(
    { status: "pending", reporter_id: 2 },
    { userId: 2, isAdmin: true },
  );
  assert.equal(access.ownReport, true);
  assert.equal(access.canClaim, true);
  assert.equal(access.canDecide, true);
});

test("reportAccess: claims belong to their reviewer unless an admin overrides", () => {
  const report = { status: "under_review", reporter_id: 1, under_review_by: 5 };
  const reviewer = reportAccess(report, { userId: 5, isAdmin: false });
  assert.equal(reviewer.claimedByMe, true);
  assert.equal(reviewer.canDecide, true);
  assert.equal(reviewer.canRelease, true);

  const otherModerator = reportAccess(report, { userId: 6, isAdmin: false });
  assert.equal(otherModerator.claimedByOther, true);
  assert.equal(otherModerator.canDecide, false);
  assert.equal(otherModerator.canRelease, false);
  assert.equal(otherModerator.canClaim, false);

  const admin = reportAccess(report, { userId: 2, isAdmin: true });
  assert.equal(admin.canDecide, true);
  assert.equal(admin.canRelease, true);
});

test("canActOnAccount: moderators act on users only, admins also on moderators", () => {
  assert.equal(canActOnAccount("user", { isAdmin: false }), true);
  assert.equal(canActOnAccount(undefined, { isAdmin: false }), true);
  assert.equal(canActOnAccount("moderator", { isAdmin: false }), false);
  assert.equal(canActOnAccount("moderator", { isAdmin: true }), true);
  assert.equal(canActOnAccount("admin", { isAdmin: true }), false);
});

test("formatMetadata gives readable lines and hides internal keys", () => {
  const lines = formatMetadata({
    previousValue: "active",
    newValue: "suspended",
    actorRole: "admin",
    suspensionDays: 7,
    override: false,
    ownReport: true,
    authorId: 12,
  });
  assert.deepEqual(lines, [
    "Change: active → suspended",
    "Suspension days: 7",
    "Reviewer filed this report: yes",
    "Author (user): 12",
  ]);
  assert.deepEqual(formatMetadata(null), []);
  assert.deepEqual(formatMetadata('{"reason":"spam"}'), ["Reason: spam"]);
  assert.deepEqual(formatMetadata("not json"), ["not json"]);
});
