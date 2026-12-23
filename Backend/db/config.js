import dotenv from "dotenv";
dotenv.config();

import mysql from "mysql2/promise";

// Create a reusable MySQL connection pool
// export const db = mysql.createPool({
//   host: process.env.DB_HOST || "localhost",
//   user: process.env.DB_USER || "root",
//   password: process.env.DB_PASS || "",
//   database: process.env.DB_NAME || "evangadi_forum",
//   port: Number(process.env.DB_PORT || 3306),
// });
export const db = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 4000),
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  ssl: {
    minVersion: "TLSv1.2",
  },
  waitForConnections: true,
  connectionLimit: 10,
});

// Validate SQL parameters
const ensureParams = (params) => {
  if (params === undefined || params === null) {
    throw new Error("SQL parameters are required");
  }

  const isArray = Array.isArray(params);
  const isObject = !isArray && typeof params === "object";

  if (!isArray && !isObject) {
    throw new Error("SQL parameters must be an array or object");
  }
};

// Execute SQL queries safely using prepared statements
export const safeExecute = async (sql, params) => {
  if (typeof sql !== "string" || sql.trim().length === 0) {
    throw new Error("SQL query must be a non-empty string");
  }

  ensureParams(params);

  const [result] = await db.execute(sql, params);
  return result;
};

/**
 * Runs `work` inside one transaction on a single pooled connection: commit if
 * it resolves, roll back (and rethrow) if it throws. `work` receives a
 * `{ execute(sql, params) }` with the same contract as `safeExecute`, and must
 * use it for every statement that belongs to the transaction.
 */
export const withTransaction = async (work) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work({
      execute: async (sql, params) => {
        if (typeof sql !== "string" || sql.trim().length === 0) {
          throw new Error("SQL query must be a non-empty string");
        }
        ensureParams(params);
        const [rows] = await connection.execute(sql, params);
        return rows;
      },
    });
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      // The original failure is the one worth reporting.
      console.error("Transaction rollback failed:", rollbackError?.code);
    }
    throw error;
  } finally {
    connection.release();
  }
};
