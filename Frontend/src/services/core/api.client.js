import axios from "axios";
import { isPublicPage } from "../../lib/authRedirect.js";

const PUBLIC_AUTH_ENDPOINTS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/verify-email",
  "/api/auth/resend-verification",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
]);

const apiClient = axios.create({
  baseURL: import.meta.env?.VITE_API_BASE_URL || "http://localhost:3777",
  timeout: 10000,
  headers: { "Content-Type": "application/json" },
});

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const url = error.config?.url;
    // These are public: a failure there is an answer for the form, not a lost session.
    const isAuthEndpoint = PUBLIC_AUTH_ENDPOINTS.has(url);

    if (error.response?.status === 401 && !isAuthEndpoint) {
      localStorage.removeItem("token");
      localStorage.removeItem("user");
      // On a public page (such as the landing page) the visitor simply becomes
      // signed out and stays; anywhere else they must sign in again.
      if (!isPublicPage(window.location?.pathname)) {
        window.location.href = "/auth";
      }
    }

    return Promise.reject(error);
  },
);

export { apiClient };
