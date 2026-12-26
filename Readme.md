# AI Powered Evangadi Forum

An intelligent, full-stack discussion platform that enhances the traditional Evangadi Forum with AI-powered features. Users can ask questions, share knowledge, discover relevant discussions, and interact with uploaded documents using AI.

**GitHub Repository:** https://github.com/SemhalH/Evangadi-forum--AI-Powered

## Features

### Forum Features
- User registration, login, and authentication.
- Email verification and password recovery.
- Ask, edit, delete, and view questions.
- Post answers and interact with discussions.
- User profiles and profile image uploads.
- Search and discover questions.

### AI-Powered Features
- **Semantic Search:** Find questions based on meaning and context.
- **Keyword Search:** Search questions using specific words or phrases.
- **Similar Question Recommendations:** Discover related discussions.
- **AI Draft Coach:** Receive suggestions to improve question drafts.
- **Answer Fit Assessment:** Evaluate how relevant an answer is to a question.
- **AI-Powered Translation:** Translate forum content into supported languages.
- **RAG Document Assistant:** Upload PDF documents and ask questions about their content.
- **AI Chatbot:** Interact with an AI assistant.

### Additional Features
- Admin and moderation functionality.
- PDF document management.
- User-owned document storage.
- Responsive user interface.

## Technology Stack

### Frontend
- React
- Vite
- JavaScript
- React Router
- Axios
- Framer Motion
- Lucide React
- React Markdown

### Backend
- Node.js
- Express.js
- PostgreSQL
- `pg` PostgreSQL client
- JWT authentication
- Nodemailer
- Multer

### Database and Storage
- Supabase PostgreSQL — database hosting.
- Supabase Storage — PDF and profile image storage.

### Artificial Intelligence
- Google Gemini API
- Gemini Embeddings
- Semantic vector search
- Retrieval-Augmented Generation (RAG)

## Project Structure

```text
AI-Powered-Evangadi-Forum/
│
├── frontend/
│   ├── src/
│   ├── public/
│   ├── package.json
│   └── ...
│
├── backend/
│   ├── db/
│   │   ├── schema.postgres.sql
│   │   └── migrations/
│   ├── src/
│   ├── uploads/
│   ├── package.json
│   └── ...
│
└── README.md
```

*The structure above is a simplified overview; actual folders may differ.*

## Getting Started

### Prerequisites

Make sure you have installed:

- Node.js
- npm
- Git
- A Supabase project
- A Google Gemini API key

### 1. Clone the repository

```bash
git clone https://github.com/SemhalH/Evangadi-forum--AI-Powered.git
cd Evangadi-forum--AI-Powered
```

### 2. Configure the Backend

Navigate to the backend directory:

```bash
cd backend
npm install
```

Create a `.env` file inside the backend directory and configure the required environment variables.

```env
# Server Configuration
PORT=3777

# Supabase PostgreSQL Database
DATABASE_URL=
DB_HOST=
DB_PORT=
DB_NAME=postgres
DB_USER=

# Supabase Storage
SUPABASE_URL=
SUPABASE_SECRET_KEY=

# JWT Configuration
JWT_SECRET=
JWT_EXPIRES_IN=1d

# Email Configuration
FRONTEND_URL=
EMAIL_USER=
EMAIL_PASSWORD=
MAIL_FROM_NAME=Evangadi Forum
MAIL_TIMEOUT_MS=5000

# Gemini API
GEMINI_API_KEY=
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
GEMINI_TEXT_MODEL=gemini-2.5-flash-lite

# Vector Search
RECOMMEND_THRESHOLD=0.75
RECOMMEND_K=5

# RAG Configuration
RAG_UPLOAD_DIR=uploads/rag
RAG_MAX_UPLOAD_MB=5
RAG_CHUNK_CHARS=900
RAG_CHUNK_OVERLAP=120
RAG_MAX_CHUNKS_PER_DOC=1000
RAG_MAX_PDFS_PER_USER=20
RAG_MIN_TEXT_CHARS=50
RAG_SEARCH_THRESHOLD=0.45
RAG_SEARCH_K=10
```

**Important:** Obtain the database and storage credentials from your own Supabase project. Configure the storage buckets required by the application, including `rag-documents` and `avatars`.

The local RAG upload directory is a filesystem setting; Supabase Storage is used for cloud file storage in the configured deployment.

### 3. Configure the Frontend

Open another terminal and navigate to the frontend directory:

```bash
cd frontend
npm install
```

Create a `.env` file inside the frontend directory:

```env
VITE_API_BASE_URL=
```

Set `VITE_API_BASE_URL` to the URL of your backend API.

For local development, use the appropriate local backend URL.

### 4. Database Setup

The project uses Supabase PostgreSQL.

1. Create a Supabase project.
2. Obtain your PostgreSQL connection details.
3. Configure the database variables in the backend `.env`.
4. Open the Supabase SQL Editor.
5. Execute the database schema:

```text
backend/db/schema.postgres.sql
```

6. Apply any additional migrations required by your version of the project.

### 5. Run the Application

Start the backend and frontend using the development scripts defined in their respective `package.json` files.

To check the available scripts:

```bash
npm run
```

Run the appropriate development command in each directory.

The application should be available at your configured frontend development URL, with API requests directed to your backend.

## Environment Variable Security

Never commit `.env` files or expose sensitive credentials.

In particular, keep these values private:

- `DATABASE_URL`
- `DB_PASSWORD` (if used)
- `SUPABASE_SECRET_KEY`
- `JWT_SECRET`
- `EMAIL_PASSWORD`
- `GEMINI_API_KEY`

Only frontend variables intended to be public should use the `VITE_` prefix. Never put secret keys in frontend environment variables.

Use `.env.example` to document required variables without including real credentials.

## Testing

The project includes automated tests for backend and frontend functionality.

Run the test commands configured in each project's `package.json`.

Before deployment, verify:

- Database connectivity.
- Authentication and email verification.
- Question and answer operations.
- Keyword and semantic search.
- AI-powered features.
- PDF upload, search, and deletion.
- Profile image uploads.
- Admin and moderation functionality.

## Deployment

The application is designed to use:

- **Supabase:** PostgreSQL database and file storage.
- **Backend hosting:** Node.js-compatible hosting.
- **Frontend hosting:** Static frontend hosting.

Configure production environment variables in the hosting platforms rather than uploading local `.env` files.

## Future Improvements

- More AI-powered learning tools.
- Improved search relevance.
- Enhanced user experience.
- Additional language support.
- Further performance and security improvements.

## License

No license has currently been specified.

## Author

**Semhal H**

GitHub: https://github.com/SemhalH