import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANSWER_MIN_LENGTH,
  validateAnswerEdit,
  validateQuestionEdit,
} from "../src/pages/QuestionDetails/editValidation.js";

test("a valid question edit has no errors, whitespace is ignored", () => {
  assert.deepEqual(validateQuestionEdit({ title: "  Hello  ", content: "0123456789" }), {});
  assert.deepEqual(validateQuestionEdit({ title: "a".repeat(255), content: "x".repeat(10) }), {});
});

test("question title: required, 5 to 255 characters after trimming", () => {
  assert.equal(validateQuestionEdit({ title: "", content: "0123456789" }).title, "Question title is required.");
  assert.equal(validateQuestionEdit({ title: "     ", content: "0123456789" }).title, "Question title is required.");
  assert.equal(validateQuestionEdit({ title: " abcd ", content: "0123456789" }).title, "Question title must be at least 5 characters.");
  assert.equal(validateQuestionEdit({ title: "a".repeat(256), content: "0123456789" }).title, "Question title must be at most 255 characters.");
});

test("question content: required, at least 10 characters after trimming", () => {
  assert.equal(validateQuestionEdit({ title: "Hello", content: "" }).content, "Question content is required.");
  assert.equal(validateQuestionEdit({ title: "Hello", content: "   \n " }).content, "Question content is required.");
  assert.equal(validateQuestionEdit({ title: "Hello", content: " 123456789 " }).content, "Question content must be at least 10 characters.");
});

test("both fields can be reported at once", () => {
  assert.deepEqual(Object.keys(validateQuestionEdit({ title: "", content: "" })).sort(), ["content", "title"]);
  assert.deepEqual(validateQuestionEdit({}), {
    title: "Question title is required.",
    content: "Question content is required.",
  });
});

test("answer edit: required and at least 20 characters after trimming", () => {
  assert.equal(ANSWER_MIN_LENGTH, 20);
  assert.equal(validateAnswerEdit(""), "Answer content is required.");
  assert.equal(validateAnswerEdit("  \n "), "Answer content is required.");
  assert.equal(validateAnswerEdit(`  ${"a".repeat(19)}  `), "Answer content must be at least 20 characters.");
  assert.equal(validateAnswerEdit("a".repeat(20)), "");
  assert.equal(validateAnswerEdit(), "Answer content is required.");
});
