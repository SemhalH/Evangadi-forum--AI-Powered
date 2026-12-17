// Unknown /api paths answer with the same JSON error shape as every other API
// error instead of Express's HTML "Cannot GET" page. Real routes are unchanged.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import express from "express";

process.env.JWT_SECRET ||= "api-not-found-test-secret";

const { db } = await import("../db/config.js");
const { mainRouter } = await import("../src/api/routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");

// The same mounts as index.js.
const app = express();
app.use(express.json());
app.use("/api", mainRouter);
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.end();
});

test("an unknown /api path returns a JSON 404", async () => {
  for (const [method, url] of [
    ["GET", "/api/does-not-exist"],
    ["POST", "/api/nothing/here"],
    ["DELETE", "/api/profile/not-a-route"],
    ["GET", "/api"],
  ]) {
    const res = await fetch(BASE + url, { method });
    assert.equal(res.status, 404, `${method} ${url}`);
    assert.match(res.headers.get("content-type"), /application\/json/);
    const body = await res.json();
    assert.equal(typeof body.msg, "string");
    assert.match(body.msg, /not found/i);
    assert.ok(!/<html|Cannot (GET|POST|DELETE)/i.test(JSON.stringify(body)));
  }
});

test("existing routes still answer as before", async () => {
  // A protected route without a token is still refused by its own auth check.
  const profile = await fetch(`${BASE}/api/profile`);
  assert.equal(profile.status, 401);
  assert.match(profile.headers.get("content-type"), /application\/json/);

  // Translation needs a signed-in user, like the other protected routes.
  const translation = await fetch(`${BASE}/api/translations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetLanguage: "fr", text: "hi" }),
  });
  assert.equal(translation.status, 401);
});
