// Lives outside test/ because `node --test` runs every file inside it.
//
// A small in-memory stand-in for the MySQL pool, only for the chat tables.
// It understands exactly the statements the chat code sends and throws on
// anything else, so a test can never reach the real development database.
// Transactions work: rollback() puts everything back as it was at begin.

const clean = (sql) => String(sql).replace(/\s+/g, " ").trim();
const limitOf = (sql, fallback) => Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? fallback);

export const createChatMemoryDb = ({ users = [1, 2] } = {}) => {
  const state = {
    accounts: new Map(users.map((id) => [id, "active"])),
    sessions: [],
    messages: [],
    nextSessionId: 1,
    nextMessageId: 1,
    clock: 1,
  };
  const log = { transactions: 0, commits: 0, rollbacks: 0, released: 0 };
  /** Set to make the next matching statement fail, e.g. { match: "role, content, model_name", error } */
  const failures = [];
  let snapshot = null;

  const tick = () => state.clock++;

  const execute = async (rawSql, params = []) => {
    const sql = clean(rawSql);
    const p = params;

    const failure = failures.findIndex((f) => sql.includes(f.match));
    if (failure !== -1) throw failures.splice(failure, 1)[0].error;

    if (sql.startsWith("SELECT account_status, suspended_until, email_verified_at, token_version FROM users")) {
      const status = state.accounts.get(p[0]);
      return [
        status
          ? [
              {
                account_status: status,
                suspended_until: null,
                email_verified_at: new Date(0),
                token_version: 0,
              },
            ]
          : [],
      ];
    }

    if (sql.startsWith("SELECT session_id FROM chat_sessions WHERE session_id = ?")) {
      return [
        state.sessions
          .filter((s) => s.session_id === p[0] && s.user_id === p[1])
          .map((s) => ({ session_id: s.session_id })),
      ];
    }

    if (sql.startsWith("INSERT INTO chat_sessions")) {
      if (!state.accounts.has(p[0])) {
        throw Object.assign(new Error("FK users"), { code: "ER_NO_REFERENCED_ROW_2" });
      }
      const row = {
        session_id: state.nextSessionId++,
        user_id: p[0],
        title: p[1],
        is_archived: false,
        created_at: tick(),
        updated_at: tick(),
      };
      state.sessions.push(row);
      return [{ insertId: row.session_id, affectedRows: 1 }];
    }

    if (sql.startsWith("INSERT INTO chat_messages")) {
      const isAssistant = sql.includes("'assistant'");
      const [sessionId, userId] = p;
      if (!state.sessions.some((s) => s.session_id === sessionId)) {
        throw Object.assign(new Error("FK chat_sessions"), {
          code: "ER_NO_REFERENCED_ROW_2",
        });
      }
      const row = {
        message_id: state.nextMessageId++,
        session_id: sessionId,
        user_id: userId,
        role: isAssistant ? "assistant" : "user",
        content: p[2],
        model_name: isAssistant ? p[3] : null,
        created_at: tick(),
      };
      state.messages.push(row);
      return [{ insertId: row.message_id, affectedRows: 1 }];
    }

    if (sql.startsWith("SELECT role, content FROM chat_messages")) {
      const rows = state.messages
        .filter((m) => m.session_id === p[0] && m.user_id === p[1])
        .sort((a, b) => b.message_id - a.message_id)
        .slice(0, limitOf(sql, 1000))
        .map(({ role, content }) => ({ role, content }));
      return [rows];
    }

    if (sql.startsWith("SELECT message_id, role, content, model_name, created_at FROM chat_messages")) {
      const descending = sql.includes("created_at DESC");
      const rows = state.messages
        .filter((m) => m.session_id === p[0] && m.user_id === p[1])
        .sort((a, b) =>
          descending ? b.message_id - a.message_id : a.message_id - b.message_id,
        )
        .slice(0, limitOf(sql, 1000));
      return [rows.map((row) => ({ ...row }))];
    }

    if (sql.startsWith("UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP")) {
      const row = state.sessions.find((s) => s.session_id === p[0] && s.user_id === p[1]);
      if (row) row.updated_at = tick();
      return [{ affectedRows: row ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE chat_sessions SET ")) {
      // Rename / archive: "title = ?, is_archived = ?, updated_at = CURRENT_TIMESTAMP"
      const assignments = /SET (.*), updated_at/.exec(sql)[1].split(", ");
      const [sessionId, userId] = p.slice(-2);
      const row = state.sessions.find(
        (s) => s.session_id === sessionId && s.user_id === userId,
      );
      if (row) {
        assignments.forEach((assignment, index) => {
          row[assignment.split(" = ")[0]] = p[index];
        });
        row.updated_at = tick();
      }
      return [{ affectedRows: row ? 1 : 0 }];
    }

    if (sql.startsWith("SELECT session_id, title, is_archived, created_at, updated_at FROM chat_sessions WHERE user_id = ?")) {
      const rows = state.sessions
        .filter(
          (s) =>
            s.user_id === p[0] &&
            (p[1] === true || p[1] === 1 || !s.is_archived),
        )
        .sort(
          (a, b) => b.updated_at - a.updated_at || b.session_id - a.session_id,
        )
        .slice(0, limitOf(sql, 1000))
        .map(({ user_id, ...rest }) => ({ ...rest })); // eslint-disable-line no-unused-vars
      return [rows];
    }

    if (sql.startsWith("SELECT session_id, title, is_archived, created_at, updated_at FROM chat_sessions WHERE session_id = ?")) {
      return [
        state.sessions
          .filter((s) => s.session_id === p[0] && s.user_id === p[1])
          .map(({ user_id, ...rest }) => ({ ...rest })), // eslint-disable-line no-unused-vars
      ];
    }

    if (sql.startsWith("DELETE FROM chat_sessions")) {
      const before = state.sessions.length;
      const doomed = state.sessions.filter(
        (s) => s.session_id === p[0] && s.user_id === p[1],
      );
      state.sessions = state.sessions.filter((s) => !doomed.includes(s));
      // ON DELETE CASCADE
      state.messages = state.messages.filter(
        (m) => !doomed.some((s) => s.session_id === m.session_id),
      );
      return [{ affectedRows: before - state.sessions.length }];
    }

    throw new Error(`Unexpected SQL in chat test: ${sql}`);
  };

  const copy = () => ({
    sessions: state.sessions.map((s) => ({ ...s })),
    messages: state.messages.map((m) => ({ ...m })),
    nextSessionId: state.nextSessionId,
    nextMessageId: state.nextMessageId,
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
    /** Make the next statement containing `match` throw `error`. */
    failNext: (match, error) => failures.push({ match, error }),
    /** Install into the real pool object so the code under test uses it. */
    install(db) {
      db.execute = execute;
      db.getConnection = getConnection;
    },
    reset() {
      state.sessions = [];
      state.messages = [];
      state.nextSessionId = 1;
      state.nextMessageId = 1;
      failures.length = 0;
      Object.assign(log, { transactions: 0, commits: 0, rollbacks: 0, released: 0 });
    },
  };
};
