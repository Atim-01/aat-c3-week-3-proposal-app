import { AuthForm } from "@/app/auth-form";

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const params = await searchParams;
  const initialMessage = params.error === "invalid-link"
    ? "This recovery link is invalid or expired. Request a fresh password reset email and open it in the same browser where you requested it."
    : "";
  return <main className="auth-page"><AuthForm mode="password" initialMessage={initialMessage} /></main>;
}
