import { apiClient } from "../core/api.client.js";

const unwrap = (response, fallback) => response.data?.data ?? fallback;

// Paginated lists: the rows plus the page information (`meta`).
const unwrapPage = (response) => ({
  data: response.data?.data ?? [],
  meta: response.data?.meta ?? null,
});

export const adminService = {
  async getOverview() {
    return unwrap(await apiClient.get("/api/admin/overview"), null);
  },
  /** @param {{ page?: number, limit?: number, search?: string }} [params] */
  async getUsers(params = {}) {
    return unwrapPage(await apiClient.get("/api/admin/users", { params }));
  },
  async getUserDetail(userId, params = {}) {
    return unwrap(
      await apiClient.get(`/api/admin/users/${userId}`, { params }),
      null,
    );
  },
  async updateUserRole(userId, role) {
    return unwrap(
      await apiClient.patch(`/api/admin/users/${userId}/role`, { role }),
      null,
    );
  },
  async updateUserAccountState(userId, payload) {
    return unwrap(
      await apiClient.patch(
        `/api/admin/users/${userId}/account-state`,
        payload,
      ),
      null,
    );
  },
  async getQuestions(params = {}) {
    return unwrapPage(await apiClient.get("/api/admin/questions", { params }));
  },
  async getAnswers(params = {}) {
    return unwrapPage(await apiClient.get("/api/admin/answers", { params }));
  },
  async moderateQuestion(questionId, payload) {
    return unwrap(
      await apiClient.patch(
        `/api/admin/questions/${questionId}/moderation`,
        payload,
      ),
      null,
    );
  },
  async moderateAnswer(answerId, payload) {
    return unwrap(
      await apiClient.patch(
        `/api/admin/answers/${answerId}/moderation`,
        payload,
      ),
      null,
    );
  },
  /** Every user's documents (administrators only). */
  async getDocuments(params = {}) {
    return unwrapPage(await apiClient.get("/api/admin/documents", { params }));
  },
  async getAuditLogs(params = {}) {
    return unwrapPage(await apiClient.get("/api/admin/audit-logs", { params }));
  },
  async getReports(params = {}) {
    return unwrapPage(await apiClient.get("/api/admin/reports", { params }));
  },
  async reviewReport(reportId, payload) {
    return unwrap(
      await apiClient.patch(`/api/admin/reports/${reportId}/review`, payload),
      null,
    );
  },
  /** Gives up a claim: the report goes back to pending. */
  async releaseReport(reportId, payload = {}) {
    return unwrap(
      await apiClient.patch(`/api/admin/reports/${reportId}/release`, payload),
      null,
    );
  },
  async deleteQuestion(questionId, payload = {}) {
    return unwrap(
      await apiClient.delete(`/api/admin/questions/${questionId}`, {
        data: payload,
      }),
      null,
    );
  },
  async deleteAnswer(answerId, payload = {}) {
    return unwrap(
      await apiClient.delete(`/api/admin/answers/${answerId}`, {
        data: payload,
      }),
      null,
    );
  },
};
