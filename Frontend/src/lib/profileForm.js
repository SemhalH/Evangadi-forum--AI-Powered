// The profile edit form: checks and the PATCH /api/profile body.
//
// The Avatar URL field is only for a picture on the web. An uploaded picture
// is saved as a server path ("/uploads/avatars/…"), which is never shown in
// the field: it starts empty then, and leaving it empty keeps the upload.
// Only a changed field is checked and sent, so saving a name or bio never
// rejects or replaces the current picture.

/** The saved picture as the field shows it: external URLs only. */
export function externalAvatarUrl(savedAvatarUrl) {
  const saved = (savedAvatarUrl || "").trim();
  return /^https?:\/\//i.test(saved) ? saved : "";
}

/** Whether the saved picture is an uploaded file (a server path). */
export function hasUploadedAvatar(savedAvatarUrl) {
  return Boolean(savedAvatarUrl) && !externalAvatarUrl(savedAvatarUrl);
}

const sameAvatar = (formValue, savedAvatarUrl) =>
  (formValue || "").trim() === externalAvatarUrl(savedAvatarUrl);

/** The first problem with the form, or "" when it can be saved. */
export function validateProfileForm(form, savedAvatarUrl) {
  if (form.firstName.trim().length < 2 || form.firstName.trim().length > 50)
    return "First name must be between 2 and 50 characters.";
  if (form.lastName.trim().length < 2 || form.lastName.trim().length > 50)
    return "Last name must be between 2 and 50 characters.";
  if (form.bio.length > 500) return "Bio must be 500 characters or fewer.";
  const avatar = form.avatarUrl.trim();
  if (avatar && !sameAvatar(avatar, savedAvatarUrl)) {
    try {
      const url = new URL(avatar);
      if (url.protocol !== "http:" && url.protocol !== "https:")
        return "Avatar must use an HTTP or HTTPS URL.";
      if (avatar.length > 2048) return "Avatar URL is too long.";
    } catch {
      return "Enter a valid avatar URL.";
    }
  }
  return "";
}

/** The PATCH body: avatarUrl only when it was changed (cleared = null). */
export function profileUpdatePayload(form, savedAvatarUrl) {
  const payload = {
    firstName: form.firstName.trim(),
    lastName: form.lastName.trim(),
    bio: form.bio.trim() || null,
  };
  if (!sameAvatar(form.avatarUrl, savedAvatarUrl))
    payload.avatarUrl = form.avatarUrl.trim() || null;
  return payload;
}
