import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanValues,
  initialValues,
  validateField,
  validateValues,
} from "../src/components/ActionDialog/actionDialogModel.js";

const reason = { name: "reason", label: "Reason", type: "textarea", required: true, maxLength: 10 };
const days = { name: "suspensionDays", label: "Suspension length (days)", type: "number", required: true, min: 1, max: 365, defaultValue: 7 };
const phrase = { name: "confirmation", label: "Type PERMANENTLY DELETE to confirm", type: "text", confirmPhrase: "PERMANENTLY DELETE" };
const pick = {
  name: "reason",
  label: "Reason",
  type: "select",
  required: true,
  options: [
    { value: "spam", label: "Spam" },
    { value: "other", label: "Other" },
  ],
};
const details = { name: "description", label: "Details", type: "textarea", maxLength: 1000 };

test("fields start from their default values, or empty", () => {
  assert.deepEqual(initialValues([reason, days, phrase, details]), {
    reason: "",
    suspensionDays: "7",
    confirmation: "",
    description: "",
  });
  assert.deepEqual(initialValues(), {});
});

test("a required reason must not be blank and must fit its limit", () => {
  assert.equal(validateField(reason, ""), "Reason is required.");
  assert.equal(validateField(reason, "   "), "Reason is required.");
  assert.equal(validateField(reason, "x".repeat(11)), "Reason must be 10 characters or fewer.");
  assert.equal(validateField(reason, "  spam  "), "");
});

test("an optional field may be left empty", () => {
  assert.equal(validateField(details, ""), "");
  assert.equal(validateField(details, "x".repeat(1001)), "Details must be 1000 characters or fewer.");
});

test("suspension days must be a whole number from 1 to 365", () => {
  for (const bad of ["0", "366", "-3", "2.5", "abc", "1e2"]) {
    assert.match(validateField(days, bad), /whole number|between 1 and 365/, bad);
  }
  assert.equal(validateField(days, ""), "Suspension length (days) is required.");
  for (const good of ["1", "7", "365", " 30 "]) assert.equal(validateField(days, good), "", good);
});

test("a typed confirmation phrase must match exactly", () => {
  assert.equal(validateField(phrase, ""), "Type PERMANENTLY DELETE exactly to confirm.");
  assert.equal(validateField(phrase, "permanently delete"), "Type PERMANENTLY DELETE exactly to confirm.");
  assert.equal(validateField(phrase, "PERMANENTLY DELET"), "Type PERMANENTLY DELETE exactly to confirm.");
  assert.equal(validateField(phrase, "PERMANENTLY DELETE"), "");
});

test("a dropdown accepts only its own options", () => {
  assert.equal(validateField(pick, ""), "Reason is required.");
  assert.equal(validateField(pick, "abuse"), "Choose a valid reason.");
  assert.equal(validateField(pick, "spam"), "");
});

test("validateValues collects one message per invalid field", () => {
  assert.deepEqual(validateValues([reason, days], { reason: "", suspensionDays: "400" }), {
    reason: "Reason is required.",
    suspensionDays: "Suspension length (days) must be between 1 and 365.",
  });
  assert.deepEqual(validateValues([reason, days], { reason: "ok", suspensionDays: "7" }), {});
});

test("cleaned values are trimmed, numbers are numbers, empty optional fields are left out", () => {
  assert.deepEqual(
    cleanValues([reason, days, details, phrase], {
      reason: "  spam  ",
      suspensionDays: " 14 ",
      description: "   ",
      confirmation: "PERMANENTLY DELETE",
    }),
    { reason: "spam", suspensionDays: 14, confirmation: "PERMANENTLY DELETE" },
  );
  assert.deepEqual(cleanValues([], {}), {});
});
