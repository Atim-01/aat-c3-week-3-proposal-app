import { AuthForm } from "@/app/auth-form";
import { AuthFrame } from "@/app/auth-frame";
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string }> }) {
  const params = await searchParams;
  const candidate = params.returnTo ?? "";
  const inviteMatch = candidate.match(/^\/accept-invitation\?token=([A-Za-z0-9_-]{32,128})$/);
  const returnTo = inviteMatch ? `/accept-invitation?token=${inviteMatch[1]}` : undefined;
  return <AuthFrame><AuthForm mode="login" returnTo={returnTo} /></AuthFrame>;
}
