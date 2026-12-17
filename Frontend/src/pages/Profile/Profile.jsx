import { useEffect, useState, useRef } from "react";
import { Link } from "react-router-dom";
import {
  Camera,
  MessageSquare,
  Pencil,
  Save,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import { profileService } from "../../services/profile/profile.service.js";
import { timeAgo } from "../../lib/utils";
import { avatarSource } from "../../lib/userDisplay.js";
import {
  externalAvatarUrl,
  hasUploadedAvatar,
  profileUpdatePayload,
  validateProfileForm,
} from "../../lib/profileForm.js";
import styles from "./Profile.module.css";

function getExcerpt(content) {
  return typeof content === "string" ? content.replace(/\s+/g, " ").trim() : "";
}


export default function Profile() {
  const { user, updateUser } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [tab, setTab] = useState("questions");
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    avatarUrl: "",
    bio: "",
  });
  const [selectedAvatar, setSelectedAvatar] = useState(null);
  const [avatarPreview, setAvatarPreview] = useState("");
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const filePickerRef = useRef();

  useEffect(() => {
    let active = true;
    profileService
      .getProfile()
      .then((result) => {
        if (!active) return;
        setData(result);
        setForm({
          firstName: result.profile.firstName || "",
          lastName: result.profile.lastName || "",
          avatarUrl: externalAvatarUrl(result.profile.avatarUrl),
          bio: result.profile.bio || "",
        });
      })
      .catch((loadError) => active && setError(loadError.message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [user?.id]);

  // An uploaded picture is a server path, not a URL: it is only checked and
  // sent when the field was changed (see profileForm.js).
  const validate = () => validateProfileForm(form, data?.profile.avatarUrl);

  const save = async (event) => {
    event.preventDefault();
    setError("");
    setSuccess("");
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    setSaving(true);
    try {
      const result = await profileService.updateProfile(
        profileUpdatePayload(form, data?.profile.avatarUrl),
      );
      setData(result);
      const profile = result.profile;
      updateUser({
        ...user,
        firstName: profile.firstName,
        lastName: profile.lastName,
        avatarUrl: profile.avatarUrl,
        avatar: profile.avatarUrl,
        bio: profile.bio,
      });
      setEditing(false);
      setSuccess("Profile updated successfully.");
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const removeAvatar = async () => {
    setUploadingAvatar(true);
    setError("");
    setSuccess("");
    try {
      cancelAvatar();
      const result = await profileService.removeAvatar();
      setData(result);
      const profile = result.profile;
      updateUser({
        ...user,
        firstName: profile.firstName,
        lastName: profile.lastName,
        avatarUrl: null,
        avatar: null,
        bio: profile.bio,
      });
      setForm((current) => ({ ...current, avatarUrl: "" }));
      setSuccess("Profile picture removed.");
    } catch (removeError) {
      setError(removeError.message);
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleAvatarUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      return setError("Selected file is not an image.");
    }
    if (file.size > 5 * 1024 * 1024) {
      return setError("Image file size must be 5MB or smaller.");
    }
    setError("");
    setSuccess("");
    setUploadingAvatar(true);
    try {
      const formData = new FormData();
      formData.append("avatar", file);
      const result = await profileService.uploadAvatar(formData);
      setData(result);
      const profile = result.profile;
      updateUser({
        ...user,
        firstName: profile.firstName,
        lastName: profile.lastName,
        avatarUrl: profile.avatarUrl,
        avatar: profile.avatarUrl,
        bio: profile.bio,
      });
      setForm((current) => ({
        ...current,
        avatarUrl: externalAvatarUrl(profile.avatarUrl),
      }));
      setSuccess("Profile picture updated.");
    } catch (uploadError) {
      setError(uploadError.message);
    } finally {
      setUploadingAvatar(false);
    }
  };

  const cancelAvatar = () => {
    setSelectedAvatar(null);
    setAvatarPreview("");
  };

  const saveAvatar = async () => {
    if (!selectedAvatar) return;
    setUploadingAvatar(true);
    setError("");
    setSuccess("");
    try {
      const formData = new FormData();
      formData.append("avatar", selectedAvatar);
      const result = await profileService.uploadAvatar(formData);
      setData(result);
      const profile = result.profile;
      updateUser({
        ...user,
        firstName: profile.firstName,
        lastName: profile.lastName,
        avatarUrl: profile.avatarUrl,
        avatar: profile.avatarUrl,
        bio: profile.bio,
      });
      setForm((current) => ({
        ...current,
        avatarUrl: externalAvatarUrl(profile.avatarUrl),
      }));
      setSuccess("Profile picture updated.");
      setSelectedAvatar(null);
      setAvatarPreview("");
    } catch (uploadError) {
      setError(uploadError.message);
    } finally {
      setUploadingAvatar(false);
    }
  };

  if (loading)
    return (
      <div className={styles.profile__state} role="status">
        Loading profile…
      </div>
    );
  if (!data)
    return (
      <div className={styles.profile__stateError} role="alert">
        {error || "Unable to load your profile."}
      </div>
    );

  const profile = data.profile;
  const avatar = avatarSource(profile);

  return (
    <div className={styles.profile}>
      {error && (
        <div className={styles.profile__alertError} role="alert">
          {error}
        </div>
      )}
      {success && (
        <div className={styles.profile__alertSuccess} role="status">
          {success}
        </div>
      )}

      <section className={styles.profile__hero}>
        <div className={styles.profile__avatarWrap}>
          <img
            className={styles.profile__avatar}
            src={avatarPreview || avatar}
            alt={`${profile.firstName} ${profile.lastName}`}
            referrerPolicy="no-referrer"
          />
          <button
            type="button"
            className={styles.profile__cameraButton}
            onClick={() => filePickerRef.current?.click()}
            aria-label="Change profile picture"
            title="Change profile picture"
            disabled={uploadingAvatar}
          >
            {uploadingAvatar ? (
              <span className={styles.profile__spinner} />
            ) : (
              <Camera size={17} />
            )}
          </button>
          <input
            ref={filePickerRef}
            className={styles.profile__fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
            onChange={handleAvatarUpload}
          />
        </div>

        {selectedAvatar && (
          <div
            className={styles.profile__avatarPreview}
            role="dialog"
            aria-label="Preview profile picture"
          >
            <div>
              <strong>Preview profile picture</strong>
              <button
                type="button"
                onClick={cancelAvatar}
                aria-label="Close preview"
              >
                <X size={17} />
              </button>
            </div>
            <img src={avatarPreview} alt="Selected profile preview" />
            <div className={styles.profile__avatarPreviewActions}>
              <button
                type="button"
                onClick={cancelAvatar}
                disabled={uploadingAvatar}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveAvatar}
                disabled={uploadingAvatar}
              >
                <Save size={15} /> {uploadingAvatar ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        )}

        {profile.avatarUrl && !selectedAvatar && (
          <button
            type="button"
            className={styles.profile__removeAvatar}
            onClick={removeAvatar}
            disabled={uploadingAvatar}
          >
            <Trash2 size={15} /> Remove picture
          </button>
        )}

        <div className={styles.profile__identity}>
          <p className={styles.profile__eyebrow}>Your profile</p>
          <h1>
            {profile.firstName} {profile.lastName}
          </h1>
          <p className={styles.profile__bio}>
            {profile.bio || "No bio added yet."}
          </p>
        </div>
        <button
          type="button"
          className={styles.profile__editButton}
          onClick={() => {
            setEditing((value) => !value);
            setError("");
            setSuccess("");
          }}
        >
          <Pencil size={16} /> {editing ? "Cancel" : "Edit profile"}
        </button>
      </section>

      {editing && (
        <form className={styles.profile__form} onSubmit={save}>
          <div className={styles.profile__fields}>
            <label>
              First name
              <input
                value={form.firstName}
                maxLength={50}
                onChange={(event) =>
                  setForm({ ...form, firstName: event.target.value })
                }
              />
            </label>
            <label>
              Last name
              <input
                value={form.lastName}
                maxLength={50}
                onChange={(event) =>
                  setForm({ ...form, lastName: event.target.value })
                }
              />
            </label>
          </div>
          <label>
            Avatar URL
            {/* For a picture on the web only. An uploaded picture's server
                path is never shown here (see profileForm.js); leaving the
                field empty keeps it. validateProfileForm checks real changes. */}
            <input
              type="text"
              inputMode="url"
              value={form.avatarUrl}
              maxLength={2048}
              placeholder="https://example.com/avatar.jpg"
              aria-describedby={
                hasUploadedAvatar(data?.profile.avatarUrl)
                  ? "profile-avatar-url-hint"
                  : undefined
              }
              onChange={(event) =>
                setForm({ ...form, avatarUrl: event.target.value })
              }
            />
            {hasUploadedAvatar(data?.profile.avatarUrl) && (
              <small id="profile-avatar-url-hint">
                You are using an uploaded picture. Leave this empty to keep
                it, or enter an image link to use that instead.
              </small>
            )}
          </label>
          {avatarPreview && (
            <div className={styles.profile__avatarPreview}>
              <img
                src={avatarPreview}
                alt="Avatar preview"
                className={styles.profile__avatarImage}
              />
              <button
                type="button"
                className={styles.profile__avatarRemove}
                onClick={() => setForm({ ...form, avatarUrl: "" })}
                title="Remove image"
              >
                <X size={16} />
              </button>
            </div>
          )}
          <label className={styles.profile__bioField}>
            Bio
            <textarea
              value={form.bio}
              maxLength={500}
              rows={4}
              placeholder="Tell the community about yourself"
              onChange={(event) =>
                setForm({ ...form, bio: event.target.value })
              }
            />
            <span>{form.bio.length}/500</span>
          </label>
          <button
            type="submit"
            className={styles.profile__saveButton}
            disabled={saving}
          >
            <Save size={16} /> {saving ? "Saving…" : "Save changes"}
          </button>
        </form>
      )}

      <section
        className={styles.profile__stats}
        aria-label="Profile statistics"
      >
        <div>
          <strong>{data.stats.questions}</strong>
          <span>Questions</span>
        </div>
        <div>
          <strong>{data.stats.answers}</strong>
          <span>Answers</span>
        </div>
      </section>

      <section className={styles.profile__content}>
        <div
          className={styles.profile__tabs}
          role="tablist"
          aria-label="Profile activity"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "questions"}
            className={tab === "questions" ? styles.profile__tabActive : ""}
            onClick={() => setTab("questions")}
          >
            Questions
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "answers"}
            className={tab === "answers" ? styles.profile__tabActive : ""}
            onClick={() => setTab("answers")}
          >
            Answers
          </button>
        </div>

        {tab === "questions" ? (
          data.questions.length ? (
            <ul className={styles.profile__list}>
              {data.questions.map((question) => (
                <li key={question.id}>
                  <Link
                    to={`/question/${encodeURIComponent(question.questionHash)}`}
                    className={styles.profile__item}
                  >
                    <span className={styles.profile__itemIcon}>
                      <UserRound size={17} />
                    </span>
                    <span>
                      <strong>{question.title}</strong>
                      <small>
                        {getExcerpt(question.content).slice(0, 180)}
                        {getExcerpt(question.content).length > 180 ? "…" : ""}
                      </small>
                      <em>
                        <MessageSquare size={13} /> {question.answerCount}{" "}
                        replies · {timeAgo(question.createdAt)}
                      </em>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className={styles.profile__empty}>
              You have not posted any questions yet.
            </div>
          )
        ) : data.answers.length ? (
          <ul className={styles.profile__list}>
            {data.answers.map((answer) => (
              <li key={answer.id}>
                <Link
                  to={`/question/${encodeURIComponent(answer.question.questionHash)}`}
                  className={styles.profile__item}
                >
                  <span className={styles.profile__itemIcon}>
                    <MessageSquare size={17} />
                  </span>
                  <span>
                    <strong>{answer.question.title}</strong>
                    <small>
                      {getExcerpt(answer.content).slice(0, 180)}
                      {getExcerpt(answer.content).length > 180 ? "…" : ""}
                    </small>
                    <em>{timeAgo(answer.createdAt)}</em>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className={styles.profile__empty}>
            You have not submitted any answers yet.
          </div>
        )}
      </section>
    </div>
  );
}
