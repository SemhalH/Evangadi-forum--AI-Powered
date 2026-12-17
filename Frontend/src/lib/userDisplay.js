// How a signed-in user is shown in the sidebar, navbar and profile page:
// avatar address and role label. Kept here so the three places agree and
// can be tested without rendering.

const DEFAULT_API_BASE_URL = "http://localhost:3777";

/**
 * Uploaded avatars are stored as server paths ("/uploads/avatars/…"), which
 * are served by the API, not the frontend; full URLs are used as they are.
 */
export function resolveAvatarUrl(
  url,
  apiBaseUrl = import.meta.env?.VITE_API_BASE_URL || DEFAULT_API_BASE_URL,
) {
  if (typeof url !== "string" || !url.trim()) return null;
  return url.startsWith("/") ? `${apiBaseUrl}${url}` : url;
}

/**
 * The user's avatar, or a generated picture from their initials. When the
 * user has an `avatarUrl` key, it decides (null = removed); the older `avatar`
 * field is only used when that key is missing.
 */
export function avatarSource(user, apiBaseUrl) {
  const picture =
    user && Object.hasOwn(user, "avatarUrl") ? user.avatarUrl : user?.avatar;
  return (
    resolveAvatarUrl(picture, apiBaseUrl) ||
    `https://ui-avatars.com/api/?name=${encodeURIComponent(
      `${user?.firstName || "User"} ${user?.lastName || ""}`.trim(),
    )}&background=random`
  );
}

/** The role as people read it. */
export function roleLabel(role) {
  if (role === "admin") return "Administrator";
  if (role === "moderator") return "Moderator";
  return "Learner";
}
