import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/supabase/response";

export async function GET(request: Request) {
  const appOrigin = requestOrigin(request);
  if (!appOrigin) return NextResponse.json({ error: "We couldn't process your request securely. Refresh the page and try again." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const next = url.searchParams.get("next") ?? "/verify";
  const invitationMatch = next.match(/^\/accept-invitation\?token=([A-Za-z0-9_-]{32,128})$/);
  const safeNext = next === "/verify" || next === "/reset-password" || invitationMatch ? next : "/verify";
  const isRecovery = safeNext === "/reset-password";
  const failurePath = invitationMatch ? `/accept-invitation?token=${invitationMatch[1]}&verification=unavailable` : isRecovery ? "/reset-password?error=invalid-link" : "/verify?error=invalid-link";
  const serviceFailurePath = invitationMatch ? `/accept-invitation?token=${invitationMatch[1]}&verification=unavailable` : isRecovery ? "/reset-password?error=service-unavailable" : "/verify?error=service-unavailable";
  if (!code) {
    return NextResponse.redirect(new URL(failurePath, appOrigin));
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    const serviceUnavailable = /fetch|network|timeout|temporar|unavailable|503|502/i.test(`${error.name} ${error.message}`);
    return NextResponse.redirect(new URL(serviceUnavailable ? serviceFailurePath : failurePath, appOrigin));
  }

  const { data } = await supabase.auth.getUser();
  if (!data.user?.email_confirmed_at) {
    await supabase.auth.signOut();
    return NextResponse.redirect(new URL(failurePath, appOrigin));
  }
  const destination = safeNext === "/verify" ? "/verify?status=verified" : safeNext;
  return NextResponse.redirect(new URL(destination, appOrigin));
}
