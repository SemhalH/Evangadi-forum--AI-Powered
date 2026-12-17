import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, beforeEach, describe, test } from "node:test";
import { createAuthTokenMemoryDb } from "../test-support/auth-token-memory-db.js";

// The real database is never used: every statement goes to the in-memory fake.
const { db, withTransaction } = await import("../db/config.js");
const {
  TOKEN_PURPOSES,
  consumeToken,
  generateToken,
  getTokenTtlMinutes,
  hashToken,
  issueToken,
  purgeStaleTokens,
} = await import("../src/api/auth/service/authToken.service.js");

const VERIFY = TOKEN_PURPOSES.VERIFY_EMAIL;
const RESET = TOKEN_PURPOSES.RESET_PASSWORD;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const mem = createAuthTokenMemoryDb({ users: [1, 2] });
const original = { execute: db.execute, getConnection: db.getConnection };
mem.install(db);
after(async () => {
  Object.assign(db, original);
  await db.end();
});
beforeEach(() => mem.reset());

const liveTokens = (userId, purpose) =>
  mem.state.tokens.filter(
    (t) =>
      t.user_id === userId &&
      t.purpose === purpose &&
      t.used_at === null &&
      t.expires_at > mem.state.now,
  );

describe("token generation and hashing", () => {
  test("a token is 32 random bytes as 43 URL-safe characters", () => {
    const token = generateToken();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(token, "base64url").length, 32);
  });

  test("tokens do not repeat", () => {
    const seen = new Set(Array.from({ length: 2000 }, generateToken));
    assert.equal(seen.size, 2000);
  });

  test("the stored value is the lowercase hex SHA-256 of the token", () => {
    // Published SHA-256 test vector for "abc".
    assert.equal(
      hashToken("abc"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    const token = generateToken();
    assert.equal(hashToken(token), createHash("sha256").update(token).digest("hex"));
    assert.equal(hashToken(token), hashToken(token));
    assert.notEqual(hashToken(token), hashToken(generateToken()));
  });
});

describe("lifetime", () => {
  test("defaults are 24 hours to verify and 30 minutes to reset", () => {
    assert.equal(getTokenTtlMinutes(VERIFY, {}), 24 * 60);
    assert.equal(getTokenTtlMinutes(RESET, {}), 30);
  });

  test("an override can shorten a lifetime; a bad one falls back to the default", () => {
    assert.equal(getTokenTtlMinutes(RESET, { RESET_TOKEN_TTL_MIN: "10" }), 10);
    assert.equal(getTokenTtlMinutes(RESET, { RESET_TOKEN_TTL_MIN: "30" }), 30);
    assert.equal(getTokenTtlMinutes(VERIFY, { VERIFY_TOKEN_TTL_MIN: "60" }), 60);
    for (const bad of ["0", "-5", "1.5", "abc", "", undefined]) {
      assert.equal(getTokenTtlMinutes(RESET, { RESET_TOKEN_TTL_MIN: bad }), 30, `value ${bad}`);
    }
  });

  test("a reset token can never live longer than 30 minutes, whatever the environment says", () => {
    for (const tooLong of ["31", "60", "1440", "10080", "99999999", "Infinity"]) {
      assert.equal(getTokenTtlMinutes(RESET, { RESET_TOKEN_TTL_MIN: tooLong }), 30, tooLong);
    }
  });

  test("a verification token can never live longer than 24 hours either", () => {
    for (const tooLong of ["1441", "10080", "99999999"]) {
      assert.equal(getTokenTtlMinutes(VERIFY, { VERIFY_TOKEN_TTL_MIN: tooLong }), 24 * 60, tooLong);
    }
  });

  test("an unknown purpose is refused", () => {
    assert.throws(() => getTokenTtlMinutes("login", {}), /purpose/);
  });
});

describe("issuing", () => {
  test("stores only the hash, and the emailed token matches it", async () => {
    const { token, expiresInMinutes } = await issueToken({ userId: 1, purpose: VERIFY });

    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(expiresInMinutes, 24 * 60);
    const [row] = mem.state.tokens;
    assert.equal(row.token_hash, hashToken(token));
    assert.notEqual(row.token_hash, token);
    // The plain token is not in a single statement's parameters.
    assert.ok(
      mem.log.statements.every(({ params }) => !params.includes(token)),
      "the plain token reached the database layer",
    );
  });

  test("a verification token lasts 24 hours, a reset token 30 minutes", async () => {
    const verify = await issueToken({ userId: 1, purpose: VERIFY });
    const reset = await issueToken({ userId: 1, purpose: RESET });
    const byHash = (token) => mem.state.tokens.find((t) => t.token_hash === hashToken(token));

    assert.equal(byHash(verify.token).expires_at - mem.state.now, DAY);
    assert.equal(byHash(reset.token).expires_at - mem.state.now, 30 * MINUTE);
    assert.equal(reset.expiresInMinutes, 30);
  });

  test("runs in one transaction and locks the user row first", async () => {
    await issueToken({ userId: 1, purpose: RESET });

    assert.deepEqual(
      { t: mem.log.transactions, c: mem.log.commits, r: mem.log.rollbacks, rel: mem.log.released },
      { t: 1, c: 1, r: 0, rel: 1 },
    );
    assert.match(mem.log.statements[0].sql, /FOR UPDATE$/);
  });

  test("a new token ends earlier unused tokens of the same purpose only", async () => {
    const first = await issueToken({ userId: 1, purpose: RESET });
    const verify = await issueToken({ userId: 1, purpose: VERIFY });
    const other = await issueToken({ userId: 2, purpose: RESET });
    const second = await issueToken({ userId: 1, purpose: RESET });

    assert.equal(await consumeToken({ token: first.token, purpose: RESET }), null);
    assert.deepEqual(await consumeToken({ token: second.token, purpose: RESET }), { userId: 1 });
    assert.deepEqual(await consumeToken({ token: verify.token, purpose: VERIFY }), { userId: 1 });
    assert.deepEqual(await consumeToken({ token: other.token, purpose: RESET }), { userId: 2 });
  });

  test("an unknown user is refused and nothing is written", async () => {
    await assert.rejects(
      issueToken({ userId: 99, purpose: VERIFY }),
      (error) => error.statusCode === 404,
    );
    assert.equal(mem.state.tokens.length, 0);
    assert.equal(mem.log.rollbacks, 1);
    assert.equal(mem.log.released, 1);
  });

  test("a failure while inserting rolls back, so the old token still works", async () => {
    const old = await issueToken({ userId: 1, purpose: RESET });
    mem.failNext("INSERT INTO auth_tokens", new Error("disk full"));

    await assert.rejects(issueToken({ userId: 1, purpose: RESET }), /disk full/);

    assert.equal(mem.log.rollbacks, 1);
    assert.equal(liveTokens(1, RESET).length, 1);
    assert.deepEqual(await consumeToken({ token: old.token, purpose: RESET }), { userId: 1 });
  });

  test("bad input is refused before touching the database", async () => {
    await assert.rejects(issueToken({ userId: 1, purpose: "login" }), /purpose/);
    for (const userId of [0, -1, 1.5, "1", null, undefined]) {
      await assert.rejects(issueToken({ userId, purpose: VERIFY }), /user id/);
    }
    assert.equal(mem.log.statements.length, 0);
    assert.equal(mem.log.transactions, 0);
  });

  test("an over-long override from the environment is ignored when issuing", async () => {
    process.env.RESET_TOKEN_TTL_MIN = "10080";
    try {
      const { token, expiresInMinutes } = await issueToken({ userId: 1, purpose: RESET });
      const row = mem.state.tokens.find((t) => t.token_hash === hashToken(token));
      assert.equal(expiresInMinutes, 30);
      assert.equal(row.expires_at - mem.state.now, 30 * MINUTE);
    } finally {
      delete process.env.RESET_TOKEN_TTL_MIN;
    }
  });

  test("a shorter override from the environment is honoured", async () => {
    process.env.RESET_TOKEN_TTL_MIN = "10";
    try {
      const { token, expiresInMinutes } = await issueToken({ userId: 1, purpose: RESET });
      const row = mem.state.tokens.find((t) => t.token_hash === hashToken(token));
      assert.equal(expiresInMinutes, 10);
      assert.equal(row.expires_at - mem.state.now, 10 * MINUTE);
    } finally {
      delete process.env.RESET_TOKEN_TTL_MIN;
    }
  });
});

describe("consuming", () => {
  test("works once and returns who it belongs to", async () => {
    const { token } = await issueToken({ userId: 2, purpose: VERIFY });

    assert.deepEqual(await consumeToken({ token, purpose: VERIFY }), { userId: 2 });
    assert.notEqual(mem.state.tokens[0].used_at, null);
  });

  test("a second use of the same token fails", async () => {
    const { token } = await issueToken({ userId: 1, purpose: RESET });

    assert.deepEqual(await consumeToken({ token, purpose: RESET }), { userId: 1 });
    assert.equal(await consumeToken({ token, purpose: RESET }), null);
    assert.equal(await consumeToken({ token, purpose: RESET }), null);
  });

  test("two simultaneous uses: exactly one succeeds", async () => {
    const { token } = await issueToken({ userId: 1, purpose: VERIFY });

    const results = await Promise.all(
      Array.from({ length: 8 }, () => consumeToken({ token, purpose: VERIFY })),
    );

    assert.equal(results.filter(Boolean).length, 1);
  });

  test("a token cannot be used for the other purpose, and is not spent by trying", async () => {
    const { token } = await issueToken({ userId: 1, purpose: VERIFY });

    assert.equal(await consumeToken({ token, purpose: RESET }), null);
    assert.deepEqual(await consumeToken({ token, purpose: VERIFY }), { userId: 1 });
  });

  test("expires exactly at its lifetime, judged by the database clock", async () => {
    const { token } = await issueToken({ userId: 1, purpose: RESET });

    // A second token, issued 1 ms before the first one expires, is still fresh
    // at the moment the first expires: the cut-off is per token.
    mem.advance(30 * MINUTE - 1);
    const second = await issueToken({ userId: 2, purpose: RESET });
    mem.advance(1); // exactly 30 minutes after the first was issued

    assert.equal(await consumeToken({ token, purpose: RESET }), null, "at expiry");
    assert.deepEqual(await consumeToken({ token: second.token, purpose: RESET }), { userId: 2 });
  });

  test("a verification token is still good after 23 hours and dead after 24", async () => {
    const early = await issueToken({ userId: 1, purpose: VERIFY });
    const late = await issueToken({ userId: 2, purpose: VERIFY });

    mem.advance(23 * HOUR);
    assert.deepEqual(await consumeToken({ token: early.token, purpose: VERIFY }), { userId: 1 });
    mem.advance(HOUR);
    assert.equal(await consumeToken({ token: late.token, purpose: VERIFY }), null);
  });

  test("an expired token does not come back to life", async () => {
    const { token } = await issueToken({ userId: 1, purpose: RESET });
    mem.advance(HOUR);

    assert.equal(await consumeToken({ token, purpose: RESET }), null);
    assert.equal(mem.state.tokens[0].used_at, null, "an expired token is left untouched");
  });

  test("a token replaced by a newer one is refused", async () => {
    const old = await issueToken({ userId: 1, purpose: VERIFY });
    await issueToken({ userId: 1, purpose: VERIFY });

    assert.equal(await consumeToken({ token: old.token, purpose: VERIFY }), null);
  });

  test("an invented or malformed token is refused without a database call", async () => {
    mem.reset();
    const invented = generateToken();
    assert.equal(await consumeToken({ token: invented, purpose: VERIFY }), null);

    const before = mem.log.statements.length;
    for (const bad of [undefined, null, "", "short", `${generateToken()}x`, "%".repeat(43), 12345, {}, ["x"]]) {
      assert.equal(await consumeToken({ token: bad, purpose: VERIFY }), null, JSON.stringify(bad));
    }
    assert.equal(mem.log.statements.length, before, "malformed tokens must not reach SQL");
  });

  test("the stored hash is not accepted as a token", async () => {
    const { token } = await issueToken({ userId: 1, purpose: VERIFY });
    const hash = hashToken(token);

    assert.equal(await consumeToken({ token: hash, purpose: VERIFY }), null);
  });

  test("an unknown purpose is refused", async () => {
    await assert.rejects(consumeToken({ token: generateToken(), purpose: "login" }), /purpose/);
  });

  test("used inside a transaction, a later failure leaves the token usable", async () => {
    const { token } = await issueToken({ userId: 1, purpose: RESET });

    await assert.rejects(
      withTransaction(async (tx) => {
        assert.deepEqual(await consumeToken({ token, purpose: RESET }, tx), { userId: 1 });
        throw new Error("could not save the new password");
      }),
      /new password/,
    );

    assert.deepEqual(await consumeToken({ token, purpose: RESET }), { userId: 1 });
  });

  test("used inside a transaction that commits, the token is spent", async () => {
    const { token } = await issueToken({ userId: 1, purpose: RESET });

    await withTransaction((tx) => consumeToken({ token, purpose: RESET }, tx));

    assert.equal(await consumeToken({ token, purpose: RESET }), null);
  });
});

describe("clean-up", () => {
  test("removes tokens that expired over a week ago, and nothing newer", async () => {
    const old = await issueToken({ userId: 1, purpose: RESET });
    mem.advance(8 * DAY);
    const recent = await issueToken({ userId: 2, purpose: RESET });

    assert.equal(await purgeStaleTokens(), 1);
    assert.equal(mem.state.tokens.length, 1);
    assert.equal(await consumeToken({ token: old.token, purpose: RESET }), null);
    assert.deepEqual(await consumeToken({ token: recent.token, purpose: RESET }), { userId: 2 });
  });
});

describe("withTransaction", () => {
  test("commits and releases the connection when the work succeeds", async () => {
    const value = await withTransaction(async () => "done");

    assert.equal(value, "done");
    assert.deepEqual(
      { c: mem.log.commits, r: mem.log.rollbacks, rel: mem.log.released },
      { c: 1, r: 0, rel: 1 },
    );
  });

  test("rolls back, releases, and rethrows the original error", async () => {
    await assert.rejects(
      withTransaction(async () => {
        throw new Error("original");
      }),
      /original/,
    );

    assert.deepEqual(
      { c: mem.log.commits, r: mem.log.rollbacks, rel: mem.log.released },
      { c: 0, r: 1, rel: 1 },
    );
  });

  test("a failing rollback does not hide the original error", async () => {
    const connection = await mem.getConnection();
    connection.rollback = async () => {
      throw Object.assign(new Error("connection lost"), { code: "PROTOCOL_CONNECTION_LOST" });
    };
    db.getConnection = async () => connection;
    const quiet = console.error;
    console.error = () => {};
    try {
      await assert.rejects(
        withTransaction(async () => {
          throw new Error("original");
        }),
        /original/,
      );
    } finally {
      console.error = quiet;
      db.getConnection = mem.getConnection;
    }
  });

  test("the executor refuses an empty statement or missing parameters", async () => {
    await withTransaction(async (tx) => {
      await assert.rejects(tx.execute("   ", []), /non-empty/);
      await assert.rejects(tx.execute("SELECT 1"), /parameters/);
    });
  });
});
