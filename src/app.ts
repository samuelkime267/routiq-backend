import express from "express";
import helmet from "helmet";
import { connectDb } from "./config/db";
import authRouter from "./routes/auth.route";
import { errorMiddleware } from "./middleware/error.middleware";
import cookieParser from "cookie-parser";
import {
  ADMIN_URL,
  FRONTEND_URL,
  MARKETPLACE_URL,
  NODE_ENV,
  PORT,
  TRUST_PROXY,
  VENDOR_URL,
} from "./config/env";
import { globalRateLimiter } from "./middleware/rateLimit.middleware";
import usersRouter from "./routes/user.route";
import transactionRouter from "./routes/transaction.route";
import escrowRouter from "./routes/escrow.route";
import financialRouter from "./routes/financial.route";
import disputeRouter from "./routes/dispute.route";
import cors from "cors";
import passport from "passport";
import "@/config/passport";
import userRouter from "./routes/user.route";
import storeRouter from "./routes/store.route";
import uploadRouter from "./routes/upload.route";
import adminRouter from "./routes/admin.route";
import vendorRouter from "./routes/vendor.route";
import vendorPortalRouter from "./routes/vendorPortal.route";
import withdrawalRouter from "./routes/withdrawal.route";
import productRouter from "./routes/product.route";
import categoryRouter from "./routes/category.route";
import searchRouter from "./routes/search.route";
import notificationRouter from "./routes/notification.route";
import orderRouter from "./routes/order.route";
import shipmentRouter from "./routes/shipment.route";
import adminsRouter from "./routes/admins.route";
import adminRoleRouter from "./routes/adminRole.route";
import permissionRouter from "./routes/permission.route";
import auditLogRouter from "./routes/auditLog.route";
import settingsRouter from "./routes/settings.route";
import addressRouter from "./routes/address.route";
import cartRouter from "./routes/cart.route";
import checkoutRouter from "./routes/checkout.route";
import paymentRouter from "./routes/payment.route";
import internalRouter from "./routes/internal.route";
import { initializeAdminRoles } from "@/services/adminRoles";
import { requestLogger } from "@/middleware/requestLogger.middleware";
import { logger } from "@/lib/logger";
const app = express();

// Access logging runs first so every request gets an id and a log line, even
// when CORS or the JSON body parser rejects it before it reaches a route.
app.use(requestLogger);

// A broad per-IP ceiling sits in front of the routes; stricter buckets are
// attached to the sensitive endpoints themselves.
app.use(globalRateLimiter);

const log = logger.child({ scope: "server" });

// Honour X-Forwarded-For only when the deployment says a proxy is in front of
// the app. Trusting it unconditionally lets a caller spoof its own IP.
app.set("trust proxy", TRUST_PROXY);

// The API only serves JSON plus the small OAuth popup page. That page sets its
// own nonce-based CSP, so helmet's HTML-oriented defaults are disabled here;
// COOP is disabled so the popup can keep its `window.opener` reference.
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);

const developmentOrigins = [
  "http://localhost:3000",
  "http://vendor.localhost:3000",
  "http://admin.localhost:3000",
  "http://localhost:5173",
];

// In production only the configured app origins are accepted. Development
// keeps the local hostnames so the three local apps can talk to the API.
const allowedOrigins = Array.from(
  new Set([
    ...(NODE_ENV === "production" ? [] : developmentOrigins),
    FRONTEND_URL,
    VENDOR_URL,
    ADMIN_URL,
    MARKETPLACE_URL,
  ]),
);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      callback(null, false);
    },
    credentials: true,
    exposedHeaders: ["X-Request-Id"],
  }),
);
app.use(passport.initialize());
app.use(
  express.json({
    // Cap the JSON body so an oversized payload cannot exhaust memory.
    limit: "100kb",
    // Provider webhooks sign the exact request bytes, so keep a raw copy for
    // HMAC verification before the body is parsed.
    verify: (req, _res, buffer) => {
      (req as typeof req & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    },
  }),
);
app.use(cookieParser());

// Auth responses carry tokens and account state and must never be cached by a
// browser, proxy or shared cache.
app.use("/api/v1/auth", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  next();
});

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/admin", adminRouter);
app.use("/api/v1/admins", adminsRouter);
app.use("/api/v1/admin-roles", adminRoleRouter);
app.use("/api/v1/permissions", permissionRouter);
app.use("/api/v1/audit-logs", auditLogRouter);
app.use("/api/v1/settings", settingsRouter);
app.use("/api/v1/user", userRouter);
app.use("/api/v1/users", usersRouter);
app.use("/api/v1/transactions", transactionRouter);
app.use("/api/v1/escrow", escrowRouter);
app.use("/api/v1/financials", financialRouter);
app.use("/api/v1/disputes", disputeRouter);
app.use("/api/v1/stores", storeRouter);
app.use("/api/v1/vendors/me", vendorPortalRouter);
app.use("/api/v1/vendors", vendorRouter);
app.use("/api/v1/withdrawals", withdrawalRouter);
app.use("/api/v1/products", productRouter);
app.use("/api/v1/categories", categoryRouter);
app.use("/api/v1/search", searchRouter);
app.use("/api/v1/notifications", notificationRouter);
app.use("/api/v1/uploads", uploadRouter);
app.use("/api/v1/orders", orderRouter);
app.use("/api/v1/shipments", shipmentRouter);
app.use("/api/v1/addresses", addressRouter);
app.use("/api/v1/cart", cartRouter);
app.use("/api/v1/checkout", checkoutRouter);
app.use("/api/v1/payments", paymentRouter);
app.use("/api/v1/internal", internalRouter);

app.use(errorMiddleware);

connectDb(() => {
  // Persisted/custom roles must be loaded before the first request so the
  // synchronous permission guards recognise them.
  initializeAdminRoles().finally(() => {
    app.listen(PORT, "0.0.0.0", () => {
      log.info("Server listening", {
        port: PORT,
        env: NODE_ENV,
        baseUrl: `http://localhost:${PORT}/api/v1`,
      });
    });
  });
});

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection", { err: reason });
});

process.on("uncaughtException", (error) => {
  logger.error("Uncaught exception", { err: error });
  process.exit(1);
});
