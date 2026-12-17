import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import express from "express";

const errors = await import("../src/utils/errors/index.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");

const {
  BadRequestError,
  ERROR_CODES,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequestsError,
  UnauthenticatedError,
} = errors;

let server;
let thrown = null;
before(async () => {
  const app = express();
  app.get("/boom", (req, res, next) => next(thrown));
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const respondTo = async (error) => {
  thrown = error;
  const quiet = console.error;
  console.error = () => {};
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/boom`);
    return { status: response.status, body: await response.json() };
  } finally {
    console.error = quiet;
  }
};

describe("error codes", () => {
  test("an error with a code sends it next to the message", async () => {
    const answer = await respondTo(
      new ForbiddenError("Please verify your email address first.", ERROR_CODES.EMAIL_NOT_VERIFIED),
    );
    assert.equal(answer.status, 403);
    assert.deepEqual(answer.body, {
      msg: "Please verify your email address first.",
      code: "EMAIL_NOT_VERIFIED",
    });
  });

  test("every error class can carry a code and keeps its status", async () => {
    const cases = [
      [BadRequestError, 400, ERROR_CODES.TOKEN_INVALID],
      [ForbiddenError, 403, ERROR_CODES.EMAIL_NOT_VERIFIED],
      [NotFoundError, 404, ERROR_CODES.TOKEN_INVALID],
      [UnauthenticatedError, 401, ERROR_CODES.TOKEN_INVALID],
      [TooManyRequestsError, 429, ERROR_CODES.RATE_LIMITED],
      [ServiceUnavailableError, 503, ERROR_CODES.EMAIL_DELIVERY_FAILED],
    ];
    for (const [ErrorClass, status, code] of cases) {
      const answer = await respondTo(new ErrorClass("message", code));
      assert.deepEqual([answer.status, answer.body], [status, { msg: "message", code }]);
    }
  });

  test("an error without a code keeps the existing { msg } response exactly", async () => {
    for (const [ErrorClass, status] of [
      [BadRequestError, 400],
      [ForbiddenError, 403],
      [NotFoundError, 404],
      [UnauthenticatedError, 401],
      [TooManyRequestsError, 429],
      [ServiceUnavailableError, 503],
    ]) {
      const answer = await respondTo(new ErrorClass("plain message"));
      assert.deepEqual([answer.status, answer.body], [status, { msg: "plain message" }]);
    }
  });

  test("an unexpected error is still a generic 500 with no code and no detail", async () => {
    const answer = await respondTo(
      Object.assign(new Error("SELECT secret FROM users"), { code: "ER_PARSE_ERROR" }),
    );
    assert.deepEqual(answer, {
      status: 500,
      body: { msg: "Something went wrong try again later" },
    });
  });

  test("a duplicate-key database error keeps its existing answer", async () => {
    const answer = await respondTo(Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY" }));
    assert.deepEqual(answer, {
      status: 400,
      body: { msg: "Duplicate value entered for a unique field" },
    });
  });

  test("the known codes are fixed strings the frontend can rely on", () => {
    assert.deepEqual(ERROR_CODES, {
      EMAIL_NOT_VERIFIED: "EMAIL_NOT_VERIFIED",
      TOKEN_INVALID: "TOKEN_INVALID",
      RATE_LIMITED: "RATE_LIMITED",
      EMAIL_DELIVERY_FAILED: "EMAIL_DELIVERY_FAILED",
    });
    assert.ok(Object.isFrozen(ERROR_CODES));
  });
});
