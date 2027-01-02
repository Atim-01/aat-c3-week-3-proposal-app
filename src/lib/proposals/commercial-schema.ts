import { z } from "zod";

export const paymentMilestoneSchema = z.object({
  percent: z.number().int().min(1).max(100),
  label: z.string().trim().min(1).max(160),
  amount_minor: z.string().regex(/^\d{1,14}$/).optional(),
}).strict();

export const commercialExtrasSchema = {
  payment_schedule: z.array(paymentMilestoneSchema).min(1).max(12).optional(),
  validity_days: z.number().int().min(1).max(3650).optional(),
};

export const commercialItemSchema = z.object({
  description: z.string().trim().min(1).max(160),
  quantity: z.number().int().positive().max(100000),
  unit_price_minor: z.string().regex(/^\d{1,14}$/),
}).strict();

export const sharedCommercialSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tbd"), currency: z.string().regex(/^[A-Z]{3}$/), items: z.array(commercialItemSchema).max(50), ...commercialExtrasSchema }).strict(),
  z.object({ kind: z.literal("fixed"), currency: z.string().regex(/^[A-Z]{3}$/), items: z.array(commercialItemSchema).min(1).max(50), discount_minor: z.string().regex(/^\d{1,14}$/).default("0"), tax_bps: z.number().int().min(0).max(10000).default(0), ...commercialExtrasSchema }).strict(),
  z.object({ kind: z.literal("range"), currency: z.string().regex(/^[A-Z]{3}$/), minimum_minor: z.string().regex(/^\d{1,14}$/), maximum_minor: z.string().regex(/^\d{1,14}$/), ...commercialExtrasSchema }).strict(),
]);

export type SharedCommercial = z.infer<typeof sharedCommercialSchema>;
export type PaymentMilestone = z.infer<typeof paymentMilestoneSchema>;

export function paymentScheduleTotalPercent(schedule: { percent: number }[] | undefined): number {
  return (schedule ?? []).reduce((sum, item) => sum + item.percent, 0);
}
