# Database setup

The backend now uses Supabase PostgreSQL through `DATABASE_URL`.

## Existing Supabase database

The current tables and indexes were created from `db/schema.postgres.sql`.
Do not run the schema file again against that database: it creates the tables
and enum types from scratch.

## New PostgreSQL database

Run `db/schema.postgres.sql` once on an empty PostgreSQL database. The file
defines the complete application schema, including auth, forum, moderation,
chat, and document tables.

## Older migration files

The numbered SQL files in this folder document earlier MySQL-only changes.
They use MySQL syntax and are not PostgreSQL migrations. Do not run them on
Supabase. If the PostgreSQL schema needs a future change, add a new PostgreSQL
migration and update the schema snapshot to match.

## Backfill document file hashes

To preview fingerprints for ready documents whose `file_hash` is empty:

```bash
node db/backfill-file-hashes.js
```

To write the fingerprints after reviewing the preview:

```bash
node db/backfill-file-hashes.js --apply
```
