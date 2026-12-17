import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  MAX_PASSWORD_BYTES,
  MIN_PASSWORD_LENGTH,
  byteLength,
  normalizeEmailInput,
  validateEmail,
  validateNewPassword,
  validateResetForm,
} from "../src/services/auth/authPolicy.js";

describe("password policy matches the server (8 characters, 72 bytes)", () => {
  test("the limits are the ones the backend enforces", () => {
    assert.equal(MIN_PASSWORD_LENGTH, 8);
    assert.equal(MAX_PASSWORD_BYTES, 72);
  });

  test("empty and blank passwords are 'required'", () => {
    assert.match(validateNewPassword(""), /required/i);
    assert.match(validateNewPassword("        "), /required/i);
    assert.match(validateNewPassword(undefined), /required/i);
    assert.match(validateNewPassword(null), /required/i);
  });

  test("7 characters is too short, 8 is fine", () => {
    assert.match(validateNewPassword("1234567"), /at least 8/);
    assert.equal(validateNewPassword("12345678"), null);
  });

  test("the old minimum of 6 is no longer enough", () => {
    assert.match(validateNewPassword("123456"), /at least 8/);
  });

  test("72 bytes is fine, 73 is too long", () => {
    assert.equal(validateNewPassword("a".repeat(72)), null);
    assert.match(validateNewPassword("a".repeat(73)), /too long/i);
  });

  test("the limit counts bytes, not characters", () => {
    // "é" is two bytes: 36 of them are exactly 72 bytes, 37 are 74.
    assert.equal(byteLength("é".repeat(36)), 72);
    assert.equal(validateNewPassword("é".repeat(36)), null);
    assert.match(validateNewPassword("é".repeat(37)), /too long/i);
    // an emoji is four bytes
    assert.equal(byteLength("😀"), 4);
    assert.match(validateNewPassword("😀".repeat(19)), /too long/i);
    assert.equal(validateNewPassword("😀".repeat(18)), null);
  });

  test("leading and trailing spaces are part of a password and are kept", () => {
    assert.equal(validateNewPassword("  pass  w "), null);
  });
});

describe("validateResetForm", () => {
  test("a fine matching pair passes", () => {
    assert.equal(validateResetForm({ password: "long-enough-1", confirm: "long-enough-1" }), null);
  });

  test("a weak password is reported on the password field first", () => {
    assert.deepEqual(validateResetForm({ password: "short", confirm: "other" }).field, "password");
  });

  test("a mismatch is reported on the confirm field", () => {
    const problem = validateResetForm({ password: "long-enough-1", confirm: "long-enough-2" });
    assert.equal(problem.field, "confirm");
    assert.match(problem.message, /do not match/);
  });

  test("an empty confirmation does not match", () => {
    assert.equal(validateResetForm({ password: "long-enough-1", confirm: "" }).field, "confirm");
  });

  test("missing fields do not throw", () => {
    assert.equal(validateResetForm({}).field, "password");
  });
});

describe("email", () => {
  test("is trimmed and lower-cased the way the login form does", () => {
    assert.equal(normalizeEmailInput("  Abdi@Example.COM "), "abdi@example.com");
    assert.equal(normalizeEmailInput(undefined), "");
  });

  test("required and format checks", () => {
    assert.match(validateEmail(""), /required/i);
    assert.match(validateEmail("   "), /required/i);
    assert.match(validateEmail("not-an-email"), /valid email/i);
    assert.match(validateEmail("a@b"), /valid email/i);
    assert.match(validateEmail("a b@c.de"), /valid email/i);
    assert.equal(validateEmail(" Person@Example.com "), null);
  });
});
