import dotenv from "dotenv";
import pg from "pg";

dotenv.config();

const { Pool } = pg;
const connectionString = process.env.DATABASE_URL?.trim();

if (!connectionString) {
  throw new Error("DATABASE_URL is required to connect to PostgreSQL.");
}

const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: Number(process.env.DB_POOL_MAX || 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

// Existing services use mysql2's ? placeholders. Convert only unquoted SQL
// placeholders so question marks inside literals and comments remain intact.
const toPostgresPlaceholders = (sql) => {
  let output = "";
  let parameter = 0;
  let state = "normal";

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    const next = sql[index + 1];

    if (state === "single") {
      output += char;
      if (char === "'" && next === "'") output += sql[++index];
      else if (char === "'") state = "normal";
      continue;
    }
    if (state === "double") {
      output += char;
      if (char === '"' && next === '"') output += sql[++index];
      else if (char === '"') state = "normal";
      continue;
    }
    if (state === "line-comment") {
      output += char;
      if (char === "\n") state = "normal";
      continue;
    }
    if (state === "block-comment") {
      output += char;
      if (char === "*" && next === "/") {
        output += sql[++index];
        state = "normal";
      }
      continue;
    }

    if (char === "'") state = "single";
    else if (char === '"') state = "double";
    else if (char === "-" && next === "-") {
      output += char + next;
      index += 1;
      state = "line-comment";
      continue;
    } else if (char === "/" && next === "*") {
      output += char + next;
      index += 1;
      state = "block-comment";
      continue;
    } else if (char === "?") {
      parameter += 1;
      output += `$${parameter}`;
      continue;
    }
    output += char;
  }
  return output;
};

const primaryKeys = {
  users: "user_id",
  questions: "question_id",
  answers: "answer_id",
  question_vectors: "vector_id",
  moderation_audit_logs: "log_id",
  reports: "report_id",
  chat_sessions: "session_id",
  chat_messages: "message_id",
  auth_tokens: "token_id",
  documents: "document_id",
  document_chunks: "chunk_id",
  document_chunk_vectors: "chunk_vector_id",
};

const prepareSql = (sql) => {
  let prepared = sql.replace(
    /JSON_EXTRACT\(\s*([a-zA-Z_][\w]*\.)?metadata\s*,\s*'\$\.authorId'\s*\)/gi,
    (_, prefix = "") => `(${prefix}metadata->>'authorId')::BIGINT`,
  );
  const insert = prepared.match(/^\s*INSERT\s+INTO\s+([a-zA-Z_][\w]*)/i);
  let returningKey = null;
  if (insert && !/\bRETURNING\b/i.test(prepared)) {
    returningKey = primaryKeys[insert[1].toLowerCase()] || null;
    if (returningKey)
      prepared = `${prepared.trim().replace(/;\s*$/, "")} RETURNING ${returningKey}`;
  }
  return { sql: toPostgresPlaceholders(prepared), returningKey };
};

const translateError = (error) => {
  if (error?.constraint) error.sqlMessage = error.constraint;
  if (error?.code === "23505") error.code = "ER_DUP_ENTRY";
  else if (error?.code === "23503") error.code = "ER_NO_REFERENCED_ROW_2";
  else if (error?.code === "42703") error.code = "ER_BAD_FIELD_ERROR";
  else if (error?.code === "42P01") error.code = "ER_NO_SUCH_TABLE";
  return error;
};

const mysqlResult = (result, returningKey) => {
  const rows = result.rows || [];
  const command = String(result.command || "").toUpperCase();
  const insertId = returningKey ? (rows[0]?.[returningKey] ?? null) : null;
  return {
    affectedRows: Number(result.rowCount || 0),
    rowCount: Number(result.rowCount || 0),
    insertId: insertId === null ? null : Number(insertId),
    rows,
    fields: result.fields,
    command: result.command,
  };
};

const executeOn = async (client, sql, params = []) => {
  if (typeof sql !== "string" || !sql.trim()) {
    throw new Error("SQL query must be a non-empty string");
  }

  if (
    !Array.isArray(params) &&
    (params === null || typeof params !== "object")
  ) {
    throw new Error("SQL parameters must be an array or object");
  }

  let prepared;

  try {
    prepared = prepareSql(sql);

    const result = await client.query(prepared.sql, params);

    return mysqlResult(result, prepared.returningKey);
  } catch (error) {
    console.error("\n========== POSTGRESQL QUERY ERROR ==========");
    console.error("Error code:", error?.code);
    console.error("Error message:", error?.message);
    console.error("SQL executed:\n", prepared?.sql || sql);
    console.error(
      "Parameter types:",
      Array.isArray(params)
        ? params.map((value) => typeof value)
        : "Named parameters",
    );
    console.error("============================================\n");

    throw translateError(error);
  }
};

const legacyExecute = async (client, sql, params = []) => {
  const result = await executeOn(client, sql, params);
  return result.command === "SELECT" ? [result.rows, result.fields] : [result];
};

const wrapConnection = (client) => ({
  execute: (sql, params = []) => legacyExecute(client, sql, params),
  query: (sql, params = []) => legacyExecute(client, sql, params),
  beginTransaction: () => client.query("BEGIN"),
  commit: () => client.query("COMMIT"),
  rollback: () => client.query("ROLLBACK"),
  release: () => client.release(),
  destroy: () => client.release(true),
});

// A small mysql2-shaped facade keeps service behavior stable while queries run
// on PostgreSQL. Services can be converted incrementally without two drivers.
export const db = {
  getConnection: async () => wrapConnection(await pool.connect()),
  execute: (sql, params = []) => legacyExecute(pool, sql, params),
  query: (sql, params = []) => legacyExecute(pool, sql, params),
  end: () => pool.end(),
};

export const safeExecute = async (sql, params = []) => {
  const result = await db.execute(sql, params);

  // SELECT queries return [rows, fields] in the legacy MySQL facade.
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0])
  ) {
    return result[0];
  }

  // INSERT, UPDATE, and DELETE return [result].
  return Array.isArray(result) ? result[0] : result;
};


export const withTransaction = async (work) => {
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();

    const result = await work({
      execute: async (sql, params) => {
        // Validate SQL and parameters, even when using a mocked database.
        if (typeof sql !== "string" || !sql.trim()) {
          throw new Error("SQL statement must be a non-empty string");
        }

        if (params === undefined || params === null) {
          throw new Error("SQL parameters must be provided");
        }

        prepareSql(sql, params);

        const response = await connection.execute(sql, params);

        // Unwrap SELECT results from the MySQL-compatible facade.
        if (
          Array.isArray(response) &&
          response.length === 2 &&
          Array.isArray(response[0])
        ) {
          return response[0];
        }

        // Unwrap INSERT, UPDATE, and DELETE results.
        return Array.isArray(response) ? response[0] : response;
      },
    });

    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error("Transaction rollback failed:", rollbackError?.code);
    }

    throw error;
  } finally {
    connection.release();
  }
};


export const closeDatabase = () => pool.end();
