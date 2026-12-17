import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

// Node has no localStorage or window; the client reads them on each request.
const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};
globalThis.window = { location: { href: "/" } };

const { apiClient } = await import("../src/services/core/api.client.js");
const { authService } = await import("../src/services/auth/auth.service.js");

const SECRET_TOKEN = "T".repeat(43);
const SECRET_PASSWORD = "my-new-secret-password";

// Replaces the network: records each request and answers from `reply`.
let sent = [];
let reply = () => ({ status: 200, data: {} });
apiClient.defaults.adapter = async (config) => {
  sent.push({
    method: config.method,
    url: config.url,
    body: config.data ? JSON.parse(config.data) : undefined,
    authorization: config.headers?.Authorization ?? config.headers?.get?.("Authorization"),
  });
  const { status, data, headers = {} } = reply(config);
  const response = { status, data, headers, config, statusText: String(status) };
  if (status >= 200 && status < 300) return response;
  const error = new Error(`Request failed with status code ${status}`);
  error.isAxiosError = true;
  error.config = config; // axios keeps the request here, body included
  error.response = response;
  throw error;
};

const fakeAdapter = apiClient.defaults.adapter;

beforeEach(() => {
  apiClient.defaults.adapter = fakeAdapter;
  sent = [];
  reply = () => ({ status: 200, data: {} });
  store.clear();
  globalThis.window.location.href = "/";
});

const rejection = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected the call to be rejected");
};

describe("register", () => {
  test("reports whether the verification email went out", async () => {
    reply = () => ({ status: 201, data: { user: { user_id: 1 }, verificationEmailSent: true } });
    assert.deepEqual(await authService.register({ email: "a@b.co" }), {
      user: { user_id: 1 },
      verificationEmailSent: true,
    });

    reply = () => ({ status: 201, data: { user: { user_id: 2 }, verificationEmailSent: false } });
    assert.equal((await authService.register({ email: "a@b.co" })).verificationEmailSent, false);
  });

  test("an older server that does not say is treated as sent", async () => {
    reply = () => ({ status: 201, data: { user: { user_id: 3 } } });
    assert.equal((await authService.register({})).verificationEmailSent, true);
  });
});

describe("login", () => {
  test("an unverified account is a 403 the page can recognise, and keeps the session untouched", async () => {
    store.set("token", "existing");
    reply = () => ({
      status: 403,
      data: { msg: "Please verify your email address before signing in.", code: "EMAIL_NOT_VERIFIED" },
    });
    const error = await rejection(authService.login({ email: "a@b.co", password: "x" }));
    assert.equal(error.kind, "unverified");
    assert.equal(error.code, "EMAIL_NOT_VERIFIED");
    assert.equal(error.status, 403);
    assert.match(error.message, /verify your email/);
    assert.equal(store.get("token"), "existing", "a 403 must not clear a saved session");
    assert.equal(globalThis.window.location.href, "/", "and must not redirect");
  });

  test("a wrong password stays a plain message and no redirect", async () => {
    reply = () => ({ status: 401, data: { msg: "Invalid email or password" } });
    const error = await rejection(authService.login({ email: "a@b.co", password: "x" }));
    assert.equal(error.message, "Invalid email or password");
    assert.equal(error.kind, "credentials");
    assert.equal(globalThis.window.location.href, "/");
  });

  test("a good login stores the session", async () => {
    reply = () => ({ status: 200, data: { token: "jwt", user: { user_id: 5 } } });
    await authService.login({ email: "a@b.co", password: "x" });
    assert.equal(store.get("token"), "jwt");
    assert.deepEqual(authService.getStoredUser(), { user_id: 5 });
  });
});

describe("verifyEmail", () => {
  test("posts the token in the body, never in the URL", async () => {
    reply = () => ({ status: 200, data: { success: true, message: "Email verified." } });
    const result = await authService.verifyEmail(SECRET_TOKEN);
    assert.deepEqual(result, { message: "Email verified." });
    assert.equal(sent[0].method, "post");
    assert.equal(sent[0].url, "/api/auth/verify-email");
    assert.deepEqual(sent[0].body, { token: SECRET_TOKEN });
    assert.ok(!sent[0].url.includes(SECRET_TOKEN));
  });

  test("a used, expired or unknown link is one 'invalidLink' failure", async () => {
    reply = () => ({ status: 400, data: { msg: "This link is invalid or has expired.", code: "TOKEN_INVALID" } });
    const error = await rejection(authService.verifyEmail(SECRET_TOKEN));
    assert.equal(error.kind, "invalidLink");
    assert.equal(error.code, "TOKEN_INVALID");
  });

  test("a failing request does not carry the token in the error it throws", async () => {
    reply = () => ({ status: 400, data: { code: "TOKEN_INVALID" } });
    const error = await rejection(authService.verifyEmail(SECRET_TOKEN));
    assert.doesNotMatch(JSON.stringify({ ...error, message: error.message, stack: error.stack }), new RegExp(SECRET_TOKEN));
    assert.equal(error.config, undefined);
    assert.equal(error.response, undefined);
  });
});

describe("resendVerification and forgotPassword", () => {
  test("resend posts the address and returns the server's generic message", async () => {
    reply = () => ({ status: 200, data: { success: true, message: "If that address belongs to an account..." } });
    const result = await authService.resendVerification("a@b.co");
    assert.equal(sent[0].url, "/api/auth/resend-verification");
    assert.deepEqual(sent[0].body, { email: "a@b.co" });
    assert.match(result.message, /^If that address/);
  });

  test("forgot posts the address to its own endpoint", async () => {
    await authService.forgotPassword("a@b.co");
    assert.equal(sent[0].url, "/api/auth/forgot-password");
    assert.deepEqual(sent[0].body, { email: "a@b.co" });
  });

  test("a rate limit says how long to wait and the user keeps the session", async () => {
    store.set("token", "existing");
    reply = () => ({
      status: 429,
      data: { msg: "Too many requests.", code: "RATE_LIMITED" },
      headers: { "retry-after": "1200" },
    });
    const error = await rejection(authService.forgotPassword("a@b.co"));
    assert.equal(error.kind, "rateLimited");
    assert.match(error.message, /20 minutes/);
    assert.equal(store.get("token"), "existing");
  });

  test("an unreachable server is reported as such", async () => {
    apiClient.defaults.adapter = async () => {
      throw Object.assign(new Error("Network Error"), { isAxiosError: true, code: "ERR_NETWORK" });
    };
    const error = await rejection(authService.resendVerification("a@b.co"));
    assert.equal(error.kind, "network");
  });
});

describe("resetPassword", () => {
  test("posts token and new password together in the body", async () => {
    await authService.resetPassword({ token: SECRET_TOKEN, password: SECRET_PASSWORD });
    assert.equal(sent[0].url, "/api/auth/reset-password");
    assert.deepEqual(sent[0].body, { token: SECRET_TOKEN, password: SECRET_PASSWORD });
  });

  test("on success the saved session is removed, because the server ended it", async () => {
    store.set("token", "old-jwt");
    store.set("user", JSON.stringify({ user_id: 9 }));
    await authService.resetPassword({ token: SECRET_TOKEN, password: SECRET_PASSWORD });
    assert.equal(authService.getStoredToken(), null);
    assert.equal(authService.getStoredUser(), null);
  });

  test("on failure the saved session is left alone", async () => {
    store.set("token", "old-jwt");
    reply = () => ({ status: 400, data: { code: "TOKEN_INVALID" } });
    await rejection(authService.resetPassword({ token: SECRET_TOKEN, password: SECRET_PASSWORD }));
    assert.equal(store.get("token"), "old-jwt");
  });

  test("the error carries neither the token nor the password", async () => {
    reply = () => ({ status: 400, data: { msg: "Bad", code: "TOKEN_INVALID" } });
    const error = await rejection(authService.resetPassword({ token: SECRET_TOKEN, password: SECRET_PASSWORD }));
    const dump = JSON.stringify({ ...error, message: error.message, stack: error.stack });
    assert.doesNotMatch(dump, new RegExp(SECRET_TOKEN));
    assert.doesNotMatch(dump, new RegExp(SECRET_PASSWORD));
  });

  test("a weak-password 400 shows the server's reason", async () => {
    reply = () => ({ status: 400, data: { msg: "Password must be at least 8 characters" } });
    const error = await rejection(authService.resetPassword({ token: SECRET_TOKEN, password: "short" }));
    assert.equal(error.kind, "validation");
    assert.match(error.message, /at least 8/);
  });
});

describe("a 401 elsewhere still ends the session", () => {
  test("the public auth URLs are exempt, any other 401 clears it", async () => {
    store.set("token", "old");
    reply = () => ({ status: 401, data: {} });
    await rejection(apiClient.get("/api/questions"));
    assert.equal(store.get("token"), undefined);
    assert.equal(globalThis.window.location.href, "/auth");

    store.set("token", "old");
    globalThis.window.location.href = "/";
    await rejection(apiClient.post("/api/auth/reset-password", {}));
    assert.equal(store.get("token"), "old");
  });

  test("on a public page the session is cleared but the visitor stays there", async () => {
    const originalLocation = globalThis.window.location;
    try {
      for (const pathname of ["/", "/auth", "/verify-email", "/forgot-password", "/reset-password"]) {
        globalThis.window.location = { pathname, href: pathname };
        store.set("token", "expired");
        store.set("user", "{}");
        reply = () => ({ status: 401, data: {} });
        await rejection(apiClient.get("/api/auth/me"));
        assert.equal(store.get("token"), undefined, pathname);
        assert.equal(store.get("user"), undefined, pathname);
        assert.equal(globalThis.window.location.href, pathname, pathname);
      }
      // A protected page still sends them to sign in.
      globalThis.window.location = { pathname: "/rag-documents", href: "/rag-documents" };
      store.set("token", "expired");
      await rejection(apiClient.get("/api/auth/me"));
      assert.equal(globalThis.window.location.href, "/auth");
    } finally {
      globalThis.window.location = originalLocation;
    }
  });
});
