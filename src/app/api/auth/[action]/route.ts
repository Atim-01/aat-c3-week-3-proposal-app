import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { emailSchema, loginSchema, passwordSchema, registerSchema } from "@/lib/validation/auth";
import { originAllowed, privateJson, readJson, requestOrigin } from "@/lib/supabase/response";

function inputError(action: string, body: unknown): string {
  const values = body && typeof body === "object" ? body as Record<string, unknown> : {};
  if ((action === "register" || action === "password") && typeof values.password === "string" && typeof values.confirmPassword === "string" && values.password !== values.confirmPassword) return "Passwords do not match.";
  const needsEmail = action === "login" || action === "register" || action === "recover";
  if (needsEmail) {
    if (typeof values.email !== "string" || !values.email.trim()) return "Enter your email address.";
    if (!emailSchema.safeParse({ email: values.email }).success) return "Enter a valid email address.";
  }
  if (action === "register" && (typeof values.fullName !== "string" || !values.fullName.trim())) return "Enter your full name.";
  if (action === "login" || action === "register" || action === "password") {
    if (typeof values.password !== "string" || !values.password) return "Enter your password.";
    if (action !== "login" && values.password.length < 12) return "Your password must contain at least 12 characters.";
    if (values.password.length > 128) return "Your password must contain no more than 128 characters.";
  }
  return "Check your details and try again.";
}

function isRateLimited(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const detail = error as { status?: unknown; code?: unknown; message?: unknown };
  return detail.status === 429 || /rate.?limit|too.?many/i.test(`${detail.code ?? ""} ${detail.message ?? ""}`);
}

export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  if (!originAllowed(request)) return privateJson({ error: "We couldn't process your request securely. Refresh the page and try again." }, 403);
  const { action } = await context.params;
  if (action === "logout") {
    // Native HTML forms send an empty urlencoded POST, so handle logout before
    // the JSON parser used by the interactive auth forms.
    if (!request.headers.get("origin")) return privateJson({ error: "We couldn't process your request securely. Refresh the page and try again." }, 403);
    let destination = "/login";
    try {
      const formData = await request.formData();
      const candidate = formData.get("returnTo");
      if (typeof candidate === "string" && /^\/login\?returnTo=%2Faccept-invitation%3Ftoken%3D[A-Za-z0-9_-]{32,128}$/.test(candidate)) destination = candidate;
    } catch { /* Empty native sign-out forms use the default destination. */ }
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut();
    if (error) return privateJson({ error: "Sign out could not be completed. Try again." }, 503);
    const response = NextResponse.redirect(new URL(destination, requestOrigin(request) ?? request.url), 303);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  let body: unknown;
  try { body = await readJson(request); } catch { return privateJson({ error: "We couldn't read your request. Refresh the page and try again." }, 400); }
  const supabase = await createClient();
  if (action === "register") {
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) return privateJson({ error: inputError(action, body) }, 400);
    const { email, password, fullName } = parsed.data;
    const values = body && typeof body === "object" ? body as Record<string, unknown> : {};
    const invitationToken = typeof values.invitationToken === "string" ? values.invitationToken : "";
    let callbackNext = "/verify";
    if (invitationToken) {
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(invitationToken)) return privateJson({ error: "Invitation unavailable. Ask the workspace administrator for a new link." }, 400);
      const { data: preview, error: previewError } = await supabase.rpc("preview_invitation", { p_token: invitationToken });
      const invitation = preview?.[0];
      if (previewError || !invitation || invitation.intended_email.toLowerCase() !== email.toLowerCase()) return privateJson({ error: "Invitation unavailable. Check the invited email address or ask for a new link." }, 400);
      callbackNext = `/accept-invitation?token=${invitationToken}`;
    }
    const appOrigin = requestOrigin(request);
    if (!appOrigin) return privateJson({ error: "We couldn't process your request securely. Refresh the page and try again." }, 403);
    const callbackUrl = new URL("/auth/callback", appOrigin);
    callbackUrl.searchParams.set("next", callbackNext);
    const { error } = await supabase.auth.signUp({ email, password, options: { data: { full_name: fullName }, emailRedirectTo: callbackUrl.toString() } });
    if (error && isRateLimited(error)) return privateJson({ error: "Too many attempts. Please try again later." }, 429);
    if (error) return privateJson({ error: "We couldn't create your account. Check your details and try again." }, 400);
    return privateJson({ message: "If registration is available, check your email to verify your account." }, 202);
  }
  if (action === "login") {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) return privateJson({ error: inputError(action, body) }, 400);
    const { data, error } = await supabase.auth.signInWithPassword(parsed.data);
    if (error && isRateLimited(error)) return privateJson({ error: "Too many attempts. Please try again later." }, 429);
    if (error || !data.user?.email_confirmed_at) { if (data.session) await supabase.auth.signOut(); return privateJson({ error: "The email address or password is incorrect." }, 401); }
    return privateJson({ ok: true });
  }
  if (action === "recover") {
    const parsed = emailSchema.safeParse(body);
    if (!parsed.success) return privateJson({ error: inputError(action, body) }, 400);
    const appOrigin = requestOrigin(request);
    if (!appOrigin) return privateJson({ error: "We couldn't process your request securely. Refresh the page and try again." }, 403);
    const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, { redirectTo: `${appOrigin}/auth/callback?next=/reset-password` });
    if (error && isRateLimited(error)) return privateJson({ error: "Too many attempts. Please try again later." }, 429);
    if (error) return privateJson({ error: "Unable to send recovery instructions right now. Please try again later." }, 503);
    return privateJson({ message: "If an account matches that address, password recovery instructions will arrive by email." }, 202);
  }
  if (action === "password") {
    const parsed = passwordSchema.safeParse(body);
    if (!parsed.success) return privateJson({ error: inputError(action, body) }, 400);
    const { data } = await supabase.auth.getUser();
    if (!data.user?.email_confirmed_at) return privateJson({ error: "Your password reset session is missing or expired. Request a new reset link." }, 401);
    const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
    if (error && isRateLimited(error)) return privateJson({ error: "Too many attempts. Please try again later." }, 429);
    return error ? privateJson({ error: "Unable to update your password. Try again." }, 400) : privateJson({ ok: true });
  }
  return privateJson({ error: "This page is unavailable." }, 404);
}
