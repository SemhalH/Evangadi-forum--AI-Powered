// Profile management: GET/PATCH /api/profile and the avatar upload/removal,
// through the real routes, validation, upload middleware and services. The
// database is an in-memory stand-in; avatars are written to a temporary folder
// (AVATAR_UPLOAD_DIR) that is removed afterwards.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

process.env.JWT_SECRET ||= "profile-test-secret";
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "profile-test-"));
const AVATAR_DIR = path.join(TEMP_ROOT, "avatars");
process.env.AVATAR_UPLOAD_DIR = AVATAR_DIR;

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { AVATAR_PUBLIC_PATH, AVATAR_MAX_BYTES, ONLY_IMAGE_MESSAGE, INVALID_IMAGE_MESSAGE, avatarStatic } =
  await import("../src/api/profile/avatar.upload.config.js");
const { withActiveAccount } = await import("../test-support/active-account.js");
const jwt = (await import("jsonwebtoken")).default;

// The same mounts as index.js: the API and the public avatar folder only.
const app = express();
app.use(express.json());
app.use("/api", mainRouter);
app.use(AVATAR_PUBLIC_PATH, avatarStatic());
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;

const originalExecute = db.execute;
after(async () => {
  db.execute = originalExecute;
  await new Promise((resolve) => server.close(resolve));
  await db.end();
  fs.rmSync(TEMP_ROOT, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// In-memory users table
// ---------------------------------------------------------------------------

const USER = 7;
let users;
let statements;

const normalize = (sql) => String(sql).replace(/\s+/g, " ").trim();

const fakeExecute = async (rawSql, params = []) => {
  const sql = normalize(rawSql);
  statements.push(sql);
  const user = users.get(Number(params.at(-1)));

  if (sql.startsWith("SELECT user_id, first_name, last_name, role, account_status, email_verified_at, avatar_url, bio, created_at FROM users"))
    return [user ? [{ ...user }] : []];
  if (sql === "SELECT COUNT(*) AS total FROM users WHERE avatar_url = ?")
    return [[{ total: [...users.values()].filter((row) => row.avatar_url === params[0]).length }]];
  if (sql.startsWith("SELECT avatar_url FROM users"))
    return [user ? [{ avatar_url: user.avatar_url }] : []];
  if (sql.startsWith("SELECT COUNT(*) AS total FROM questions")) return [[{ total: 2 }]];
  if (sql.startsWith("SELECT COUNT(*) AS total FROM answers")) return [[{ total: 1 }]];
  if (sql.includes("FROM questions q WHERE q.user_id"))
    return [[{ id: 11, questionHash: "h11", title: "Q", content: "body", createdAt: new Date(0), answerCount: 3 }]];
  if (sql.includes("FROM answers a JOIN questions q"))
    return [[{ id: 21, content: "A", createdAt: new Date(0), questionId: 11, questionHash: "h11", questionTitle: "Q" }]];
  if (sql === "UPDATE users SET avatar_url = NULL WHERE user_id = ?") {
    user.avatar_url = null;
    return [{ affectedRows: 1 }];
  }
  const update = sql.match(/^UPDATE users SET (.+) WHERE user_id = \?$/);
  if (update) {
    const columns = update[1].split(",").map((part) => part.split("=")[0].trim());
    columns.forEach((column, i) => {
      user[column] = params[i];
    });
    return [{ affectedRows: 1 }];
  }
  throw new Error(`Unexpected SQL in profile test: ${sql}`);
};

beforeEach(() => {
  statements = [];
  users = new Map([
    [
      USER,
      {
        user_id: USER,
        first_name: "Abebe",
        last_name: "Kebede",
        role: "user",
        account_status: "active",
        email_verified_at: new Date(0),
        avatar_url: null,
        bio: null,
        created_at: new Date(0),
      },
    ],
  ]);
  db.execute = withActiveAccount(fakeExecute);
  fs.rmSync(AVATAR_DIR, { recursive: true, force: true });
});

const token = jwt.sign(
  { id: USER, firstName: "Abebe", lastName: "Kebede", email: "a@example.test", role: "user", accountStatus: "active", tokenVersion: 0 },
  process.env.JWT_SECRET,
  { expiresIn: "1h" },
);

const call = async (method, url, { body, form, auth = true } = {}) => {
  const headers = {};
  if (auth) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + url, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON (static files)
  }
  return { status: res.status, json, text, headers: res.headers };
};

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

const uploadForm = (bytes, name, type) => {
  const form = new FormData();
  form.append("avatar", new Blob([bytes], { type }), name);
  return form;
};

const storedAvatarFiles = () => {
  const dir = path.join(AVATAR_DIR, String(USER));
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

// ---------------------------------------------------------------------------
// Retrieval
// ---------------------------------------------------------------------------

test("GET /api/profile requires a signed-in user", async () => {
  const res = await call("GET", "/api/profile", { auth: false });
  assert.equal(res.status, 401);
});

test("GET /api/profile returns the profile, stats and visible activity", async () => {
  const res = await call("GET", "/api/profile");
  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);
  assert.deepEqual(res.json.profile, {
    id: USER,
    firstName: "Abebe",
    lastName: "Kebede",
    avatarUrl: null,
    bio: "",
    role: "user",
    accountStatus: "active",
    emailVerified: true,
    memberSince: new Date(0).toISOString(),
  });
  assert.deepEqual(res.json.stats, { questions: 2, answers: 1 });
  assert.equal(res.json.questions[0].answerCount, 3);
  assert.deepEqual(res.json.answers[0].question, { id: 11, questionHash: "h11", title: "Q" });
  // Hidden or removed content is never counted or listed.
  for (const fragment of ["COUNT(*) AS total FROM questions", "COUNT(*) AS total FROM answers", "FROM questions q WHERE", "FROM answers a JOIN"]) {
    const sql = statements.find((s) => s.includes(fragment));
    assert.match(sql, /moderation_status = 'visible' AND (q\.|a\.)?is_deleted = FALSE/, fragment);
  }
});

// ---------------------------------------------------------------------------
// Updating and validation
// ---------------------------------------------------------------------------

test("PATCH /api/profile updates names and bio (trimmed) and returns the new profile", async () => {
  const res = await call("PATCH", "/api/profile", {
    body: { firstName: "  Abeba ", lastName: "Tadesse", bio: "  Learning React. " },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.profile.firstName, "Abeba");
  assert.equal(res.json.profile.lastName, "Tadesse");
  assert.equal(res.json.profile.bio, "Learning React.");
  assert.equal(users.get(USER).first_name, "Abeba");
});

test("PATCH /api/profile accepts an https avatar URL and clears it with null", async () => {
  let res = await call("PATCH", "/api/profile", { body: { avatarUrl: "https://cdn.example.com/me.png" } });
  assert.equal(res.status, 200);
  assert.equal(res.json.profile.avatarUrl, "https://cdn.example.com/me.png");
  res = await call("PATCH", "/api/profile", { body: { avatarUrl: null } });
  assert.equal(res.status, 200);
  assert.equal(res.json.profile.avatarUrl, null);
});

test("PATCH /api/profile rejects invalid input without touching the database", async () => {
  const cases = [
    [{}, /at least one profile field/i],
    [{ email: "x@example.test" }, /at least one profile field/i],
    [{ firstName: "A" }, /First name must be between 2 and 50/],
    [{ lastName: "x".repeat(51) }, /Last name must be between 2 and 50/],
    [{ firstName: 42 }, /First name must be a string/],
    [{ bio: "x".repeat(501) }, /Bio must be 500 characters or fewer/],
    [{ avatarUrl: "javascript:alert(1)" }, /valid HTTP or HTTPS URL/],
    [{ avatarUrl: "ftp://example.com/a.png" }, /valid HTTP or HTTPS URL/],
    [{ avatarUrl: `https://e.com/${"a".repeat(2050)}` }, /valid HTTP or HTTPS URL/],
  ];
  for (const [body, message] of cases) {
    statements = [];
    const res = await call("PATCH", "/api/profile", { body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(JSON.stringify(res.json), message, JSON.stringify(body));
    assert.equal(statements.filter((s) => s.startsWith("UPDATE")).length, 0);
  }
});

test("PATCH /api/profile ignores fields that are not profile fields", async () => {
  const res = await call("PATCH", "/api/profile", { body: { bio: "hi", role: "admin", email: "x@y.z" } });
  assert.equal(res.status, 200);
  const update = statements.find((s) => s.startsWith("UPDATE users SET"));
  assert.equal(update, "UPDATE users SET bio = ? WHERE user_id = ?");
  assert.equal(users.get(USER).role, "user");
});

// ---------------------------------------------------------------------------
// Avatar upload and removal
// ---------------------------------------------------------------------------

test("uploading a PNG stores it, saves its public URL and serves it", async () => {
  const res = await call("POST", "/api/profile/avatar", { form: uploadForm(PNG, "me.png", "image/png") });
  assert.equal(res.status, 200, res.text);
  const url = res.json.profile.avatarUrl;
  assert.match(url, new RegExp(`^/uploads/avatars/${USER}/\\d+-[0-9a-f]{24}\\.png$`));
  assert.equal(users.get(USER).avatar_url, url);
  assert.equal(storedAvatarFiles().length, 1);

  const served = await call("GET", url, { auth: false });
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/png");
});

test("a new avatar replaces the old file", async () => {
  const first = await call("POST", "/api/profile/avatar", { form: uploadForm(PNG, "a.png", "image/png") });
  const second = await call("POST", "/api/profile/avatar", { form: uploadForm(JPEG, "b.jpg", "image/jpeg") });
  assert.equal(second.status, 200, second.text);
  assert.notEqual(first.json.profile.avatarUrl, second.json.profile.avatarUrl);
  assert.deepEqual(storedAvatarFiles(), [path.basename(second.json.profile.avatarUrl)]);
});

test("non-image uploads are rejected and nothing is kept", async () => {
  for (const [name, type] of [["notes.txt", "text/plain"], ["doc.pdf", "application/pdf"], ["anim.gif", "image/gif"], ["me.png", "text/plain"]]) {
    const res = await call("POST", "/api/profile/avatar", { form: uploadForm(Buffer.from("hello"), name, type) });
    assert.equal(res.status, 400, name);
    assert.match(JSON.stringify(res.json), new RegExp(ONLY_IMAGE_MESSAGE), name);
  }
  assert.deepEqual(storedAvatarFiles(), []);
  assert.equal(users.get(USER).avatar_url, null);
});

test("a file named and typed as an image but not one is rejected and deleted", async () => {
  const res = await call("POST", "/api/profile/avatar", { form: uploadForm(Buffer.from("<script>alert(1)</script>"), "fake.png", "image/png") });
  assert.equal(res.status, 400);
  assert.match(JSON.stringify(res.json), new RegExp(INVALID_IMAGE_MESSAGE));
  assert.deepEqual(storedAvatarFiles(), []);
  assert.equal(users.get(USER).avatar_url, null);
});

test("files over 5 MB are rejected and nothing is kept", async () => {
  const big = Buffer.alloc(AVATAR_MAX_BYTES + 1);
  PNG.copy(big);
  const res = await call("POST", "/api/profile/avatar", { form: uploadForm(big, "big.png", "image/png") });
  assert.equal(res.status, 400);
  assert.match(JSON.stringify(res.json), /5 MB or smaller/);
  assert.deepEqual(storedAvatarFiles(), []);
  assert.equal(users.get(USER).avatar_url, null);
});

test("an upload without a file is rejected", async () => {
  const res = await call("POST", "/api/profile/avatar", { form: new FormData() });
  assert.equal(res.status, 400);
  assert.match(JSON.stringify(res.json), /image file is required/);
});

test("avatar routes require a signed-in user", async () => {
  assert.equal((await call("POST", "/api/profile/avatar", { auth: false, form: uploadForm(PNG, "a.png", "image/png") })).status, 401);
  assert.equal((await call("DELETE", "/api/profile/avatar", { auth: false })).status, 401);
  assert.deepEqual(storedAvatarFiles(), []);
});

test("removing the avatar clears it and deletes the file", async () => {
  const uploaded = await call("POST", "/api/profile/avatar", { form: uploadForm(PNG, "a.png", "image/png") });
  const url = uploaded.json.profile.avatarUrl;
  const res = await call("DELETE", "/api/profile/avatar");
  assert.equal(res.status, 200);
  assert.equal(res.json.profile.avatarUrl, null);
  assert.equal(users.get(USER).avatar_url, null);
  assert.deepEqual(storedAvatarFiles(), []);
  assert.equal((await call("GET", url, { auth: false })).status, 404);
});

test("switching from an uploaded avatar to an external URL deletes the old file", async () => {
  const uploaded = await call("POST", "/api/profile/avatar", { form: uploadForm(PNG, "a.png", "image/png") });
  const url = uploaded.json.profile.avatarUrl;
  assert.equal(storedAvatarFiles().length, 1);

  const res = await call("PATCH", "/api/profile", { body: { avatarUrl: "https://example.com/me.png" } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.profile.avatarUrl, "https://example.com/me.png");
  assert.deepEqual(storedAvatarFiles(), []);
  assert.equal((await call("GET", url, { auth: false })).status, 404);
});

test("clearing the avatar URL with null also deletes an uploaded file", async () => {
  await call("POST", "/api/profile/avatar", { form: uploadForm(PNG, "a.png", "image/png") });
  const res = await call("PATCH", "/api/profile", { body: { avatarUrl: null } });
  assert.equal(res.status, 200, res.text);
  assert.equal(users.get(USER).avatar_url, null);
  assert.deepEqual(storedAvatarFiles(), []);
});

test("an uploaded file another account still uses is kept", async () => {
  const uploaded = await call("POST", "/api/profile/avatar", { form: uploadForm(PNG, "a.png", "image/png") });
  const url = uploaded.json.profile.avatarUrl;
  users.set(8, { ...users.get(USER), user_id: 8, avatar_url: url });

  const res = await call("PATCH", "/api/profile", { body: { avatarUrl: "https://example.com/me.png" } });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(storedAvatarFiles(), [path.basename(url)]);
  assert.equal((await call("GET", url, { auth: false })).status, 200);
});

test("removing a picture another account still uses keeps the file", async () => {
  const uploaded = await call("POST", "/api/profile/avatar", { form: uploadForm(PNG, "a.png", "image/png") });
  const url = uploaded.json.profile.avatarUrl;
  users.set(8, { ...users.get(USER), user_id: 8, avatar_url: url });

  const res = await call("DELETE", "/api/profile/avatar");
  assert.equal(res.status, 200, res.text);
  assert.equal(users.get(USER).avatar_url, null);
  assert.deepEqual(storedAvatarFiles(), [path.basename(url)]);
});

test("profile updates that leave the avatar alone do not touch its file", async () => {
  await call("POST", "/api/profile/avatar", { form: uploadForm(PNG, "a.png", "image/png") });
  const before = storedAvatarFiles();
  statements = [];
  const res = await call("PATCH", "/api/profile", { body: { bio: "Hello" } });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(storedAvatarFiles(), before);
  assert.ok(!statements.some((sql) => sql.includes("COUNT(*) AS total FROM users")));
});

// ---------------------------------------------------------------------------
// Only avatars are public
// ---------------------------------------------------------------------------

test("files outside the avatar folder are never served", async () => {
  // A private RAG PDF next to the avatar folder, as on a real server.
  const ragDir = path.join(TEMP_ROOT, "rag", String(USER));
  fs.mkdirSync(ragDir, { recursive: true });
  fs.writeFileSync(path.join(ragDir, "private.pdf"), "%PDF-1.4 secret");
  for (const url of [
    `/uploads/rag/${USER}/private.pdf`,
    `/uploads/avatars/../rag/${USER}/private.pdf`,
    `/uploads/avatars/%2e%2e/rag/${USER}/private.pdf`,
    "/uploads/avatars/",
  ]) {
    const res = await call("GET", url, { auth: false });
    assert.equal(res.status, 404, url);
    assert.ok(!res.text.includes("secret"), url);
  }
});

test("index.js mounts only the avatar folder publicly", () => {
  const source = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "index.js"),
    "utf8",
  );
  const staticMounts = [...source.matchAll(/app\.use\(\s*([^,)]+)\s*,\s*(avatarStatic\(\)|express\.static)/g)].map((m) => m[1].trim());
  assert.deepEqual(staticMounts, ["AVATAR_PUBLIC_PATH"]);
  assert.doesNotMatch(source, /app\.use\(\s*["']\/uploads["']/);
});
