import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { hasTokenParam, readTokenFromSearch } from "../src/services/auth/urlToken.js";

const TOKEN = "Abcdefghijklmnopqrstuvwxyz0123456789_-ABCDE".slice(0, 43);

describe("readTokenFromSearch", () => {
  test("reads a well-formed token", () => {
    assert.equal(TOKEN.length, 43);
    assert.equal(readTokenFromSearch(`?token=${TOKEN}`), TOKEN);
    assert.equal(readTokenFromSearch(`token=${TOKEN}`), TOKEN);
  });

  test("finds it among other parameters", () => {
    assert.equal(readTokenFromSearch(`?utm=x&token=${TOKEN}&y=1`), TOKEN);
  });

  test("missing, empty or odd input gives null", () => {
    for (const search of ["", "?", "?token=", "?other=1", undefined, null, 42]) {
      assert.equal(readTokenFromSearch(search), null, String(search));
    }
  });

  test("a token with characters the server never makes is rejected", () => {
    for (const bad of ["short", "has space in it 1234567890123", "<script>alert(1)</script>", "a".repeat(129)]) {
      assert.equal(readTokenFromSearch(`?token=${encodeURIComponent(bad)}`), null, bad);
    }
  });

  test("two token parameters are ambiguous, so neither is used", () => {
    assert.equal(readTokenFromSearch(`?token=${TOKEN}&token=${TOKEN}`), null);
  });
});

describe("hasTokenParam", () => {
  test("is true whenever the parameter is there, even if malformed", () => {
    assert.equal(hasTokenParam("?token=bad"), true);
    assert.equal(hasTokenParam("?token="), true);
    assert.equal(hasTokenParam("?x=1"), false);
    assert.equal(hasTokenParam(""), false);
    assert.equal(hasTokenParam(undefined), false);
  });
});
