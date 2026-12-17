import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assessAnswerAgainstQuestionService,
  generateQuestionDraftCoachService,
} from '../src/api/question/service/geminiTextCoach.service.js';
import { createQuestionWithVectorService } from '../src/api/question/service/question.service.js';
import {
  cosineSimilarity,
  generateRequiredTextEmbedding,
  isValidEmbedding,
  normalizeVectorSearchOptions,
  parseStoredEmbedding,
} from '../src/api/question/service/vector.service.js';

test('draft coach returns only validated generated suggestions', async () => {
  const generated = { tips: ['Add the error message.', 'Describe expected behavior.', 'Include a minimal reproduction.'] };
  const result = await generateQuestionDraftCoachService(
    { title: 'React state update issue', content: 'The component does not update after state changes.' },
    async () => generated,
  );

  assert.deepEqual(result, generated);
});

test('draft coach rejects malformed generated suggestions', async () => {
  await assert.rejects(
    generateQuestionDraftCoachService(
      { title: 'React state update issue', content: 'The component does not update after state changes.' },
      async () => ({ tips: ['Only one suggestion'] }),
    ),
    { statusCode: 503 },
  );
});

test('answer fit returns only a valid structured evaluation', async () => {
  const result = await assessAnswerAgainstQuestionService(
    {
      questionTitle: 'Why does this state update fail?',
      questionContent: 'The React component renders stale state.',
      answerText: 'Use the functional state update form to read the latest value.',
    },
    async () => ({ level: 'strong', note: 'This directly addresses the stale state issue.' }),
  );

  assert.deepEqual(result, {
    level: 'strong',
    note: 'This directly addresses the stale state issue.',
  });
});

test('Gemini provider errors surface as service unavailable without fallback data', async () => {
  await assert.rejects(
    generateQuestionDraftCoachService(
      { title: 'React state update issue', content: 'The component does not update after state changes.' },
      async () => {
        throw new Error('provider failure');
      },
    ),
    { statusCode: 503 },
  );

  await assert.rejects(
    assessAnswerAgainstQuestionService(
      {
        questionTitle: 'Why does this state update fail?',
        questionContent: 'The React component renders stale state.',
        answerText: 'Use the functional state update form to read the latest value.',
      },
      async () => ({ level: 'fabricated', note: 'not valid' }),
    ),
    { statusCode: 503 },
  );
});

test('embedding utilities reject malformed vectors and preserve a zero threshold', () => {
  const vector = Array(768).fill(0);
  vector[0] = 1;

  assert.equal(isValidEmbedding(vector), true);
  assert.equal(isValidEmbedding(vector.slice(1)), false);
  assert.equal(parseStoredEmbedding(JSON.stringify(vector))?.length, 768);
  assert.equal(parseStoredEmbedding('[1,2,3]'), null);
  assert.equal(cosineSimilarity(vector, vector), 1);
  assert.deepEqual(
    normalizeVectorSearchOptions({ k: '3', threshold: '0' }),
    { k: 3, threshold: 0 },
  );
});

test('embedding generation reports missing configuration instead of fabricating a vector', async () => {
  const originalKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'your_gemini_api_key_here';
  try {
    await assert.rejects(
      generateRequiredTextEmbedding('sample question', 'RETRIEVAL_QUERY'),
      { statusCode: 503 },
    );
  } finally {
    if (originalKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalKey;
    }
  }
});

test('question creation rejects failed or malformed embeddings before database access', async () => {
  const calls = [];
  await assert.rejects(
    createQuestionWithVectorService(
      {
        title: 'Question title for embedding validation',
        content: 'Question content that should be included in the embedding source.',
        userId: 1,
      },
      async (text, taskType) => {
        calls.push({ text, taskType });
        return { vector: Array(768).fill(0), status: 'failed' };
      },
    ),
    { statusCode: 503 },
  );

  assert.deepEqual(calls, [
    {
      text: 'question title for embedding validation question content that should be included in the embedding source.',
      taskType: 'RETRIEVAL_DOCUMENT',
    },
  ]);
});
