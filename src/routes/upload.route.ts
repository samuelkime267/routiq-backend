import { Router } from "express";
import { uploadFile } from "@/controllers/upload";
import {
  authorizeRoles,
  isAuthenticated,
  uploadRateLimiter,
} from "@/middleware";
import {
  upload,
  verifyUploadSignature,
} from "@/middleware/upload.middleware";
import { uploadFileValidator } from "@/validators/upload.validator";

const uploadRouter = Router();

uploadRouter.post(
  "/",
  isAuthenticated,
  uploadRateLimiter,
  authorizeRoles("vendor", "admin"),
  upload,
  verifyUploadSignature,
  uploadFileValidator,
  uploadFile,
);

export default uploadRouter;
