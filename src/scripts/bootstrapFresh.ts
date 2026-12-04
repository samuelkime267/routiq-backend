/**
 * Bootstraps a fresh development database:
 *
 *  - creates one invited Super Admin and emails the activation link, using the
 *    same INVITED admin + `AdminInvitation` shape as the admin console; and
 *  - optionally creates one verified customer account for feature testing.
 *
 * This script never deletes data. Clear the database first, for example:
 *
 *   docker exec -i local-mongo mongosh --quiet test --eval "db.dropDatabase()"
 *
 * Run with:
 *
 *   npm run seed:bootstrap
 *
 * Optional environment overrides:
 *
 *   BOOTSTRAP_ADMIN_EMAIL       (default wahaladev@gmail.com)
 *   BOOTSTRAP_ADMIN_NAME        (default Routiq Admin)
 *   BOOTSTRAP_ADMIN_ROLE        (default SUPER_ADMIN)
 *   BOOTSTRAP_SKIP_CUSTOMER     (set to "true" to skip the customer)
 *   BOOTSTRAP_CUSTOMER_EMAIL    (default customer@routiq.test)
 *   BOOTSTRAP_CUSTOMER_NAME     (default Test Customer)
 *   BOOTSTRAP_CUSTOMER_PASSWORD (default Customer123!)
 */

import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { ADMIN_URL, MONGO_URL, NODE_ENV } from "@/config/env";
import { permissionsForAdmin } from "@/config/permissions";
import { sendMail } from "@/lib/mail/mailer";
import { adminInvitationTemplate } from "@/lib/mail/template";
import AdminInvitation from "@/models/adminInvitation.model";
import User from "@/models/user.model";
import { initializeAdminRoles } from "@/services/adminRoles";
import { safePlatformSettings } from "@/services/settings";
import { syncAdminStatusFields } from "@/utils/adminAccess";
import { generateToken } from "@/utils";

const ADMIN_EMAIL = (
  process.env.BOOTSTRAP_ADMIN_EMAIL || "wahaladev@gmail.com"
)
  .trim()
  .toLowerCase();
const ADMIN_NAME = (
  process.env.BOOTSTRAP_ADMIN_NAME || "Routiq Admin"
).trim();
const ADMIN_ROLE = (
  process.env.BOOTSTRAP_ADMIN_ROLE || "SUPER_ADMIN"
)
  .trim()
  .toUpperCase();

const SKIP_CUSTOMER =
  (process.env.BOOTSTRAP_SKIP_CUSTOMER || "false").toLowerCase() === "true";
const CUSTOMER_EMAIL = (
  process.env.BOOTSTRAP_CUSTOMER_EMAIL || "customer@routiq.test"
)
  .trim()
  .toLowerCase();
const CUSTOMER_NAME = (
  process.env.BOOTSTRAP_CUSTOMER_NAME || "Test Customer"
).trim();
const CUSTOMER_PASSWORD =
  process.env.BOOTSTRAP_CUSTOMER_PASSWORD || "Customer123!";

async function ensureCustomer() {
  if (SKIP_CUSTOMER) {
    console.log("[bootstrap] customer creation skipped");
    return null;
  }

  const existing = await User.findOne({ email: CUSTOMER_EMAIL }).select(
    "+password",
  );

  if (existing && existing.role !== "user") {
    throw new Error(
      `${CUSTOMER_EMAIL} already belongs to a ${existing.role} account`,
    );
  }

  const password = await bcrypt.hash(CUSTOMER_PASSWORD, 10);
  const customer = existing ?? new User({ email: CUSTOMER_EMAIL });

  customer.name = CUSTOMER_NAME;
  customer.role = "user";
  customer.status = "active";
  customer.authProvider = "local";
  customer.isEmailVerified = true;
  customer.password = password;
  await customer.save();

  return customer;
}

async function inviteAdmin() {
  const existing = await User.findOne({ email: ADMIN_EMAIL });

  if (existing && existing.role !== "admin") {
    throw new Error(
      `${ADMIN_EMAIL} already belongs to a ${existing.role} account`,
    );
  }

  if (existing?.adminStatus === "ACTIVE") {
    console.log(
      `[bootstrap] ${ADMIN_EMAIL} is already an active admin; no invitation sent`,
    );
    return null;
  }

  const settings = await safePlatformSettings();
  const invitation = generateToken({
    expiresInMinutes: settings.security.invitationExpiryHours * 60,
  });
  const now = new Date();

  const admin = existing ?? new User({ email: ADMIN_EMAIL });

  admin.name = ADMIN_NAME;
  admin.role = "admin";
  admin.adminRole = ADMIN_ROLE;
  admin.permissionGrants = [];
  admin.permissionRevocations = [];
  admin.invitedBy = null;
  admin.invitedAt = now;
  admin.authProvider = "local";
  admin.isEmailVerified = false;
  admin.passwordResetToken = invitation.hashedToken;
  admin.passwordResetTokenExpiryDate = invitation.expiresAt;
  admin.otpAttempts = 0;
  admin.otpLastSentAt = now;
  Object.assign(admin, syncAdminStatusFields("INVITED"));
  await admin.save();

  // A new invitation supersedes any link that has not been used yet.
  await AdminInvitation.updateMany(
    { admin: admin._id, status: "PENDING" },
    { $set: { status: "REVOKED", revokedAt: now, revokedBy: null } },
  );

  const record = await AdminInvitation.create({
    admin: admin._id,
    name: admin.name,
    email: admin.email,
    adminRole: ADMIN_ROLE,
    tokenHash: invitation.hashedToken,
    status: "PENDING",
    expiresAt: invitation.expiresAt,
    invitedBy: null,
    lastSentAt: now,
    sendCount: 1,
  });

  const activationLink = `${ADMIN_URL}/accept-invitation/${invitation.token}`;
  const { html, text } = adminInvitationTemplate({
    name: admin.name,
    role: ADMIN_ROLE,
    link: activationLink,
    expiresInHours: settings.security.invitationExpiryHours,
  });

  let mailSent = false;

  try {
    await sendMail({
      to: admin.email,
      subject: "You have been invited to the Routiq admin console",
      html,
      text,
    });
    mailSent = true;
  } catch (error) {
    console.error(
      "[bootstrap] invitation email failed:",
      error instanceof Error ? error.message : error,
    );
  }

  return {
    adminId: String(admin._id),
    email: admin.email,
    name: admin.name,
    adminRole: admin.adminRole,
    adminStatus: admin.adminStatus,
    invitationId: String(record._id),
    invitationStatus: record.status,
    expiresAt: invitation.expiresAt.toISOString(),
    permissions: permissionsForAdmin(admin).length,
    mailSent,
    activationLink,
  };
}

async function run() {
  // This script prints a test customer password and creates a Super Admin. It is
  // a development tool, so production requires an explicit opt-in.
  if (NODE_ENV === "production" && process.env.BOOTSTRAP_ALLOW_PRODUCTION !== "true") {
    throw new Error(
      "Refusing to run the bootstrap script in production. Set BOOTSTRAP_ALLOW_PRODUCTION=true to override.",
    );
  }

  if (!MONGO_URL) throw new Error("MONGO_URL is not configured");

  await mongoose.connect(MONGO_URL);
  await initializeAdminRoles();

  const customer = await ensureCustomer();
  const admin = await inviteAdmin();

  console.log(
    JSON.stringify(
      {
        admin,
        customer: customer
          ? {
              userId: String(customer._id),
              email: customer.email,
              name: customer.name,
              role: customer.role,
              password: CUSTOMER_PASSWORD,
              emailVerified: customer.isEmailVerified,
            }
          : null,
      },
      null,
      2,
    ),
  );

  await mongoose.disconnect();
}

run().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exitCode = 1;
});
