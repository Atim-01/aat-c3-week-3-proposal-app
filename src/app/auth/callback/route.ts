import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const next = url.searchParams.get("next") ?? "/verify";
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/verify";
  const isRecovery = safeNext === "/reset-password";
  if (!code) {
    const failure = isRecovery ? "/reset-password?error=invalid-link" : "/verify?error=invalid-link";
    return NextResponse.redirect(new URL(failure, url.origin));
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    const failure = isRecovery ? "/reset-password?error=invalid-link" : "/verify?error=invalid-link";
    return NextResponse.redirect(new URL(failure, url.origin));
  }

  const { data } = await supabase.auth.getUser();
  if (!data.user?.email_confirmed_at) {
    await supabase.auth.signOut();
    const failure = isRecovery ? "/reset-password?error=invalid-link" : "/verify?error=invalid-link";
    return NextResponse.redirect(new URL(failure, url.origin));
  }
  return NextResponse.redirect(new URL(safeNext, url.origin));
}
