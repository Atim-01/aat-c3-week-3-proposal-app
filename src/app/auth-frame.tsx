import Link from "next/link";

export function AuthFrame({ children }: { children: React.ReactNode }) {
  return <main className="auth-page"><div className="auth-frame"><Link className="auth-brand" href="/login" aria-label="Proposal Platform home"><span className="auth-brand-mark">P</span><span className="auth-brand-copy"><b>Proposal Platform</b><small>Create. Review. Deliver.</small></span></Link>{children}</div></main>;
}
