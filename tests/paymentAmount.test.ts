import { describe, expect, it } from "vitest";
import {
  checkPaymentAmount,
  EXPECTED_PAYMENT_CURRENCY,
} from "@/services/payments/amount";

describe("payment amount check", () => {
  it("accepts the exact kobo total in NGN", () => {
    expect(checkPaymentAmount(55_000, 5_500_000, "NGN")).toEqual({
      matches: true,
      expectedKobo: 5_500_000,
      receivedKobo: 5_500_000,
      receivedCurrency: EXPECTED_PAYMENT_CURRENCY,
    });
  });

  it("normalises a lowercase currency code", () => {
    expect(checkPaymentAmount(1_200.5, 120_050, "ngn").matches).toBe(true);
  });

  it("rejects a one-kobo difference", () => {
    expect(checkPaymentAmount(55_000, 5_500_001, "NGN")).toMatchObject({
      matches: false,
      mismatch: "amount",
    });
  });

  it("rejects a payment in another currency even with a matching number", () => {
    expect(checkPaymentAmount(55_000, 5_500_000, "USD")).toMatchObject({
      matches: false,
      mismatch: "currency",
      receivedCurrency: "USD",
    });
  });

  it("rejects a missing or non-numeric amount", () => {
    expect(checkPaymentAmount(55_000, null, "NGN").matches).toBe(false);
    expect(checkPaymentAmount(55_000, "not-a-number", "NGN").matches).toBe(
      false,
    );
  });
});
