# Database migrations for the team

The application now requires admin, moderation, audit, and reports database columns/tables.

## Apply the team update to an existing database

Run this file once in MySQL against the database named in `backend/.env`:

```text
backend/db/migrations/003_team_database_update.sql
```

MySQL examples:

```bash
mysql -u root -p evangadi_forum < backend/db/migrations/003_team_database_update.sql
```

Or import `003_team_database_update.sql` through phpMyAdmin/MySQL Workbench.

## Promote an admin

Uncomment and run the update in the migration file, replacing the email, or run:

```sql
UPDATE users
SET role = 'admin'
WHERE email = 'admin@example.com';
```

## Fresh database setup

For a new database, use:

```bash
mysql -u root -p < backend/db/schema.sql
```

Do not run both the fresh schema and the team update unless the migration clearly reports duplicate-column errors. The team update is for existing databases only.

## Soft-delete content update

Existing databases must also apply:

```text
backend/db/migrations/004_soft_delete_content.sql
```

This adds `is_deleted` and `deleted_at` to questions and answers. User deletions only set these fields and preserve relationships.

## Duplicate PDF detection

Existing databases must also apply the following, or every PDF upload fails with `Unknown column 'file_hash'`:

```text
backend/db/migrations/005_document_file_hash.sql
```

It adds `documents.file_hash` and a unique key on `(user_id, file_hash)`. It changes no existing rows and is safe to run again.

Then fingerprint the documents that were uploaded earlier, from the `backend` folder. The first command only reports; the second writes:

```bash
node db/backfill-file-hashes.js
node db/backfill-file-hashes.js --apply
```

Documents whose PDF is missing, or that are not `ready`, are listed and keep an empty fingerprint, so duplicates of them are not detected.

## AI chatbot tables

Existing databases must also apply:

```text
backend/db/migrations/006_chatbot.sql
```

This creates `chat_sessions` and `chat_messages` with user ownership and cascading deletion.
Without it every chatbot request fails (the tables do not exist). Apply it with the `mysql` client
against the database named in `backend/.env` (it is safe to run again and changes no existing rows),
and take a backup first:

```bash
mysql -u <user> -p <database> < backend/db/migrations/006_chatbot.sql
```

Conversations are kept until the user deletes them; deleting a user deletes their conversations.

## Email verification and password reset

Existing databases must also apply:

```text
backend/db/migrations/007_email_verification_password_reset.sql
```

It adds `users.email_verified_at` and `users.token_version`, and creates `auth_tokens`
(only the SHA-256 hash of each emailed token is stored; tokens are single-use and expire).

- **Nobody is locked out:** every user that exists when it runs (including moderators and
  admins) is marked verified with the migration time. Users who register afterwards start
  unverified. Passwords, roles, statuses and `updated_at` are not changed.
- **Safe to run again.** Each step is applied only if missing, and a second run never marks
  a user as verified. It needs no `ADD COLUMN IF NOT EXISTS`. It was tested on MySQL 5.7.24 only; on MySQL 8 or
  MariaDB, run the check query below after applying it.
- **Apply it before deploying the code** that reads these columns, otherwise authenticated
  requests fail with an unknown-column error.
- **Take a backup first**, then apply it with the `mysql` client against the database named
  in `backend/.env`. Never run `schema.sql` against an existing database.

```bash
mysqldump -u <user> -p --single-transaction <database> > backup-before-007.sql
mysql -u <user> -p <database> < backend/db/migrations/007_email_verification_password_reset.sql
```

Check the result (all existing users should be verified, `token_version` should be 0):

```sql
SELECT COUNT(*) AS users, SUM(email_verified_at IS NOT NULL) AS verified FROM users;
```

To undo it (only if no code depends on it yet): drop `auth_tokens`, then drop the two `users` columns.

## User profile fields

Existing databases must apply:

```text
backend/db/migrations/012_user_profile.sql
```

This adds only `users.avatar_url` and `users.bio`. It is safe to run more than once and does not copy or change email, password, role, account status, or authentication fields.

## Moderation report and audit hardening

Existing databases must apply these hardening migrations in order after migration 003 (which creates the reports and moderation audit tables):

```text
backend/db/migrations/009_admin_moderation_hardening.sql
backend/db/migrations/010_audit_append_only.sql
backend/db/migrations/011_audit_actor_restrict.sql
```

- **009** adds the report review lifecycle (`reports.status` gains `under_review`,
  plus `under_review_by` and `under_review_at`) and moderation indexes. Without it the
  admin Reports tab fails with an unknown-column error.
- **010** adds triggers that reject any update or deletion of `moderation_audit_logs`
  rows, so the moderation history is append-only.
- **011** changes `moderation_audit_logs.actor_id` from `ON DELETE CASCADE` to
  `ON DELETE RESTRICT`. MySQL does not run triggers for cascaded deletes, so without it
  deleting a user would silently remove the audit entries they wrote. After 011 a user
  who has audit entries cannot be deleted: ban the account instead. (The application
  never deletes users.)

The SQL files retain comments about their earlier names. The earlier `008_answer_comments.sql` is not present in this checkout and is not a prerequisite for these hardening changes; the current files are 009–011. The project has no migration-tracking table, so nothing records which files have run. Migrations 009–011 are safe to run again; do not assume every older migration is repeatable.

**Privileges:** ALTER, INDEX, REFERENCES and TRIGGER on the forum database. When
binary logging is on (`SELECT @@log_bin` returns 1), MySQL 5.7 also needs SUPER for
`CREATE TRIGGER`, or the server setting `log_bin_trust_function_creators = 1`.

**Take a backup first**, then apply them with the `mysql` client against the database
named in `backend/.env`:

```bash
mysqldump -u <user> -p --single-transaction --routines --triggers <database> > backup-before-009.sql
mysql -u <user> -p <database> < backend/db/migrations/009_admin_moderation_hardening.sql
mysql -u <user> -p <database> < backend/db/migrations/010_audit_append_only.sql
mysql -u <user> -p <database> < backend/db/migrations/011_audit_actor_restrict.sql
```

Check the result:

```sql
SHOW COLUMNS FROM reports LIKE 'under_review%';      -- 2 rows
SHOW TRIGGERS LIKE 'moderation_audit_logs';           -- 2 triggers
SELECT delete_rule FROM information_schema.referential_constraints
WHERE constraint_schema = DATABASE() AND table_name = 'moderation_audit_logs'; -- RESTRICT
```
