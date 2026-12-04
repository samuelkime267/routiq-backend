import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import multer from "multer";
import { zodErrorFormatter } from "@/utils";
import { CustomError } from "@/types";
import { MAX_UPLOAD_SIZE_BYTES } from "./upload.middleware";
import { LOG_REQUEST_BODY } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { clientIp, payloadPreview } from "./requestLogger.middleware";

const log = createLogger("error");

function requestContext(req: Request, requestId?: string) {
  const user = (
    req as Request & { user?: { _id?: unknown; role?: string } }
  ).user;

  return {
    requestId,
    method: req.method ?? "UNKNOWN",
    path: req.originalUrl ?? req.url ?? "",
    ip: clientIp(req),
    userId: user?._id?.toString?.(),
    userRole: user?.role,
    payload:
      LOG_REQUEST_BODY && req.method !== "GET" && req.method !== "HEAD"
        ? payloadPreview(req.body)
        : undefined,
  };
}

/**
 * Central error handler. It normalises provider/library errors into the public
 * shape, then records the failure with the request id so a response can be
 * traced back to one request log entry. 5xx errors keep their stack; 4xx errors
 * are warnings without a stack because they are expected client mistakes.
 */
export const errorMiddleware = (
  err: any,
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    let error: CustomError = { ...err, message: err.message };

    const requestId = (req as Request & { requestId?: string }).requestId;

    // Handle Zod validation errors
    if (err instanceof ZodError) {
      const errors = zodErrorFormatter(err);

      log.warn("Validation failed", {
        ...requestContext(req, requestId),
        status: 422,
        name: err.name,
        errors,
      });

      return res.status(422).json({
        success: false,
        error: "ValidationErrors",
        errors,
        message: "Validation failed",
      });
    }

    // Multer upload errors
    if (err instanceof multer.MulterError) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? `File is too large. Maximum size is ${MAX_UPLOAD_SIZE_BYTES / (1024 * 1024)}MB`
          : err.message;

      error = new Error(message) as CustomError;
      error.statusCode = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    }

    // Mongoose bad ObjectId
    if (err.name === "CastError") {
      error = new Error("Resource not found") as CustomError;
      error.statusCode = 404;
    }

    // Mongoose duplicate key
    if (err.code === 11000) {
      error = new Error("Duplicate field value entered") as CustomError;
      error.statusCode = 400;
    }

    // Mongoose validation error
    if (err.name === "ValidationError") {
      const errors = Object.values(err.errors).map((val: any) => ({
        field: val.path,
        message: val.message,
      }));

      error = new Error("Validation failed") as CustomError;
      error.statusCode = 422;
      error.errors = errors;
    }

    const statusCode = error.statusCode || 500;
    const message = error.message || "Something went wrong";
    // An unexpected 500 can contain internal details (driver messages, stack
    // fragments). Curated 4xx/5xx business errors keep their message; an
    // unclassified 500 is always generic to the client.
    const publicMessage =
      statusCode === 500 ? "Something went wrong" : message;
    const meta = {
      ...requestContext(req, requestId),
      status: statusCode,
      name: err?.name,
      code: err?.code,
      ...(error.errors ? { errors: error.errors } : {}),
      ...(typeof error.retryAfterSeconds === "number"
        ? { retryAfterSeconds: error.retryAfterSeconds }
        : {}),
    };

    if (statusCode >= 500) {
      log.error(message, { ...meta, err });
    } else {
      log.warn(message, meta);
    }

    res.status(statusCode).json({
      success: false,
      message: publicMessage,
      ...(typeof error.retryAfterSeconds === "number"
        ? { retryAfterSeconds: error.retryAfterSeconds }
        : {}),
    });
  } catch (handlerError) {
    log.error("Error middleware failed while handling a request error", {
      err: handlerError,
      originalError: err,
    });

    res.status(500).json({
      success: false,
      message: "Something went wrong",
    });
  }
};
