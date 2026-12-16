import {
  isSupportedLanguage,
  translateText,
  translateTexts,
} from "../service/translation.service.js";

const MAX_TEXT_LENGTH = 12_000;

export async function createTranslation(req, res, next) {
  try {
    const { text, texts, targetLanguage } = req.body ?? {};

    if (Array.isArray(texts)) {
      if (
        !texts.length ||
        texts.length > 80 ||
        texts.some((item) => typeof item !== "string" || !item.trim()) ||
        texts.reduce((total, item) => total + item.length, 0) > MAX_TEXT_LENGTH
      ) {
        return res
          .status(400)
          .json({
            msg: "texts must contain 1 to 80 non-empty strings totaling 12,000 characters or fewer",
          });
      }
      if (!isSupportedLanguage(targetLanguage)) {
        return res
          .status(400)
          .json({ msg: "targetLanguage must be one of: en, am, om" });
      }
      const translatedTexts = await translateTexts(texts, targetLanguage);
      return res
        .status(200)
        .json({
          data: { translatedTexts, targetLanguage, machineTranslated: true },
        });
    }

    if (typeof text !== "string" || !text.trim()) {
      return res.status(400).json({
        msg: "text is required",
      });
    }

    if (text.length > MAX_TEXT_LENGTH) {
      return res.status(400).json({
        msg: `text must be ${MAX_TEXT_LENGTH} characters or fewer`,
      });
    }

    if (!isSupportedLanguage(targetLanguage)) {
      return res.status(400).json({
        msg: "targetLanguage must be one of: en, am, om",
      });
    }

    const translatedText = await translateText(text, targetLanguage);

    return res.status(200).json({
      data: {
        translatedText,
        targetLanguage,
        machineTranslated: true,
      },
    });
  } catch (error) {
    
    console.error("Translation failed:", error.message);

    return res.status(503).json({
      msg: "Translation is temporarily unavailable",
    });
  }
}
