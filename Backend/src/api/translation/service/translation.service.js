import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

const model = process.env.GEMINI_TEXT_MODEL || "gemini-3.8-flash";

const LANGUAGES = {
  en: "English",
  am: "Amharic",
  om: "Afaan Oromo",
};

export function isSupportedLanguage(language) {
  return Object.hasOwn(LANGUAGES, language);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isTemporaryProviderError(error) {
  const details = [
    error?.status,
    error?.error?.status,
    error?.message,
    JSON.stringify(error?.error ?? {}),
  ]
    .filter(Boolean)
    .join(" ")
    .toUpperCase();

  return (
    details.includes("503") ||
    details.includes("UNAVAILABLE") ||
    details.includes("HIGH DEMAND")
  );
}

// One limit for all attempts together, kept below the frontend's 30 s timeout.
const TRANSLATION_TIME_LIMIT_MS = 25_000;

async function generateTranslation(modelName, prompt, abortSignal) {
  const response = await ai.models.generateContent({
    model: modelName,
    contents: prompt,
    config: { abortSignal },
  });

  const translatedText = response.text?.trim();

  if (!translatedText) {
    throw new Error("Gemini returned an empty translation");
  }

  return translatedText;
}

export async function translateText(
  text,
  targetLanguage,
  { timeLimitMs = TRANSLATION_TIME_LIMIT_MS } = {},
) {
  const languageName = LANGUAGES[targetLanguage];

  if (!languageName) {
    throw new Error("Unsupported target language");
  }

  const prompt = `
Translate the forum post below into ${languageName}.

Rules:
- Translate natural-language text only.
- Keep programming code, inline code, URLs, and Markdown structure unchanged.
- Keep technical identifiers and variable names unchanged.
- Do not add explanations or commentary.
- Return only the translated post.

Forum post:
${text}
`.trim();

  const primaryModel = process.env.GEMINI_TEXT_MODEL || "gemini-3.8-flash";
  const fallbackModel = "gemini-3.6-flash";

  const signal = AbortSignal.timeout(timeLimitMs);

  try {
    return await generateTranslation(primaryModel, prompt, signal);
  } catch (error) {
    if (!isTemporaryProviderError(error)) throw error;

    console.warn(`${primaryModel} is temporarily unavailable; retrying once.`);
    await sleep(700);

    try {
      return await generateTranslation(primaryModel, prompt, signal);
    } catch (retryError) {
      if (!isTemporaryProviderError(retryError)) throw retryError;

      console.warn(`Retrying with fallback model ${fallbackModel}.`);
      return await generateTranslation(fallbackModel, prompt, signal);
    }
  }
}

export async function translateTexts(
  texts,
  targetLanguage,
  { timeLimitMs = TRANSLATION_TIME_LIMIT_MS } = {},
) {
  const languageName = LANGUAGES[targetLanguage];
  if (!languageName) throw new Error("Unsupported target language");

  const prompt = `Translate each string in this JSON array into ${languageName}. Keep the same number and order of items. Preserve code, URLs, and technical identifiers. Return only a valid JSON array of translated strings, with no markdown fences.\n\n${JSON.stringify(texts)}`;
  const primaryModel = process.env.GEMINI_TEXT_MODEL || "gemini-3.8-flash";
  const fallbackModel = "gemini-3.6-flash";

  // One limit for all attempts together, as for a single text: a provider call
  // that never answers must not keep the request (and the user's page) waiting.
  const signal = AbortSignal.timeout(timeLimitMs);

  let response;
  try {
    response = await generateTranslation(primaryModel, prompt, signal);
  } catch (error) {
    if (!isTemporaryProviderError(error)) throw error;
    await sleep(700);
    try {
      response = await generateTranslation(primaryModel, prompt, signal);
    } catch (retryError) {
      if (!isTemporaryProviderError(retryError)) throw retryError;
      response = await generateTranslation(fallbackModel, prompt, signal);
    }
  }

  const translated = JSON.parse(
    response.replace(/^```(?:json)?\s*|\s*```$/g, ""),
  );
  if (
    !Array.isArray(translated) ||
    translated.length !== texts.length ||
    translated.some((item) => typeof item !== "string")
  ) {
    throw new Error("Translation provider returned an invalid batch");
  }
  return translated;
}