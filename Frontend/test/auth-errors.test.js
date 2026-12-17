import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  describeAuthFailure,
  describeWait,
  failureFromAxiosError,
} from "../src/services/auth/authErrors.js";

describe("describeAuthFailure", () => {
  test("no response at all means the server cannot be reached", () => {
    const result = describeAuthFailure({ status: null });
    assert.equal(result.kind, "network");
    assert.match(result.message, /cannot reach the server/i);
  });

  test("a timeout says it took too long", () => {
    assert.match(describeAuthFailure({ networkCode: "ECONNABORTED" }).message, /too long/i);
    assert.match(describeAuthFailure({ networkCode: "ETIMEDOUT" }).message, /too long/i);
  });

  test("an unverified account keeps the server's own wording and is recognisable by kind", () => {
    const result = describeAuthFailure({
      status: 403,
      code: "EMAIL_NOT_VERIFIED",
      serverMessage: "Please verify your email address before signing in.",
    });
    assert.equal(result.kind, "unverified");
    assert.equal(result.message, "Please verify your email address before signing in.");
  });

  test("an unverified account without a server message still gets one", () => {
    assert.match(describeAuthFailure({ status: 403, code: "EMAIL_NOT_VERIFIED" }).message, /verify/i);
  });

  test("a bad link is one message for expired, used and unknown tokens", () => {
    const result = describeAuthFailure(
      { status: 400, code: "TOKEN_INVALID", serverMessage: "whatever the server says" },
      "verify",
    );
    assert.equal(result.kind, "invalidLink");
    assert.match(result.message, /invalid, has expired, or has already been used/);
  });

  test("a plain 400 shows the server's validation message", () => {
    const result = describeAuthFailure({ status: 400, serverMessage: "Password is too short" }, "reset");
    assert.deepEqual(result, { kind: "validation", message: "Password is too short" });
  });

  test("a plain 400 without a message has a fallback", () => {
    assert.match(describeAuthFailure({ status: 400 }, "reset").message, /check what you entered/i);
  });

  test("rate limiting says how long to wait when the server said", () => {
    const result = describeAuthFailure({ status: 429, code: "RATE_LIMITED", retryAfter: "600" }, "forgot");
    assert.equal(result.kind, "rateLimited");
    assert.match(result.message, /10 minutes/);
  });

  test("rate limiting without Retry-After still reads well", () => {
    const result = describeAuthFailure({ status: 429 }, "forgot");
    assert.equal(result.kind, "rateLimited");
    assert.doesNotMatch(result.message, /undefined|NaN/);
  });

  test("a mail outage is 'unavailable', not a password problem", () => {
    const result = describeAuthFailure({ status: 503, code: "EMAIL_DELIVERY_FAILED" }, "resend");
    assert.equal(result.kind, "unavailable");
    assert.match(result.message, /could not send the email/i);
  });

  test("bad credentials on login use the server's message or a default", () => {
    assert.equal(describeAuthFailure({ status: 401, serverMessage: "Invalid credentials" }).message, "Invalid credentials");
    assert.equal(describeAuthFailure({ status: 401 }).message, "Invalid email or password.");
  });

  test("a 401 anywhere else is a sign-in problem, not 'invalid email or password'", () => {
    assert.doesNotMatch(describeAuthFailure({ status: 401 }, "reset").message, /email or password/i);
  });

  test("a 500 never shows the server's text", () => {
    const result = describeAuthFailure({ status: 500, serverMessage: "ER_BAD_FIELD_ERROR at users.js:12" });
    assert.equal(result.kind, "server");
    assert.doesNotMatch(result.message, /ER_BAD_FIELD/);
  });

  test("an unexpected status falls back to something readable", () => {
    assert.match(describeAuthFailure({ status: 418 }).message, /unexpected/i);
  });

  test("called with nothing it does not throw", () => {
    assert.equal(describeAuthFailure().kind, "network");
  });
});

describe("describeWait", () => {
  test("rounds up to minutes and hours", () => {
    assert.equal(describeWait("30"), "a minute");
    assert.equal(describeWait("61"), "2 minutes");
    assert.equal(describeWait(60), "a minute");
    assert.equal(describeWait("3540"), "59 minutes");
    assert.equal(describeWait("3600"), "1 hour");
    assert.equal(describeWait("3601"), "2 hours");
  });

  test("ignores values it cannot use", () => {
    for (const bad of [undefined, null, "", "soon", "-5", 0, NaN]) assert.equal(describeWait(bad), "");
  });
});

describe("failureFromAxiosError", () => {
  test("keeps only the status, code, message, network code and Retry-After", () => {
    const error = {
      code: "ERR_BAD_REQUEST",
      config: { data: JSON.stringify({ token: "SECRET-TOKEN", password: "SECRET-PASSWORD" }) },
      response: {
        status: 429,
        headers: { "retry-after": "120" },
        data: { msg: "Too many", code: "RATE_LIMITED" },
      },
    };
    const failure = failureFromAxiosError(error);
    assert.deepEqual(failure, {
      status: 429,
      code: "RATE_LIMITED",
      serverMessage: "Too many",
      networkCode: "ERR_BAD_REQUEST",
      retryAfter: "120",
    });
    assert.doesNotMatch(JSON.stringify(failure), /SECRET/);
  });

  test("copes with an error that has no response", () => {
    assert.deepEqual(failureFromAxiosError({ code: "ECONNABORTED" }), {
      status: null,
      code: null,
      serverMessage: null,
      networkCode: "ECONNABORTED",
      retryAfter: null,
    });
    assert.equal(failureFromAxiosError(undefined).status, null);
  });
});
