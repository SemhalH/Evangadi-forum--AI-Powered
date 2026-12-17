import { apiClient } from "../core/api.client.js";
import { describeChatError } from "./chatErrors.js";

/** Builds the error thrown to the widget: a readable message plus the status. */
const handleError = (error, action) => {
  const status = error?.response?.status ?? null;
  const failure = new Error(
    describeChatError(
      {
        status,
        code: error?.code ?? null,
        serverMessage:
          error?.response?.data?.msg ?? error?.response?.data?.message ?? null,
      },
      action,
    ),
  );
  failure.status = status;
  return failure;
};

export const chatService = {
  async sendMessage({ message, sessionId = null }) {
    try {
      // The server gives up on Gemini after 45 s; this waits a little longer.
      const response = await apiClient.post(
        "/api/chat",
        { message, sessionId },
        { timeout: 60_000 },
      );
      return response.data?.data || {};
    } catch (error) {
      throw handleError(error, "send");
    }
  },

  async getSessions({ includeArchived = false } = {}) {
    try {
      const response = await apiClient.get("/api/chat/sessions", {
        params: { includeArchived },
      });
      const rows = response.data?.data ?? [];
      return Array.isArray(rows) ? rows : [];
    } catch (error) {
      throw handleError(error, "sessions");
    }
  },

  async getMessages(sessionId) {
    try {
      const response = await apiClient.get(
        `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
      );
      const rows = response.data?.data ?? [];
      return Array.isArray(rows) ? rows : [];
    } catch (error) {
      throw handleError(error, "messages");
    }
  },

  // Rename / archive: the API supports them but the widget has no screen for
  // them yet. Kept so a future screen only needs to call it.
  async updateSession(sessionId, payload) {
    try {
      const response = await apiClient.patch(
        `/api/chat/sessions/${encodeURIComponent(sessionId)}`,
        payload,
      );
      return response.data?.data ?? null;
    } catch (error) {
      throw handleError(error, "send");
    }
  },

  async deleteSession(sessionId) {
    try {
      const response = await apiClient.delete(
        `/api/chat/sessions/${encodeURIComponent(sessionId)}`,
      );
      return response.data?.data ?? null;
    } catch (error) {
      throw handleError(error, "delete");
    }
  },
};
