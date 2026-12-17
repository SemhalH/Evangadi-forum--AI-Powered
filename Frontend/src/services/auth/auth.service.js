import { apiClient } from "../core/api.client.js";
import { describeAuthFailure, failureFromAxiosError } from "./authErrors.js";

async function login(credentials) {
  try {
    const response = await apiClient.post("/api/auth/login", credentials);
    const { user, token } = response.data;

    localStorage.setItem("token", token);
    localStorage.setItem("user", JSON.stringify(user));

    return { user, token };
  } catch (error) {
    throw handleAuthError(error, "login");
  }
}

async function register(userData) {
  try {
    const response = await apiClient.post("/api/auth/register", userData);
    return {
      user: response.data.user,
      // false means the account exists but the email could not be sent.
      verificationEmailSent: response.data.verificationEmailSent !== false,
    };
  } catch (error) {
    throw handleAuthError(error, "register");
  }
}

// Success bodies carry their text in `message`; error bodies use `msg`.
const successMessage = (data) =>
  typeof data?.message === "string" ? data.message : "";

// The four calls below send one-time tokens or new passwords in the request
// body. Errors are rebuilt by handleAuthError so no part of the request (and
// so no token or password) is ever carried in the error that is thrown.

async function verifyEmail(token) {
  try {
    const response = await apiClient.post("/api/auth/verify-email", { token });
    return { message: successMessage(response.data) };
  } catch (error) {
    throw handleAuthError(error, "verify");
  }
}

async function resendVerification(email) {
  try {
    const response = await apiClient.post("/api/auth/resend-verification", { email });
    return { message: successMessage(response.data) };
  } catch (error) {
    throw handleAuthError(error, "resend");
  }
}

async function forgotPassword(email) {
  try {
    const response = await apiClient.post("/api/auth/forgot-password", { email });
    return { message: successMessage(response.data) };
  } catch (error) {
    throw handleAuthError(error, "forgot");
  }
}

async function resetPassword({ token, password }) {
  try {
    const response = await apiClient.post("/api/auth/reset-password", { token, password });
    // The reset ends every session the account had, including one saved here.
    logout();
    return { message: successMessage(response.data) };
  } catch (error) {
    throw handleAuthError(error, "reset");
  }
}

async function getCurrentUser() {
  try {
    const response = await apiClient.get("/api/auth/me");
    return response.data?.user ?? null;
  } catch (error) {
    throw handleAuthError(error);
  }
}

function getStoredToken() {
  return localStorage.getItem("token");
}

function getStoredUser() {
  const storedUser = localStorage.getItem("user");

  if (!storedUser) return null;

  try {
    return JSON.parse(storedUser);
  } catch {
    localStorage.removeItem("user");
    return null;
  }
}

function logout() {
  localStorage.removeItem("token");
  localStorage.removeItem("user");
}

function isAuthenticated() {
  return Boolean(getStoredToken());
}

/**
 * Builds the error the pages receive. Besides `message` it carries `kind`
 * (what sort of failure), `code` and `status` so a page can react, for
 * example by offering "resend the link" when `kind` is "unverified".
 */
function handleAuthError(error, action = "login") {
  const failure = failureFromAxiosError(error);
  const { message, kind } = describeAuthFailure(failure, action);
  return Object.assign(new Error(message), {
    kind,
    status: failure.status,
    code: failure.code,
  });
}

export const authService = {
  login,
  register,
  verifyEmail,
  resendVerification,
  forgotPassword,
  resetPassword,
  getCurrentUser,
  getStoredToken,
  getStoredUser,
  logout,
  isAuthenticated,
};
