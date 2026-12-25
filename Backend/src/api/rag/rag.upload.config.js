import crypto from "crypto";
import path from "path";
import multer from "multer";
import { BadRequestError } from "../../utils/errors/index.js";

const DEFAULT_MAX_UPLOAD_MB = 10;

export const ONLY_PDF_MESSAGE = "Only PDF uploads are allowed";

const configuredMaxMb = Number(process.env.RAG_MAX_UPLOAD_MB?.trim());

export const RAG_MAX_UPLOAD_MB =
  Number.isFinite(configuredMaxMb) && configuredMaxMb > 0
    ? configuredMaxMb
    : DEFAULT_MAX_UPLOAD_MB;

// Validate PDF MIME type and extension.
const pdfFileFilter = (req, file, cb) => {
  const isPdfMime = file.mimetype === "application/pdf";
  const isPdfName =
    path.extname(file.originalname || "").toLowerCase() === ".pdf";

  if (isPdfMime && isPdfName) {
    cb(null, true);
    return;
  }

  cb(new Error(ONLY_PDF_MESSAGE));
};

// Keep uploaded PDF in memory until it is sent to Supabase.
export const ragPdfUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter: pdfFileFilter,
  defParamCharset: "utf8",
  limits: {
    fileSize: Math.floor(RAG_MAX_UPLOAD_MB * 1024 * 1024),
    files: 1,
  },
});

// Validate the actual PDF signature.
export const hasPdfSignature = (buffer) => {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.subarray(0, 5).toString("latin1") === "%PDF-"
  );
};

// Generate a SHA-256 hash from PDF content.
export const calculateFileHash = (buffer) => {
  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError("PDF content must be a Buffer");
  }

  return crypto.createHash("sha256").update(buffer).digest("hex");
};

// Middleware: verify the uploaded PDF before processing.
export const requireValidPdfUpload = (req, res, next) => {
  try {
    if (!req.file || !Buffer.isBuffer(req.file.buffer)) {
      throw new BadRequestError("PDF file is required (field name: file)");
    }

    if (!hasPdfSignature(req.file.buffer)) {
      throw new BadRequestError("Uploaded file is not a valid PDF.");
    }

    next();
  } catch (error) {
    next(error);
  }
};
