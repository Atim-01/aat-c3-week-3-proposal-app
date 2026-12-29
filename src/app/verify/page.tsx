import Link from "next/link";
export default function VerifyPage() { return <main className="auth-page"><section className="auth-card"><p className="eyebrow">Email verification</p><h1>Check your inbox</h1><p>Open the confirmation link sent by Supabase to verify your address. You can sign in after verification.</p><Link href="/login">Continue to sign in</Link></section></main>; }
