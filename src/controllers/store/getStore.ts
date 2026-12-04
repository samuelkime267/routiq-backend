import { NextFunction, Request, Response } from "express";
import { hasPermission } from "@/config/permissions";
import { auditActorFromUser, recordAudit, requestMetadata } from "@/lib/audit";
import Store from "@/models/store.model";
import { getPublicStore } from "@/services/marketplace/stores";
import { canRevealStorePii, maskStorePii } from "@/services/store/pii";
import { createError, isActiveAdmin } from "@/utils";

export const getStore = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const user = req.user;

    const sendPublicStore = async () => {
      const store = await getPublicStore(String(req.params.id));

      res.status(200).json({
        message: "Store retrieved successfully",
        success: true,
        data: { store },
      });
    };

    // Public visitors, customers and other vendors see the safe storefront
    // contract. Owners and administrators keep the full operational record.
    if (!user || (!isActiveAdmin(user) && user.role !== "vendor")) {
      return sendPublicStore();
    }

    const store = await Store.findById(String(req.params.id));
    if (!store) throw createError("Store not found", 404);

    const isOwner = store.owner.toString() === user._id.toString();
    const admin = isActiveAdmin(user);

    // Administrative access to the operational record requires `stores.view`.
    // Without it the caller falls back to the public projection rather than
    // receiving KYB and payout data.
    if (admin && !hasPermission(user, "stores.view")) {
      return sendPublicStore();
    }

    if (!admin && !isOwner) {
      return sendPublicStore();
    }

    await store.populate("owner", "name email role");

    // Revealing another account's raw identity or bank details is a sensitive
    // read, so it is recorded in the append-only audit trail.
    const reveal = canRevealStorePii(user) || isOwner;
    if (admin && !isOwner && reveal) {
      await recordAudit({
        actor: auditActorFromUser(user),
        action: "store.pii_viewed",
        entityType: "store",
        entityId: store._id,
        entityLabel: store.name,
        previousState: null,
        newState: null,
        metadata: {
          fields: [
            "representative.idNumber",
            "representative.nin",
            "settlementAccount.accountNumber",
          ],
        },
        request: requestMetadata(req),
      });
    }

    res.status(200).json({
      message: "Store retrieved successfully",
      success: true,
      data: { store: reveal ? store : maskStorePii(store) },
    });
  } catch (error) {
    next(error);
  }
};
