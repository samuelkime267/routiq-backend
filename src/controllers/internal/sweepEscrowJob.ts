import type { NextFunction, Request, Response } from "express";
import { INTERNAL_JOB_SECRET } from "@/config/env";
import { sweepEscrowReleases } from "@/services/escrow/release";
import { createError, timingSafeEqualString } from "@/utils";

function presentedSecret(req: Request): string | null {
  const header = req.header("x-internal-secret");
  if (header) return header;

  const authorization = req.header("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) {
    return authorization.slice("bearer ".length).trim();
  }

  return null;
}

/**
 * POST /api/v1/internal/jobs/escrow-sweep
 *
 * QStash target. The handler is idempotent and secret-guarded, so a retried
 * schedule is harmless. It answers 503 while `INTERNAL_JOB_SECRET` is unset
 * rather than exposing an unauthenticated money-moving endpoint.
 */
export const sweepEscrowJob = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    if (!INTERNAL_JOB_SECRET) {
      throw createError(
        "Escrow sweep is not configured. Set INTERNAL_JOB_SECRET to enable it.",
        503,
      );
    }

    if (!timingSafeEqualString(presentedSecret(req), INTERNAL_JOB_SECRET)) {
      throw createError("Invalid job credentials", 401);
    }

    const requested = Number((req.body as { limit?: unknown } | undefined)?.limit);
    const limit = Number.isFinite(requested) ? requested : undefined;

    const result = await sweepEscrowReleases({ limit });

    res.status(200).json({
      message: "Escrow sweep completed",
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};
