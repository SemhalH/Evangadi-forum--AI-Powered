import { apiClient } from "../core/api.client.js";

function handleProfileError(error, fallback) {
  if (!error.response) {
    return new Error(
      error.code === "ECONNABORTED"
        ? "Request timed out. Please try again."
        : "Unable to connect to server. Please check your internet connection.",
    );
  }
  return new Error(
    error.response.data?.msg || error.response.data?.message || fallback,
  );
}

async function getProfile() {
  try {
    const response = await apiClient.get("/api/profile");
    return response.data;
  } catch (error) {
    throw handleProfileError(error, "Unable to load your profile.");
  }
}

async function updateProfile(payload) {
  try {
    const response = await apiClient.patch("/api/profile", payload);
    return response.data;
  } catch (error) {
    throw handleProfileError(error, "Unable to update your profile.");
  }
}

async function uploadAvatar(fileOrForm) {
  try {
    const form =
      fileOrForm instanceof FormData
        ? fileOrForm
        : (() => {
            const nextForm = new FormData();
            nextForm.append("avatar", fileOrForm);
            return nextForm;
          })();
    const response = await apiClient.post("/api/profile/avatar", form, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data;
  } catch (error) {
    throw handleProfileError(error, "Unable to upload your profile picture.");
  }
}

async function removeAvatar() {
  try {
    const response = await apiClient.delete("/api/profile/avatar");
    return response.data;
  } catch (error) {
    throw handleProfileError(error, "Unable to remove your profile picture.");
  }
}

export const profileService = {
  getProfile,
  updateProfile,
  uploadAvatar,
  removeAvatar,
};
