import assert from "node:assert/strict";
import { after, test } from "node:test";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

process.env.JWT_SECRET ||= "question-routes-test-secret";

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const jwt = (await import("jsonwebtoken")).default;

const app = express();
app.use(express.json());
app.use("/api", mainRouter);
app.use(errorHandler);

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await db.end();
});

const HASH = "a1b2c3d4e5f60718";
const token = jwt.sign(
  { id: 7, firstName: "Ada", lastName: "Lovelace" },
  process.env.JWT_SECRET,
);

/** Replaces the pool's execute() for one request so no real database is used. */
const withDatabase = async (execute, action) => {
  const originalExecute = db.execute;
  db.execute = withActiveAccount(execute);
  try {
    return await action();
  } finally {
    db.execute = originalExecute;
  }
};

/** Fails the test if a request that should be rejected early reaches the database. */
const forbidDatabase = (action) =>
  withDatabase(
    async (sql) => assert.fail(`Unexpected SQL query: ${sql}`),
    action,
  );

const request = async (
  path,
  { method = "GET", body, auth = true, rawBody } = {},
) => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}${path}`,
    {
      method,
      headers: {
        "content-type": "application/json",
        ...(auth ? { authorization: `Bearer ${token}` } : {}),
      },
      body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
    },
  );
  return { status: response.status, body: await response.json() };
};

const questionRow = {
  id: 41,
  questionHash: HASH,
  title: "Why does Node crash?",
  content: "Error: ENOENT when opening a file.",
  createdAt: "2026-11-19T10:00:00.000Z",
  updatedAt: "2026-11-19T10:00:00.000Z",
  author_id: 7,
  author_firstName: "Ada",
  author_lastName: "Lovelace",
  answerCount: 2,
};

test("question endpoints require authentication", async () => {
  await forbidDatabase(async () => {
    for (const [path, method] of [
      ["/api/questions", "GET"],
      ["/api/questions", "POST"],
      [`/api/questions/${HASH}`, "GET"],
      [`/api/questions/${HASH}/similar`, "GET"],
      ["/api/questions/search?query=state management", "GET"],
      ["/api/questions/draft-coach", "POST"],
      [`/api/questions/${HASH}/answer-fit`, "POST"],
    ]) {
      const result = await request(path, {
        method,
        auth: false,
        body: method === "POST" ? {} : undefined,
      });
      assert.equal(result.status, 401, `${method} ${path}`);
    }
  });
});

test("create question validates title and content before any AI or database work", async () => {
  await forbidDatabase(async () => {
    const shortTitle = await request("/api/questions", {
      method: "POST",
      body: { title: "Hey", content: "Long enough question content." },
    });
    assert.equal(shortTitle.status, 400);
    assert.match(
      shortTitle.body.msg,
      /Title must be between 5 and 255 characters/,
    );

    const shortContent = await request("/api/questions", {
      method: "POST",
      body: { title: "A clear title", content: "short" },
    });
    assert.equal(shortContent.status, 400);
    assert.match(shortContent.body.msg, /at least 10 characters/);
  });
});

test("list with mine=true filters by the authenticated user and maps authors", async () => {
  const calls = [];
  const result = await withDatabase(
    async (sql, params) => {
      calls.push({ sql, params });
      return [[questionRow], undefined];
    },
    () => request("/api/questions?mine=true"),
  );

  assert.equal(result.status, 200);
  assert.match(calls[0].sql, /q\.user_id = \?/);
  // The first query counts the feed: the viewer's id (for "yours"), then the filter.
  assert.deepEqual(calls[0].params, [7, 7]);
  assert.deepEqual(result.body.data, [
    {
      id: 41,
      questionHash: HASH,
      title: questionRow.title,
      content: questionRow.content,
      answerCount: 2,
      createdAt: questionRow.createdAt,
      updatedAt: questionRow.updatedAt,
      author: { id: 7, firstName: "Ada", lastName: "Lovelace" },
    },
  ]);
});

test("keyword search is passed as a LIKE parameter, not interpolated", async () => {
  const calls = [];
  await withDatabase(
    async (sql, params) => {
      calls.push({ sql, params });
      return [[], undefined];
    },
    () => request(`/api/questions?search=${encodeURIComponent("o'reilly")}`),
  );

  assert.deepEqual(calls[0].params, [7, "%o'reilly%", "%o'reilly%"]);
  assert.doesNotMatch(calls[0].sql, /reilly/);
});

test("question details: invalid hash is 400, unknown hash is 404, known hash returns answers", async () => {
  await forbidDatabase(async () => {
    const invalid = await request("/api/questions/not-a-hash");
    assert.equal(invalid.status, 400);
  });

  const missing = await withDatabase(
    async () => [[], undefined],
    () => request(`/api/questions/${HASH}`),
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.body.msg, "Question not found");

  const found = await withDatabase(
    async (sql) => {
      if (sql.includes("FROM questions q")) return [[questionRow], undefined];
      if (
        sql.includes("SELECT COUNT(*) AS total") &&
        sql.includes("FROM answers a")
      ) {
        return [[{ total: 1 }], undefined];
      }
      return [
        [
          {
            id: 3,
            content: "Check the file path is relative to cwd.",
            createdAt: "2026-11-19T11:00:00.000Z",
            updatedAt: "2026-11-19T11:00:00.000Z",
            author_id: 20,
            author_firstName: "Grace",
            author_lastName: "Hopper",
          },
        ],
        undefined,
      ];
    },
    () => request(`/api/questions/${HASH}`),
  );
  assert.equal(found.status, 200);
  assert.equal(found.body.question.questionHash, HASH);
  assert.equal(found.body.question.answerCount, 1);
  assert.deepEqual(found.body.answers[0].author, {
    id: 20,
    firstName: "Grace",
    lastName: "Hopper",
  });
});

test("semantic search, similar questions and AI endpoints validate input before calling Gemini", async () => {
  await forbidDatabase(async () => {
    const shortQuery = await request("/api/questions/search?query=abc");
    assert.equal(shortQuery.status, 400);
    assert.match(shortQuery.body.msg, /at least 5 characters/);

    const badK = await request(`/api/questions/${HASH}/similar?k=50`);
    assert.equal(badK.status, 400);

    const badHash = await request("/api/questions/xyz/similar");
    assert.equal(badHash.status, 400);

    const shortDraft = await request("/api/questions/draft-coach", {
      method: "POST",
      body: { title: "Title", content: "short" },
    });
    assert.equal(shortDraft.status, 400);

    const shortAnswer = await request(`/api/questions/${HASH}/answer-fit`, {
      method: "POST",
      body: { answerText: "too short" },
    });
    assert.equal(shortAnswer.status, 400);
    assert.match(shortAnswer.body.msg, /at least 20 characters/);
  });
});

test("answer fit on an unknown question is 404 without calling Gemini", async () => {
  const result = await withDatabase(
    async () => [[], undefined],
    () =>
      request(`/api/questions/${HASH}/answer-fit`, {
        method: "POST",
        body: { answerText: "A long enough answer draft to evaluate." },
      }),
  );
  assert.equal(result.status, 404);
});

test("similar questions returns an empty list when the source has no embedding", async () => {
  const result = await withDatabase(
    async () => [
      [
        {
          question_id: 41,
          title: "t",
          content: "c",
          embedding: null,
          status: null,
          source_text: null,
        },
      ],
      undefined,
    ],
    () => request(`/api/questions/${HASH}/similar`),
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data, []);
  assert.equal(result.body.meta.questionHash, HASH);
});

test("malformed JSON stays a 400 and unexpected errors are masked as 500", async () => {
  const malformed = await request("/api/questions", {
    method: "POST",
    rawBody: '{"title":',
  });
  assert.equal(malformed.status, 400);

  const originalError = console.error;
  console.error = () => {};
  try {
    const failed = await withDatabase(
      async () => {
        throw new Error(
          "ER_NO_SUCH_TABLE: Table 'evangadi_forum.questions' doesn't exist",
        );
      },
      () => request("/api/questions"),
    );
    assert.equal(failed.status, 500);
    assert.equal(failed.body.msg, "Something went wrong try again later");
  } finally {
    console.error = originalError;
  }
});
