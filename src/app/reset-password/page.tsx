import { AuthForm } from "@/app/auth-form";
import Link from "next/link";
import { AuthFrame } from "@/app/auth-frame";
import { AuthStatusIcon } from "@/components/auth-status-icon";

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const params = await searchParams;
  const initialMessage = params.error === "invalid-link"
    ? "This recovery link is invalid or expired. Request a fresh password reset email and open it in the same browser where you requested it."
    : "";
  if (initialMessage) return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="reset-unavailable-title"><AuthStatusIcon kind="warning" /><h1 id="reset-unavailable-title">Reset link unavailable</h1><p>This password reset link is invalid or has expired. Request a new link to continue.</p><Link className="auth-action-link" href="/forgot-password">Request a new reset link</Link></section></AuthFrame>;
  return <AuthFrame><AuthForm mode="password" /></AuthFrame>;
}
