import test from "node:test";
import assert from "node:assert/strict";
import {
  externalAvatarUrl,
  hasUploadedAvatar,
  profileUpdatePayload,
  validateProfileForm,
} from "../src/lib/profileForm.js";

const UPLOADED = "/uploads/avatars/7/1700000000000-abc.png";
const form = (overrides = {}) => ({
  firstName: "Abebe",
  lastName: "Kebede",
  avatarUrl: "",
  bio: "",
  ...overrides,
});

test("the Avatar URL field never shows the server path of an uploaded picture", () => {
  assert.equal(externalAvatarUrl(UPLOADED), "");
  assert.equal(externalAvatarUrl(null), "");
  assert.equal(externalAvatarUrl("https://cdn.example.com/me.png"), "https://cdn.example.com/me.png");
  assert.equal(externalAvatarUrl("http://cdn.example.com/me.png"), "http://cdn.example.com/me.png");
  assert.equal(hasUploadedAvatar(UPLOADED), true);
  assert.equal(hasUploadedAvatar("https://cdn.example.com/me.png"), false);
  assert.equal(hasUploadedAvatar(null), false);
});

test("an uploaded picture does not block saving other fields", () => {
  // The field starts empty when the saved picture is an upload.
  const f = form({ avatarUrl: externalAvatarUrl(UPLOADED), bio: "New bio" });
  assert.equal(validateProfileForm(f, UPLOADED), "");
  assert.deepEqual(profileUpdatePayload(f, UPLOADED), {
    firstName: "Abebe",
    lastName: "Kebede",
    bio: "New bio",
  });
});

test("saving names or bio never sends avatarUrl when it was not changed", () => {
  assert.equal("avatarUrl" in profileUpdatePayload(form(), null), false);
  assert.equal("avatarUrl" in profileUpdatePayload(form({ avatarUrl: " https://x.example/a.png " }), "https://x.example/a.png"), false);
});

test("a changed avatar URL is checked and sent", () => {
  const f = form({ avatarUrl: "https://cdn.example.com/me.png" });
  assert.equal(validateProfileForm(f, UPLOADED), "");
  assert.equal(profileUpdatePayload(f, UPLOADED).avatarUrl, "https://cdn.example.com/me.png");
});

test("clearing an external avatar URL sends null", () => {
  assert.equal(profileUpdatePayload(form({ avatarUrl: "  " }), "https://x.example/a.png").avatarUrl, null);
});

test("leaving the field empty keeps an uploaded picture", () => {
  assert.equal("avatarUrl" in profileUpdatePayload(form({ avatarUrl: "" }), UPLOADED), false);
  assert.equal("avatarUrl" in profileUpdatePayload(form({ avatarUrl: "   " }), UPLOADED), false);
});

test("invalid changes are reported with the same messages as before", () => {
  assert.equal(validateProfileForm(form({ firstName: "A" }), null), "First name must be between 2 and 50 characters.");
  assert.equal(validateProfileForm(form({ lastName: "x".repeat(51) }), null), "Last name must be between 2 and 50 characters.");
  assert.equal(validateProfileForm(form({ bio: "x".repeat(501) }), null), "Bio must be 500 characters or fewer.");
  assert.equal(validateProfileForm(form({ avatarUrl: "not a url" }), null), "Enter a valid avatar URL.");
  assert.equal(validateProfileForm(form({ avatarUrl: "ftp://x.example/a.png" }), null), "Avatar must use an HTTP or HTTPS URL.");
  assert.equal(validateProfileForm(form({ avatarUrl: `https://x.example/${"a".repeat(2050)}` }), null), "Avatar URL is too long.");
  // A typed server path is not accepted as a new URL.
  assert.equal(validateProfileForm(form({ avatarUrl: "/uploads/avatars/9/other.png" }), UPLOADED), "Enter a valid avatar URL.");
});

test("the payload matches what the server accepts", () => {
  const p = profileUpdatePayload(form({ firstName: "  Abeba ", bio: "  hi  " }), null);
  assert.deepEqual(p, { firstName: "Abeba", lastName: "Kebede", bio: "hi" });
  assert.equal(profileUpdatePayload(form(), null).bio, null);
});
