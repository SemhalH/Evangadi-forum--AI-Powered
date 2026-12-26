// Lives outside test/ because `node --test` runs every file inside it.
//
// A small in-memory stand-in for the MySQL pool, only for `auth_tokens` (and
// the user-row lock that issuing a token takes). It understands exactly the
// statements authToken.service.js sends and throws on anything else, so a test
// can never reach the real development database.
//
// `NOW()` is the fake clock `state.now` (milliseconds), which a test moves with
// `advance()` instead of waiting. Like MySQL, UPDATE reports only rows it
// changed and the whole UPDATE is one step, so "consume once" can be tested;
// the real database's behaviour under true concurrency was verified separately.
// Transactions work: rollback() puts everything back as it was at begin.

const clean = (sql) => String(sql).replace(/\s+/g, " ").trim();

export const createAuthTokenMemoryDb = ({ users = [1, 2], now = 1_700_000_000_000 } = {}) => {
  const state = {
    users: new Set(users),
    tokens: [],
    nextTokenId: 1,
    now,
  };
  const log = { statements: [], transactions: 0, commits: 0, rollbacks: 0, released: 0 };
  const failures = [];
  let snapshot = null;

  const execute = async (rawSql, params = []) => {
    const sql = clean(rawSql);
    log.statements.push({ sql, params });

    const failure = failures.findIndex((f) => sql.includes(f.match));
    if (failure !== -1) throw failures.splice(failure, 1)[0].error;

    if (sql === "SELECT user_id FROM users WHERE user_id = ? LIMIT 1 FOR UPDATE") {
      return [state.users.has(params[0]) ? [{ user_id: params[0] }] : []];
    }

    // Ends every earlier unused token of this user and purpose.
    if (
      sql ===
      "UPDATE auth_tokens SET used_at = NOW() WHERE user_id = ? AND purpose = ? AND used_at IS NULL"
    ) {
      const [userId, purpose] = params;
      let changed = 0;
      for (const token of state.tokens) {
        if (token.user_id === userId && token.purpose === purpose && token.used_at === null) {
          token.used_at = state.now;
          changed += 1;
        }
      }
      return [{ affectedRows: changed }];
    }

    if (
  sql ===
  "INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, NOW() + (? * INTERVAL '1 second'))"
  ){
      const [userId, purpose, tokenHash, seconds] = params;
      if (!state.users.has(userId)) {
        throw Object.assign(new Error("FK users"), { code: "ER_NO_REFERENCED_ROW_2" });
      }
      if (state.tokens.some((t) => t.token_hash === tokenHash)) {
        throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
      }
      state.tokens.push({
        token_id: state.nextTokenId++,
        user_id: userId,
        purpose,
        token_hash: tokenHash,
        expires_at: state.now + seconds * 1000,
        used_at: null,
        created_at: state.now,
      });
      return [{ insertId: state.nextTokenId - 1, affectedRows: 1 }];
    }

    // Consume: one step, so it changes at most one row once.
    if (
      sql ===
      "UPDATE auth_tokens SET used_at = NOW() WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > NOW()"
    ) {
      const [tokenHash, purpose] = params;
      const token = state.tokens.find(
        (t) =>
          t.token_hash === tokenHash &&
          t.purpose === purpose &&
          t.used_at === null &&
          t.expires_at > state.now,
      );
      if (!token) return [{ affectedRows: 0 }];
      token.used_at = state.now;
      return [{ affectedRows: 1 }];
    }

    if (sql === "SELECT user_id FROM auth_tokens WHERE token_hash = ? LIMIT 1") {
      return [
        state.tokens
          .filter((t) => t.token_hash === params[0])
          .map((t) => ({ user_id: t.user_id })),
      ];
    }

    if (
      sql ===
      "DELETE FROM auth_tokens WHERE expires_at < NOW() - (? * INTERVAL '1 day')"
    ) {
      const cutoff = state.now - params[0] * 24 * 60 * 60 * 1000;
      const before = state.tokens.length;
      state.tokens = state.tokens.filter((t) => !(t.expires_at < cutoff));
      return [{ affectedRows: before - state.tokens.length }];
    }

    throw new Error(`Unexpected SQL in auth token test: ${sql}`);
  };

  const copy = () => ({
    tokens: state.tokens.map((t) => ({ ...t })),
    nextTokenId: state.nextTokenId,
  });

  const getConnection = async () => ({
    execute,
    async beginTransaction() {
      log.transactions += 1;
      snapshot = copy();
    },
    async commit() {
      log.commits += 1;
      snapshot = null;
    },
    async rollback() {
      log.rollbacks += 1;
      if (snapshot) Object.assign(state, snapshot);
      snapshot = null;
    },
    release() {
      log.released += 1;
    },
  });

  return {
    state,
    log,
    execute,
    getConnection,
    /** Move the fake database clock forward. */
    advance: (ms) => {
      state.now += ms;
    },
    /** Make the next statement containing `match` throw `error`. */
    failNext: (match, error) => failures.push({ match, error }),
    /** Install into the real pool object so the code under test uses it. */
    install(db) {
      db.execute = execute;
      db.getConnection = getConnection;
    },
    reset() {
      state.tokens = [];
      state.nextTokenId = 1;
      failures.length = 0;
      log.statements.length = 0;
      Object.assign(log, { transactions: 0, commits: 0, rollbacks: 0, released: 0 });
    },
  };
};
