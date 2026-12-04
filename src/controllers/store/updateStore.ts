import { NextFunction, Request, Response } from "express";
import { hasPermission } from "@/config/permissions";
import { auditActorFromUser, recordAudit, requestMetadata } from "@/lib/audit";
import Store from "@/models/store.model";
import { UpdateStoreSchemaType } from "@/schemas/store";
import { recordStoreHistory } from "@/services/store/history";
import { assertActiveAdmin } from "@/utils/adminAccess";
import { createError } from "@/utils";

export const updateStore = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const user = req.user;
    if (!user) throw createError("User not authenticated", 401);

    const store = await Store.findById(req.params.id);
    if (!store) throw createError("Store not found", 404);

    const isAdmin = user.role === "admin";

    if (isAdmin) {
      // Administrative edits can change KYB identity and payout details, so
      // they require the dedicated management permission, not just `stores.view`.
      assertActiveAdmin(user);
      if (!hasPermission(user, "stores.manage")) {
        throw createError(
          "You do not have permission to update store details",
          403,
        );
      }
    }

    const isOwner = store.owner.toString() === user._id.toString();
    if (!isAdmin && !isOwner) {
      throw createError("You do not have permission to update this store", 403);
    }

    if (!isAdmin && !["pending", "rejected"].includes(store.status)) {
      throw createError(
        "A store can only be updated while pending or rejected",
        400,
      );
    }

    const updates = req.body as UpdateStoreSchemaType;

    if (updates.slug && updates.slug !== store.slug) {
      const existingSlug = await Store.exists({ slug: updates.slug });
      if (existingSlug) {
        throw createError("Store slug is already taken", 400);
      }
    }

    Object.assign(store, updates);

    const resubmitting = !isAdmin;

    if (resubmitting) {
      store.status = "pending";
      store.submittedAt = new Date();
      store.rejectionReason = null;
      store.reviewedAt = null;
      store.reviewedBy = null;
      store.suspensionReason = null;
      store.suspendedAt = null;
      store.suspendedBy = null;
    }

    await store.save();

    if (resubmitting) {
      await recordStoreHistory({
        store: store._id,
        action: "resubmitted",
        fromStatus: "rejected",
        toStatus: "pending",
        actor: user._id,
        actorRole: "vendor",
      });
    } else {
      // Record which fields an administrator changed without copying identity
      // or bank values into the audit trail.
      await recordAudit({
        actor: auditActorFromUser(user),
        action: "store.updated",
        entityType: "store",
        entityId: store._id,
        entityLabel: store.name,
        previousState: null,
        newState: null,
        metadata: { fields: Object.keys(updates) },
        request: requestMetadata(req),
      });
    }

    res.status(200).json({
      message: "Store updated successfully",
      success: true,
      data: { store },
    });
  } catch (error) {
    next(error);
  }
};
