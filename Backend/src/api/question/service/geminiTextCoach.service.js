import { GoogleGenAI, Type } from "@google/genai";
import { ServiceUnavailableError } from "../../../utils/errors/index.js";

const GEMINI_TEXT_MODEL =
  process.env.GEMINI_TEXT_MODEL || "gemini-3.5-flash-lite";
const GEMINI_TEXT_REQUEST_TIMEOUT_MS = 55_000;

const DRAFT_COACH_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    tips: {
      type: Type.ARRAY,
      minItems: 3,
      maxItems: 5,
      items: { type: Type.STRING },
    },
  },
  required: ["tips"],
};

const ANSWER_FIT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    level: {
      type: Type.STRING,
      enum: ["strong", "partial", "weak"],
    },
    note: {
      type: Type.STRING,
    },
  },
  required: ["level", "note"],
};

const parseJsonObject = (raw) => {
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }

  let text = raw.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "");
  }

  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
};

const getProviderErrorCode = (error) =>
  error?.code ?? error?.error?.status ?? null;

const getProviderStatus = (error) =>
  error?.status ??
  error?.statusCode ??
  error?.response?.status ??
  error?.error?.code ??
  null;

async function generateGeminiJson(prompt, responseSchema) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "your_gemini_api_key_here") {
    throw new ServiceUnavailableError(
      "Gemini text generation is not configured.",
    );
  }

  let ai;
  try {
    ai = new GoogleGenAI({ apiKey });
  } catch {
    throw new ServiceUnavailableError(
      "Gemini text generation could not be initialized.",
    );
  }

  const startedAt = Date.now();
  try {
    const response = await ai.models.generateContent({
      model: GEMINI_TEXT_MODEL,
      contents: prompt,
      config: {
        maxOutputTokens: 300,
        responseMimeType: "application/json",
        responseSchema,
        httpOptions: {
          timeout: GEMINI_TEXT_REQUEST_TIMEOUT_MS,
          retryOptions: { attempts: 1 },
        },
      },
    });

    return parseJsonObject(response?.text);
  } catch (error) {
    const status = getProviderStatus(error);
    const code = getProviderErrorCode(error);
    console.error("Gemini text generation request failed:", {
      model: GEMINI_TEXT_MODEL,
      status,
      code,
      durationMs: Date.now() - startedAt,
    });

    if (
      status === 429 ||
      code === "RESOURCE_EXHAUSTED" ||
      code === "RATE_LIMIT_EXCEEDED"
    ) {
      throw new ServiceUnavailableError(
        "Gemini is rate limited or over quota. Please try again later.",
      );
    }

    throw new ServiceUnavailableError(
      "Gemini text generation is temporarily unavailable. Please try again later.",
    );
  }
}

/**
 * Generates and validates genuine Gemini suggestions for a question draft.
 * The optional generator makes response validation testable without a provider call.
 */
export const generateQuestionDraftCoachService = async (
  { title, content },
  generateJson = generateGeminiJson,
) => {
  const prompt = `You help learners write clearer technical forum posts.

Question TITLE:
${title}

Question BODY (markdown allowed):
${content}

Return JSON with a "tips" array containing 3 to 5 short, constructive suggestions.
Focus on missing context, reproducibility, expected versus actual behavior, and a clear title.
Do not grade homework or claim that the question is correct.`;

  let result;
  try {
    result = await generateJson(prompt, DRAFT_COACH_RESPONSE_SCHEMA);
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      throw error;
    }
    throw new ServiceUnavailableError(
      "Gemini text generation is temporarily unavailable. Please try again later.",
    );
  }

  const parsed = typeof result === "string" ? parseJsonObject(result) : result;
  if (
    !Array.isArray(parsed?.tips) ||
    parsed.tips.length < 3 ||
    parsed.tips.length > 5 ||
    !parsed.tips.every(
      (tip) =>
        typeof tip === "string" &&
        tip.trim().length > 0 &&
        tip.trim().length < 120,
    )
  ) {
    throw new ServiceUnavailableError(
      "Gemini returned invalid draft suggestions. Please try again later.",
    );
  }

  return { tips: parsed.tips.map((tip) => tip.trim()) };
};

/**
 * Evaluates and validates a genuine Gemini answer-fit response.
 * The optional generator makes response validation testable without a provider call.
 */
export const assessAnswerAgainstQuestionService = async (
  { questionTitle, questionContent, answerText },
  generateJson = generateGeminiJson,
) => {
  const prompt = `Evaluate whether the ANSWER DRAFT addresses the QUESTION, focusing on relevance and completeness rather than factual grading.

QUESTION TITLE:
${questionTitle}

QUESTION BODY:
${questionContent}

ANSWER DRAFT:
${answerText}

Return JSON with "level" set to "strong", "partial", or "weak", and a short plain-language "note" under 200 characters.`;

  let result;
  try {
    result = await generateJson(prompt, ANSWER_FIT_RESPONSE_SCHEMA);
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      throw error;
    }
    throw new ServiceUnavailableError(
      "Gemini text generation is temporarily unavailable. Please try again later.",
    );
  }

  const parsed = typeof result === "string" ? parseJsonObject(result) : result;
  if (
    !["strong", "partial", "weak"].includes(parsed?.level) ||
    typeof parsed.note !== "string" ||
    !parsed.note.trim() ||
    parsed.note.trim().length >= 200
  ) {
    throw new ServiceUnavailableError(
      "Gemini returned an invalid answer-fit evaluation. Please try again later.",
    );
  }

  return { level: parsed.level, note: parsed.note.trim() };
};
