/**
 * Local Shipbubble webhook simulator.
 *
 * Shipbubble cannot reach `localhost`, so this script signs a realistic
 * shipment payload with the same HMAC-SHA512 scheme the provider uses and POSTs
 * it to Routiq's own webhook receiver. That exercises the real signature check,
 * idempotency ledger, shipment status mapping, order timeline and escrow hooks
 * without needing a tunnel or a funded sandbox wallet.
 *
 * Run it from `backend/` (it reads `MONGO_URL` and `SHIPBUBBLE_API_KEY` from
 * `.env`):
 *
 *   npm run simulate:shipbubble -- list
 *   npm run simulate:shipbubble -- assign RQ-TRK-1234
 *   npm run simulate:shipbubble -- send SB-TEST-1A2B3C4D in_transit
 *   npm run simulate:shipbubble -- next RQ-TRK-1234
 *   npm run simulate:shipbubble -- run RQ-TRK-1234
 */
import crypto from "node:crypto";
import mongoose from "mongoose";
import {
  MARKETPLACE_URL,
  MONGO_URL,
  PORT,
  SHIPBUBBLE_API_KEY,
} from "@/config/env";
import Order from "@/models/order.model";
import Shipment from "@/models/shipment.model";

/** Shipbubble's documented statuses; internal aliases are accepted too. */
type SimStatus =
  | "pending"
  | "confirmed"
  | "picked_up"
  | "in_transit"
  | "completed"
  | "cancelled"
  | "failed";

type Flags = Record<string, string | boolean>;

interface ShipmentRow {
  _id: mongoose.Types.ObjectId;
  trackingNumber: string;
  providerOrderId?: string | null;
  status: string;
  providerStatus?: string | null;
  courier?: { trackingCode?: string | null } | null;
  order?: { orderNumber?: string | null; status?: string | null } | null;
}

interface SendInput {
  providerOrderId: string;
  status: SimStatus;
  url: string;
  event?: string;
  trackingCode?: string | null;
  reason?: string | null;
  date?: Date;
  dryRun?: boolean;
}

const DEFAULT_URL = `http://localhost:${PORT}/api/v1/shipments/webhooks/shipbubble`;

/** The happy path a shipment walks through, using Routiq's internal names. */
const STATUS_FLOW = [
  "pending",
  "confirmed",
  "picked_up",
  "in_transit",
  "delivered",
] as const;

const STATUS_ALIASES: Record<string, SimStatus> = {
  pending: "pending",
  confirmed: "confirmed",
  picked_up: "picked_up",
  in_transit: "in_transit",
  completed: "completed",
  delivered: "completed",
  cancelled: "cancelled",
  canceled: "cancelled",
  failed: "failed",
  delivery_failed: "failed",
  returned: "failed",
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function parseArgs(argv: string[]) {
  const positionals: string[] = [];
  const flags: Flags = {};

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (!argument.startsWith("--")) {
      positionals.push(argument);
      continue;
    }

    const [rawKey, inline] = argument.slice(2).split("=", 2);

    if (inline !== undefined) {
      flags[rawKey] = inline;
      continue;
    }

    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      flags[rawKey] = next;
      index += 1;
    } else {
      flags[rawKey] = true;
    }
  }

  return { positionals, flags };
}

function normalizeStatus(raw: string): SimStatus {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const status = STATUS_ALIASES[key];

  if (!status) {
    throw new Error(
      `Unknown status "${raw}". Use one of: pending, confirmed, picked_up, in_transit, completed, cancelled, failed.`,
    );
  }

  return status;
}

/** Internal shipment status -> the raw status Shipbubble would report. */
function providerStatusFor(internalStatus: string): SimStatus {
  if (internalStatus === "delivered") return "completed";
  if (internalStatus in STATUS_ALIASES) {
    return STATUS_ALIASES[internalStatus];
  }

  return "pending";
}

function nextInternalStatus(current: string): string | null {
  const index = (STATUS_FLOW as readonly string[]).indexOf(current);

  if (index === -1) return STATUS_FLOW[0];
  if (index >= STATUS_FLOW.length - 1) return null;

  return STATUS_FLOW[index + 1];
}

function providerTimestamp(date: Date) {
  // Shipbubble's `package_status[].datetime` uses `YYYY-MM-DD HH:mm:ss`.
  return date.toISOString().replace("T", " ").slice(0, 19);
}

function statusLabel(status: SimStatus) {
  return status
    .replace(/_/g, " ")
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function defaultEvent(status: SimStatus) {
  if (status === "cancelled") return "shipment.cancelled";
  if (status === "pending") return "shipment.label.created";

  return "shipment.status.changed";
}

function defaultTrackingCode(providerOrderId: string) {
  const suffix = providerOrderId.replace(/[^a-z0-9]/gi, "").slice(-8);

  return `TEST-${suffix.toUpperCase() || crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function buildPayload(input: SendInput) {
  const now = input.date ?? new Date();
  const trackingCode =
    input.trackingCode?.trim() || defaultTrackingCode(input.providerOrderId);

  return {
    event: input.event?.trim() || defaultEvent(input.status),
    order_id: input.providerOrderId,
    status: input.status,
    courier: {
      name: "Routiq Test Courier",
      email: "courier@routiq.test",
      phone: "+2348000000000",
      tracking_code: trackingCode,
      tracking_message: `Tracking code: ${trackingCode}`,
      rider_info: null,
    },
    ship_from: {
      name: "Routiq Test Vendor",
      phone: "+2348000000001",
      email: "vendor@routiq.test",
      address: "12 Test Street, Ikeja, Lagos, Nigeria",
    },
    ship_to: {
      name: "Routiq Test Customer",
      phone: "+2348000000002",
      email: "customer@routiq.test",
      address: "34 Sample Avenue, Surulere, Lagos, Nigeria",
    },
    to_be_processed: now.toISOString(),
    payment: { shipping_fee: 2500, currency: "NGN" },
    package_status: [
      { status: statusLabel(input.status), datetime: providerTimestamp(now) },
    ],
    events: [],
    dropoff_station: null,
    pickup_station: null,
    tracking_url: `${MARKETPLACE_URL}/orders/tracking/${input.providerOrderId}`,
    waybill_document: null,
    date: now.toISOString(),
    ...(input.reason ? { reason: input.reason } : {}),
  };
}

async function connect() {
  if (!MONGO_URL) {
    throw new Error("MONGO_URL is not configured in backend/.env");
  }

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGO_URL);
  }
}

async function disconnect() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

async function findShipment(identifier: string): Promise<ShipmentRow | null> {
  const populate = { path: "order", select: "orderNumber status" };

  const byProviderOrder = await Shipment.findOne({
    providerOrderId: identifier,
  })
    .populate(populate)
    .lean();

  if (byProviderOrder) return byProviderOrder as unknown as ShipmentRow;

  const byTracking = await Shipment.findOne({ trackingNumber: identifier })
    .populate(populate)
    .lean();

  if (byTracking) return byTracking as unknown as ShipmentRow;

  const order = await Order.findOne({ orderNumber: identifier })
    .select("_id")
    .lean();

  if (!order) return null;

  const byOrder = await Shipment.findOne({ order: order._id })
    .populate(populate)
    .lean();

  return (byOrder as unknown as ShipmentRow) ?? null;
}

async function sendWebhook(input: SendInput) {
  if (!SHIPBUBBLE_API_KEY) {
    throw new Error("SHIPBUBBLE_API_KEY is not configured in backend/.env");
  }

  const payload = buildPayload(input);
  const body = JSON.stringify(payload);
  const signature = crypto
    .createHmac("sha512", SHIPBUBBLE_API_KEY)
    .update(body)
    .digest("hex");

  console.log(`\n→ POST ${input.url}`);
  console.log(
    `  order_id ${input.providerOrderId} · status ${input.status} · event ${payload.event}`,
  );

  if (input.dryRun) {
    console.log("\n  dry run — payload not sent:\n");
    console.log(JSON.stringify(payload, null, 2));
    console.log(`\n  x-ship-signature: ${signature}`);
    return true;
  }

  const response = await fetch(input.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-ship-signature": signature,
    },
    body,
  });

  const text = await response.text();
  let parsed: unknown = text;

  try {
    parsed = JSON.parse(text);
  } catch {
    // Keep the raw text for the error message below.
  }

  if (!response.ok) {
    console.error(`← ${response.status} ${response.statusText}`);
    console.error(
      typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2),
    );
    return false;
  }

  const result = parsed as {
    message?: string;
    data?: { status?: string; message?: string };
  };

  console.log(
    `← ${response.status} ${result.data?.status ?? "ok"} · ${
      result.data?.message ?? result.message ?? "accepted"
    }`,
  );

  if (result.data?.status === "unmatched") {
    console.log(
      "  No shipment has that provider order id. Run `assign` first (see --help).",
    );
  }

  if (result.data?.status === "duplicate") {
    console.log(
      "  The ledger already saw this exact event. Use a different status or --date to force a new one.",
    );
  }

  return true;
}

async function listShipments(flags: Flags) {
  await connect();

  const filter: Record<string, unknown> = {};

  if (flags.status) {
    filter.status = String(flags.status)
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
  }

  if (flags.missing) filter.providerOrderId = null;

  const limit = Math.max(
    1,
    Math.min(200, Number(flags.limit ?? 25) || 25),
  );

  const rows = (await Shipment.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate({ path: "order", select: "orderNumber status" })
    .lean()) as unknown as ShipmentRow[];

  console.log(
    `Database: ${mongoose.connection.name} · showing ${rows.length} shipment(s)`,
  );

  if (!rows.length) {
    console.log(
      "\nNo shipments matched. Place and pay for an order first, then re-run.",
    );
    return;
  }

  const clip = (value: string | null | undefined, width: number) => {
    const text = value ?? "";
    if (text.length > width) return `${text.slice(0, width - 1)}…`;

    return text.padEnd(width);
  };

  console.log(
    `\n${clip("providerOrderId", 22)}${clip("trackingNumber", 22)}${clip(
      "shipment",
      12,
    )}${clip("providerStatus", 16)}${clip("order", 18)}courier tracking`,
  );

  for (const row of rows) {
    console.log(
      `${clip(row.providerOrderId ?? "(none)", 22)}${clip(
        row.trackingNumber,
        22,
      )}${clip(row.status, 12)}${clip(row.providerStatus ?? "-", 16)}${clip(
        row.order?.orderNumber ?? "-",
        18,
      )}${row.courier?.trackingCode ?? "-"}`,
    );
  }

  const missing = rows.filter((row) => !row.providerOrderId);

  if (missing.length) {
    console.log(
      `\n${missing.length} shipment(s) have no provider order id. Assign one with:`,
    );
    console.log(
      `  npm run simulate:shipbubble -- assign ${missing[0].trackingNumber}`,
    );
  }
}

async function assignProviderOrderId(identifier: string | undefined, flags: Flags) {
  if (!identifier) {
    throw new Error(
      "Usage: assign <trackingNumber|orderNumber> [--order-id SB-TEST-1234]",
    );
  }

  await connect();

  const shipment = await findShipment(identifier);

  if (!shipment) {
    throw new Error(
      `No shipment matches "${identifier}". Run \`list\` to see available shipments.`,
    );
  }

  const providerOrderId = flags["order-id"]
    ? String(flags["order-id"])
    : `SB-TEST-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

  const previous = shipment.providerOrderId ?? null;

  await Shipment.updateOne(
    { _id: shipment._id },
    { $set: { providerOrderId } },
  );

  console.log(
    `✓ ${shipment.trackingNumber}: provider order id ${previous ?? "(none)"} → ${providerOrderId}`,
  );
  console.log(
    `  Next: npm run simulate:shipbubble -- next ${shipment.trackingNumber}`,
  );
}

async function sendCommand(positionals: string[], flags: Flags, url: string) {
  const providerOrderId = positionals[1];
  const rawStatus = positionals[2];

  if (!providerOrderId || !rawStatus) {
    throw new Error(
      "Usage: send <providerOrderId> <status> [--event shipment.status.changed] [--url ...] [--dry-run]",
    );
  }

  const date = flags.date ? new Date(String(flags.date)) : undefined;

  if (date && Number.isNaN(date.getTime())) {
    throw new Error(`Invalid --date value "${flags.date}"`);
  }

  await sendWebhook({
    providerOrderId,
    status: normalizeStatus(rawStatus),
    url,
    event: flags.event ? String(flags.event) : undefined,
    trackingCode: flags["tracking-code"] ? String(flags["tracking-code"]) : null,
    reason: flags.reason ? String(flags.reason) : null,
    date,
    dryRun: Boolean(flags["dry-run"]),
  });
}

async function nextCommand(identifier: string | undefined, flags: Flags, url: string) {
  if (!identifier) {
    throw new Error(
      "Usage: next <trackingNumber|orderNumber|providerOrderId> [--url ...] [--dry-run]",
    );
  }

  await connect();

  const shipment = await findShipment(identifier);

  if (!shipment) {
    throw new Error(
      `No shipment matches "${identifier}". Run \`list\` to see available shipments.`,
    );
  }

  if (!shipment.providerOrderId) {
    throw new Error(
      `Shipment ${shipment.trackingNumber} has no provider order id. Run: npm run simulate:shipbubble -- assign ${shipment.trackingNumber}`,
    );
  }

  const next = nextInternalStatus(shipment.status);

  if (!next) {
    console.log(
      `${shipment.trackingNumber} is already ${shipment.status}; there is no next state.`,
    );
    return;
  }

  console.log(
    `${shipment.trackingNumber}: ${shipment.status} → ${next} (provider status ${providerStatusFor(next)})`,
  );

  await sendWebhook({
    providerOrderId: shipment.providerOrderId,
    status: providerStatusFor(next),
    url,
    trackingCode: shipment.courier?.trackingCode ?? null,
    dryRun: Boolean(flags["dry-run"]),
  });
}

async function runCommand(identifier: string | undefined, flags: Flags, url: string) {
  if (!identifier) {
    throw new Error(
      "Usage: run <trackingNumber|orderNumber|providerOrderId> [--delay 1500] [--url ...]",
    );
  }

  await connect();

  const shipment = await findShipment(identifier);

  if (!shipment) {
    throw new Error(
      `No shipment matches "${identifier}". Run \`list\` to see available shipments.`,
    );
  }

  if (!shipment.providerOrderId) {
    throw new Error(
      `Shipment ${shipment.trackingNumber} has no provider order id. Run: npm run simulate:shipbubble -- assign ${shipment.trackingNumber}`,
    );
  }

  const currentIndex = (STATUS_FLOW as readonly string[]).indexOf(
    shipment.status,
  );

  if (currentIndex >= STATUS_FLOW.length - 1) {
    console.log(`${shipment.trackingNumber} is already ${shipment.status}.`);
    return;
  }

  const delay = Math.max(0, Number(flags.delay ?? 1500) || 0);

  console.log(
    `Driving ${shipment.trackingNumber} from ${shipment.status} to delivered (delay ${delay}ms)`,
  );

  for (let index = currentIndex + 1; index < STATUS_FLOW.length; index += 1) {
    const internal = STATUS_FLOW[index];

    const sent = await sendWebhook({
      providerOrderId: shipment.providerOrderId,
      status: providerStatusFor(internal),
      url,
      trackingCode: shipment.courier?.trackingCode ?? null,
    });

    if (!sent) break;

    if (index < STATUS_FLOW.length - 1 && delay > 0) {
      await sleep(delay);
    }
  }
}

function printHelp() {
  console.log(`
Routiq · Shipbubble webhook simulator

Posts a correctly signed Shipbubble payload to the local webhook receiver, so
you can move a shipment through every state without a tunnel.

Usage (from backend/):
  npm run simulate:shipbubble -- list [--status in_transit] [--limit 25] [--missing]
  npm run simulate:shipbubble -- assign <trackingNumber|orderNumber> [--order-id SB-TEST-1234]
  npm run simulate:shipbubble -- send <providerOrderId> <status> [options]
  npm run simulate:shipbubble -- next <trackingNumber|orderNumber|providerOrderId>
  npm run simulate:shipbubble -- run <trackingNumber|orderNumber|providerOrderId> [--delay 1500]

Options:
  --url <url>            Webhook receiver (default ${DEFAULT_URL})
  --event <name>         Override the event type
  --tracking-code <code> Override the courier tracking code
  --reason <text>        Add a failure reason (status failed)
  --date <iso>           Override the event timestamp (forces a new event)
  --dry-run              Print the signed payload without posting it

Statuses:
  pending | confirmed | picked_up | in_transit | completed (delivered)
  cancelled | failed

Typical flow:
  1. npm run simulate:shipbubble -- list --missing
  2. npm run simulate:shipbubble -- assign RQ-TRK-XXXX
  3. npm run simulate:shipbubble -- run RQ-TRK-XXXX
`);
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const command = (positionals[0] ?? "help").toLowerCase();
  const url = flags.url ? String(flags.url) : DEFAULT_URL;

  switch (command) {
    case "list":
      await listShipments(flags);
      break;
    case "assign":
      await assignProviderOrderId(positionals[1], flags);
      break;
    case "send":
      await sendCommand(positionals, flags, url);
      break;
    case "next":
      await nextCommand(positionals[1], flags, url);
      break;
    case "run":
      await runCommand(positionals[1], flags, url);
      break;
    case "help":
      printHelp();
      break;
    default:
      printHelp();
      throw new Error(`Unknown command "${command}"`);
  }
}

main()
  .catch((error: unknown) => {
    console.error(
      `\n✖ ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnect().catch(() => undefined);
  });
