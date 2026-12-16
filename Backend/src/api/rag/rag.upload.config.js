import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import multer from 'multer';
import { BadRequestError } from '../../utils/errors/index.js';

// Backend root folder (this file lives in backend/src/api/rag/).
const BACKEND_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);

const DEFAULT_UPLOAD_DIR = 'uploads/rag';
// Spec default is 10 MB; RAG_MAX_UPLOAD_MB in .env overrides it.
const DEFAULT_MAX_UPLOAD_MB = 10;

/** Error message used by the PDF file filter (mapped to HTTP 400). */
export const ONLY_PDF_MESSAGE = 'Only PDF uploads are allowed';

const configuredMaxMb = Number(process.env.RAG_MAX_UPLOAD_MB?.trim());
export const RAG_MAX_UPLOAD_MB =
  Number.isFinite(configuredMaxMb) && configuredMaxMb > 0
    ? configuredMaxMb
    : DEFAULT_MAX_UPLOAD_MB;

/**
 * Absolute folder where RAG PDFs are stored.
 * A relative RAG_UPLOAD_DIR is resolved against the backend root (not the
 * process cwd), so the location does not change with where `node` is started.
 * @returns {string}
 */
export const uploadRoot = () =>
  path.resolve(
    BACKEND_ROOT,
    process.env.RAG_UPLOAD_DIR?.trim() || DEFAULT_UPLOAD_DIR,
  );

// Store each PDF at <uploadRoot>/<userId>/<timestamp>-<random>.pdf.
// The client's original filename is never used on disk.
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const userId = Number(req.user?.id);
    if (!Number.isInteger(userId) || userId < 1) {
      cb(new Error('Authenticated user is required before upload'));
      return;
    }
    const dir = path.join(uploadRoot(), String(userId));
    fs.mkdir(dir, { recursive: true }).then(() => cb(null, dir), cb);
  },
  filename: (req, file, cb) => {
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.pdf`);
  },
});

const pdfFileFilter = (req, file, cb) => {
  const isPdfMime = file.mimetype === 'application/pdf';
  const isPdfName = path.extname(file.originalname || '').toLowerCase() === '.pdf';
  if (isPdfMime && isPdfName) {
    cb(null, true);
    return;
  }
  cb(new Error(ONLY_PDF_MESSAGE));
};

/** Multer instance for single-PDF uploads (use `.single('file')`). */
export const ragPdfUpload = multer({
  storage,
  fileFilter: pdfFileFilter,
  // Decode filenames as UTF-8 so non-ASCII titles are stored correctly.
  defParamCharset: 'utf8',
  limits: {
    fileSize: Math.floor(RAG_MAX_UPLOAD_MB * 1024 * 1024),
    files: 1,
  },
});

/**
 * Resolve a stored relative path (e.g. "7/1700-abc.pdf") to an absolute path,
 * refusing anything that would escape the upload root (path traversal).
 * @param {string} storagePath
 * @returns {string}
 */
export const resolveStoragePath = (storagePath) => {
  const root = uploadRoot();
  const absolute = path.resolve(root, String(storagePath));
  if (!absolute.startsWith(root + path.sep)) {
    throw new Error('Storage path is outside the RAG upload root');
  }
  return absolute;
};

const PDF_SIGNATURE = '%PDF-';

/**
 * True when the file starts with the PDF signature bytes "%PDF-".
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
export const hasPdfSignature = async (filePath) => {
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(PDF_SIGNATURE.length);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return (
      bytesRead === PDF_SIGNATURE.length &&
      buffer.toString('latin1') === PDF_SIGNATURE
    );
  } finally {
    await handle.close();
  }
};

/**
 * Generate a SHA-256 fingerprint from the complete PDF content.
 *
 * The same file always produces the same 64-character hexadecimal hash,
 * even when the filename is changed.
 *
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export const calculateFileHash = async (filePath) => {
  const fileBuffer = await fs.readFile(filePath);

  return crypto.createHash('sha256').update(fileBuffer).digest('hex');
};

/** Delete an uploaded file, ignoring "already gone" and cleanup errors. */
export const removeUploadedFile = async (filePath) => {
  if (!filePath) return;
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error('Failed to remove uploaded RAG file:', error.message);
    }
  }
};

/**
 * Middleware after multer: a file must be present and must really be a PDF
 * (signature check — filename and MIME type are client-controlled).
 * Rejected files are removed from disk.
 */
export const requireValidPdfUpload = async (req, res, next) => {
  try {
    if (!req.file) {
      throw new BadRequestError('PDF file is required (field name: file)');
    }
    let isPdf = false;
    try {
      isPdf = await hasPdfSignature(req.file.path);
    } catch {
      isPdf = false;
    }
    if (!isPdf) {
      await removeUploadedFile(req.file.path);
      throw new BadRequestError('Uploaded file is not a valid PDF.');
    }
    next();
  } catch (error) {
    next(error);
  }
};
