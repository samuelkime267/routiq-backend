import CheckoutIntent from "@/models/checkoutIntent.model";
import Order from "@/models/order.model";
import Payment from "@/models/payment.model";
import { createError } from "@/utils";
import {
  applyPaymentSuccess,
  markCheckoutPaymentFailed,
} from "./apply";
import { verifyPaystackTransaction } from "./paystack";
import {
  checkPaymentAmount,
  EXPECTED_PAYMENT_CURRENCY,
} from "./amount";
import { createLogger } from "@/lib/logger";

const log = createLogger("payments");

export interface VerifyCheckoutPaymentInput {
  masterOrderNumber: string;
  customerId: string;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export interface VerifyCheckoutPaymentResult {
  masterOrderNumber: string;
  status: "paid" | "pending" | "failed";
  message: string;
  paymentReference: string | null;
  paidAt: string | null;
  orders: Array<{
    _id: string;
    orderNumber: string;
    store: string;
    total: number;
    paymentStatus: string;
    status: string;
  }>;
}

/**
 * The confirmation page can be opened with either the master order number or a
 * vendor sub-order number (for example from a notification). Resolve both to the
 * checkout that owns the payment.
 */
async function findCheckoutIntent(
  reference: string,
  customerId: string,
) {
  const direct = await CheckoutIntent.findOne({
    masterOrderNumber: reference,
    customer: customerId,
  });

  if (direct) return direct;

  const order = await Order.findOne({
    orderNumber: reference,
    customer: customerId,
  }).select("masterOrderNumber orderNumber");

  if (!order) return null;

  return CheckoutIntent.findOne({
    masterOrderNumber: order.masterOrderNumber ?? order.orderNumber,
    customer: customerId,
  });
}

/**
 * Server-to-server verification. The browser only reports that it returned from
 * the checkout page; the amount and status always come from the provider.
 */
export async function verifyCheckoutPayment(
  input: VerifyCheckoutPaymentInput,
): Promise<VerifyCheckoutPaymentResult> {
  const intent = await findCheckoutIntent(
    input.masterOrderNumber,
    input.customerId,
  );

  if (!intent) {
    throw createError("Checkout not found", 404);
  }

  const loadOrders = async () => {
    const orders = await Order.find({ _id: { $in: intent.orders ?? [] } })
      .sort({ createdAt: 1 })
      .lean();

    return orders.map((order) => ({
      _id: String(order._id),
      orderNumber: order.orderNumber,
      store: String(order.store),
      total: order.total,
      paymentStatus: order.paymentStatus,
      status: order.status,
    }));
  };

  if (intent.status === "paid") {
    // Re-apply idempotently so an order that missed the first write (or was
    // created before the fix) is repaired instead of staying pending forever.
    await applyPaymentSuccess({
      masterOrderNumber: intent.masterOrderNumber,
      providerReference: intent.providerReference,
      transactionId: intent.providerTransactionId,
      paidAt: intent.paidAt ?? undefined,
    });

    return {
      masterOrderNumber: intent.masterOrderNumber,
      status: "paid",
      message: "This order group is already paid.",
      paymentReference: intent.providerReference ?? null,
      paidAt: intent.paidAt ? new Date(intent.paidAt).toISOString() : null,
      orders: await loadOrders(),
    };
  }

  if (!intent.providerReference) {
    throw createError(
      "This checkout has no payment attempt to verify. Start the payment again.",
      409,
    );
  }

  log.info("Verifying payment with Paystack", {
    masterOrderNumber: intent.masterOrderNumber,
    reference: intent.providerReference,
    expectedKobo: Math.round(intent.total * 100),
  });

  const verification = await verifyPaystackTransaction(
    intent.providerReference,
    input.fetchImpl,
  );

  log.info("Paystack verification result", {
    masterOrderNumber: intent.masterOrderNumber,
    reference: verification.reference,
    status: verification.status,
    amountKobo: verification.amountKobo,
    currency: verification.currency,
    transactionId: verification.transactionId,
  });

  if (verification.status === "success") {
    // Compare the exact kobo amounts: Paystack reports kobo, while the intent
    // stores Naira, and rounding each side separately caused false mismatches.
    const amountCheck = checkPaymentAmount(
      intent.total,
      verification.amountKobo,
      verification.currency,
    );

    if (!amountCheck.matches) {
      log.error("Paystack amount or currency mismatch", {
        masterOrderNumber: intent.masterOrderNumber,
        expectedKobo: amountCheck.expectedKobo,
        receivedKobo: amountCheck.receivedKobo,
        expectedCurrency: EXPECTED_PAYMENT_CURRENCY,
        receivedCurrency: amountCheck.receivedCurrency,
        mismatch: amountCheck.mismatch,
      });

      throw createError(
        amountCheck.mismatch === "currency"
          ? "The payment currency did not match the checkout. Contact support before retrying."
          : "The payment amount did not match the checkout total. Contact support before retrying.",
        409,
      );
    }

    await applyPaymentSuccess({
      masterOrderNumber: intent.masterOrderNumber,
      providerReference: intent.providerReference,
      transactionId: verification.transactionId,
      channel: verification.channel,
      paidAt: verification.paidAt ?? input.now ?? new Date(),
      gatewayResponse: verification.gatewayResponse,
      raw: verification.raw,
    });

    return {
      masterOrderNumber: intent.masterOrderNumber,
      status: "paid",
      message: "Payment confirmed.",
      paymentReference: intent.providerReference,
      paidAt: (verification.paidAt ?? new Date()).toISOString(),
      orders: await loadOrders(),
    };
  }

  if (
    verification.status === "failed" ||
    verification.status === "abandoned"
  ) {
    await markCheckoutPaymentFailed(
      intent,
      verification.gatewayResponse ??
        "The payment was not completed. You can try again.",
    );

    return {
      masterOrderNumber: intent.masterOrderNumber,
      status: "failed",
      message:
        verification.gatewayResponse ??
        "The payment was not completed. You can try again.",
      paymentReference: intent.providerReference,
      paidAt: null,
      orders: await loadOrders(),
    };
  }

  // The provider has not settled yet. If the webhook already marked the payment
  // successful, reconcile the intent and orders instead of leaving them pending.
  const successfulPayments = await Payment.countDocuments({
    _id: { $in: intent.payments ?? [] },
    status: "successful",
  });

  if (successfulPayments > 0) {
    await applyPaymentSuccess({
      masterOrderNumber: intent.masterOrderNumber,
      providerReference: intent.providerReference,
      transactionId: verification.transactionId,
      channel: verification.channel,
      paidAt: verification.paidAt ?? input.now ?? new Date(),
      gatewayResponse: verification.gatewayResponse,
      raw: verification.raw,
    });

    return {
      masterOrderNumber: intent.masterOrderNumber,
      status: "paid",
      message: "Payment confirmed.",
      paymentReference: intent.providerReference,
      paidAt: (verification.paidAt ?? new Date()).toISOString(),
      orders: await loadOrders(),
    };
  }

  return {
    masterOrderNumber: intent.masterOrderNumber,
    status: "pending",
    message: "We have not received confirmation from the payment provider yet.",
    paymentReference: intent.providerReference,
    paidAt: null,
    orders: await loadOrders(),
  };
}
