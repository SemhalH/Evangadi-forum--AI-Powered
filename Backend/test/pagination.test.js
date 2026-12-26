import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import express from "express";

process.env.JWT_SECRET ||= "pagination-test-secret";

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { buildPaginationMeta, normalizePagination, paginate } = await import(
  "../src/utils/pagination.js"
);
const { clearQueryEmbeddingCache, searchQuestionsSemanticService } =
  await import("../src/api/question/service/question.service.js");
const jwt = (await import("jsonwebtoken")).default;

const app = express();
app.use(express.json());
app.use("/api", mainRouter);
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const originalExecute = db.execute;
after(async () => {
  db.execute = originalExecute;
  await new Promise((resolve) => server.close(resolve));
  await db.end();
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("normalizePagination accepts only a positive page and the allowed sizes", () => {
  assert.deepEqual(normalizePagination({}), { page: 1, limit: 10 });
  assert.deepEqual(normalizePagination({ page: "3", limit: "20" }), {
    page: 3,
    limit: 20,
  });
  for (const page of [0, -4, "abc", "", null, undefined, NaN]) {
    assert.equal(normalizePagination({ page }).page, 1, String(page));
  }
  for (const limit of [5, 11, 100, 0, -10, "abc", "", null]) {
    assert.equal(normalizePagination({ limit }).limit, 10, String(limit));
  }
  assert.equal(normalizePagination({ limit: 50 }).limit, 50);
});

test("buildPaginationMeta handles first, middle, last, beyond-last and empty", () => {
  const meta = (page, totalItems, limit = 10) =>
    buildPaginationMeta({ page, limit, totalItems });

  assert.deepEqual(meta(1, 25), {
    currentPage: 1,
    limit: 10,
    totalItems: 25,
    totalPages: 3,
    hasNextPage: true,
    hasPreviousPage: false,
  });
  assert.equal(meta(2, 25).hasNextPage, true);
  assert.equal(meta(2, 25).hasPreviousPage, true);
  assert.equal(meta(3, 25).hasNextPage, false);
  assert.equal(meta(99, 25).currentPage, 3, "a page past the end is the last");
  assert.equal(meta(1, 20).totalPages, 2, "an exact multiple adds no empty page");
  assert.equal(meta(1, 50, 50).totalPages, 1);
  assert.deepEqual(meta(7, 0), {
    currentPage: 1,
    limit: 10,
    totalItems: 0,
    totalPages: 0,
    hasNextPage: false,
    hasPreviousPage: false,
  });
});

test("paginate counts first and reads no page when there are no rows", async () => {
  const calls = [];
  const empty = await paginate({
    page: 4,
    limit: 20,
    countRows: async () => 0,
    fetchPage: async (...args) => {
      calls.push(args);
      return ["never"];
    },
  });
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.meta.totalPages, 0);
  assert.deepEqual(calls, []);

  const beyond = await paginate({
    page: 99,
    limit: 10,
    countRows: async () => "25", // a SQL COUNT often arrives as a string
    fetchPage: async (limit, offset) => {
      calls.push([limit, offset]);
      return ["row"];
    },
  });
  assert.equal(beyond.meta.currentPage, 3);
  assert.deepEqual(calls, [[10, 20]], "reads the last page, not page 99");
});

// ---------------------------------------------------------------------------
// Routes, with an in-memory database
// ---------------------------------------------------------------------------

const HASH = "a1b2c3d4e5f60718";
const person = { first_name: "Ada", last_name: "Lovelace", email: "a@e.x" };

const questions = Array.from({ length: 25 }, (_, index) => ({
  id: 25 - index,
  questionHash: String(25 - index).padStart(16, "0"),
  title: `Question ${25 - index}`,
  content: "content",
  createdAt: "2026-12-01",
  updatedAt: "2026-12-01",
  author_id: 7,
  author_firstName: "Ada",
  author_lastName: "Lovelace",
  answerCount: index % 3 === 0 ? 0 : 2,
}));
const answers = Array.from({ length: 23 }, (_, index) => ({
  id: index + 1,
  content: `answer ${index + 1}`,
  createdAt: "2026-12-01",
  updatedAt: "2026-12-01",
  author_id: 9,
  author_firstName: "Grace",
  author_lastName: "Hopper",
  answer_id: index + 1,
  question_id: 1,
  question_hash: HASH,
  question_title: "t",
  moderation_status: "visible",
  created_at: "2026-12-01",
  updated_at: "2026-12-01",
  ...person,
  user_id: 9,
}));
const users = Array.from({ length: 12 }, (_, index) => ({
  user_id: index + 1,
  ...person,
  role: "user",
  account_status: "active",
}));
const auditLogs = Array.from({ length: 31 }, (_, index) => ({
  log_id: index + 1,
  action_type: "hide",
  ...person,
}));
const reports = Array.from({ length: 3 }, (_, index) => ({
  report_id: index + 1,
  status: "pending",
}));

let role;
let queries;

/** Picks the rows an admin list reads, from the table named in its SQL. */
const adminRows = (sql) => {
  if (sql.includes("FROM moderation_audit_logs")) return auditLogs;
  if (sql.includes("FROM reports")) return reports;
  if (sql.includes("FROM answers a")) return answers;
  if (sql.includes("FROM questions q")) return questions;
  if (sql.includes("FROM users")) return users;
  return null;
};


const fakeExecute = async (rawSql, params = []) => {
  const sql = rawSql.replace(/\s+/g, " ").trim();
  queries.push({ sql, params });

  const page = (rows) => {
    const [rawLimit, rawOffset] = params.slice(-2);
    const limit = Number(rawLimit);
    const offset = Number(rawOffset);

    return [rows.slice(offset, offset + limit)];
  };

  if (
    sql.startsWith(
      "SELECT account_status, suspended_until, email_verified_at, token_version FROM users",
    )
  ) {
    return [
      [
        {
          account_status: "active",
          suspended_until: null,
          email_verified_at: new Date(0),
          token_version: 0,
        },
      ],
    ];
  }

  if (sql.startsWith("SELECT role, account_status FROM users")) {
    return [[{ role, account_status: "active" }]];
  }

  // Question feed totals
  if (sql.includes("AS questions") && sql.includes("AS yours")) {
    return [
      [
        {
          questions: String(questions.length),
          replies: "34",
          unanswered: "9",
          yours: "25",
        },
      ],
    ];
  }

  // Single question lookup
  if (sql.includes("WHERE q.question_hash = ?")) {
    return [[{ ...questions[0], id: 1, questionHash: HASH }]];
  }

  if (sql.startsWith("SELECT question_id, user_id FROM questions")) {
    return [[{ question_id: 1, user_id: 7 }]];
  }

  // Answer count
  if (sql.includes("COUNT(*) AS total FROM answers a")) {
    return [[{ total: String(answers.length) }]];
  }

  // Answer pagination.
  // IMPORTANT: startsWith prevents matching the answers subquery
  // inside the question feed query.
  if (
    sql.startsWith("SELECT a.answer_id") &&
    sql.includes("FROM answers a") &&
    sql.includes("LIMIT ? OFFSET ?")
  ) {
    return page(answers);
  }

  // Regular question feed pagination
  if (
    sql.startsWith("SELECT q.question_id AS id") &&
    sql.includes("FROM questions q JOIN users u ON q.user_id = u.user_id") &&
    sql.includes("LIMIT ? OFFSET ?")
  ) {
    const rows = questions.slice().sort((a, b) => Number(b.id) - Number(a.id));

    return page(rows);
  }

  // Admin list counts
  if (sql.includes("COUNT(*) AS total")) {
    const rows = adminRows(sql);
    if (rows) {
      return [[{ total: String(rows.length) }]];
    }
  }

  // Other admin list pagination
  if (sql.includes("LIMIT ? OFFSET ?")) {
    const rows = adminRows(sql);
    if (rows) {
      return page(rows);
    }
  }

  throw new Error(`Unexpected SQL in test: ${sql}`);
};

beforeEach(() => {
  role = "admin";
  queries = [];
  db.execute = fakeExecute;
});

const token = jwt.sign({ id: 7, firstName: "Ada" }, process.env.JWT_SECRET);
const get = async (path) => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api${path}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  return { status: response.status, body: await response.json() };
};

test("question feed: first, middle, last and past-the-end pages", async () => {
  const first = await get("/questions");
  assert.equal(first.status, 200);
  assert.equal(first.body.data.length, 10);
  assert.equal(first.body.data[0].id, 25, "newest first");
  assert.equal(first.body.meta.totalItems, 25);
  assert.equal(first.body.meta.totalPages, 3);
  assert.equal(first.body.meta.hasPreviousPage, false);

  const last = await get("/questions?page=3");
  assert.equal(last.body.data.length, 5);
  assert.equal(last.body.meta.hasNextPage, false);

  const sized = await get("/questions?limit=20&page=2");
  assert.equal(sized.body.data.length, 5);
  assert.equal(sized.body.meta.limit, 20);

  const beyond = await get("/questions?page=99999999999999999999");
  assert.equal(beyond.status, 200);
  assert.equal(beyond.body.meta.currentPage, 3);
  assert.equal(beyond.body.data.length, 5);
});

test("question feed: pages never overlap and together cover every question", async () => {
  const seen = [];
  for (const page of [1, 2, 3]) {
    seen.push(...(await get(`/questions?page=${page}`)).body.data.map((q) => q.id));
  }
  assert.equal(seen.length, 25);
  assert.equal(new Set(seen).size, 25);
});

test("question feed: totals cover the whole feed, not only the page", async () => {
  const { body } = await get("/questions?page=2");
  assert.equal(body.data.length, 10);
  assert.deepEqual(body.meta.summary, {
    questions: 25,
    replies: 34,
    unanswered: 9,
    yours: 25,
  });
});

test("question feed: LIMIT and OFFSET are sent as numbers, and the page is only read after a count", async () => {
  await get("/questions?page=3&limit=10");
  const read = queries.find((q) => q.sql.includes("LIMIT ? OFFSET ?"));
  assert.deepEqual(read.params, [10, 20]);
  assert.ok(read.params.every((value) => typeof value === "number"));
  assert.ok(
    queries.findIndex((q) => q.sql.includes("AS yours")) <
      queries.findIndex((q) => q.sql.includes("LIMIT ? OFFSET ?")),
  );
});

test("invalid page and limit are 400 and never reach the database", async () => {
  for (const path of [
    "/questions?page=0",
    "/questions?page=-1",
    "/questions?page=abc",
    "/questions?page=1.5",
    "/questions?page=",
    "/questions?limit=5",
    "/questions?limit=100",
    "/questions?limit=0",
    "/questions?limit=abc",
    "/questions?limit=",
    `/questions/${HASH}?page=0`,
    `/questions/${HASH}?limit=7`,
    "/questions/search?query=state%20management&page=0",
    "/questions/search?query=state%20management&limit=15",
    "/answers?questionId=1&page=0",
    "/answers?questionId=1&limit=7",
  ]) {
    queries = [];
    const result = await get(path);
    assert.equal(result.status, 400, path);
    assert.match(result.body.msg, /page must be|limit must be/, path);
    assert.deepEqual(
      queries.filter((q) => !q.sql.includes("FROM users")),
      [],
      `${path} reached the database`,
    );
  }
});

test("an empty feed is page 1 of 0 with no controls to show", async () => {
  db.execute = async (rawSql, params) => {
    const sql = rawSql.replace(/\s+/g, " ").trim();
    if (sql.includes("AS yours")) return [[{ questions: 0 }]];
    if (sql.includes("LIMIT ? OFFSET ?")) return [[]];
    return fakeExecute(rawSql, params);
  };
  const { status, body } = await get("/questions?page=4&search=nothing");
  assert.equal(status, 200);
  assert.deepEqual(body.data, []);
  assert.equal(body.meta.totalItems, 0);
  assert.equal(body.meta.totalPages, 0);
  assert.equal(body.meta.currentPage, 1);
  assert.equal(body.meta.hasNextPage, false);
  assert.deepEqual(body.meta.summary, {
    questions: 0,
    replies: 0,
    unanswered: 0,
    yours: 0,
  });
});

test("answers on the question page: oldest first, paged, count is the total", async () => {
  const third = await get(`/questions/${HASH}?page=3`);
  assert.equal(third.status, 200);
  assert.equal(third.body.answers.length, 3);
  assert.equal(third.body.answersMeta.totalItems, 23);
  assert.equal(third.body.answersMeta.currentPage, 3);
  assert.equal(third.body.question.answerCount, 23);
  assert.equal(third.body.answersMeta.sortBy, "oldest");

  const clamped = await get(`/questions/${HASH}?page=50&limit=20`);
  assert.equal(clamped.body.answersMeta.currentPage, 2);
  assert.equal(clamped.body.answers.length, 3);
});

test("GET /api/answers pages the answers of one question", async () => {
  const second = await get("/answers?questionId=1&page=2&limit=10");
  assert.equal(second.status, 200);
  assert.equal(second.body.data.length, 10);
  assert.equal(second.body.meta.currentPage, 2);
  assert.equal(second.body.meta.totalItems, 23);
  assert.equal(second.body.count, 10);
});

test("admin lists are paginated and searchable on the server", async () => {
  for (const [path, total] of [
    ["/admin/users", 12],
    ["/admin/questions", 25],
    ["/admin/answers", 23],
    ["/admin/reports", 3],
    ["/admin/audit-logs", 31],
  ]) {
    const first = await get(`${path}?limit=10`);
    assert.equal(first.status, 200, path);
    assert.equal(first.body.data.length, Math.min(10, total), path);
    assert.equal(first.body.meta.totalItems, total, path);
    assert.equal(first.body.meta.totalPages, Math.ceil(total / 10), path);

    const last = await get(`${path}?limit=10&page=${Math.ceil(total / 10)}`);
    assert.equal(last.body.data.length, total % 10 || Math.min(10, total), path);
    assert.equal(last.body.meta.hasNextPage, false, path);
  }
});

test("audit logs: 31 entries are reachable on four pages, not cut off at 100 or 200", async () => {
  const seen = [];
  for (let page = 1; page <= 4; page += 1) {
    seen.push(
      ...(await get(`/admin/audit-logs?page=${page}`)).body.data.map(
        (log) => log.log_id,
      ),
    );
  }
  assert.equal(new Set(seen).size, 31);
});

test("admin search is applied by the server and special characters match literally", async () => {
  await get("/admin/users?search=50%25_off%5Cx");
  const count = queries.find((q) => q.sql.includes("COUNT(*) AS total FROM users"));
  assert.match(count.sql, /LIKE \?/);
  assert.ok(count.params.every((value) => value === "%50\\%\\_off\\\\x%"));
  assert.doesNotMatch(count.sql, /off/, "the text is a parameter, not SQL");

  queries = [];
  await get("/admin/questions?search=%20%20");
  assert.ok(
    queries.every((q) => !q.sql.includes("LIKE")),
    "blank search adds no filter",
  );

  const tooLong = await get(`/admin/answers?search=${"x".repeat(101)}`);
  assert.equal(tooLong.status, 400);
});

test("admin lists reject bad paging and keep their access rules", async () => {
  for (const path of [
    "/admin/users?page=0",
    "/admin/questions?limit=200",
    "/admin/audit-logs?limit=100",
  ]) {
    assert.equal((await get(path)).status, 400, path);
  }

  role = "user";
  for (const path of ["/admin/users", "/admin/questions", "/admin/audit-logs?page=0"]) {
    assert.equal((await get(path)).status, 403, `${path} must stay forbidden`);
  }
  role = "moderator";
  assert.equal((await get("/admin/questions")).status, 200);
  assert.equal((await get("/admin/users")).status, 403, "users stay admin-only");
});

// ---------------------------------------------------------------------------
// Semantic search
// ---------------------------------------------------------------------------

const DIMENSIONS = 768;
const sameVector = Array.from({ length: DIMENSIONS }, () => 0.5);

const semanticDatabase = (hitCount) => async (rawSql, params = []) => {
  const sql = rawSql.replace(/\s+/g, " ").trim();
  if (sql.includes("FROM question_vectors")) {
    return [
      Array.from({ length: hitCount }, (_, index) => ({
        question_id: index + 1,
        embedding: JSON.stringify(sameVector),
        source_text: `title ${index + 1} body`,
        title: `title ${index + 1}`,
        content: "body",
      })),
    ];
  }
  if (sql.includes("WHERE q.question_id IN")) {
    return [
      params.map((id) => ({
        id,
        questionHash: String(id).padStart(16, "0"),
        title: `title ${id}`,
        content: "body",
        createdAt: "2026-12-01",
        updatedAt: "2026-12-01",
        author_id: id % 2 ? 7 : 8,
        author_firstName: "A",
        author_lastName: "B",
        answerCount: id % 3 === 0 ? 0 : 1,
      })),
    ];
  }
  throw new Error(`Unexpected SQL in test: ${sql}`);
};

test("semantic search pages its hits and calls Gemini once for all pages", async () => {
  clearQueryEmbeddingCache();
  db.execute = semanticDatabase(12);
  let embeddingCalls = 0;
  const embeddingGenerator = async (text, task) => {
    embeddingCalls += 1;
    assert.equal(task, "RETRIEVAL_QUERY");
    assert.equal(text, "how to reverse a list", "the text is normalized");
    return { vector: sameVector };
  };
  const search = (page, limit) =>
    searchQuestionsSemanticService({
      query: "  How to   REVERSE a list ",
      k: 12,
      threshold: 0.5,
      page,
      limit,
      userId: 7,
      embeddingGenerator,
    });

  const first = await search(1, 10);
  assert.equal(first.data.length, 10);
  assert.equal(first.meta.totalItems, 12);
  assert.equal(first.meta.totalPages, 2);
  assert.deepEqual(first.meta.summary, {
    questions: 12,
    replies: 8, // ids not divisible by 3
    unanswered: 4,
    yours: 6, // odd ids
  });

  const second = await search(2, 10);
  assert.equal(second.data.length, 2);
  assert.equal(second.meta.hasNextPage, false);
  assert.deepEqual(second.meta.summary, first.meta.summary);

  const beyond = await search(9, 10);
  assert.equal(beyond.meta.currentPage, 2);

  await search(1, 50);
  assert.equal(embeddingCalls, 1, "paging and resizing reuse one embedding");

  // A different search is a different embedding.
  await searchQuestionsSemanticService({
    query: "something else entirely",
    k: 12,
    threshold: 0.5,
    embeddingGenerator: async () => {
      embeddingCalls += 1;
      return { vector: sameVector };
    },
  });
  assert.equal(embeddingCalls, 2);
});

test("semantic search with no matches is an empty, control-free result", async () => {
  clearQueryEmbeddingCache();
  db.execute = semanticDatabase(0);
  const result = await searchQuestionsSemanticService({
    query: "nothing matches this",
    page: 3,
    userId: 7,
    embeddingGenerator: async () => ({ vector: sameVector }),
  });
  assert.deepEqual(result.data, []);
  assert.equal(result.meta.totalItems, 0);
  assert.equal(result.meta.totalPages, 0);
  assert.equal(result.meta.currentPage, 1);
  assert.equal(result.meta.summary.questions, 0);
});

test("a failed embedding is not cached, so the next try asks again", async () => {
  clearQueryEmbeddingCache();
  db.execute = semanticDatabase(1);
  let calls = 0;
  const embeddingGenerator = async () => {
    calls += 1;
    if (calls === 1) throw new Error("Gemini unavailable");
    return { vector: sameVector };
  };
  const options = {
    query: "retry after a failure",
    k: 5,
    threshold: 0.5,
    embeddingGenerator,
  };
  await assert.rejects(() => searchQuestionsSemanticService(options), /unavailable/);
  const result = await searchQuestionsSemanticService(options);
  assert.equal(result.data.length, 1);
  assert.equal(calls, 2);
});
