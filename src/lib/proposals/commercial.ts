import type { z } from "zod";
import { commercialSchema } from "@/lib/proposals/server";
import { paymentAmounts } from "@/lib/proposals/canonical-sections";
import { paymentScheduleTotalPercent } from "@/lib/proposals/commercial-schema";

export type CommercialInput = z.infer<typeof commercialSchema>;
export type CommercialRecord = CommercialInput | (Extract<CommercialInput, { kind: "fixed" }> & { subtotal_minor: string; tax_minor: string; total_minor: string });

function withCanonicalSchedule<T extends CommercialInput>(input: T, totalMinor: string | null): T {
  if (!input.payment_schedule?.length) return input;
  if (paymentScheduleTotalPercent(input.payment_schedule) !== 100) throw new Error("Payment milestones must add up to 100%.");
  if (!totalMinor) return { ...input, payment_schedule: input.payment_schedule.map((item) => ({ percent: item.percent, label: item.label })) };
  return { ...input, payment_schedule: paymentAmounts(totalMinor, input.payment_schedule) };
}

export function canonicalCommercial(input: CommercialInput): CommercialRecord {
  if (input.kind !== "fixed") {
    if (input.kind === "range") return withCanonicalSchedule(input, null);
    return input.kind === "tbd" ? { kind: "tbd", currency: input.currency, items: [] } : input;
  }
  const subtotal = input.items.reduce((sum, item) => sum + BigInt(item.unit_price_minor) * BigInt(item.quantity), BigInt(0));
  const discount = BigInt(input.discount_minor);
  if (discount > subtotal) throw new Error("Discount cannot exceed the line item subtotal.");
  const taxable = subtotal - discount;
  const tax = (taxable * BigInt(input.tax_bps) + BigInt(5000)) / BigInt(10000);
  const total = (taxable + tax).toString();
  return withCanonicalSchedule({ ...input, subtotal_minor: subtotal.toString(), tax_minor: tax.toString(), total_minor: total }, total);
}
