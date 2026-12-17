import { useState } from "react";
import ReactMarkdown from "react-markdown";
import { translatePost } from "../../services/translation/translation.service.js";
import styles from "./TranslatePost.module.css";

const LANGUAGES = [
  { code: "am", label: "Amharic" },
  { code: "om", label: "Afaan Oromo" },
  { code: "en", label: "English" },
];

export default function TranslatePost({ title, text }) {
  const [targetLanguage, setTargetLanguage] = useState("am");
  const [translation, setTranslation] = useState(null);
  const [showTranslation, setShowTranslation] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // The title (questions only) is translated together with the body.
  const source = title ? `# ${title}\n\n${text}` : text;

  // A saved translation counts only for this exact text and selected language,
  // so it is dropped from view after an edit or a language change.
  const hasTranslation =
    translation?.source === source &&
    translation.targetLanguage === targetLanguage;

  async function handleTranslate() {
    if (hasTranslation) {
      setShowTranslation(true);
      return;
    }

    setLoading(true);
    setError("");

    try {
      const result = await translatePost(source, targetLanguage);
      setTranslation({ ...result, targetLanguage, source });
      setShowTranslation(true);
    }  catch (error) {
  console.error("Translation request failed:", error);

  setError(
    error.response?.data?.msg ||
    `Translation request failed (${error.response?.status || "network error"}).`,
  );

    } finally {
      setLoading(false);
    }
  }

  return (
    <section className={styles.wrapper}>
      <div className={styles.controls}>
        <label>
          Translate to{" "}
          <select
            value={targetLanguage}
            onChange={(event) => {
              setTargetLanguage(event.target.value);
              setShowTranslation(false);
            }}
            disabled={loading}
          >
            {LANGUAGES.map((language) => (
              <option key={language.code} value={language.code}>
                {language.label}
              </option>
            ))}
          </select>
        </label>

        <button type="button" onClick={handleTranslate} disabled={loading}>
          {loading ? "Translating…" : "Translate"}
        </button>

        {hasTranslation && (
          <button
            type="button"
            onClick={() => setShowTranslation((visible) => !visible)}
          >
            {showTranslation ? "Show original" : "Show translation"}
          </button>
        )}
      </div>

      {error && <p className={styles.error}>{error}</p>}

      {showTranslation && hasTranslation && (
        <div className={styles.translation} aria-live="polite">
          <p className={styles.label}>
            Machine translated ·{" "}
            {
              LANGUAGES.find(
                (language) => language.code === translation.targetLanguage,
              )?.label
            }
          </p>
          <div className={styles.text}>
            {/* h3: the page already has its own h1 */}
            <ReactMarkdown components={{ h1: "h3" }}>
              {translation.translatedText}
            </ReactMarkdown>
          </div>
        </div>
      )}
    </section>
  );
}
