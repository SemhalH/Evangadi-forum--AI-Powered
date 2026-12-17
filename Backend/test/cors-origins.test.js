import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, describe, test } from "node:test";
import express from "express";

const { createCorsMiddleware, createCorsOptions, hasNoApprovedOrigin, parseAllowedOrigins, toOrigin } = await import(
  "../src/utils/cors-origins.js"
);

describe("which origins are approved", () => {
  test("toOrigin keeps only scheme, host and port", () => {
    assert.equal(toOrigin("https://Forum.Example.com/"), "https://forum.example.com");
    assert.equal(toOrigin("https://forum.example.com/some/path?x=1"), "https://forum.example.com");
    assert.equal(toOrigin("https://forum.example.com:443"), "https://forum.example.com");
    assert.equal(toOrigin("http://localhost:5173"), "http://localhost:5173");
    for (const bad of ["", "forum.example.com", "ftp://forum.example.com", "javascript:alert(1)", "*", null]) {
      assert.equal(toOrigin(bad), null, String(bad));
    }
  });

  test("CORS_ALLOWED_ORIGINS is a comma-separated list, normalised and de-duplicated", () => {
    assert.deepEqual(
      parseAllowedOrigins({
        CORS_ALLOWED_ORIGINS: " https://forum.example.com/ , https://www.forum.example.com,https://forum.example.com ",
      }),
      ["https://forum.example.com", "https://www.forum.example.com"],
    );
  });

  test("FRONTEND_URL is used when CORS_ALLOWED_ORIGINS is not set, and the list wins when it is", () => {
    assert.deepEqual(parseAllowedOrigins({ FRONTEND_URL: "https://forum.example.com/reset" }), [
      "https://forum.example.com",
    ]);
    assert.deepEqual(
      parseAllowedOrigins({ CORS_ALLOWED_ORIGINS: "https://a.example", FRONTEND_URL: "https://b.example" }),
      ["https://a.example"],
    );
    assert.deepEqual(parseAllowedOrigins({}), []);
    assert.deepEqual(parseAllowedOrigins({ FRONTEND_URL: "not a url" }), []);
  });

  test("a wildcard or a non-address entry is refused at startup", () => {
    assert.throws(() => parseAllowedOrigins({ CORS_ALLOWED_ORIGINS: "*" }), /not "\*"/);
    assert.throws(() => parseAllowedOrigins({ CORS_ALLOWED_ORIGINS: "https://ok.example,*" }), /not "\*"/);
    assert.throws(() => parseAllowedOrigins({ CORS_ALLOWED_ORIGINS: "forum.example.com" }), /not an http\(s\) address/);
    assert.throws(() => createCorsOptions({ CORS_ALLOWED_ORIGINS: "ftp://x.example" }));
  });

  test("production with nothing approved is flagged", () => {
    assert.equal(hasNoApprovedOrigin({ NODE_ENV: "production" }), true);
    assert.equal(hasNoApprovedOrigin({ NODE_ENV: "production", FRONTEND_URL: "https://a.example" }), false);
    assert.equal(hasNoApprovedOrigin({}), false);
  });
});

/** Runs the options' origin check the way the cors package does. */
const decide = (env, origin) => {
  let result;
  createCorsOptions(env).origin(origin, (error, allowed) => {
    assert.equal(error, null);
    result = allowed;
  });
  return result;
};

describe("origin decisions", () => {
  const production = { NODE_ENV: "production", CORS_ALLOWED_ORIGINS: "https://forum.example.com" };

  test("production allows the approved origin and nothing else", () => {
    assert.equal(decide(production, "https://forum.example.com"), true);
    for (const origin of [
      "https://evil.example",
      "https://forum.example.com.evil.example",
      "http://forum.example.com", // wrong scheme
      "https://forum.example.com:8443", // wrong port
      "https://www.forum.example.com",
      "null",
      "http://localhost:5173",
      "http://127.0.0.1:5173",
    ]) {
      assert.equal(decide(production, origin), false, origin);
    }
  });

  test("a request with no Origin header is not a browser cross-site call and is let through", () => {
    assert.equal(decide(production, undefined), true);
  });

  test("development (no settings) allows local addresses on any port, and still rejects other sites", () => {
    for (const origin of ["http://localhost:5173", "http://localhost:5174", "http://127.0.0.1:5173", "http://[::1]:5173", "http://localhost"]) {
      assert.equal(decide({}, origin), true, origin);
    }
    for (const origin of ["https://evil.example", "http://localhost.evil.example", "http://evil.example:5173", "http://localhost:5173.evil.example"]) {
      assert.equal(decide({}, origin), false, origin);
    }
  });

  test("an approved origin works in development too, and FRONTEND_URL alone is enough in production", () => {
    assert.equal(decide({ CORS_ALLOWED_ORIGINS: "https://forum.example.com" }, "https://forum.example.com"), true);
    assert.equal(decide({ NODE_ENV: "production", FRONTEND_URL: "https://forum.example.com" }, "https://forum.example.com"), true);
    assert.equal(decide({ NODE_ENV: "production", FRONTEND_URL: "https://forum.example.com" }, "https://evil.example"), false);
  });

  test("Retry-After stays readable by the browser", () => {
    assert.deepEqual(createCorsOptions({}).exposedHeaders, ["Retry-After"]);
  });
});

describe("over HTTP, through the real cors middleware", () => {
  const servers = [];
  after(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  });

  // A tiny API: a public route and one that needs a token, like the real ones.
  const start = async (env) => {
    const app = express();
    app.use(createCorsMiddleware(env));
    app.use(express.json());
    app.get("/health", (req, res) => res.json({ status: "ok" }));
    app.get("/protected", (req, res) => {
      if (req.headers.authorization !== "Bearer good-token") {
        return res.status(401).json({ msg: "Authentication invalid" });
      }
      return res.json({ secret: "data" });
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
  };

  test("an approved origin gets CORS headers, a preflight with Authorization succeeds, and the token still decides access", async () => {
    const base = await start({ NODE_ENV: "production", CORS_ALLOWED_ORIGINS: "https://forum.example.com" });
    const origin = "https://forum.example.com";

    const preflight = await fetch(`${base}/protected`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
    assert.match(preflight.headers.get("access-control-allow-headers"), /authorization/i);

    const ok = await fetch(`${base}/protected`, { headers: { Origin: origin, Authorization: "Bearer good-token" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("access-control-allow-origin"), origin);
    assert.equal(ok.headers.get("access-control-expose-headers"), "Retry-After");
    assert.deepEqual(await ok.json(), { secret: "data" });

    // CORS is not a login: the same approved origin without a token is still refused.
    const denied = await fetch(`${base}/protected`, { headers: { Origin: origin } });
    assert.equal(denied.status, 401);
  });

  test("a rejected origin gets no CORS headers (the browser blocks it), in preflight and in the answer", async () => {
    const base = await start({ NODE_ENV: "production", CORS_ALLOWED_ORIGINS: "https://forum.example.com" });
    const origin = "https://evil.example";

    const preflight = await fetch(`${base}/protected`, {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" },
    });
    assert.equal(preflight.headers.get("access-control-allow-origin"), null);
    assert.equal(preflight.headers.get("access-control-allow-headers"), null);

    const response = await fetch(`${base}/health`, { headers: { Origin: origin } });
    assert.equal(response.status, 200, "the server itself answers normally; only the browser is told no");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.equal(response.headers.get("vary")?.includes("Origin"), true);
  });

  test("never answers with a wildcard, and the local development origin is rejected in production", async () => {
    const base = await start({ NODE_ENV: "production", CORS_ALLOWED_ORIGINS: "https://forum.example.com" });
    for (const origin of ["https://forum.example.com", "http://localhost:5173", "https://evil.example"]) {
      const response = await fetch(`${base}/health`, { headers: { Origin: origin } });
      assert.notEqual(response.headers.get("access-control-allow-origin"), "*", origin);
    }
    const local = await fetch(`${base}/health`, { headers: { Origin: "http://localhost:5173" } });
    assert.equal(local.headers.get("access-control-allow-origin"), null);
  });

  test("development with no settings: the Vite dev origins work", async () => {
    const base = await start({});
    for (const origin of ["http://localhost:5173", "http://127.0.0.1:5174"]) {
      const response = await fetch(`${base}/protected`, { headers: { Origin: origin, Authorization: "Bearer good-token" } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
    }
    const other = await fetch(`${base}/health`, { headers: { Origin: "https://evil.example" } });
    assert.equal(other.headers.get("access-control-allow-origin"), null);
  });

  test("requests without an Origin header (curl, servers) are served", async () => {
    const base = await start({ NODE_ENV: "production", CORS_ALLOWED_ORIGINS: "https://forum.example.com" });
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
  });
});

test("index.js uses the configured origins, not an open cors()", () => {
  const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(source, /app\.use\(createCorsMiddleware\(\)\)/);
  assert.doesNotMatch(source, /cors\(\s*\{\s*exposedHeaders/);
  assert.doesNotMatch(source, /cors\(\s*\)/);
});
