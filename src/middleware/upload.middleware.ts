import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { createError } from "@/utils";

export const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024;

export const ALLOWED_UPLOAD_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
] as const;

type AllowedMime = (typeof ALLOWED_UPLOAD_MIME_TYPES)[number];

/**
 * Detects a file type from its magic bytes. `file.mimetype` is supplied by the
 * client and cannot be trusted: a caller can label an executable or HTML
 * document as an image.
 */
export function detectFileMimeType(buffer: Buffer): AllowedMime | null {
  if (!buffer || buffer.length < 4) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }

  // PDF: "%PDF-"
  if (buffer.toString("ascii", 0, 5) === "%PDF-") {
    return "application/pdf";
  }

  return null;
}

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    if (
      !ALLOWED_UPLOAD_MIME_TYPES.includes(file.mimetype as AllowedMime)
    ) {
      return callback(
        createError(
          "Only JPEG, PNG, WebP images and PDF documents are allowed",
          400,
        ),
      );
    }

    callback(null, true);
  },
}).single("file");

/**
 * Re-checks the uploaded bytes after multer has buffered them and replaces the
 * declared MIME type with the detected one.
 */
export function verifyUploadSignature(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  if (!req.file) return next();

  const detected = detectFileMimeType(req.file.buffer);

  if (!detected) {
    return next(
      createError(
        "Only JPEG, PNG, WebP images and PDF documents are allowed",
        400,
      ),
    );
  }

  req.file.mimetype = detected;
  next();
}
