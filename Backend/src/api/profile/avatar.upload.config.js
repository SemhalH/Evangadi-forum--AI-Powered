import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import multer from "multer";
import express from "express";

const BACKEND_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
export const ONLY_IMAGE_MESSAGE =
  "Only JPG, JPEG, PNG, and WEBP images are allowed";
export const INVALID_IMAGE_MESSAGE =
  "The uploaded file is not a valid supported image";

export const avatarUploadRoot = () =>
  path.resolve(
    BACKEND_ROOT,
    process.env.AVATAR_UPLOAD_DIR?.trim() || "uploads/avatars",
  );

/** Public URL prefix of uploaded avatars (stored in users.avatar_url). */
export const AVATAR_PUBLIC_PATH = "/uploads/avatars";

/**
 * Serves avatars, and only avatars, from the folder uploads are written to.
 * Other upload folders (such as private RAG PDFs) are never served.
 */
export const avatarStatic = () =>
  express.static(avatarUploadRoot(), {
    index: false,
    dotfiles: "ignore",
    fallthrough: true,
  });

const storage = multer.diskStorage({
  destination: async (req, file, cb) => {
    const userId = Number(req.user?.id);
    if (!Number.isInteger(userId) || userId < 1) {
      cb(new Error("Authenticated user is required before upload"));
      return;
    }
    const dir = path.join(avatarUploadRoot(), String(userId));
    try {
      await fs.mkdir(dir, { recursive: true });
      cb(null, dir);
    } catch (error) {
      cb(error);
    }
  },
  filename: (req, file, cb) => {
    const extension = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp",
    }[file.mimetype];
    cb(
      null,
      `${Date.now()}-${crypto.randomBytes(12).toString("hex")}${extension}`,
    );
  },
});

const fileFilter = (req, file, cb) => {
  const extension = path.extname(file.originalname || "").toLowerCase();
  const allowedMime = ["image/jpeg", "image/png", "image/webp"].includes(
    file.mimetype,
  );
  const allowedExtension = [".jpg", ".jpeg", ".png", ".webp"].includes(
    extension,
  );
  if (allowedMime && allowedExtension) {
    cb(null, true);
  } else {
    cb(new Error(ONLY_IMAGE_MESSAGE));
  }
};

export const avatarUpload = multer({
  storage,
  fileFilter,
  limits: { fileSize: AVATAR_MAX_BYTES, files: 1 },
});

export const hasSupportedImageSignature = async (filePath) => {
  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(12);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead < 3) return false;

    const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const png =
      bytesRead >= 8 &&
      buffer[0] === 0x89 &&
      buffer.toString("ascii", 1, 4) === "PNG" &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a;
    const webp =
      bytesRead >= 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP";

    return jpeg || png || webp;
  } finally {
    await handle.close();
  }
};

export const removeAvatarFile = async (avatarUrl) => {
  if (!avatarUrl?.startsWith("/uploads/avatars/")) return;
  const relative = avatarUrl.replace(/^\/uploads\/avatars\//, "");
  const target = path.resolve(avatarUploadRoot(), relative);
  const root = avatarUploadRoot();
  if (!target.startsWith(root + path.sep)) return;
  try {
    await fs.unlink(target);
  } catch (error) {
    if (error?.code !== "ENOENT")
      console.error("Failed to remove avatar:", error.message);
  }
};
