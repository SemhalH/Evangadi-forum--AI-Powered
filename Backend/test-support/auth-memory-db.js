// Lives outside test/ because `node --test` runs every file inside it.
//
// An in-memory stand-in for the MySQL pool for the auth routes: users and
// auth_tokens. It understands exactly the statements the auth code sends and
// throws on anything else, so a test can never reach the real development
// database. Token statements are handled by auth-token-memory-db.js.
//
// `NOW()` is the fake clock (milliseconds) shared with the token table, moved
// with `advance()`. Every statement runs in one step, as one MySQL statement
// does. Transactions work: rollback() restores users and tokens as they were
// at begin.
import bcrypt from "bcryptjs";
import { createAuthTokenMemoryDb } from "./auth-token-memory-db.js";

const clean = (sql) => String(sql).replace(/\s+/g, " ").trim();

const SQL = {
  emailExists: "SELECT user_id FROM users WHERE email = ? LIMIT 1",
  insertUser:
    "INSERT INTO users (first_name, last_name, email, password_hash) VALUES (?, ?, ?, ?)",
  login:
    "SELECT user_id, first_name, last_name, email, password_hash, role, account_status, suspended_until, email_verified_at, token_version, avatar_url FROM users WHERE email = ? LIMIT 1",
  clearSuspension:
    "UPDATE users SET account_status = 'active', suspended_until = NULL, suspension_reason = NULL WHERE user_id = ? AND account_status = 'suspended'",
  insertAudit:
    "INSERT INTO moderation_audit_logs (actor_id, target_type, target_id, action_type, note, metadata) VALUES (?, ?, ?, ?, ?, ?)",
  authenticate:
    "SELECT account_status, suspended_until, email_verified_at, token_version FROM users WHERE user_id = ? LIMIT 1",
  me: "SELECT user_id, first_name, last_name, email, role, account_status, email_verified_at, avatar_url FROM users WHERE user_id = ? LIMIT 1",
  roleAndStatus: "SELECT role, account_status FROM users WHERE user_id = ? LIMIT 1",
  resendLookup:
    "SELECT user_id, first_name, email, account_status, email_verified_at FROM users WHERE email = ? LIMIT 1",
  forgotLookup:
    "SELECT user_id, first_name, email, account_status FROM users WHERE email = ? LIMIT 1",
  verify:
    "UPDATE users SET email_verified_at = NOW() WHERE user_id = ? AND email_verified_at IS NULL",
  reset:
    "UPDATE users SET password_hash = ?, token_version = token_version + 1, email_verified_at = COALESCE(email_verified_at, NOW()) WHERE user_id = ?",
};

export const createAuthMemoryDb = ({ now } = {}) => {
  const tokenDb = createAuthTokenMemoryDb({ users: [], now });
  const state = { users: new Map(), nextUserId: 1, audit: [] };
  const log = { statements: [], transactions: 0, commits: 0, rollbacks: 0, released: 0 };
  const failures = [];
  let snapshot = null;

  const at = () => new Date(tokenDb.state.now);
  const find = (id) => state.users.get(id);
  const byEmail = (email) => [...state.users.values()].find((u) => u.email === email);

  const execute = async (rawSql, params = []) => {
    const sql = clean(rawSql);
    log.statements.push({ sql, params });

    const failure = failures.findIndex((f) => sql.includes(f.match));
    if (failure !== -1) throw failures.splice(failure, 1)[0].error;

    switch (sql) {
      case SQL.emailExists: {
        const user = byEmail(params[0]);
        return [user ? [{ user_id: user.user_id }] : []];
      }
      case SQL.insertUser: {
        const [first_name, last_name, email, password_hash] = params;
        if (byEmail(email)) {
          throw Object.assign(new Error("duplicate email"), { code: "ER_DUP_ENTRY" });
        }
        const user = {
          user_id: state.nextUserId++,
          first_name,
          last_name,
          email,
          password_hash,
          role: "user",
          account_status: "active",
          suspended_until: null,
          email_verified_at: null,
          token_version: 0,
          avatar_url: null,
        };
        state.users.set(user.user_id, user);
        tokenDb.state.users.add(user.user_id);
        return [{ insertId: user.user_id, affectedRows: 1 }];
      }
      case SQL.login:
        return [byEmail(params[0]) ? [{ ...byEmail(params[0]) }] : []];
      case SQL.clearSuspension: {
        const user = find(params[0]);
        if (!user || user.account_status !== "suspended") return [{ affectedRows: 0 }];
        Object.assign(user, { account_status: "active", suspended_until: null });
        return [{ affectedRows: 1 }];
      }
      case SQL.insertAudit: {
        const [actor_id, target_type, target_id, action_type, note, metadata] = params;
        state.audit.push({ actor_id, target_type, target_id, action_type, note, metadata: JSON.parse(metadata) });
        return [{ insertId: state.audit.length, affectedRows: 1 }];
      }
      case SQL.authenticate: {
        const user = find(params[0]);
        return [
          user
            ? [
                {
                  account_status: user.account_status,
                  suspended_until: user.suspended_until,
                  email_verified_at: user.email_verified_at,
                  token_version: user.token_version,
                },
              ]
            : [],
        ];
      }
      case SQL.me: {
        const user = find(params[0]);
        return [user ? [{ ...user }] : []];
      }
      case SQL.roleAndStatus: {
        const user = find(params[0]);
        return [user ? [{ role: user.role, account_status: user.account_status }] : []];
      }
      case SQL.resendLookup:
      case SQL.forgotLookup: {
        const user = byEmail(params[0]);
        return [user ? [{ ...user }] : []];
      }
      case SQL.verify: {
        const user = find(params[0]);
        if (!user || user.email_verified_at !== null) return [{ affectedRows: 0 }];
        user.email_verified_at = at();
        return [{ affectedRows: 1 }];
      }
      case SQL.reset: {
        const [passwordHash, userId] = params;
        const user = find(userId);
        if (!user) return [{ affectedRows: 0 }];
        user.password_hash = passwordHash;
        user.token_version += 1;
        user.email_verified_at ??= at();
        return [{ affectedRows: 1 }];
      }
      default:
        return tokenDb.execute(rawSql, params);
    }
  };

  const copy = () => ({
    users: new Map([...state.users].map(([id, u]) => [id, { ...u }])),
    nextUserId: state.nextUserId,
    audit: [...state.audit],
    tokens: tokenDb.state.tokens.map((t) => ({ ...t })),
    nextTokenId: tokenDb.state.nextTokenId,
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
      if (snapshot) {
        state.users = snapshot.users;
        state.nextUserId = snapshot.nextUserId;
        state.audit = snapshot.audit;
        tokenDb.state.tokens = snapshot.tokens;
        tokenDb.state.nextTokenId = snapshot.nextTokenId;
      }
      snapshot = null;
    },
    release() {
      log.released += 1;
    },
  });

  return {
    state,
    tokens: tokenDb.state,
    log,
    execute,
    getConnection,
    /** Move the fake database clock forward. */
    advance: (ms) => tokenDb.advance(ms),
    get now() {
      return tokenDb.state.now;
    },
    /** Make the next statement containing `match` throw `error`. */
    failNext: (match, error) => failures.push({ match, error }),
    /**
     * Adds an account directly (a test fixture). `verified: false` makes an
     * unverified one; `emailVerifiedAt` can be set to a specific time.
     */
    async addUser({
      firstName = "Test",
      lastName = "Person",
      email,
      password = "correct-password-1",
      role = "user",
      status = "active",
      suspendedUntil = null,
      verified = true,
      tokenVersion = 0,
      avatarUrl = null,
    }) {
      const user = {
        user_id: state.nextUserId++,
        first_name: firstName,
        last_name: lastName,
        email,
        password_hash: await bcrypt.hash(password, 4),
        role,
        account_status: status,
        suspended_until: suspendedUntil,
        email_verified_at: verified ? new Date(0) : null,
        token_version: tokenVersion,
        avatar_url: avatarUrl,
      };
      state.users.set(user.user_id, user);
      tokenDb.state.users.add(user.user_id);
      return user;
    },
    byEmail,
    find,
    install(db) {
      db.execute = execute;
      db.getConnection = getConnection;
    },
    reset() {
      state.users = new Map();
      state.nextUserId = 1;
      state.audit = [];
      tokenDb.state.users.clear();
      tokenDb.reset();
      failures.length = 0;
      log.statements.length = 0;
      Object.assign(log, { transactions: 0, commits: 0, rollbacks: 0, released: 0 });
    },
  };
};
