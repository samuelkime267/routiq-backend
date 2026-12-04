/**
 * Paystack reports amounts in the currency's smallest unit (kobo for NGN) and
 * includes a currency code. A successful charge must match both the exact kobo
 * total and the expected currency; checking only the number would accept a
 * payment made in a different currency with a numerically similar amount.
 */
export type PaymentAmountMismatch = "amount" | "currency";

export interface PaymentAmountCheck {
  matches: boolean;
  expectedKobo: number;
  receivedKobo: number;
  receivedCurrency: string;
  mismatch?: PaymentAmountMismatch;
}

export const EXPECTED_PAYMENT_CURRENCY = "NGN";

export function checkPaymentAmount(
  expectedTotalNaira: number,
  receivedAmountKobo: unknown,
  receivedCurrency: unknown,
): PaymentAmountCheck {
  const expectedKobo = Math.round(Number(expectedTotalNaira) * 100);
  const receivedKobo = Math.round(Number(receivedAmountKobo ?? 0));
  const currency =
    typeof receivedCurrency === "string"
      ? receivedCurrency.trim().toUpperCase()
      : "";

  if (!Number.isFinite(receivedKobo) || receivedKobo !== expectedKobo) {
    return {
      matches: false,
      expectedKobo,
      receivedKobo,
      receivedCurrency: currency,
      mismatch: "amount",
    };
  }

  if (currency !== EXPECTED_PAYMENT_CURRENCY) {
    return {
      matches: false,
      expectedKobo,
      receivedKobo,
      receivedCurrency: currency,
      mismatch: "currency",
    };
  }

  return {
    matches: true,
    expectedKobo,
    receivedKobo,
    receivedCurrency: currency,
  };
}
