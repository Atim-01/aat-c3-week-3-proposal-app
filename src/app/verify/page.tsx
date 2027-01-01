import Link from "next/link";
import { AuthFrame } from "@/app/auth-frame";
import { AuthStatusIcon } from "@/components/auth-status-icon";
export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ error?: string; status?: string; next?: string }> }) {
  const params = await searchParams;
  const temporary = params.error === "service-unavailable";
  const invalid = params.error === "invalid-link";
  const verified = params.status === "verified";
  const title = temporary ? "Verification temporarily unavailable" : invalid ? "Verification link unavailable" : verified ? "Email verified" : "Check your email";
  const message = temporary ? "We couldn't verify your email right now. Please try opening the link again in a few minutes." : invalid
    ? "This verification link is invalid or has expired. You can sign in if your email is already verified, or create an account to request a new verification email."
    : verified
      ? "Your email address has been verified. You can now sign in to your account."
      : "Your registration has been received. Check your inbox for a verification link to complete your account setup.";
  const invitation = params.next?.startsWith("/accept-invitation?");
  return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="verify-title"><AuthStatusIcon kind={invalid ? "warning" : verified ? "success" : "mail"} /><h1 id="verify-title">{title}</h1><p>{message}</p>{verified && invitation ? <Link className="primary-button auth-submit" href={params.next!}>Continue to invitation</Link> : verified ? <Link className="primary-button auth-submit" href="/login">Sign in</Link> : <div className="auth-result-actions"><Link className={temporary ? "primary-button auth-submit" : "auth-action-link"} href="/login">{temporary ? "Sign in" : "Back to sign in"}</Link>{invalid && <Link className="auth-action-link" href="/register">Create an account</Link>}</div>}</section></AuthFrame>;
}
