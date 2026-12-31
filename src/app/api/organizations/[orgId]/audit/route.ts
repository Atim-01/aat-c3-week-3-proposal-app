import { createClient } from "@/lib/supabase/server";
import { privateJson } from "@/lib/supabase/response";
import { z } from "zod";

const auditFiltersSchema = z.object({
  dateFrom: z.string().datetime().optional(),
  dateTo: z.string().datetime().optional(),
  actorId: z.string().uuid().optional(),
  resourceType: z.string().min(1).max(80).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
}).strict().refine((value) => !value.dateFrom || !value.dateTo || Date.parse(value.dateFrom) <= Date.parse(value.dateTo), {
  message: "dateFrom must not be later than dateTo",
  path: ["dateTo"],
});

function integerParameter(value: string | null, fallback: number): number | undefined {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ orgId: string }> }
) {
  const { orgId } = await context.params;
  const url = new URL(request.url);

  // Parse query parameters
  const limit = integerParameter(url.searchParams.get("limit"), 100);
  const offset = integerParameter(url.searchParams.get("offset"), 0);
  const filters = {
    dateFrom: url.searchParams.get("dateFrom") || undefined,
    dateTo: url.searchParams.get("dateTo") || undefined,
    actorId: url.searchParams.get("actorId") || undefined,
    resourceType: url.searchParams.get("resourceType") || undefined,
    limit,
    offset,
  };

  const parsed = limit === undefined || offset === undefined
    ? { success: false as const, error: null }
    : auditFiltersSchema.safeParse(filters);
  if (!parsed.success) {
    return privateJson(
      { error: "Invalid filter parameters.", details: parsed.error?.issues },
      400
    );
  }

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) {
    return privateJson({ error: "Verified sign in required." }, 401);
  }

  const { data, error } = await supabase.rpc("list_audit_events", {
    p_org_id: orgId,
    p_date_from: parsed.data.dateFrom ?? null,
    p_date_to: parsed.data.dateTo ?? null,
    p_actor_id: parsed.data.actorId ?? null,
    p_resource_type: parsed.data.resourceType ?? null,
    p_limit: parsed.data.limit ?? 100,
    p_offset: parsed.data.offset ?? 0,
  });

  if (error) {
    return privateJson({ error: "Audit log access denied." }, 403);
  }

  return privateJson({ events: data });
}
