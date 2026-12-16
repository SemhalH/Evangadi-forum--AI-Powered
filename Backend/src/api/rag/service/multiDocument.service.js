import { safeExecute } from "../../../../db/config.js";

import { BadRequestError, NotFoundError } from "../../../utils/errors/index.js";

import {
  RAG_SEARCH_THRESHOLD,
  RAG_SEARCH_MAX_K,
  RAG_MAX_PDFS_PER_USER,
  rankChunksBySimilarity,
} from "./rag.service.js";

import {
  embedSearchQuery,
  isValidEmbedding,
  answerFromRagChunksService,
  RagCitationValidationError,
} from "./ragGemini.service.js";
// --------------------------------------------------
// Configuration
// --------------------------------------------------

export const MULTI_DOCUMENT_DEFAULT_K = 8;

const MAX_DOCUMENT_ID = 2147483647;

const MAX_SELECTED_DOCUMENTS = Math.min(RAG_MAX_PDFS_PER_USER, 20);

// --------------------------------------------------
// 1. Validate selected document IDs
// --------------------------------------------------

function validateDocumentIds(documentIds) {
  if (
    !Array.isArray(documentIds) ||
    documentIds.length === 0 ||
    documentIds.length > MAX_SELECTED_DOCUMENTS
  ) {
    throw new BadRequestError(
      `Select between 1 and ${MAX_SELECTED_DOCUMENTS} documents.`,
    );
  }

  const valid = documentIds.every(
    (id) => Number.isSafeInteger(id) && id > 0 && id <= MAX_DOCUMENT_ID,
  );

  if (!valid) {
    throw new BadRequestError("Document IDs must be positive integers.");
  }

  // Remove duplicate document IDs.
  return [...new Set(documentIds)];
}

// --------------------------------------------------
// 2. Verify ownership and processing status
// --------------------------------------------------

async function assertOwnedReadyDocuments(userId, documentIds) {
  const placeholders = documentIds.map(() => "?").join(", ");

  const documents = await safeExecute(
    `SELECT document_id, title, status
    FROM documents
    WHERE user_id = ?
      AND document_id IN (${placeholders})`,
    [userId, ...documentIds],
  );

  // Missing and unauthorized documents produce
  // the same response to protect user privacy.
  if (documents.length !== documentIds.length) {
    throw new NotFoundError("One or more documents were not found.");
  }

  const notReady = documents.filter((document) => document.status !== "ready");

  if (notReady.length > 0) {
    throw new BadRequestError("All selected documents must be ready.");
  }

  return documents;
}

// --------------------------------------------------
// 3. Parse stored embeddings
// --------------------------------------------------

function parseEmbedding(value) {
  try {
    const embedding = typeof value === "string" ? JSON.parse(value) : value;

    return isValidEmbedding(embedding) ? embedding : null;
  } catch {
    return null;
  }
}

// --------------------------------------------------
// 4. Load chunks across selected documents
// --------------------------------------------------

async function loadMultiDocumentChunks(userId, documentIds) {
  const placeholders = documentIds.map(() => "?").join(", ");

  const rows = await safeExecute(
    `SELECT
      c.chunk_id,
      c.chunk_index,
      c.document_id,
      d.title AS document_title,
      c.content,
      c.page_start,
      c.page_end,
      v.embedding
    FROM document_chunks c
    INNER JOIN document_chunk_vectors v
    ON v.chunk_id = c.chunk_id
  INNER JOIN documents d
    ON d.document_id = c.document_id
    WHERE d.user_id = ?
      AND c.document_id IN (${placeholders})
      AND d.status = 'ready'
      AND v.status = 'ready'`,
    [userId, ...documentIds],
  );

  const chunks = [];

  for (const row of rows) {
    const embedding = parseEmbedding(row.embedding);

    if (!embedding) {
      continue;
    }

    chunks.push({
      ...row,
      embedding,
    });
  }

  return chunks;
}

/**
 * Selects relevant chunks while prioritizing document diversity.
 *
 * Global similarity ranking can allow one document to dominate
 * the retrieved context, even when other documents contain
 * useful and complementary information.
 *
 * This function first selects the highest-scoring qualifying
 * chunk from each document, then fills the remaining slots
 * using global similarity scores.
 *
 * It reuses the existing query embedding and ranking function,
 * avoiding additional embedding API calls.
 *
 * @param {number[]} queryEmbedding - Embedded user question.
 * @param {Object[]} chunks - Searchable document chunks.
 * @param {Object} options - Retrieval configuration.
 * @param {number} options.k - Maximum number of chunks.
 * @param {number} options.threshold - Minimum similarity score.
 * @returns {Object[]} Ranked chunks with similarity scores.
 */
export function rankChunksWithSourceDiversity(
  queryEmbedding,
  chunks,
  { k, threshold },
) {
  // Avoid unnecessary ranking when no chunks are available.
  if (chunks.length === 0 || k <= 0) {
    return [];
  }

  // Step 1: Rank all qualifying chunks.
  // Do not apply the final context limit yet because doing so
  // could exclude entire documents before source selection.
  const ranked = rankChunksBySimilarity(queryEmbedding, chunks, {
    k: chunks.length,
    threshold,
  });

  // Track selected chunks and represented documents.
  const selected = [];
  const selectedChunkIds = new Set();
  const representedDocuments = new Set();

  // Step 2: Prioritize the best qualifying chunk
  // from each document.
  for (const result of ranked) {
    if (selected.length >= k) {
      break;
    }

    const { document_id, chunk_id } = result.chunk;

    // Skip documents that already have a representative chunk.
    if (representedDocuments.has(document_id)) {
      continue;
    }

    selected.push(result);
    selectedChunkIds.add(chunk_id);
    representedDocuments.add(document_id);
  }

  // Step 3: Fill remaining slots using global relevance.
  for (const result of ranked) {
    if (selected.length >= k) {
      break;
    }

    const { chunk_id } = result.chunk;

    // Prevent the same chunk from being selected twice.
    if (selectedChunkIds.has(chunk_id)) {
      continue;
    }

    selected.push(result);
    selectedChunkIds.add(chunk_id);
  }

  // Preserve source-priority order so representative chunks
  // receive priority when applying the context budget.
  return selected;
}

// --------------------------------------------------
// 5. Multi-document semantic search
// --------------------------------------------------

/**
 * Retrieves relevant chunks across selected documents.
 *
 * Global ranking is the default strategy for semantic search.
 * Source-aware ranking is available internally for AI answering.
 *
 * @param {number} userId - Authenticated user's ID.
 * @param {Object} request - Search request parameters.
 * @param {number[]} request.documentIds - Selected documents.
 * @param {string} request.query - User's search question.
 * @param {number} [request.k] - Maximum number of results.
 * @param {Object} [options] - Internal retrieval options.
 * @param {boolean} [options.sourceAware=false] - Enable diversity.
 * @returns {Promise<Object>} Search results and source metadata.
 */
export async function searchAcrossDocumentsService(
  userId,
  { documentIds, query, k },
  { sourceAware = false } = {},
) {
  const selectedIds = validateDocumentIds(documentIds);

  if (
    typeof query !== "string" ||
    !query.trim() ||
    query.trim().length > 2000
  ) {
    throw new BadRequestError(
      "Query must contain between 1 and 2000 characters.",
    );
  }

  const searchText = query.trim();

  const limit = k ?? MULTI_DOCUMENT_DEFAULT_K;

  if (!Number.isInteger(limit) || limit < 1 || limit > RAG_SEARCH_MAX_K) {
    throw new BadRequestError(`k must be between 1 and ${RAG_SEARCH_MAX_K}.`);
  }

  // Verify every selected document before retrieval.
  const documents = await assertOwnedReadyDocuments(userId, selectedIds);

  // Load all searchable chunks.
  const chunks = await loadMultiDocumentChunks(userId, selectedIds);

  // Avoid unnecessary Gemini requests.
  if (chunks.length === 0) {
    return {
      query: searchText,
      documents,
      results: [],
    };
  }

  // Generate ONE query embedding.
  const queryEmbedding = await embedSearchQuery(searchText);

  // Apply the same relevance threshold and result limit
  // regardless of the selected retrieval strategy.
  const rankingOptions = {
    k: limit,
    threshold: RAG_SEARCH_THRESHOLD,
  };

  // Semantic search prioritizes global relevance.
  // AI answering prioritizes relevant source diversity.
  const ranked = sourceAware
    ? rankChunksWithSourceDiversity(queryEmbedding, chunks, rankingOptions)
    : rankChunksBySimilarity(queryEmbedding, chunks, rankingOptions);

  // Return relevant chunks with source metadata.
  return {
    query: searchText,
    documents,
    results: ranked.map(({ chunk, score }) => ({
      document_id: chunk.document_id,
      document_title: chunk.document_title,
      chunk_id: chunk.chunk_id,
      chunk_index: chunk.chunk_index,
      score: Number(score.toFixed(6)),
      excerpt: chunk.content,
      page_start: chunk.page_start,
      page_end: chunk.page_end,
    })),
  };
}

// --------------------------------------------------
// 6. Multi-document grounded AI answer
// --------------------------------------------------

export const MULTI_DOCUMENT_NOT_FOUND_ANSWER =
  "I could not find enough relevant information in the selected documents to answer this question.";

const MAX_CONTEXT_CHARS = 20000;

// Allow one initial generation and one controlled retry.
// Limiting attempts protects API costs and response times.
const MAX_GENERATION_ATTEMPTS = 2;
/**
 * Normalizes supported AI-generated citation formats.
 *
 * Gemini may return grouped citations or include extra
 * whitespace despite explicit formatting instructions.
 *
 * This function standardizes these formats without
 * inventing, removing, or changing reference numbers.
 *
 * @param {string} answer - AI-generated answer.
 * @returns {string} Answer with standardized citations.
 *
 * @example
 * normalizeCitations("Information [1, 3]");
 * // "Information [1] [3]"
 *
 * @example
 * normalizeCitations("Information [ 2 ]");
 * // "Information [2]"
 */
export function normalizeCitations(answer) {
  return answer.replace(/\[\s*(\d+(?:\s*,\s*\d+)*)\s*\]/g, (_, group) => {
    return group
      .split(",")
      .map((ref) => `[${ref.trim()}]`)
      .join(" ");
  });
}

/**
 * Validates consistency between inline citation markers
 * and structured references returned by Gemini.
 *
 * Citation numbers must identify actual context excerpts.
 * Repeated inline citations are allowed, but the unique
 * references must match the structured citation array.
 *
 * @param {string} answer - AI-generated answer.
 * @param {number[]} refs - Structured citation references.
 * @param {number} contextCount - Available context excerpts.
 * @returns {string} Normalized and validated answer.
 * @throws {RagCitationValidationError}
 */
export function validateAnswerCitations(answer, refs, contextCount) {
  const normalizedAnswer = normalizeCitations(answer);

  // Reject unsupported numeric citation ranges.
  // Do not guess which excerpts Gemini intended to cite.
  const hasUnsupportedRange = /\[\s*\d+\s*[-–—]\s*\d+[^\]]*\]/.test(
    normalizedAnswer,
  );

  if (hasUnsupportedRange) {
    console.warn("[RAG INLINE CITATION FAILURE]", {
      reason: "Unsupported citation range",
      contextCount,
    });

    throw new RagCitationValidationError();
  }

  // Extract citation numbers from the answer text.
  const inlineRefs = [...normalizedAnswer.matchAll(/\[(\d+)\]/g)].map((match) =>
    Number(match[1]),
  );

  const uniqueInlineRefs = [...new Set(inlineRefs)];
  const uniqueStructuredRefs = [...new Set(refs)];

  // Ensure all references identify available excerpts.
  const hasInvalidReferences = [
    ...uniqueInlineRefs,
    ...uniqueStructuredRefs,
  ].some((ref) => !Number.isInteger(ref) || ref < 1 || ref > contextCount);

  // Compare citation sets rather than their ordering.
  const hasInconsistentReferences =
    uniqueInlineRefs.length !== uniqueStructuredRefs.length ||
    uniqueInlineRefs.some((ref) => !uniqueStructuredRefs.includes(ref));

  if (
    uniqueStructuredRefs.length === 0 ||
    hasInvalidReferences ||
    hasInconsistentReferences
  ) {
    // Temporary diagnostics: log citation metadata only.
    // Never log the full answer or document excerpts.
    console.warn("[RAG INLINE CITATION FAILURE]", {
      inlineRefs: uniqueInlineRefs,
      structuredRefs: uniqueStructuredRefs,
      contextCount,
      hasInvalidReferences,
      hasInconsistentReferences,
    });

    throw new RagCitationValidationError();
  }

  return normalizedAnswer;
}
/**
 * Generates a multi-document answer with citation validation.
 *
 * When Gemini returns invalid citations, the function
 * allows one additional generation attempt using the
 * same question and retrieved context.
 *
 * Retrieval and embedding generation are not repeated.
 * General API failures, quota errors, and configuration
 * errors are propagated immediately.
 *
 * @param {string} question - User's question.
 * @param {Object[]} contextChunks - Retrieved evidence.
 * @param {Object} [options] - Optional test dependencies.
 * @param {Function} [options.generateAnswer] - Generation service.
 * @returns {Promise<Object>} Validated generation result.
 * @throws {RagCitationValidationError|Error}
 */
export async function generateValidatedMultiDocumentAnswer(
  question,
  contextChunks,
  { generateAnswer = answerFromRagChunksService } = {},
) {
  for (let attempt = 1; attempt <= MAX_GENERATION_ATTEMPTS; attempt++) {
    try {
      const { answer, found, refs } = await generateAnswer(
        question,
        contextChunks,
        { multiDocument: true },
      );

      // Insufficient evidence is a valid outcome.
      // Do not retry simply because an answer was not found.
      if (!found) {
        return {
          answer: MULTI_DOCUMENT_NOT_FOUND_ANSWER,
          found: false,
          refs: [],
        };
      }

      // Validate citations before accepting the answer.
      const normalizedAnswer = validateAnswerCitations(
        answer,
        refs,
        contextChunks.length,
      );

      return {
        answer: normalizedAnswer,
        found: true,
        refs,
      };
    } catch (error) {
      // Only citation validation failures qualify for retry.
      const canRetry =
        error instanceof RagCitationValidationError &&
        attempt < MAX_GENERATION_ATTEMPTS;

      if (!canRetry) {
        throw error;
      }

      // Log operational information only.
      // Never log private document excerpts or answers.
      console.warn(
        "[MULTI-DOCUMENT RAG] Invalid citations. Retrying generation once.",
      );
    }
  }

  // Defensive fallback if the loop exits unexpectedly.
  throw new RagCitationValidationError();
}

export async function queryAcrossDocumentsService(
  userId,
  { documentIds, query, k },
) {
  // Step 1: Retrieve relevant chunks using source-aware ranking.
  // This improves document representation within the AI context
  // without increasing the number of embedding API calls.
  const searchResult = await searchAcrossDocumentsService(
    userId,
    {
      documentIds,
      query,
      k,
    },
    {
      sourceAware: true,
    },
  );

  const { query: question, results, documents } = searchResult;

  // Step 2: Avoid AI generation without evidence.
  if (results.length === 0) {
    return {
      answer: MULTI_DOCUMENT_NOT_FOUND_ANSWER,
      documents,
      citations: [],
      chunks_used: [],
    };
  }

  // Step 3: Limit the context sent to Gemini.
  const contextChunks = [];
  let totalChars = 0;

  for (const result of results) {
    const chunkChars = result.excerpt.length;

    if (totalChars + chunkChars > MAX_CONTEXT_CHARS) {
      continue;
    }

    contextChunks.push(result);
    totalChars += chunkChars;
  }

  if (contextChunks.length === 0) {
    return {
      answer: MULTI_DOCUMENT_NOT_FOUND_ANSWER,
      documents,
      citations: [],
      chunks_used: [],
    };
  }

  // Step 4: Generate an answer with controlled citation recovery.
  const { answer, found, refs } = await generateValidatedMultiDocumentAnswer(
    question,
    contextChunks,
  );

  // Record the actual chunks supplied to Gemini.
  const chunksUsed = contextChunks.map((chunk) => chunk.chunk_id);

  // Return a safe response when evidence is insufficient.
  if (!found) {
    return {
      answer: MULTI_DOCUMENT_NOT_FOUND_ANSWER,
      documents,
      citations: [],
      chunks_used: chunksUsed,
    };
  }

  // Step 5: Map validated references to original sources.
  // Citation numbering starts at 1, while array indexes
  // start at 0.
  const citations = refs.map((ref) => {
    const source = contextChunks[ref - 1];

    return {
      ref,
      document_id: source.document_id,
      document_title: source.document_title,
      chunk_id: source.chunk_id,
      chunk_index: source.chunk_index,
      page_start: source.page_start,
      page_end: source.page_end,
    };
  });

  // Step 6: Return the validated answer and source metadata.
  return {
    answer,
    documents,
    citations,
    chunks_used: chunksUsed,
  };
}
