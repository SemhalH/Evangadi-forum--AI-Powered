import dotenv from "dotenv";
import pg from "pg";

dotenv.config();

const { Client } = pg;

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error("DATABASE_URL is missing from your .env file.");
  process.exit(1);
}

const client = new Client({
  connectionString,
  ssl: {
    rejectUnauthorized: false,
  },
});

try {
  await client.connect();

  const result = await client.query(
    "SELECT version() AS version, current_database() AS database",
  );

  console.log("Successfully connected to PostgreSQL!");
  console.log("Database:", result.rows[0].database);
  console.log("PostgreSQL:", result.rows[0].version);
} catch (error) {
  console.error("PostgreSQL connection failed:", error.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
