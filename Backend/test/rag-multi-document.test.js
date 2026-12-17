import test from "node:test";
import assert from "node:assert/strict";

import {
  rankChunksWithSourceDiversity,
  normalizeCitations,
  validateAnswerCitations,
  generateValidatedMultiDocumentAnswer,
  MULTI_DOCUMENT_NOT_FOUND_ANSWER,
} from "../src/api/rag/service/multiDocument.service.js";

import {
  RagCitationValidationError,
  answerFromRagChunksService,
} from "../src/api/rag/service/ragGemini.service.js";

import {
  ServiceUnavailableError,
} from "../src/utils/errors/index.js";

// ==================================================
// TEST FIXTURES
// ==================================================

/**
 * Creates a predictable 768-dimensional test vector.
 *
 * Only the first two dimensions contain meaningful values.
 * The remaining dimensions are zero to match the production
 * embedding shape without calling Gemini.
 */
function createVector(x, y) {
  return [x, y, ...Array(766).fill(0)];
}

const queryEmbedding = createVector(1, 0);

/**
 * Simulates chunks from four different documents.
 *
 * Document 1 contains several strong matches.
 * Documents 2 and 3 contain complementary information.
 * Document 4 contains an irrelevant chunk.
 */
const chunks = [
  {
    chunk_id: 101,
    document_id: 1,
    chunk_index: 0,
    embedding: createVector(1, 0),
  },
  {
    chunk_id: 102,
    document_id: 1,
    chunk_index: 1,
    embedding: createVector(0.99, 0.1),
  },
  {
    chunk_id: 103,
    document_id: 1,
    chunk_index: 2,
    embedding: createVector(0.95, 0.2),
  },
  {
    chunk_id: 201,
    document_id: 2,
    chunk_index: 0,
    embedding: createVector(0.8, 0.6),
  },
  {
    chunk_id: 301,
    document_id: 3,
    chunk_index: 0,
    embedding: createVector(0.6, 0.8),
  },
  {
    chunk_id: 401,
    document_id: 4,
    chunk_index: 0,
    embedding: createVector(0, 1),
  },
];

// Mock context for answer generation tests.
const contextChunks = [
  {
    chunk_id: 101,
    document_id: 1,
    chunk_index: 0,
    document_title: "Document A",
    excerpt: "Vector embeddings represent text numerically.",
    page_start: 1,
    page_end: 1,
  },
  {
    chunk_id: 201,
    document_id: 2,
    chunk_index: 0,
    document_title: "Document B",
    excerpt: "RAG retrieves evidence before generating answers.",
    page_start: 2,
    page_end: 2,
  },
];

// ==================================================
// GROUP 1: SOURCE-AWARE RETRIEVAL
// ==================================================

test("source-aware ranking represents relevant documents", () => {
  const results = rankChunksWithSourceDiversity(
    queryEmbedding,
    chunks,
    { k: 3, threshold: 0.45 },
  );

  assert.deepEqual(
    results.map(({ chunk }) => chunk.document_id),
    [1, 2, 3],
  );
});

test("remaining slots are filled using global relevance", () => {
  const results = rankChunksWithSourceDiversity(
    queryEmbedding,
    chunks,
    { k: 4, threshold: 0.45 },
  );

  assert.deepEqual(
    results.map(({ chunk }) => chunk.chunk_id),
    [101, 201, 301, 102],
  );
});

test("source diversity excludes irrelevant documents", () => {
  const results = rankChunksWithSourceDiversity(
    queryEmbedding,
    chunks,
    { k: 10, threshold: 0.45 },
  );

  assert.equal(
    results.some(({ chunk }) => chunk.document_id === 4),
    false,
  );
});

test("source-aware ranking does not duplicate chunks", () => {
  const results = rankChunksWithSourceDiversity(
    queryEmbedding,
    chunks,
    { k: 5, threshold: 0.45 },
  );

  const ids = results.map(({ chunk }) => chunk.chunk_id);

  assert.equal(new Set(ids).size, ids.length);
});

test("source-aware ranking respects the result limit", () => {
  const results = rankChunksWithSourceDiversity(
    queryEmbedding,
    chunks,
    { k: 2, threshold: 0.45 },
  );

  assert.equal(results.length, 2);

  assert.deepEqual(
    results.map(({ chunk }) => chunk.document_id),
    [1, 2],
  );
});

test("source-aware ranking handles empty input", () => {
  const results = rankChunksWithSourceDiversity(
    queryEmbedding,
    [],
    { k: 8, threshold: 0.45 },
  );

  assert.deepEqual(results, []);
});

test("source-aware ranking handles no qualifying chunks", () => {
  const results = rankChunksWithSourceDiversity(
    queryEmbedding,
    [chunks[5]],
    { k: 8, threshold: 0.45 },
  );

  assert.deepEqual(results, []);
});

// ==================================================
// GROUP 2: CITATION NORMALIZATION
// ==================================================

test("grouped citations are normalized", () => {
  assert.equal(
    normalizeCitations("Evidence [1, 2, 3]"),
    "Evidence [1] [2] [3]",
  );
});

test("citation whitespace is normalized", () => {
  assert.equal(
    normalizeCitations("Evidence [ 1 , 2 ] and [ 3 ]"),
    "Evidence [1] [2] and [3]",
  );
});

test("individual citations remain unchanged", () => {
  const answer = "Evidence [1] and [2]";

  assert.equal(normalizeCitations(answer), answer);
});

test("ordinary answer text remains unchanged", () => {
  const answer = "No relevant information was found.";

  assert.equal(normalizeCitations(answer), answer);
});

// ==================================================
// GROUP 3: INLINE CITATION VALIDATION
// ==================================================

test("valid matching citations are accepted", () => {
  const answer = validateAnswerCitations(
    "Evidence [1] and [2]",
    [1, 2],
    2,
  );

  assert.equal(answer, "Evidence [1] and [2]");
});

test("citation ordering does not affect validation", () => {
  const answer = validateAnswerCitations(
    "Evidence [2] and [1]",
    [1, 2],
    2,
  );

  assert.equal(answer, "Evidence [2] and [1]");
});

test("repeated inline citations are accepted", () => {
  const answer = validateAnswerCitations(
    "Evidence [1] and additional evidence [1]",
    [1],
    2,
  );

  assert.equal(
    answer,
    "Evidence [1] and additional evidence [1]",
  );
});

test("grouped citations are normalized before validation", () => {
  const answer = validateAnswerCitations(
    "Evidence [1, 2]",
    [1, 2],
    2,
  );

  assert.equal(answer, "Evidence [1] [2]");
});

test("out-of-range inline citations are rejected", () => {
  assert.throws(
    () => validateAnswerCitations("Evidence [3]", [3], 2),
    RagCitationValidationError,
  );
});

test("missing inline citations are rejected", () => {
  assert.throws(
    () => validateAnswerCitations("Evidence", [1], 2),
    RagCitationValidationError,
  );
});

test("inconsistent citation sets are rejected", () => {
  assert.throws(
    () => validateAnswerCitations("Evidence [1]", [2], 2),
    RagCitationValidationError,
  );
});

test("unsupported citation ranges are rejected", () => {
  assert.throws(
    () => validateAnswerCitations(
      "Evidence [1-2]",
      [1, 2],
      2,
    ),
    RagCitationValidationError,
  );
});

test("empty citation sets are rejected for found answers", () => {
  assert.throws(
    () => validateAnswerCitations("Evidence", [], 2),
    RagCitationValidationError,
  );
});

// ==================================================
// GROUP 4: STRUCTURED GEMINI CITATION VALIDATION
// ==================================================

/**
 * Simulates Gemini's structured JSON response.
 * The injected transport prevents real network requests.
 */
function mockGeminiResponse(answer, found, citations) {
  return async () =>
    JSON.stringify({ answer, found, citations });
}

test("multi-document generation rejects invalid structured refs", async () => {
  await assert.rejects(
    () => answerFromRagChunksService(
      "Explain RAG",
      contextChunks,
      {
        multiDocument: true,
        generateJson: mockGeminiResponse(
          "Evidence [1]",
          true,
          [1, 99],
        ),
      },
    ),
    RagCitationValidationError,
  );
});

test("multi-document generation rejects missing structured refs", async () => {
  await assert.rejects(
    () => answerFromRagChunksService(
      "Explain RAG",
      contextChunks,
      {
        multiDocument: true,
        generateJson: mockGeminiResponse(
          "Evidence [1]",
          true,
          [],
        ),
      },
    ),
    RagCitationValidationError,
  );
});

test("insufficient evidence must not contain structured refs", async () => {
  await assert.rejects(
    () => answerFromRagChunksService(
      "Explain RAG",
      contextChunks,
      {
        multiDocument: true,
        generateJson: mockGeminiResponse(
          "Insufficient evidence",
          false,
          [1],
        ),
      },
    ),
    RagCitationValidationError,
  );
});

test("single-document citation filtering remains compatible", async () => {
  const result = await answerFromRagChunksService(
    "Explain RAG",
    contextChunks,
    {
      multiDocument: false,
      generateJson: mockGeminiResponse(
        "Evidence [1]",
        true,
        [1, 99],
      ),
    },
  );

  assert.deepEqual(result.refs, [1]);
});

// ==================================================
// GROUP 5: CONTROLLED GENERATION RETRY
// ==================================================

test("valid first response requires only one generation", async () => {
  let attempts = 0;

  const result = await generateValidatedMultiDocumentAnswer(
    "Explain RAG",
    contextChunks,
    {
      generateAnswer: async () => {
        attempts++;

        return {
          answer: "Evidence [1, 2]",
          found: true,
          refs: [1, 2],
        };
      },
    },
  );

  assert.equal(attempts, 1);
  assert.equal(result.answer, "Evidence [1] [2]");
  assert.equal(result.found, true);
});

test("invalid first response triggers one successful retry", async () => {
  let attempts = 0;

  const result = await generateValidatedMultiDocumentAnswer(
    "Explain RAG",
    contextChunks,
    {
      generateAnswer: async () => {
        attempts++;

        if (attempts === 1) {
          return {
            answer: "Evidence [1]",
            found: true,
            refs: [2],
          };
        }

        return {
          answer: "Corrected evidence [1] [2]",
          found: true,
          refs: [1, 2],
        };
      },
    },
  );

  assert.equal(attempts, 2);
  assert.equal(result.found, true);
  assert.deepEqual(result.refs, [1, 2]);
});

test("structured citation errors also trigger retry", async () => {
  let attempts = 0;

  const result = await generateValidatedMultiDocumentAnswer(
    "Explain RAG",
    contextChunks,
    {
      generateAnswer: async () => {
        attempts++;

        if (attempts === 1) {
          throw new RagCitationValidationError();
        }

        return {
          answer: "Evidence [1]",
          found: true,
          refs: [1],
        };
      },
    },
  );

  assert.equal(attempts, 2);
  assert.equal(result.found, true);
});

test("two invalid responses stop further generation", async () => {
  let attempts = 0;

  await assert.rejects(
    () => generateValidatedMultiDocumentAnswer(
      "Explain RAG",
      contextChunks,
      {
        generateAnswer: async () => {
          attempts++;

          return {
            answer: "Invalid evidence [99]",
            found: true,
            refs: [99],
          };
        },
      },
    ),
    RagCitationValidationError,
  );

  assert.equal(attempts, 2);
});

test("general service errors are not retried", async () => {
  let attempts = 0;

  await assert.rejects(
    () => generateValidatedMultiDocumentAnswer(
      "Explain RAG",
      contextChunks,
      {
        generateAnswer: async () => {
          attempts++;

          throw new ServiceUnavailableError(
            "Gemini quota exceeded",
          );
        },
      },
    ),
    ServiceUnavailableError,
  );

  assert.equal(attempts, 1);
});

test("insufficient evidence does not trigger retry", async () => {
  let attempts = 0;

  const result = await generateValidatedMultiDocumentAnswer(
    "An unrelated question",
    contextChunks,
    {
      generateAnswer: async () => {
        attempts++;

        return {
          answer: "Insufficient evidence",
          found: false,
          refs: [],
        };
      },
    },
  );

  assert.equal(attempts, 1);
  assert.equal(result.found, false);
  assert.equal(
    result.answer,
    MULTI_DOCUMENT_NOT_FOUND_ANSWER,
  );
  assert.deepEqual(result.refs, []);
});