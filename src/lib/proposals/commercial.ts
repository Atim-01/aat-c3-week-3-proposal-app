import type { z } from "zod";
import { commercialSchema } from "@/lib/proposals/server";

export type CommercialInput = z.infer<typeof commercialSchema>;
export type CommercialRecord = CommercialInput | (Extract<CommercialInput, { kind: "fixed" }> & { subtotal_minor: string; tax_minor: string; total_minor: string });

export function canonicalCommercial(input: CommercialInput): CommercialRecord {
  if (input.kind !== "fixed") return input;
  const subtotal = input.items.reduce((sum, item) => sum + BigInt(item.unit_price_minor) * BigInt(item.quantity), BigInt(0));
  const discount = BigInt(input.discount_minor);
  if (discount > subtotal) throw new Error("Discount cannot exceed the line item subtotal.");
  const taxable = subtotal - discount;
  const tax = (taxable * BigInt(input.tax_bps) + BigInt(5000)) / BigInt(10000);
  return { ...input, subtotal_minor: subtotal.toString(), tax_minor: tax.toString(), total_minor: (taxable + tax).toString() };
}
