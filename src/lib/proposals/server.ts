import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { originAllowed, privateJson } from "@/lib/supabase/response";

export const intakeSchema = z.object({
  client_name: z.string().trim().max(120).default(""),
  client_email: z.string().trim().max(320).default(""),
  company_name: z.string().trim().min(2).max(160),
  date_of_call: z.string().max(10).default(""),
  salesperson_name: z.string().trim().max(120).default(""),
  client_needs_summary: z.string().trim().max(16000).default(""),
  project_scope: z.string().trim().max(16000).default(""),
  goals_and_objectives: z.string().trim().max(12000).default(""),
  recommended_services: z.string().trim().max(12000).default(""),
  proposed_timeline: z.string().trim().max(4000).default(""),
  estimated_pricing: z.string().trim().max(3000).default(""),
}).strict();

const itemSchema = z.object({ description: z.string().trim().min(1).max(160), quantity: z.number().int().positive().max(100000), unit_price_minor: z.string().regex(/^\d{1,14}$/) }).strict();
export const commercialSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tbd"), currency: z.string().regex(/^[A-Z]{3}$/), items: z.array(itemSchema).max(50) }).strict(),
  z.object({ kind: z.literal("fixed"), currency: z.string().regex(/^[A-Z]{3}$/), items: z.array(itemSchema).min(1).max(50), discount_minor: z.string().regex(/^\d{1,14}$/).default("0"), tax_bps: z.number().int().min(0).max(10000).default(0) }).strict(),
  z.object({ kind: z.literal("range"), currency: z.string().regex(/^[A-Z]{3}$/), minimum_minor: z.string().regex(/^\d{1,14}$/), maximum_minor: z.string().regex(/^\d{1,14}$/) }).strict(),
]);

async function confirmedUser(supabase: Awaited<ReturnType<typeof createClient>>) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data: { user }, error } = await supabase.auth.getUser();
    if (user?.email_confirmed_at) return user;
    const detail = `${error?.code ?? ""} ${error?.message ?? ""}`;
    if (attempt === 0 && /refresh|conflict|concurrent|session/i.test(detail)) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      continue;
    }
    return null;
  }
  return null;
}

export async function verifiedWorkspace(orgId: string) {
  const supabase = await createClient();
  const user = await confirmedUser(supabase);
  if (!user?.email_confirmed_at) return { error: privateJson({ error: "Sign in with a confirmed account to continue." }, 401) } as const;
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", orgId).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member) return { error: privateJson({ error: "Workspace access denied." }, 404) } as const;
  return { supabase, user, member } as const;
}

export function sameOrigin(request: Request) {
  return originAllowed(request);
}

export function leaseSecrets() {
  const raw = randomBytes(32).toString("hex");
  return { raw, hash: createHash("sha256").update(raw).digest("hex"), instance: randomUUID() };
}
export function hashOpaque(value: string) { return createHash("sha256").update(value).digest("hex"); }
