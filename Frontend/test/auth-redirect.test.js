import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HOME_PATH,
  isPublicPage,
  initialAuthMode,
  isTokenExpired,
  postLoginPath,
} from "../src/lib/authRedirect.js";

// A JWT-shaped token with the given payload (the signature is not checked here).
const token = (payload) =>
  `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

test("Home is the forum dashboard", () => {
  assert.equal(HOME_PATH, "/dashboard");
});

test("after a logout, signing in opens Home, never the page logged out from", () => {
  assert.equal(postLoginPath({ loggedOut: true }), "/dashboard");
  // Even if a page was also remembered, the logout wins.
  assert.equal(
    postLoginPath({ loggedOut: true, from: { pathname: "/rag-documents" } }),
    "/dashboard",
  );
});

test("a signed-out visitor who opened a protected link returns to it", () => {
  assert.equal(postLoginPath({ from: { pathname: "/rag-documents" } }), "/rag-documents");
  assert.equal(postLoginPath({ from: { pathname: "/question/bf911c64cfddec46" } }), "/question/bf911c64cfddec46");
  assert.equal(postLoginPath({ from: { pathname: "/admin" } }), "/admin");
});

test("no remembered page means Home", () => {
  assert.equal(postLoginPath(null), "/dashboard");
  assert.equal(postLoginPath(undefined), "/dashboard");
  assert.equal(postLoginPath({}), "/dashboard");
  assert.equal(postLoginPath({ from: {} }), "/dashboard");
});

test("anything that is not a plain in-app page goes Home", () => {
  for (const pathname of ["https://evil.example", "//evil.example", "/\\evil.example", "dashboard", 42, "/auth", "/"]) {
    assert.equal(postLoginPath({ from: { pathname } }), "/dashboard", String(pathname));
  }
});

test("public pages are recognised", () => {
  for (const page of ["/", "/auth", "/verify-email", "/forgot-password", "/reset-password"]) {
    assert.equal(isPublicPage(page), true, page);
  }
  for (const page of ["/dashboard", "/rag-documents", "/admin", undefined, ""]) {
    assert.equal(isPublicPage(page), false, String(page));
  }
});

test("a token is expired once its exp time has passed", () => {
  assert.equal(isTokenExpired(token({ exp: NOW / 1000 + 3600 }), NOW), false);
  assert.equal(isTokenExpired(token({ exp: NOW / 1000 - 1 }), NOW), true);
  assert.equal(isTokenExpired(token({ exp: NOW / 1000 }), NOW), true);
});

test("a token without an expiry is left to the server", () => {
  assert.equal(isTokenExpired(token({ id: 1 }), NOW), false);
});

test("an unreadable token counts as expired", () => {
  for (const bad of [null, undefined, "", "old", "a.b", "a.%%%.c", token({ exp: "soon" })]) {
    assert.equal(isTokenExpired(bad, NOW), true, String(bad));
  }
});

test("initialAuthMode opens the register form only when a link asks for it", () => {
  assert.equal(initialAuthMode({ mode: "register" }), "register");
  for (const state of [undefined, null, {}, { mode: "login" }, { mode: "other" }, { from: { pathname: "/x" } }]) {
    assert.equal(initialAuthMode(state), "login", JSON.stringify(state));
  }
  // The state a protected page leaves behind still sends people back to it.
  assert.equal(postLoginPath({ mode: "register" }), HOME_PATH);
});
