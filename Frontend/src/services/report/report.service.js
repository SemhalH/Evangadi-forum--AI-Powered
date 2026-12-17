import { apiClient } from "../core/api.client.js";

export const reportService = {
  async create(payload) {
    const response = await apiClient.post("/api/report", payload);
    return response.data;
  },
  async getMine() {
    const response = await apiClient.get("/api/report/mine");
    return response.data?.data ?? [];
  },
};
