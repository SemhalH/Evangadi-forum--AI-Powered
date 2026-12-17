import test from "node:test";
import assert from "node:assert/strict";
import {
  avatarSource,
  resolveAvatarUrl,
  roleLabel,
} from "../src/lib/userDisplay.js";
import { mergeSessionUser } from "../src/lib/sessionUser.js";

const API = "http://api.test";

test("roleLabel names each role", () => {
  assert.equal(roleLabel("admin"), "Administrator");
  assert.equal(roleLabel("moderator"), "Moderator");
  assert.equal(roleLabel("user"), "Learner");
  assert.equal(roleLabel(undefined), "Learner");
});

test("resolveAvatarUrl points uploaded avatars at the API server", () => {
  assert.equal(
    resolveAvatarUrl("/uploads/avatars/7/a.png", API),
    "http://api.test/uploads/avatars/7/a.png",
  );
  assert.equal(
    resolveAvatarUrl("https://cdn.example.com/me.png", API),
    "https://cdn.example.com/me.png",
  );
  assert.equal(resolveAvatarUrl(null, API), null);
  assert.equal(resolveAvatarUrl("", API), null);
  assert.equal(resolveAvatarUrl("   ", API), null);
});

test("resolveAvatarUrl falls back to the local API when no base is configured", () => {
  assert.equal(
    resolveAvatarUrl("/uploads/avatars/1/x.webp"),
    "http://localhost:3777/uploads/avatars/1/x.webp",
  );
});

test("avatarSource prefers avatarUrl, then the legacy avatar field, then initials", () => {
  assert.equal(
    avatarSource({ avatarUrl: "/uploads/avatars/2/p.jpg" }, API),
    "http://api.test/uploads/avatars/2/p.jpg",
  );
  assert.equal(
    avatarSource({ avatar: "https://x.example/p.png" }, API),
    "https://x.example/p.png",
  );
  const generated = avatarSource({ firstName: "Abebe", lastName: "Kebede" }, API);
  assert.match(generated, /^https:\/\/ui-avatars\.com\/api\/\?name=Abebe%20Kebede/);
  assert.match(avatarSource(null, API), /name=User/);
});

test("mergeSessionUser keeps the avatar when the live copy leaves it out", () => {
  const stored = { id: 4, firstName: "A", role: "user", avatarUrl: "/uploads/avatars/4/a.png" };
  const live = { id: 4, firstName: "A", role: "moderator" };
  assert.deepEqual(mergeSessionUser(stored, live), {
    id: 4,
    firstName: "A",
    role: "moderator",
    avatarUrl: "/uploads/avatars/4/a.png",
  });
});

test("mergeSessionUser lets the server clear or change the avatar", () => {
  const stored = { id: 4, avatarUrl: "/uploads/avatars/4/a.png" };
  assert.equal(mergeSessionUser(stored, { id: 4, avatarUrl: null }).avatarUrl, null);
  assert.equal(
    mergeSessionUser(stored, { id: 4, avatarUrl: "/uploads/avatars/4/b.png" }).avatarUrl,
    "/uploads/avatars/4/b.png",
  );
});

test("mergeSessionUser never mixes in another account's data", () => {
  const stored = { id: 4, avatarUrl: "/uploads/avatars/4/a.png" };
  const live = { id: 9, firstName: "Other" };
  assert.deepEqual(mergeSessionUser(stored, live), live);
  assert.deepEqual(mergeSessionUser(null, live), live);
  assert.deepEqual(mergeSessionUser(stored, null), stored);
});

test("a removed avatar stays removed even if the legacy avatar field is still stored", () => {
  // Stored after an upload (both fields), then /me reports the picture removed.
  const stored = { id: 4, avatarUrl: "/uploads/avatars/4/a.png", avatar: "/uploads/avatars/4/a.png" };
  const merged = mergeSessionUser(stored, { id: 4, avatarUrl: null });
  assert.match(avatarSource(merged, API), /^https:\/\/ui-avatars\.com\//);
  // Only when avatarUrl is absent does the legacy field count.
  assert.equal(avatarSource({ avatar: "/uploads/avatars/4/a.png" }, API), "http://api.test/uploads/avatars/4/a.png");
});
