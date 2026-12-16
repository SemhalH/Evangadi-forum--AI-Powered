import { GoogleGenAI } from '@google/genai';
import { ServiceUnavailableError } from '../../../utils/errors/index.js';

const EMBEDDING_DIMENSIONS = 768;

/**
 * Lazily initialize the Google Gemini AI client if an API key is present.
 */
const getGenAIClient = () => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    throw new ServiceUnavailableError(
      'Gemini embedding service is not configured.',
    );
  }

  try {
    return new GoogleGenAI({ apiKey });
  } catch (error) {
    throw new ServiceUnavailableError(
      'Gemini embedding service could not be initialized.',
    );
  }
};

export const isValidEmbedding = (vector) =>
  Array.isArray(vector) &&
  vector.length === EMBEDDING_DIMENSIONS &&
  vector.every(Number.isFinite);

export const parseStoredEmbedding = (value) => {
  try {
    const vector = typeof value === 'string' ? JSON.parse(value) : value;
    return isValidEmbedding(vector) ? vector : null;
  } catch {
    return null;
  }
};

export const normalizeQuestionText = ({ title, content }) =>
  `${title || ''} ${content || ''}`
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * Computes cosine similarity between two numeric vectors:
 * cos(theta) = (A . B) / (||A|| * ||B||)
 * 
 * @param {number[]} vecA - Vector A
 * @param {number[]} vecB - Vector B
 * @returns {number} Similarity score between -1 and 1 (typically 0 to 1 for non-negative embeddings)
 */
export const cosineSimilarity = (vecA, vecB) => {
  if (
    !isValidEmbedding(vecA) ||
    !isValidEmbedding(vecB) ||
    vecA.length !== vecB.length
  ) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
};

export const generateRequiredTextEmbedding = async (
  text,
  taskType = 'RETRIEVAL_DOCUMENT',
) => {
  const ai = getGenAIClient();
  const embeddingModel =
    process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-001';

  try {
    const response = await ai.models.embedContent({
      model: embeddingModel,
      contents: text,
      config: {
        taskType,
        outputDimensionality: EMBEDDING_DIMENSIONS,
      },
    });

    const values =
      response.embeddings?.[0]?.values ?? response.embedding?.values;

    if (!isValidEmbedding(values)) {
      throw new ServiceUnavailableError(
        'Gemini returned an invalid question embedding.',
      );
    }

    return { vector: values, status: 'ready' };
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      throw error;
    }

    const status =
      error?.status ?? error?.statusCode ?? error?.response?.status ?? null;
    const code = error?.code ?? error?.error?.status ?? null;
    console.error('Gemini embedding request failed:', { status, code });
    if (
      status === 429 ||
      code === 'RESOURCE_EXHAUSTED' ||
      code === 'RATE_LIMIT_EXCEEDED'
    ) {
      throw new ServiceUnavailableError(
        'Gemini embedding service is rate limited or over quota.',
      );
    }
    throw new ServiceUnavailableError(
      'Gemini embedding service is temporarily unavailable.',
    );
  }
};

export const normalizeVectorSearchOptions = ({ k, threshold } = {}) => {
  const configuredK = Number(process.env.RECOMMEND_K);
  const defaultK =
    Number.isInteger(configuredK) && configuredK > 0
      ? Math.min(configuredK, 20)
      : 5;
  const configuredThreshold = Number(process.env.RECOMMEND_THRESHOLD);
  const defaultThreshold =
    Number.isFinite(configuredThreshold) &&
    configuredThreshold >= 0 &&
    configuredThreshold <= 1
      ? configuredThreshold
      : 0.75;
  const requestedK = k === undefined ? defaultK : Number(k);
  const requestedThreshold =
    threshold === undefined ? defaultThreshold : Number(threshold);

  return {
    k:
      Number.isInteger(requestedK) && requestedK > 0
        ? Math.min(requestedK, 20)
        : defaultK,
    threshold:
      Number.isFinite(requestedThreshold) &&
      requestedThreshold >= 0 &&
      requestedThreshold <= 1
        ? requestedThreshold
        : defaultThreshold,
  };
};

export default {
  generateRequiredTextEmbedding,
  isValidEmbedding,
  parseStoredEmbedding,
  normalizeQuestionText,
  normalizeVectorSearchOptions,
  cosineSimilarity,
};
