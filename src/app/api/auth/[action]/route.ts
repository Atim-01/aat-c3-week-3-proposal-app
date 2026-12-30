import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { emailSchema, loginSchema, passwordSchema, registerSchema } from "@/lib/validation/auth";
import { originAllowed, privateJson, readJson, requestOrigin } from "@/lib/supabase/response";

export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  const { action } = await context.params;
  if (action === "logout") {
    // Native HTML forms send an empty urlencoded POST, so handle logout before
    // the JSON parser used by the interactive auth forms.
    if (!request.headers.get("origin")) return privateJson({ error: "Request rejected." }, 403);
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut();
    if (error) return privateJson({ error: "Sign out could not be completed. Try again." }, 503);
    const response = NextResponse.redirect(new URL("/login", request.url), 303);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  let body: unknown;
  try { body = await readJson(request); } catch { return privateJson({ error: "Invalid request." }, 400); }
  const supabase = await createClient();
  if (action === "register") {
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) return privateJson({ error: "Check your details and try again." }, 400);
    const { email, password, fullName } = parsed.data;
    const appOrigin = requestOrigin(request);
    if (!appOrigin) return privateJson({ error: "Request rejected." }, 403);
    const { error } = await supabase.auth.signUp({ email, password, options: { data: { full_name: fullName }, emailRedirectTo: `${appOrigin}/auth/callback?next=/verify` } });
    if (error) return privateJson({ error: "Registration could not be completed. Check your details or try signing in." }, 400);
    return privateJson({ message: "If registration is available, check your email to verify your account." }, 202);
  }
  if (action === "login") {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) return privateJson({ error: "Enter a valid email and password." }, 400);
    const { data, error } = await supabase.auth.signInWithPassword(parsed.data);
    if (error || !data.user?.email_confirmed_at) { if (data.session) await supabase.auth.signOut(); return privateJson({ error: "Sign in failed. Verify your email and check your credentials." }, 401); }
    return privateJson({ ok: true });
  }
  if (action === "recover") {
    const parsed = emailSchema.safeParse(body);
    if (!parsed.success) return privateJson({ error: "Enter a valid email address." }, 400);
    const appOrigin = requestOrigin(request);
    if (!appOrigin) return privateJson({ error: "Request rejected." }, 403);
    await supabase.auth.resetPasswordForEmail(parsed.data.email, { redirectTo: `${appOrigin}/auth/callback?next=/reset-password` });
    return privateJson({ message: "If an account matches that address, password recovery instructions will arrive by email." }, 202);
  }
  if (action === "password") {
    const parsed = passwordSchema.safeParse(body);
    if (!parsed.success) return privateJson({ error: "Password must be at least 12 characters." }, 400);
    const { data } = await supabase.auth.getUser();
    if (!data.user?.email_confirmed_at) return privateJson({ error: "A verified recovery session is required." }, 401);
    const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
    return error ? privateJson({ error: "Password update failed." }, 400) : privateJson({ ok: true });
  }
  return privateJson({ error: "Not found." }, 404);
}
