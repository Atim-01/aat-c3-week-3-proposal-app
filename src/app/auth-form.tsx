"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PasswordStrength } from "@/components/password-strength";
import { AuthStatusIcon } from "@/components/auth-status-icon";

type Mode = "login" | "register" | "recover" | "password";
type Completion = "registration" | "recovery" | "password" | null;

function fieldError(field: HTMLInputElement): string {
  if (field.validity.valueMissing) return field.name === "email" ? "Enter your email address." : field.name === "fullName" ? "Enter your full name." : field.name === "confirmPassword" ? "Confirm your password." : "Enter your password.";
  if (field.name === "email" && field.validity.typeMismatch) return "Enter a valid email address.";
  if (field.name === "password" && field.validity.tooShort) return "Your password must contain at least 12 characters.";
  if (field.name === "password" && field.validity.tooLong) return "Your password must contain no more than 128 characters.";
  return "Check this field and try again.";
}

export function AuthForm({ mode, initialMessage = "", returnTo, invitation }: { mode: Mode; initialMessage?: string; returnTo?: string; invitation?: { token: string; workspaceName: string; role: string; email: string; inviterName: string; expiresAt: string } }) {
  const [message, setMessage] = useState(initialMessage);
  const [messageKind, setMessageKind] = useState<"error" | "success" | "">(initialMessage ? "error" : "");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState(invitation?.email ?? "");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [completion, setCompletion] = useState<Completion>(null);
  const router = useRouter();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(""); setMessageKind(""); setFieldErrors({});
    const form = event.currentTarget;
    const invalid = Array.from(form.elements).find((element) => element instanceof HTMLInputElement && !element.checkValidity());
    if (invalid instanceof HTMLInputElement) {
      const invalidFields = Array.from(form.elements).filter((element): element is HTMLInputElement => element instanceof HTMLInputElement && !element.checkValidity());
      setFieldErrors(Object.fromEntries(invalidFields.map((field) => [field.name, fieldError(field)])));
      invalid.focus(); return;
    }
    if ((mode === "register" || mode === "password") && password !== confirmation) { setFieldErrors({ confirmPassword: "Passwords do not match." }); const confirmField = form.elements.namedItem("confirmPassword"); if (confirmField instanceof HTMLInputElement) confirmField.focus(); return; }
    setBusy(true);
    const formData = new FormData(form);
    const data: Record<string, string> = {};
    for (const [key, value] of formData.entries()) if (typeof value === "string") data[key] = value;
    if (invitation) data.invitationToken = invitation.token;
    try {
      const response = await fetch(`/api/auth/${mode}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const errorMessage = response.status === 429 ? "Too many attempts. Please try again later."
          : response.status === 403 ? "We couldn't process your request securely. Refresh the page and try again."
          : mode === "login" && response.status === 401 ? "The email address or password is incorrect."
          : response.status >= 500 ? "Something went wrong. Please try again."
          : result.error ?? "We couldn't complete your request. Check your details and try again.";
        setMessage(errorMessage); setMessageKind("error");
      } else if (mode === "login") router.push(returnTo ?? "/workspaces");
      else if (mode === "register") { setPassword(""); setConfirmation(""); setFullName(""); setEmail(""); setCompletion("registration"); }
      else if (mode === "recover") setCompletion("recovery");
      else { form.reset(); setPassword(""); setConfirmation(""); setShowPassword(false); setShowConfirmation(false); setCompletion("password"); }
    } catch { setMessage("Unable to connect. Check your connection and try again."); setMessageKind("error"); }
    finally { setBusy(false); }
  }

  if (completion) {
    const updated = completion === "password";
    const registered = completion === "registration";
    return <section className="auth-card auth-result-card" aria-labelledby="auth-result-title">
      <AuthStatusIcon kind={updated ? "success" : "mail"} />
      <h1 id="auth-result-title">{updated ? "Password updated" : "Check your email"}</h1>
      <p>{updated ? "Your password has been successfully updated. Sign in with your new password to continue." : registered ? "Your registration request has been received. Check your inbox for a verification link to complete your account setup." : "If an account exists for the email you entered, you’ll receive a link to reset your password."}</p>
      {!updated && <p className="auth-result-guidance">Can&apos;t find the email? Check your spam or junk folder.</p>}
      <Link className={updated ? "primary-button auth-submit" : "auth-action-link"} href="/login">{updated ? "Sign in" : "Back to sign in"}</Link>
    </section>;
  }

  const heading = invitation ? "You've been invited!" : mode === "login" ? "Sign in to your workspace" : mode === "register" ? "Create your account" : mode === "recover" ? "Forgot your password?" : "Reset password";
  const description = invitation ? `Join ${invitation.workspaceName} and start collaborating with your team.` : mode === "login" ? "Enter your email and password to continue." : mode === "register" ? "Get started by creating or joining a workspace." : mode === "recover" ? "Enter your work email to receive a password reset link." : "Choose a new password for your account.";
  const newPassword = mode === "register" || mode === "password";
  const mismatch = confirmation.length > 0 && password !== confirmation;
  const changeField = (name: string) => setFieldErrors((current) => { if (!current[name]) return current; const next = { ...current }; delete next[name]; return next; });
  return <section className="auth-card" aria-labelledby="auth-title">
    <h1 id="auth-title">{heading}</h1><p className="auth-description">{description}</p>
    {invitation && <div className="invitation-summary"><strong>{invitation.workspaceName}</strong><span>Invited as {invitation.role}</span><span>Invited by {invitation.inviterName}</span><span>Expires {new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric" }).format(new Date(invitation.expiresAt))}</span></div>}
    {message && <div className={`auth-alert ${messageKind === "success" ? "is-success" : "is-error"}`} role={messageKind === "error" ? "alert" : "status"}>{message}</div>}
    <form className="auth-form" onSubmit={submit} noValidate>
      {mode === "register" && <label className="auth-field"><span>Full name <b className="required-mark" aria-hidden="true">*</b></span><input name="fullName" autoComplete="name" placeholder="Your full name" value={fullName} required maxLength={120} aria-required="true" aria-invalid={Boolean(fieldErrors.fullName)} aria-describedby={fieldErrors.fullName ? "full-name-error" : undefined} onChange={(event) => { setFullName(event.target.value); changeField("fullName"); }} />{fieldErrors.fullName && <small id="full-name-error" className="field-error">{fieldErrors.fullName}</small>}</label>}
      {(mode === "register" || mode === "login" || mode === "recover") && <label className="auth-field"><span>Work email <b className="required-mark" aria-hidden="true">*</b></span><input name="email" type="email" autoComplete="email" placeholder="you@company.com" value={email} readOnly={Boolean(invitation)} required maxLength={320} aria-required="true" aria-invalid={Boolean(fieldErrors.email)} aria-describedby={fieldErrors.email ? "email-error" : undefined} onChange={(event) => { setEmail(event.target.value); changeField("email"); }} />{fieldErrors.email && <small id="email-error" className="field-error">{fieldErrors.email}</small>}</label>}
      {(mode === "register" || mode === "login" || mode === "password") && <label className="auth-field"><span className="auth-field-label"><span>{mode === "password" ? "New password" : "Password"} <b className="required-mark" aria-hidden="true">*</b></span>{mode === "login" && <Link className="auth-action-link auth-forgot-link" href="/forgot-password">Forgot password?</Link>}</span><span className="password-control"><input id={mode === "password" ? "new-password" : mode === "register" ? "register-password" : "login-password"} name="password" type={showPassword ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} placeholder={mode === "login" ? "Enter your password" : "Create a password"} value={password} onChange={(event) => { setPassword(event.target.value); changeField("password"); }} required minLength={mode === "login" ? 1 : 12} maxLength={128} aria-required="true" aria-invalid={Boolean(fieldErrors.password)} aria-describedby={fieldErrors.password ? "password-error" : undefined} /><button type="button" className="password-toggle" aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>{showPassword ? "Hide" : "Show"}</button></span>{fieldErrors.password && <small id="password-error" className="field-error">{fieldErrors.password}</small>}{newPassword && <PasswordStrength password={password} />}</label>}
      {newPassword && <label className="auth-field"><span>{mode === "register" ? "Confirm password" : "Confirm new password"} <b className="required-mark" aria-hidden="true">*</b></span><span className="password-control"><input id={mode === "password" ? "new-password-confirm" : "register-password-confirm"} name="confirmPassword" type={showConfirmation ? "text" : "password"} autoComplete="new-password" value={confirmation} onChange={(event) => { setConfirmation(event.target.value); changeField("confirmPassword"); }} required minLength={12} maxLength={128} aria-required="true" aria-invalid={mismatch || Boolean(fieldErrors.confirmPassword)} aria-describedby={mismatch || fieldErrors.confirmPassword ? "confirm-password-error" : undefined} /><button type="button" className="password-toggle" aria-label={showConfirmation ? "Hide confirmation password" : "Show confirmation password"} aria-pressed={showConfirmation} onClick={() => setShowConfirmation((value) => !value)}>{showConfirmation ? "Hide" : "Show"}</button></span>{(mismatch || fieldErrors.confirmPassword) && <small id="confirm-password-error" className="field-error" role="status">{fieldErrors.confirmPassword ?? "Passwords do not match."}</small>}</label>}
      <button className="primary-button auth-submit" type="submit" disabled={busy || (mode === "register" && (!fullName.trim() || !email.trim())) || (mode === "recover" && !email.trim()) || (newPassword && (!password || !confirmation || mismatch))}>{busy ? "Please wait…" : invitation ? "Create account & join workspace" : mode === "login" ? "Sign in" : mode === "register" ? "Create account" : mode === "recover" ? "Send reset link" : "Update password"}</button>
    </form>
    {mode === "login" && <p className="auth-footer"><span>New here?</span> <Link className="auth-action-link" href="/register">Create an account</Link></p>}
    {mode === "register" && <p className="auth-footer"><span>Already have an account?</span> <Link className="auth-action-link" href={invitation ? `/login?returnTo=${encodeURIComponent(`/accept-invitation?token=${invitation.token}`)}` : "/login"}>Sign in</Link></p>}
    {(mode === "recover" || mode === "password") && <p className="auth-footer"><Link className="auth-action-link" href="/login">Back to sign in</Link></p>}
  </section>;
}
