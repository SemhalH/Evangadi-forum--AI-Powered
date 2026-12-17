import { apiClient } from "../core/api.client.js";

export async function translatePost(text, targetLanguage) {
  const response = await apiClient.post(
    "/api/translations",
    { text, targetLanguage },
    { timeout: 30000 },
  );

  return response.data.data;
}

export async function translateTexts(texts, targetLanguage, { signal } = {}) {
  const response = await apiClient.post(
    "/api/translations",
    { texts, targetLanguage },
    { timeout: 180000, signal },
  );
  return response.data.data.translatedTexts;
}