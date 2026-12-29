"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export function AuthForm({ mode, initialMessage = "" }: { mode: "login" | "register" | "recover" | "password"; initialMessage?: string }) {
  const [message, setMessage] = useState(initialMessage);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const titles = { login: "Welcome back", register: "Create your account", recover: "Recover your account", password: "Choose a new password" };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setMessage("");
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const response = await fetch(`/api/auth/${mode}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
      const result = await response.json();
      setMessage(result.message ?? result.error ?? "Request complete.");
      if (response.ok && (mode === "login" || mode === "password")) router.push("/workspaces");
    } catch { setMessage("The request could not be completed. Try again."); }
    finally { setBusy(false); }
  }
  return <form className="auth-card" onSubmit={submit}>
    <p className="eyebrow">Proposal Platform</p><h1>{titles[mode]}</h1>
    {(mode === "register" || mode === "login" || mode === "recover") && <label>Email address<input name="email" type="email" autoComplete="email" required maxLength={320} /></label>}
    {mode === "register" && <label>Full name<input name="fullName" autoComplete="name" required maxLength={120} /></label>}
    {(mode === "register" || mode === "login" || mode === "password") && <label>Password<input name="password" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "login" ? 1 : 12} maxLength={128} /></label>}
    <button className="primary-button" type="submit" disabled={busy}>{busy ? "Working…" : mode === "login" ? "Sign in" : mode === "register" ? "Register" : mode === "recover" ? "Send recovery instructions" : "Update password"}</button>
    <p className="form-message" role="status" aria-live="polite">{message}</p>
    {mode === "login" && <p><Link href="/forgot-password">Forgot password?</Link> · <Link href="/register">Create account</Link></p>}
    {mode === "register" && <p>Already registered? <Link href="/login">Sign in</Link></p>}
    {mode === "recover" && <p><Link href="/login">Return to sign in</Link></p>}
  </form>;
}
