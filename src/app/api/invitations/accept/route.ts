import { createClient } from "@/lib/supabase/server";
import { originAllowed, privateJson, readJson } from "@/lib/supabase/response";
import { z } from "zod";

export async function POST(request: Request) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  let body: unknown; try { body = await readJson(request); } catch { return privateJson({ error: "Invalid request." }, 400); }
  const parsed = z.object({ token: z.string().min(32).max(128) }).safeParse(body);
  if (!parsed.success) return privateJson({ error: "Invitation unavailable." }, 400);
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verify your email and sign in to accept." }, 401);
  const { data, error } = await supabase.rpc("accept_invitation", { p_token: parsed.data.token });
  return error || !data?.[0] ? privateJson({ error: "Invitation unavailable." }, 403) : privateJson({ workspace: data[0] });
}
