import assert from "node:assert/strict";
import { test } from "node:test";
import { adminHeading } from "../src/components/Layout/adminHeading.js";

test("administrators keep the Administration heading and description", () => {
  assert.deepEqual(adminHeading("admin"), {
    title: "Administration",
    subtitle: "Platform metrics, account management, content moderation, and audit activity.",
  });
});

test("moderators see Moderation and nothing about account management", () => {
  const { title, subtitle } = adminHeading("moderator");
  assert.equal(title, "Moderation");
  assert.equal(
    subtitle,
    "Review reported content, moderate questions and answers, and view audit activity.",
  );
  assert.ok(!/account/i.test(subtitle));
});

test("any other or missing role is not given the moderator wording", () => {
  for (const role of [undefined, null, "", "user", "Moderator"]) {
    assert.equal(adminHeading(role).title, "Administration", String(role));
  }
});
