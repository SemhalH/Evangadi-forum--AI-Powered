import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import express from "express";

const { createRateLimiter, createAuthRateLimiters, emailKey, ipKey } = await import(
  "../src/middleware/rate-limit.js"
);
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { parseTrustProxy } = await import("../src/utils/trust-proxy.js");

const servers = [];
after(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

/** A tiny app: the limiter in front of a route that answers 200 {ok:true}. */
const start = async (middlewares, { trustProxy = false } = {}) => {
  const app = express();
  if (trustProxy !== false) app.set("trust proxy", trustProxy);
  app.use(express.json());
  app.post("/probe", ...middlewares, (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  servers.push(server);
  const url = `http://127.0.0.1:${server.address().port}/probe`;
  return async (body = {}, headers = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
};

const clock = () => {
  let current = 1_000_000;
  const now = () => current;
  now.advance = (ms) => {
    current += ms;
  };
  return now;
};

describe("createRateLimiter", () => {
  test("allows `limit` requests, then answers 429 with a code and Retry-After", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({ limit: 3, windowMs: 60_000, key: () => "k", now }),
    ]);

    for (let i = 0; i < 3; i++) assert.equal((await post()).status, 200);
    const blocked = await post();

    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, "RATE_LIMITED");
    assert.match(blocked.body.msg, /wait/i);
    assert.equal(blocked.headers.get("retry-after"), "60");
  });

  test("Retry-After counts down as the window passes", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({ limit: 1, windowMs: 60_000, key: () => "k", now }),
    ]);

    await post();
    now.advance(45_000);
    const blocked = await post();

    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after"), "15");
  });

  test("lets requests through again once the window has passed", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({ limit: 2, windowMs: 60_000, key: () => "k", now }),
    ]);

    await post();
    await post();
    assert.equal((await post()).status, 429);
    now.advance(60_001);

    assert.equal((await post()).status, 200);
  });

  test("a blocked request does not extend the block", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({ limit: 1, windowMs: 60_000, key: () => "k", now }),
    ]);

    await post();
    for (let i = 0; i < 5; i++) {
      now.advance(10_000);
      assert.equal((await post()).status, 429);
    }
    now.advance(10_001); // 60.001 s after the only counted request

    assert.equal((await post()).status, 200);
  });

  test("keys are counted separately, and a null key is neither counted nor blocked", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({
        limit: 1,
        windowMs: 60_000,
        key: (req) => req.body.who ?? null,
        now,
      }),
    ]);

    assert.equal((await post({ who: "a" })).status, 200);
    assert.equal((await post({ who: "b" })).status, 200);
    assert.equal((await post({ who: "a" })).status, 429);
    for (let i = 0; i < 5; i++) assert.equal((await post({})).status, 200);
  });

  test("onExceeded can replace the 429, e.g. to keep a generic success", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({
        limit: 1,
        windowMs: 60_000,
        key: () => "k",
        now,
        onExceeded: (req, res) => res.json({ ok: true, message: "If that address exists, a link was sent." }),
      }),
    ]);

    await post();
    const second = await post();

    assert.equal(second.status, 200);
    assert.equal(second.body.message, "If that address exists, a link was sent.");
    assert.ok(second.headers.get("retry-after"));
  });

  test("memory stays bounded: the oldest keys are forgotten past maxKeys", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({
        limit: 1,
        windowMs: 3_600_000,
        maxKeys: 3,
        key: (req) => req.body.who,
        now,
      }),
    ]);

    for (const who of ["k1", "k2", "k3", "k4", "k5"]) {
      assert.equal((await post({ who })).status, 200);
    }

    // k1 was evicted to make room, so it is no longer remembered (and is
    // allowed again); a recent key is still remembered and blocked.
    assert.equal((await post({ who: "k1" })).status, 200);
    assert.equal((await post({ who: "k5" })).status, 429);
  });
});

describe("keys", () => {
  test("ipKey counts the socket address and ignores X-Forwarded-For by default", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({ limit: 2, windowMs: 60_000, key: ipKey("t"), now }),
    ]);

    // A client cannot dodge the limit by inventing a new address each time.
    assert.equal((await post({}, { "x-forwarded-for": "1.1.1.1" })).status, 200);
    assert.equal((await post({}, { "x-forwarded-for": "2.2.2.2" })).status, 200);
    assert.equal((await post({}, { "x-forwarded-for": "3.3.3.3" })).status, 429);
  });

  test("with a trusted proxy, ipKey follows the forwarded client address", async () => {
    const now = clock();
    const post = await start(
      [createRateLimiter({ limit: 1, windowMs: 60_000, key: ipKey("t"), now })],
      { trustProxy: 1 },
    );

    assert.equal((await post({}, { "x-forwarded-for": "1.1.1.1" })).status, 200);
    assert.equal((await post({}, { "x-forwarded-for": "2.2.2.2" })).status, 200);
    assert.equal((await post({}, { "x-forwarded-for": "1.1.1.1" })).status, 429);
  });

  test("emailKey ignores case and surrounding spaces, and needs no account to exist", async () => {
    const key = emailKey("e");
    assert.equal(await key({ body: { email: "  Learner@Example.COM " } }), "e:email:learner@example.com");
    assert.equal(await key({ body: { email: "learner@example.com" } }), "e:email:learner@example.com");
  });

  test("emailKey gives no key for missing, non-text, blank or oversized values", async () => {
    const key = emailKey("e");
    for (const email of [undefined, null, 42, {}, ["a@b.c"], "", "   ", "a".repeat(321)]) {
      assert.equal(await key({ body: { email } }), null, JSON.stringify(email));
    }
    assert.equal(await key({}), null);
  });

  test("emailKey leaves the request body untouched", async () => {
    const req = { body: { email: " John.Doe+x@Gmail.com " } };
    await emailKey("e")(req);
    assert.equal(req.body.email, " John.Doe+x@Gmail.com ");
  });

  test("something that is not an email still maps exactly as the login chain maps it", async () => {
    // Validation rejects such input before any limiter sees it; this only
    // proves the key never invents a different identity from login's.
    const { loginValidation } = await import("../src/api/auth/validations/auth.validation.js");
    for (const email of [" Not An Email ", "no-at-sign", "@", "a@@b"]) {
      const req = { body: { email, password: "x" } };
      for (const chain of loginValidation.filter((v) => typeof v.run === "function")) await chain.run(req);
      const viaLogin = typeof req.body.email === "string" ? req.body.email : email.trim();
      assert.equal(
        await emailKey("e")({ body: { email } }),
        `e:email:${viaLogin.trim().toLowerCase()}`,
        email,
      );
    }
  });

  test("the key is the same account identity login uses, for every kind of address", async () => {
    // Run the real login and register validators, then take the lookup step the
    // service performs (trim + lowercase), and compare with the limiter's key.
    const { loginValidation, registerValidation } = await import(
      "../src/api/auth/validations/auth.validation.js"
    );
    const chains = (validators) => validators.filter((v) => typeof v.run === "function");
    const identityVia = async (validators, email) => {
      const req = {
        body: { firstName: "Abdisa", lastName: "Waritu", password: "long-enough-1", email },
      };
      for (const chain of chains(validators)) await chain.run(req);
      return String(req.body.email).trim().toLowerCase();
    };

    const addresses = [
      "John.Doe+news@Gmail.com",
      "j.ohn+x@gmail.com",
      "johndoe@googlemail.com",
      "a-b@yahoo.com",
      "x+tag@outlook.com",
      "x+tag@icloud.com",
      "x.y+z@protonmail.com",
      "USER@Example.COM",
      "plain@example.com",
    ];
    for (const email of addresses) {
      const key = await emailKey("p")({ body: { email } });
      assert.equal(key, `p:email:${await identityVia(loginValidation, email)}`, `login: ${email}`);
      assert.equal(key, `p:email:${await identityVia(registerValidation, email)}`, `register: ${email}`);
    }
    // Login also trims, so a padded address is the same account.
    const padded = await emailKey("p")({ body: { email: "  Padded@Example.com  " } });
    assert.equal(padded, `p:email:${await identityVia(loginValidation, "  Padded@Example.com  ")}`);
  });

  test("addresses that are one account share one bucket, before or after validation", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({ limit: 1, windowMs: 60_000, key: emailKey("e"), now }),
    ]);

    assert.equal((await post({ email: "j.ohn+x@gmail.com" })).status, 200);
    assert.equal((await post({ email: "John+other@Gmail.com" })).status, 429);
    assert.equal((await post({ email: "johndoe@gmail.com" })).status, 200, "a different account");
  });

  test("a key function that fails is reported as an error, not a hang", async () => {
    const post = await start([
      createRateLimiter({
        limit: 1,
        windowMs: 60_000,
        key: () => {
          throw new Error("key failed");
        },
      }),
    ]);
    const quiet = console.error;
    console.error = () => {};
    try {
      assert.equal((await post()).status, 500);
    } finally {
      console.error = quiet;
    }
  });

  test("two different emails from one address are limited separately by email", async () => {
    const now = clock();
    const post = await start([
      createRateLimiter({ limit: 1, windowMs: 60_000, key: emailKey("e"), now }),
    ]);

    assert.equal((await post({ email: "a@example.com" })).status, 200);
    assert.equal((await post({ email: "b@example.com" })).status, 200);
    assert.equal((await post({ email: "A@Example.com " })).status, 429);
  });
});

describe("createAuthRateLimiters", () => {
  const run = async (limiters, name, times, body) => {
    const post = await start([limiters[name]]);
    const statuses = [];
    for (let i = 0; i < times; i++) statuses.push((await post(body)).status);
    return statuses;
  };

  test("defaults: 3 per email and 10 per address per hour, 20 token tries per 15 minutes", async () => {
    const limiters = createAuthRateLimiters({}, clock());
    const body = { email: "a@example.com" };

    assert.deepEqual(await run(limiters, "emailLinkByEmail", 4, body), [200, 200, 200, 429]);
    assert.equal((await run(limiters, "emailLinkByIp", 11, body)).filter((s) => s === 200).length, 10);
    assert.equal((await run(limiters, "tokenSubmitByIp", 21, body)).filter((s) => s === 200).length, 20);
  });

  test("limits come from the environment, and bad values fall back", async () => {
    const custom = createAuthRateLimiters(
      { AUTH_RATE_LIMIT_EMAIL_MAX: "1", AUTH_RATE_LIMIT_IP_MAX: "2", AUTH_RATE_LIMIT_TOKEN_MAX: "1" },
      clock(),
    );
    const body = { email: "a@example.com" };
    assert.deepEqual(await run(custom, "emailLinkByEmail", 2, body), [200, 429]);
    assert.deepEqual(await run(custom, "emailLinkByIp", 3, body), [200, 200, 429]);
    assert.deepEqual(await run(custom, "tokenSubmitByIp", 2, body), [200, 429]);

    const bad = createAuthRateLimiters(
      { AUTH_RATE_LIMIT_EMAIL_MAX: "abc", AUTH_RATE_LIMIT_IP_MAX: "-4", AUTH_RATE_LIMIT_WINDOW_MS: "0" },
      clock(),
    );
    assert.deepEqual(await run(bad, "emailLinkByEmail", 4, body), [200, 200, 200, 429]);
  });

  test("the email limiter never reveals whether an address has an account", async () => {
    // It has no database access at all: the same email is limited the same way.
    const limiters = createAuthRateLimiters({ AUTH_RATE_LIMIT_EMAIL_MAX: "1" }, clock());
    const post = await start([limiters.emailLinkByEmail]);

    const first = await post({ email: "registered@example.com" });
    const second = await post({ email: "registered@example.com" });
    const unknown1 = await post({ email: "nobody@example.com" });
    const unknown2 = await post({ email: "nobody@example.com" });

    assert.deepEqual([first.status, second.status], [unknown1.status, unknown2.status]);
    assert.deepEqual(second.body, unknown2.body);
  });
});

describe("TRUST_PROXY", () => {
  test("is off unless set", () => {
    for (const value of [undefined, null, "", "  ", "false", "FALSE", "0"]) {
      assert.equal(parseTrustProxy(value), false, String(value));
    }
  });

  test("a number means that many proxy hops", () => {
    assert.equal(parseTrustProxy("1"), 1);
    assert.equal(parseTrustProxy(" 2 "), 2);
  });

  test("an address list or keyword is passed through to Express", () => {
    assert.equal(parseTrustProxy("loopback"), "loopback");
    assert.equal(parseTrustProxy("10.0.0.0/8, 127.0.0.1"), "10.0.0.0/8, 127.0.0.1");
  });

  test("'true' is refused because it trusts any client-supplied address", () => {
    assert.throws(() => parseTrustProxy("true"), /any client/);
    assert.throws(() => parseTrustProxy("TRUE"), /any client/);
  });
});
