import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/supabase/response";

export async function GET(request: Request) {
  const appOrigin = requestOrigin(request);
  if (!appOrigin) return NextResponse.json({ error: "Request rejected." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const next = url.searchParams.get("next") ?? "/verify";
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/verify";
  const isRecovery = safeNext === "/reset-password";
  if (!code) {
    const failure = isRecovery ? "/reset-password?error=invalid-link" : "/verify?error=invalid-link";
    return NextResponse.redirect(new URL(failure, appOrigin));
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    const failure = isRecovery ? "/reset-password?error=invalid-link" : "/verify?error=invalid-link";
    return NextResponse.redirect(new URL(failure, appOrigin));
  }

  const { data } = await supabase.auth.getUser();
  if (!data.user?.email_confirmed_at) {
    await supabase.auth.signOut();
    const failure = isRecovery ? "/reset-password?error=invalid-link" : "/verify?error=invalid-link";
    return NextResponse.redirect(new URL(failure, appOrigin));
  }
  return NextResponse.redirect(new URL(safeNext, appOrigin));
}
