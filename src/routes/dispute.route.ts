import { Router } from "express";
import {
  addDisputeNoteAdmin,
  addVendorDisputeEvidenceController,
  assignDisputeAdmin,
  createCustomerDisputeController,
  getDispute,
  listDisputes,
  resolveDisputeAdmin,
  updateDisputeStatusAdmin,
} from "@/controllers/dispute";
import {
  authorizeRoles,
  isAuthenticated,
  requireAdmin,
  requirePermission,
} from "@/middleware";
import {
  addDisputeEvidenceValidator,
  assignDisputeValidator,
  createDisputeNoteValidator,
  resolveDisputeValidator,
  updateDisputeStatusValidator,
} from "@/validators/dispute.validator";

const disputeRouter = Router();

// Vendor-facing evidence route. Declared before the admin guard below so a
// vendor token can reach it without passing `requireAdmin`.
disputeRouter.post(
  "/vendor/:disputeId/evidence",
  isAuthenticated,
  authorizeRoles("vendor"),
  addDisputeEvidenceValidator,
  addVendorDisputeEvidenceController,
);

// Customer-facing route. It must be declared before the admin guard below,
// because the guard applies to every route registered after it.
disputeRouter.post(
  "/customer/:orderId",
  isAuthenticated,
  authorizeRoles("user"),
  createCustomerDisputeController,
);

disputeRouter.use(isAuthenticated, requireAdmin);

disputeRouter.get("/", requirePermission("disputes.view"), listDisputes);
disputeRouter.get(
  "/:disputeId",
  requirePermission("disputes.view"),
  getDispute,
);

disputeRouter.post(
  "/:disputeId/admin/assign",
  requirePermission("disputes.manage"),
  assignDisputeValidator,
  assignDisputeAdmin,
);
disputeRouter.patch(
  "/:disputeId/admin/status",
  requirePermission("disputes.manage"),
  updateDisputeStatusValidator,
  updateDisputeStatusAdmin,
);
disputeRouter.post(
  "/:disputeId/admin/notes",
  requirePermission("disputes.manage"),
  createDisputeNoteValidator,
  addDisputeNoteAdmin,
);
disputeRouter.post(
  "/:disputeId/admin/resolve",
  requirePermission("disputes.manage"),
  resolveDisputeValidator,
  resolveDisputeAdmin,
);

export default disputeRouter;
