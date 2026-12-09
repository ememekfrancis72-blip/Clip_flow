import { PLANS } from "./config";

/**
 * Price helpers shared by the server and the UI. Paystack charges the amount
 * configured here, so the pages must display the same number instead of a
 * hard-coded USD price.
 */

export const DEFAULT_PRO_AMOUNT_NGN = 25_000;

export function proCharge() {
  const raw = Number(process.env.PAYSTACK_PLAN_AMOUNT_NGN || DEFAULT_PRO_AMOUNT_NGN);
  const amountMajor = Number.isFinite(raw) && raw >= 1 ? Math.round(raw) : DEFAULT_PRO_AMOUNT_NGN;
  const currency = (process.env.PAYSTACK_CURRENCY || "NGN").toUpperCase();
  return { amountMajor, amount: amountMajor * 100, currency };
}

/** Formats an amount in minor units (kobo/cents) for display. */
export function formatMoney(minor: number, currency: string) {
  const value = minor / 100;
  const code = (currency || "NGN").toUpperCase();
  try {
    return new Intl.NumberFormat(code === "NGN" ? "en-NG" : "en-US", {
      style: "currency",
      currency: code,
      maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
    }).format(value);
  } catch {
    return `${code} ${value.toLocaleString("en-US")}`;
  }
}

/** The Pro price the checkout will actually charge. */
export function proPriceLabel(configured = true) {
  if (!configured) return `$${PLANS.pro.price}`;
  const { amount, currency } = proCharge();
  return formatMoney(amount, currency);
}
