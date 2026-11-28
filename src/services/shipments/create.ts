import crypto from "node:crypto";
import type { OrderDocument } from "@/models/order.model";
import Shipment, { type ShipmentDocument } from "@/models/shipment.model";
import type { StoreDocument } from "@/models/store.model";
import { createError } from "@/utils";
import { normaliseNigerianPhone } from "@/services/delivery";
import {
  createShipbubbleShipment,
  fetchShipbubbleRates,
  isShipbubbleConfigured,
  validateShipbubbleAddress,
} from "./provider";
import { buildShipmentEventKey, mapShipbubbleStatus } from "./status";

/**
 * Fulfilment-time shipment creation.
 *
 * The customer picks a courier at checkout, but the provider's rate token only
 * lives for seven days, so the order cannot carry a bookable token. Fulfilment
 * therefore re-quotes with the same pickup/drop-off pair, matches the stored
 * courier and service, and books a fresh label. Vendors never type a courier or
 * tracking number.
 */

export function generateShipmentTrackingNumber() {
  return `RQ-TRK-${new Date()
    .toISOString()
    .slice(2, 10)
    .replace(/-/g, "")}-${crypto.randomInt(100000, 999999)}`;
}

interface CreateOrderShipmentInput {
  order: OrderDocument;
  store: StoreDocument;
  note?: string | null;
  fetchImpl?: typeof fetch;
}

export interface CreateOrderShipmentResult {
  shipment: ShipmentDocument;
  courierName: string | null;
  trackingNumber: string;
  trackingUrl: string | null;
  providerOrderId: string | null;
  estimatedDeliveryAt: Date | null;
}

function estimatedDeliveryAt(
  order: OrderDocument,
  now: Date,
): Date | null {
  const days =
    order.delivery?.estimatedDaysMax ?? order.delivery?.estimatedDaysMin ?? null;

  return days === null
    ? null
    : new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

function deliveryNote(note: string | null | undefined, courierName: string) {
  return note?.trim()
    ? note.trim()
    : `Shipment booked with ${courierName}.`;
}

/**
 * Books the courier chosen at checkout and records the resulting shipment.
 *
 * A shipment that already carries a provider order id is returned unchanged so
 * a retried vendor action cannot book the same order twice.
 */
export async function createOrderShipment({
  order,
  store,
  note,
  fetchImpl = fetch,
}: CreateOrderShipmentInput): Promise<CreateOrderShipmentResult> {
  const existing = await Shipment.findOne({ order: order._id });

  if (existing?.providerOrderId) {
    return {
      shipment: existing,
      courierName: existing.courier?.name ?? null,
      trackingNumber: existing.trackingNumber,
      trackingUrl: existing.trackingUrl ?? null,
      providerOrderId: existing.providerOrderId,
      estimatedDeliveryAt: existing.estimatedDeliveryAt ?? null,
    };
  }

  if (order.delivery?.provider === "platform") {
    return createPlatformShipment({ order, store, note });
  }

  if (!isShipbubbleConfigured) {
    throw createError(
      "Shipbubble is not configured, so this order cannot be booked for delivery.",
      503,
    );
  }

  const address = order.shippingAddress;

  if (!address?.street || !address.city || !address.state) {
    throw createError(
      "This order has no deliverable address on file, so a courier cannot be booked.",
      400,
    );
  }

  if (!order.delivery?.courierId || !order.delivery.serviceCode) {
    throw createError(
      "This order has no courier selected, so a shipment cannot be booked.",
      400,
    );
  }

  if (!store.address?.street || !store.address.city) {
    throw createError(
      "This store has no pickup address, so a shipment cannot be booked.",
      400,
    );
  }

  const [sender, receiver] = await Promise.all([
    validateShipbubbleAddress(
      {
        name: store.name,
        phone: normaliseNigerianPhone(store.phoneNumber ?? ""),
        email: store.email ?? null,
        street: store.address.street,
        city: store.address.city,
        lga: store.address.lga ?? "",
        state: store.address.state ?? "",
        country: store.address.country ?? "Nigeria",
      },
      fetchImpl,
    ),
    validateShipbubbleAddress(
      {
        name: address.recipientName ?? "Routiq customer",
        phone: normaliseNigerianPhone(address.phone ?? ""),
        email: null,
        street: address.street,
        city: address.city,
        lga: address.lga ?? "",
        state: address.state,
        country: address.country ?? "Nigeria",
      },
      fetchImpl,
    ),
  ]);

  if (!sender.addressCode || !receiver.addressCode) {
    throw createError(
      "Shipbubble could not verify the pickup or delivery address for this order.",
      502,
    );
  }

  const rates = await fetchShipbubbleRates(
    {
      senderAddressCode: sender.addressCode,
      receiverAddressCode: receiver.addressCode,
      items: order.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
      })),
    },
    fetchImpl,
  );

  const selected =
    rates.find(
      (rate) =>
        rate.courierId === order.delivery?.courierId &&
        rate.serviceCode === order.delivery?.serviceCode &&
        rate.requestToken,
    ) ??
    rates.find((rate) => rate.courierId === order.delivery?.courierId) ??
    null;

  if (!selected?.requestToken || !selected.courierId || !selected.serviceCode) {
    throw createError(
      "The courier selected at checkout is no longer available for this address. Contact support to arrange delivery.",
      409,
    );
  }

  const booked = await createShipbubbleShipment(
    {
      requestToken: selected.requestToken,
      courierId: selected.courierId,
      serviceCode: selected.serviceCode,
    },
    fetchImpl,
  );

  const now = new Date();
  const status = mapShipbubbleStatus(booked.status) ?? "pending";
  const courierName = booked.courierName ?? selected.courierName;
  const providerEta =
    booked.estimatedDeliveryAt &&
    !Number.isNaN(new Date(booked.estimatedDeliveryAt).getTime())
      ? new Date(booked.estimatedDeliveryAt)
      : null;
  const eta = estimatedDeliveryAt(order, now) ?? providerEta;

  const trackingNumber = booked.trackingNumber ?? generateShipmentTrackingNumber();
  const message = deliveryNote(note, courierName);

  const shipment =
    existing ??
    new Shipment({
      order: order._id,
      trackingNumber,
    });

  shipment.provider = "shipbubble";
  shipment.providerOrderId = booked.providerOrderId;
  shipment.status = status;
  shipment.providerStatus = booked.status;
  shipment.trackingUrl = booked.trackingUrl;
  shipment.courier = {
    name: courierName,
    email: booked.courierEmail,
    phone: booked.courierPhone,
    trackingCode: booked.trackingNumber,
    trackingMessage: null,
  };
  shipment.estimatedDeliveryAt = eta;
  shipment.lastEventAt = now;
  shipment.providerResponse = booked.raw;
  shipment.providerError = null;

  const eventKey = buildShipmentEventKey({
    providerOrderId: booked.providerOrderId,
    trackingNumber: shipment.trackingNumber,
    status: booked.status,
    message,
    occurredAt: now,
  });

  if (!shipment.events.some((event) => event.key === eventKey)) {
    shipment.events.push({
      key: eventKey,
      status: booked.status,
      message,
      occurredAt: now,
      source: "system",
    });
  }

  await shipment.save();

  return {
    shipment,
    courierName,
    trackingNumber: shipment.trackingNumber,
    trackingUrl: shipment.trackingUrl ?? null,
    providerOrderId: booked.providerOrderId,
    estimatedDeliveryAt: eta,
  };
}

/**
 * Development fallback: when the platform's own delivery rate is in use there
 * is no external courier to book, so the shipment is recorded locally.
 */
async function createPlatformShipment({
  order,
  note,
}: CreateOrderShipmentInput): Promise<CreateOrderShipmentResult> {
  const now = new Date();
  const trackingNumber = generateShipmentTrackingNumber();
  const courierName = "Routiq delivery";
  const eta = estimatedDeliveryAt(order, now);
  const message = deliveryNote(note, courierName);

  const shipment = await Shipment.create({
    order: order._id,
    trackingNumber,
    provider: "platform",
    status: "in_transit",
    providerStatus: "in_transit",
    courier: { name: courierName, trackingCode: trackingNumber },
    estimatedDeliveryAt: eta,
    lastEventAt: now,
    events: [
      {
        key: buildShipmentEventKey({
          trackingNumber,
          status: "in_transit",
          message,
          occurredAt: now,
        }),
        status: "in_transit",
        message,
        occurredAt: now,
        source: "system",
      },
    ],
    providerResponse: { source: "platform" },
  });

  return {
    shipment,
    courierName,
    trackingNumber,
    trackingUrl: null,
    providerOrderId: null,
    estimatedDeliveryAt: eta,
  };
}
