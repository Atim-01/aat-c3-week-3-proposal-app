import Link from "next/link";

export default function HomePage() {
  const provider = process.env.AI_PROVIDER ?? "mock";

  return (
    <main className="page-shell">
      <header className="topbar">
        <Link className="brand" href="/" aria-label="Proposal Platform home">
          <span className="brand-mark" aria-hidden="true">P</span>
          <span>Proposal Platform</span>
        </Link>
        <span className="environment-badge" aria-label={`Generation provider: ${provider}`}>
          <span className="status-dot" aria-hidden="true" />
          Local development · {provider === "mock" ? "Mock Claude" : provider}
        </span>
      </header>

      <section className="welcome" aria-labelledby="welcome-title">
        <div className="eyebrow">Koya AI Automation Developer Program · Week 3</div>
        <h1 id="welcome-title">From discovery to a proposal your team can stand behind.</h1>
        <p className="intro">
          A secure workspace for turning verified sales context into a reviewed, approved,
          and traceable client proposal.
        </p>
        <div className="foundation-card" role="status">
          <span className="card-icon" aria-hidden="true">01</span>
          <div>
            <h2>Secure team workspaces</h2>
            <p>Verified accounts, role-based membership, and isolated workspace access are ready.</p>
          </div>
        </div>
        <div className="home-actions"><Link className="primary-button" href="/register">Create account</Link><Link className="secondary-button" href="/login">Sign in</Link></div>
      </section>

      <footer className="page-footer">
        <span>Proposal Platform</span>
        <span>AI output will always require human review.</span>
      </footer>
    </main>
  );
}
