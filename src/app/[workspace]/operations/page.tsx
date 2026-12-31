import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

type Entry = Record<string, unknown>;
function record(value: unknown): Entry { return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {}; }
function entries(value: unknown): Entry[] { return Array.isArray(value) ? value.map(record) : []; }
function exactMicros(value: unknown) {
  const raw = typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : BigInt(0);
  const unit = BigInt(1_000_000);
  return `USD ${raw / unit}.${String(raw % unit).padStart(6, "0")}`;
}

export default async function OperationsPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle();
  if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member || !["owner", "admin", "manager"].includes(member.role)) notFound();
  const { data, error } = await supabase.rpc("get_phase5_operations_overview", { p_org_id: org.id });
  if (error) notFound();
  const overview = record(data); const generation = record(overview.generation); const budget = record(overview.organizationBudget); const delivery = record(overview.delivery);
  const states = record(delivery.states); const recent = entries(delivery.recent); const usage = entries(generation.usage);
  const generationStates = record(generation.states); const audit = entries(overview.auditCounts);

  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><div className="header-actions"><Link href={`/${org.slug}/proposals`}>Proposals</Link><Link href={`/${org.slug}/team`}>Team</Link><form action="/api/auth/logout" method="post"><button className="quiet-button">Sign out</button></form></div></header>
    <section className="workspace-content"><p className="eyebrow">Phase 5 operations · {org.display_name}</p><h1>Operations and recovery</h1>
      <div className="team-grid">
        <section className="team-section"><h2>Generation readiness</h2><p><strong>Kill switch:</strong> {generation.enabled === true ? "enabled" : "disabled"}</p><p><strong>Configured local provider:</strong> {String(generation.providerMode ?? "unavailable")}{generation.providerMode === "mock" ? " · synthetic" : ""}</p><p><strong>Project cap / reserved / committed:</strong> {exactMicros(generation.projectCapMicros)} / {exactMicros(generation.projectReservedMicros)} / {exactMicros(generation.projectCommittedMicros)}</p><p><strong>Organization cap / reserved / committed:</strong> {exactMicros(budget.monthlyCapMicros)} / {exactMicros(budget.reservedMicros)} / {exactMicros(budget.committedMicros)}</p><p><strong>Concurrent operation limits:</strong> {String(budget.activeLimit ?? "—")} organization · {String(budget.perUserActiveLimit ?? "—")} per user</p>
          <h3>Generation state counts</h3>{Object.entries(generationStates).length ? Object.entries(generationStates).map(([name, count]) => <p key={name}>{name}: {String(count)}</p>) : <p className="empty-state">No generation operations recorded.</p>}
        </section>
        <section className="team-section"><h2>Provider usage ledger</h2><p>Amounts use exact integer micro-USD values. Mock rows are synthetic and are not Claude charges.</p>{usage.length ? usage.map((item) => <div className="file-row" key={`${String(item.providerMode)}-${String(item.state)}`}><strong>{String(item.providerMode)} · {String(item.state)}</strong><small>{String(item.entries)} entries · reserved {exactMicros(item.reservedMicros)} · estimate {exactMicros(item.estimatedMicros)}</small></div>) : <p className="empty-state">No usage entries recorded.</p>}
          <h3>External provider status</h3><p>Real Claude: not run in this phase.</p><p>Live email: disabled and not configured. No external email is sent by the local mock workflow.</p>
        </section>
      </div>
      <section className="team-section"><h2>Delivery state counts</h2>{Object.entries(states).length ? Object.entries(states).map(([name, count]) => <span className="file-row" key={name}>{name}: {String(count)}</span>) : <p className="empty-state">No release or delivery operations recorded.</p>}
        <h3>Open, failed, or uncertain operations</h3>{recent.length ? recent.map((item) => <div className="file-row" key={String(item.operationId)}><strong>{String(item.channel)} · {String(item.status)}{item.errorCode ? ` · ${String(item.errorCode)}` : ""}</strong><small>Reference {String(item.operationId)} · {String(item.updatedAt)}</small><Link href={`/${org.slug}/proposals/${String(item.proposalId)}`}>Open authorized proposal recovery view</Link></div>) : <p className="empty-state">No unresolved delivery operations.</p>}
      </section>
      <section className="team-section"><h2>Recent proposal audit counts</h2><p>Last 30 days; action counts only. This view excludes recipient addresses, message bodies, credentials and provider payloads.</p>{audit.length ? audit.map((item) => <div className="file-row" key={String(item.action)}><strong>{String(item.action)}</strong><small>{String(item.events)} events</small></div>) : <p className="empty-state">No proposal audit events recorded.</p>}</section>
      <p className="form-hint">Unknown email outcomes require checking the provider’s authoritative records and a manager’s explicit resolution before any retry. A delivered receipt is recorded only when supported by evidence.</p>
    </section></main>;
}
