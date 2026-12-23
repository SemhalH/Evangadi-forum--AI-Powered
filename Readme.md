
# Evangadi Forum

A full-stack learning community for asking technical questions, sharing answers, and studying course materials. The project combines a conventional Q&A forum with semantic discovery, AI writing support, private PDF libraries, and multi-document retrieval-augmented generation (RAG).

## Live Demo

🚀 **Live Website:** [Visit Evangadi Forum](YOUR_LIVE_DEMO_URL)

> The live demo link will be available soon.

## Contents

- [What the project does](#what-the-project-does)
- [Features](#features)
- [How it is built](#how-it-is-built)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Database setup](#database-setup)
- [Configuration](#configuration)
- [Run locally](#run-locally)
- [API overview](#api-overview)
- [Security and data handling](#security-and-data-handling)
- [Checks](#checks)
- [Known limitations](#known-limitations)
- [Improvement ideas](#improvement-ideas)
- [Contributing](#contributing)

## What the project does

Evangadi Forum gives learners one place to ask technical questions, find related discussions, write answers, and work from their own learning documents. The forum is useful without AI; Gemini adds optional semantic search, draft feedback, translation, chat, and document-grounded answers.

The repository contains two independently installed applications: a React/Vite frontend and an Express API backed by MySQL. It has no root-level application scripts. The main user interface is responsive and includes loading, empty, and error states.

## Features

### Forum and discovery

- Public landing and authentication pages; protected learner pages.
- Create an account, verify email, sign in, request a password reset, and end existing sessions when a password is reset.
- Browse a paginated question feed, search by keyword, and view a user's own questions.
- Create questions, view answers, and post answers. The API prevents answering your own question.
- Semantic question search and related-question recommendations using Gemini embeddings.
- AI Draft Coach suggests ways to improve a question; AI Answer Fit gives a qualitative assessment of an answer draft. Suggestions do not submit or overwrite the user's text.

### Learning documents and AI

- Upload, list, preview, search, and delete private PDFs in a personal library.
- Select one or more owned documents to find relevant passages or ask a question across the selected set.
- RAG answers include document and page citations, with links back to the source PDF page. Citation validation includes a controlled retry.
- A floating chatbot supports saved conversations, history, retry after provider errors, and per-user request limits.
- Authenticated site translation is available through the translation service and site translator control.

### Profiles and community administration

- Edit profile information and upload or remove a profile picture.
- Report questions, answers, or users, and view submitted reports.
- Admin and moderator tools include overview, content moderation, report review, and audit-log browsing. Admin-only tools include user and role management, account state changes, document oversight, and permanent content deletion.
- Soft deletion and moderation visibility controls preserve content relationships; moderation actions are audited.

## How it is built

| Layer | Main technologies |
|---|---|
| Web client | React 19, React Router, Vite, Axios |
| UI | CSS Modules, Framer Motion, Lucide React, React Markdown |
| API | Node.js ES modules, Express 5, express-validator |
| Data | MySQL, mysql2/promise |
| Identity | bcryptjs, JWT, one-time email tokens |
| AI and documents | Google GenAI SDK, Gemini embeddings/text generation, pdf-parse, Multer |
| Email | Nodemailer with Gmail SMTP (or another SMTP provider) |
| Automated checks | Node built-in test runner, ESLint, Vite production build |

## Project structure

```text
ai-powered-evangadi-forum/
├── backend/
│   ├── db/                 # Schema, connection, migrations, file-hash backfill
│   ├── src/api/            # Auth, forum, admin, profile, reports, chat, RAG, translation
│   ├── src/middleware/     # Authentication, validation, rate limits, errors
│   ├── test/               # Backend tests
│   ├── test-support/       # Test doubles for external services and stores
│   ├── index.js            # Express startup
│   └── .env.example
├── docs/
│   └── MULTI_DOCUMENT_RAG.md
└── frontend/
    ├── src/components/     # Shared UI and feature components
    ├── src/pages/          # Public, forum, profile, admin, chat, and RAG pages
    ├── src/services/       # API clients by feature
    ├── test/               # Frontend logic tests
    ├── ui-designs/         # Screenshots and reference flows
    └── .env.example
```

## Getting started

### Requirements

- Node.js compatible with the Vite version in the frontend package, and npm.
- MySQL (the schema uses InnoDB, JSON columns, full-text search, and foreign keys).
- A Google Gemini API key for embeddings and AI features.
- SMTP credentials for real verification/reset email delivery. The project uses Nodemailer; Gmail SMTP can be configured with a Google App Password. Email verification is configurable and can be made optional according to the backend configuration.

### Install packages

```bash
cd backend
npm install

cd ../frontend
npm install
```

Copy `backend/.env.example` to `backend/.env` and `frontend/.env.example` to `frontend/.env`, then set the values described below. Do not commit either `.env` file.

## Database setup

The application uses MySQL through `mysql2`. A hosted MySQL-compatible service such as Seemi Cloud can be used instead of a local MySQL server, provided the service permits remote connections and its TLS requirements are configured in the backend connection settings. Use the host, port, database name, username, and password supplied by the database provider; do not commit these credentials.

Create a new development database, then import the schema from the repository root:

```sql
CREATE DATABASE evangadi_forum CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

```bash
mysql -u <mysql-user> -p evangadi_forum < backend/db/schema.sql
```

**Warning:** `backend/db/schema.sql` drops and recreates its tables. Use it only for a new or disposable database; it deletes existing data if run against an existing database.

For an existing installation, apply the required numbered migrations in order according to [the migration guide](backend/db/migrations/README.md). Back up the database first. The project does not currently maintain an automatic migration runner or migration-history table.

### Setting up the first administrator

The administrator account is not seeded automatically. First register the intended administrator account through the application. Connect to the same database used by the backend and verify that the account exists:

```sql
SELECT user_id, email, role
FROM users
WHERE email = 'admin@example.com';
```

If the query returns exactly the intended account, promote it:

```sql
UPDATE users
SET role = 'admin'
WHERE email = 'admin@example.com';
```

Verify the role afterward. Run this only against the correct database. Log out and sign in again so the account receives a fresh access token with the updated role. Never put database credentials in this README or commit them to the repository.

## Configuration

The complete documented variable lists and defaults are in [`backend/.env.example`](backend/.env.example) and [`frontend/.env.example`](frontend/.env.example). Core backend settings:

| Variable | Purpose |
|---|---|
| `PORT` | API port; defaults to `3777`. |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASS` | MySQL connection. |
| `JWT_SECRET`, `JWT_EXPIRES_IN` | Signing and lifetime of access tokens. Use a long random secret. |
| `FRONTEND_URL` | Frontend origin and base for links in verification/reset emails. |
| `CORS_ALLOWED_ORIGINS` | Optional comma-separated browser origins; in production configure the real site origin. |
| `GEMINI_API_KEY` | Server-side Gemini credential for embeddings and text generation. |
| `EMAIL_USER`, `EMAIL_PASSWORD` | SMTP account credentials. For Gmail, use a Google App Password rather than your normal account password. |
| `MAIL_FROM_EMAIL`, `MAIL_FROM_NAME` | Sender address and display name for outgoing email. |
| `MAIL_TIMEOUT_MS` | Maximum time allowed for an SMTP delivery attempt. |
| `GEMINI_EMBEDDING_MODEL`, `GEMINI_TEXT_MODEL`, `GEMINI_CHAT_MODEL` | AI models; chat model falls back to the text model. |
| `RAG_UPLOAD_DIR`, `RAG_MAX_UPLOAD_MB`, `RAG_CHUNK_CHARS`, `RAG_CHUNK_OVERLAP` | PDF storage and chunking configuration. See the example for safety caps and thresholds. |
| `VITE_API_BASE_URL` | Frontend API URL, normally `http://localhost:3777`. |

The backend reads its `.env` from the backend process working directory. Keep all secrets on the server. Configure `TRUST_PROXY` only when deploying behind a known reverse proxy. In production, serve over HTTPS and set the frontend origin explicitly.

## Run locally

Start MySQL first. In one terminal:

```bash
cd backend
npm run dev
```

In another terminal:

```bash
cd frontend
npm run dev
```

Open the Vite URL (usually `http://localhost:5173`). The API defaults to `http://localhost:3777`. The backend checks its database connection before accepting requests. Email delivery uses the configured SMTP provider. Configure SMTP credentials to test verification and password-reset emails; automated tests use a fake mail transport.

For a production frontend bundle, run `npm run build` in `frontend`; `npm run preview` serves that build locally.

## API overview

The API is mounted under `/api`. Most routes require `Authorization: Bearer <token>`; registration, login, verification, and password-reset routes are public. See the route modules in `backend/src/api/` for exact validation rules and response shapes.

| Area | Routes | What they do |
|---|---|---|
| Auth | `/auth/*` | Register, login, current user, verify/resend email, forgot/reset password. |
| Forum | `/questions`, `/questions/search`, `/questions/:hash`, `/answers` | Question feed, keyword/semantic search, details, similar questions, Draft Coach, Answer Fit, answers. |
| Documents | `/rag/documents/*`, `/rag/search`, `/rag/query` | Owned PDF upload/library/preview/search/query and multi-document search/query. |
| Chat | `/chat`, `/chat/sessions/*` | Ask assistant, list/load/rename/archive/delete conversations. |
| Translation | `POST /translations` | Translate supplied text for an authenticated user. |
| Profile | `/profile/*` | Read/update profile and upload/remove avatar. |
| Reports | `/report`, `/report/mine` | Submit a report and list the user's reports. |
| Admin | `/admin/*` | Overview, moderation, reports, audit, users, and document administration based on role. |

Lists use validated pagination where supported. API errors are JSON and generally include a `msg`; AI provider failures may return `503`, and rate-limited requests return `429` with a retry hint.

## Security and data handling

- Passwords are hashed; verification and reset tokens are random, single-use, expiring values stored as hashes.
- Protected APIs enforce authentication and role checks. RAG documents are private and checked for ownership; only profile avatars are served as static uploads.
- Gemini and SMTP credentials remain on the backend. Text sent to a third-party AI provider should not contain secrets or sensitive personal data.
- Rate limits protect email-link, chat, and translation workflows, but current counters are held in process memory. Multi-instance deployments need a shared limiter store.
- Audit records are protected by database triggers and actor foreign-key rules in the current schema/migrations.
- Upload files and the MySQL database contain user data. Production deployments need persistent private storage, backups, retention policies, and access-controlled operations.

## Checks

Run the existing checks from each package when making changes:

```bash
cd backend
npm test

cd ../frontend
npm test
npm run lint
npm run build
```

Backend and frontend tests use Node's built-in test runner. Frontend tests focus on extracted logic; they do not render the React screens or replace a browser/end-to-end check. Automated tests use fakes for external services and do not verify live Gemini or SMTP delivery.

## Known limitations

- AI quality and availability depend on Gemini configuration, quotas, model behavior, and network availability. AI feedback and RAG citations should be checked against the original material.
- The app has no component-level or full end-to-end browser test suite in the current package setup.
- Rate-limit state is per server process; use a shared store and proxy-aware configuration when scaling horizontally.
- Chat history is retained until deleted; the API supports rename/archive, but the UI does not expose every management action. The API caps history/message retrieval; inspect chat service limits before changing retention expectations.
- The document library and admin document list are not paginated. PDF parsing quality depends on extractable text; scanned/image-only PDFs need OCR, which is not currently included.
- There is no migration runner, migration ledger, automated seed system, or production deployment manifest in this repository.
- Email delivery requires correctly configured SMTP credentials and should be verified in the deployment environment.

## Improvement ideas

These are possible next steps, not claims about current behavior:

1. **Deployment readiness:** Add Docker Compose for MySQL/API/web, health checks, environment validation, CI, and a documented production deployment example.
2. **Database operations:** Add a migration runner with a migration ledger, repeatable seed data for development, and backup/restore instructions.
3. **Testing:** Add component tests and a small browser-driven smoke suite for registration, posting, moderation, PDF workflows, and citations.
4. **Scale and reliability:** Move rate limits to Redis, add structured request IDs and metrics, and make long PDF ingestion jobs resumable/background processed.
5. **Document quality:** Add OCR for scans, richer chunking and retrieval evaluation, configurable top-k/reranking, and a visible ingestion status/retry workflow.
6. **Privacy controls:** Document retention and deletion behavior, provide account/data export and deletion workflows, and offer clearer AI data-use notices.
7. **Accessibility and UX:** Audit keyboard flows, contrast, screen-reader announcements, and responsive layouts; add user-facing chat rename/archive controls.
8. **Product polish:** Add screenshots or a short demo, clarify the intended audience and deployment link, and define project license/contribution rules.

## Contributing

1. Create a focused branch and install both packages.
2. Keep API validation, service behavior, and frontend error/loading states aligned.
3. Add or update tests for changed logic, and run the relevant package checks.
4. Never include credentials, real user data, or uploaded PDFs in commits.

Before publishing this project for reuse, choose and add a license. No license file is currently present, so reuse rights are not stated by this repository.
