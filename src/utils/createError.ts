import { CustomError } from "@/types";

interface ErrorDetails {
  retryAfterSeconds?: number;
}

export const createError = (
  message: string,
  statusCode = 500,
  details: ErrorDetails = {},
) => {
  const error = new Error(message) as CustomError;
  error.statusCode = statusCode;

  if (details.retryAfterSeconds !== undefined) {
    error.retryAfterSeconds = details.retryAfterSeconds;
  }

  return error;
};
