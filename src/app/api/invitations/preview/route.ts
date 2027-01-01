import { createClient } from "@/lib/supabase/server";
import { privateJson } from "@/lib/supabase/response";

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return privateJson({ error: "Invitation unavailable." }, 404);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("preview_invitation", { p_token: token });
  const invite = data?.[0];
  if (error || !invite) return privateJson({ error: "Invitation unavailable." }, 404);
  return privateJson({ invitation: invite });
}
