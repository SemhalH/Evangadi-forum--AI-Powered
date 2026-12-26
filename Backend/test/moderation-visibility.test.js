// Hidden or removed content stays out of public features: semantic search,
// similar questions, answering and reporting. The database is replaced by a
// recorder that answers each statement with fixed rows.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

process.env.JWT_SECRET ||= "moderation-visibility-test-secret";

const { db } = await import("../db/config.js");
const { searchQuestionsSemanticService, getSimilarQuestionsService } =
  await import("../src/api/question/service/question.service.js");
const { normalizeQuestionText } = await import(
  "../src/api/question/service/vector.service.js"
);
const { getAnswersService, createAnswerService } = await import(
  "../src/api/answer/service/answer.service.js"
);
const { createReportService } = await import(
  "../src/api/report/report.service.js"
);
const { NotFoundError } = await import("../src/utils/errors/index.js");

const originalExecute = db.execute;
after(async () => {
  db.execute = originalExecute;
  await db.end();
});

const VECTOR = Array.from({ length: 768 }, () => 0.5);
const vectorRow = (id) => ({
  question_id: id,
  embedding: JSON.stringify(VECTOR),
  status: "ready",
  title: `title ${id}`,
  content: "body",
  source_text: normalizeQuestionText({ title: `title ${id}`, content: "body" }),
});

let statements;
beforeEach(() => {
  statements = [];
  db.execute = async (rawSql, params = []) => {
    const sql = rawSql.replace(/\s+/g, " ").trim();
    statements.push(sql);
    if (sql.includes("LEFT JOIN question_vectors")) return [[vectorRow(1)]];
    if (sql.includes("FROM question_vectors")) return [[vectorRow(2)]];
    return [[]];
  };
});

const find = (fragment) => statements.find((sql) => sql.includes(fragment));
const VISIBLE = /q\.moderation_status = 'visible' AND q\.is_deleted = FALSE/;

test("semantic search only considers and returns visible questions", async () => {
  await searchQuestionsSemanticService({
    query: "how do I debounce a search input",
    embeddingGenerator: async () => ({ vector: VECTOR }),
  });
  assert.match(find("FROM question_vectors"), VISIBLE);
  assert.match(find("WHERE q.question_id IN"), VISIBLE);
});

test("similar questions needs a visible source and returns only visible questions", async () => {
  await getSimilarQuestionsService({ questionHash: "a".repeat(16) });
  assert.match(find("LEFT JOIN question_vectors"), VISIBLE);
  assert.match(find("qv.question_id != ?"), VISIBLE);
  assert.match(find("WHERE q.question_id IN"), VISIBLE);
});

test("a hidden question takes no answers and lists none", async () => {
  // The recorder finds no visible question, as for a hidden one.
  await assert.rejects(getAnswersService({ questionId: 7 }), NotFoundError);
  await assert.rejects(
    createAnswerService({ questionId: 7, userId: 3, content: "An answer" }),
    NotFoundError,
  );
  for (const sql of statements.filter((s) => s.includes("FROM questions"))) {
    assert.match(sql, /moderation_status = 'visible' AND is_deleted = FALSE/);
  }
});

test("hidden or removed content cannot be reported; profiles still can", async () => {
  for (const targetType of ["question", "answer"]) {
    statements = [];
    await assert.rejects(
      createReportService({
        reporterId: 3,
        targetType,
        targetId: 7,
        reason: "spam",
      }),
      NotFoundError,
    );
    assert.match(statements[0], /moderation_status = 'visible' AND is_deleted = FALSE/);
  }
  statements = [];
  await assert.rejects(
    createReportService({ reporterId: 3, targetType: "user", targetId: 7, reason: "spam" }),
    NotFoundError,
  );
  assert.doesNotMatch(statements[0], /moderation_status/);
});
