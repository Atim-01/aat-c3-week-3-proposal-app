import { createClient } from "@/lib/supabase/server";
import { originAllowed, privateJson, readJson } from "@/lib/supabase/response";
import { z } from "zod";

const workspaceSettingsSchema = z.object({
  currencyDefault: z.string().regex(/^[A-Z]{3}$/).optional(),
  brandName: z.string().min(2).max(100).optional(),
  brandColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  aiEnabled: z.boolean().optional(),
  aiOrgMonthlyCap: z.number().finite().min(0).max(99_999_999.99).multipleOf(0.01).optional(),
}).strict();

export async function GET(
  _request: Request,
  context: { params: Promise<{ orgId: string }> }
) {
  const { orgId } = await context.params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) {
    return privateJson({ error: "Verified sign in required." }, 401);
  }

  const { data, error } = await supabase.rpc("get_workspace_settings", {
    p_org_id: orgId,
  });

  if (error || !data?.length) {
    return privateJson({ error: "Settings access denied." }, 403);
  }
  const settings = data[0];

  return privateJson({
    settings: {
      orgId: settings.org_id,
      currencyDefault: settings.currency_default,
      brandName: settings.brand_name,
      brandColor: settings.brand_color,
      aiEnabled: settings.ai_enabled,
      aiOrgMonthlyCap: settings.ai_org_monthly_cap_usd,
      createdAt: settings.created_at,
      updatedAt: settings.updated_at,
    },
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ orgId: string }> }
) {
  if (!originAllowed(request)) {
    return privateJson({ error: "Request rejected." }, 403);
  }

  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return privateJson({ error: "Invalid request." }, 400);
  }

  const parsed = workspaceSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return privateJson(
      { error: "Invalid settings.", details: parsed.error.issues },
      400
    );
  }

  const { orgId } = await context.params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) {
    return privateJson({ error: "Verified sign in required." }, 401);
  }

  const { error } = await supabase.rpc("update_workspace_settings", {
    p_org_id: orgId,
    p_currency_default: parsed.data.currencyDefault ?? null,
    p_brand_name: parsed.data.brandName ?? null,
    p_brand_color: parsed.data.brandColor ?? null,
    p_ai_enabled: parsed.data.aiEnabled ?? null,
    p_ai_org_monthly_cap_usd: parsed.data.aiOrgMonthlyCap ?? null,
  });

  if (error) {
    return privateJson({ error: "Settings update denied." }, 403);
  }

  return privateJson({ ok: true });
}
