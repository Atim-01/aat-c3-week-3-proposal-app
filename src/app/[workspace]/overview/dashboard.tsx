"use client";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { dashboardGreeting } from "@/lib/dashboard/greeting";
import { visibleDashboardMetrics, type DashboardMetricIcon } from "@/lib/dashboard/metrics";
type Stats = Record<string, number>;
type Proposal = { id: string; title: string; status: string; updated_at: string; client: { company_name: string } | null };
const metricIconPaths: Record<DashboardMetricIcon, string> = {
  draft: "M7 3.5h7l4 4V20H7zM14 3.5V8h4M10 12h5M10 15h5",
  review: "M12 7v5l3 2M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16",
  changes: "M5 19h4L19 9l-4-4L5 15v4zM13 7l4 4",
  approved: "m5 12 4 4L19 6",
  awaiting: "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2m-6 9 2 2 4-4",
  members: "M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20m6-8a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7m5-6a3 3 0 0 1 0 5.8m2 2.3a3.5 3.5 0 0 1 3 3.4V20",
  invitations: "M4 6h16v12H4zM4 6l8 7 8-7",
};
function MetricIcon({ name }: { name: DashboardMetricIcon }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={metricIconPaths[name]} /></svg>;
}
function subscribeGreeting(onChange: () => void) {
  const timer = window.setInterval(onChange, 60_000);
  return () => window.clearInterval(timer);
}
function greetingSnapshot() { return dashboardGreeting(); }
export function Dashboard({ orgId, workspace, name, role, initialStats, initialProposals, initialStatsError, initialProposalsError }: { orgId: string; workspace: string; name: string; role: string; initialStats: Stats | null; initialProposals: Proposal[] | null; initialStatsError: string; initialProposalsError: string }) {
  const [stats, setStats] = useState<Stats | null>(initialStats); const [proposals, setProposals] = useState<Proposal[] | null>(initialProposals);
  const [statsError, setStatsError] = useState(initialStatsError); const [proposalsError, setProposalsError] = useState(initialProposalsError); const [statsLoading, setStatsLoading] = useState(!initialStats && !initialStatsError); const [proposalsLoading, setProposalsLoading] = useState(!initialProposals && !initialProposalsError); const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (attempt === 0) return;
    let active = true; const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 15_000);
    async function load() {
      const [dashboardResult, proposalsResult] = await Promise.allSettled([
        fetch(`/api/organizations/${orgId}/dashboard`, { cache: "no-store", signal: controller.signal }).then(async (response) => ({ ok: response.ok, data: await response.json() })),
        fetch(`/api/organizations/${orgId}/proposals`, { cache: "no-store", signal: controller.signal }).then(async (response) => ({ ok: response.ok, data: await response.json() })),
      ]);
      if (!active) return;
      if (dashboardResult.status === "fulfilled" && dashboardResult.value.ok && dashboardResult.value.data.stats && typeof dashboardResult.value.data.stats === "object") setStats(dashboardResult.value.data.stats as Stats);
      else setStatsError(dashboardResult.status === "fulfilled" ? dashboardResult.value.data.error ?? "Workspace statistics are unavailable." : "Workspace statistics could not be reached.");
      setStatsLoading(false);
      if (proposalsResult.status === "fulfilled" && proposalsResult.value.ok && Array.isArray(proposalsResult.value.data.proposals)) setProposals(proposalsResult.value.data.proposals.slice(0, 5));
      else setProposalsError(proposalsResult.status === "fulfilled" ? proposalsResult.value.data.error ?? "Proposals could not be loaded." : "Proposals could not be reached. Retry to continue.");
      setProposalsLoading(false);
    }
    void load();
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [orgId, attempt]);
  const displayName = name.trim().split(/\s+/)[0] || "there";
  const greeting = useSyncExternalStore(subscribeGreeting, greetingSnapshot, greetingSnapshot);
  const visibleStats = visibleDashboardMetrics(role, stats);
  const attention = stats ? [{ label: "Awaiting your review", count: stats.awaiting_my_review ?? 0, href: `/${workspace}/review`, roles: ["owner", "manager"] }, { label: "Drafts to finish", count: role === "sales_rep" ? stats.my_active_drafts ?? 0 : stats.org_active_drafts ?? 0, href: `/${workspace}/proposals`, roles: ["sales_rep", "manager", "admin", "owner"] }, { label: "Requested revisions", count: stats.my_changes_requested ?? stats.org_changes_requested ?? 0, href: `/${workspace}/proposals`, roles: ["sales_rep", "manager", "admin", "owner"] }].filter((item) => item.roles.includes(role) && item.count > 0) : [];
  const allLoaded = stats !== null && proposals !== null && !statsLoading && !proposalsLoading;
  return <><div className="page-title-row dashboard-title"><div><p className="eyebrow">YOUR WORKSPACE</p><h1>{greeting}, {displayName}</h1></div><Link className="primary-button" href={`/${workspace}/proposals/new`}>＋ New proposal</Link></div>
    {statsError && <p className="callout-error" role="alert">{statsError} <button type="button" className="dashboard-retry" onClick={() => { setStatsLoading(true); setProposalsLoading(true); setStatsError(""); setProposalsError(""); setAttempt((value) => value + 1); }}>Retry</button></p>}
    <section className="metric-grid" aria-label="Workspace statistics">{visibleStats.length ? visibleStats.map((metric, index) => <article className="metric-card glass-card" key={metric.key}><span className={`metric-icon metric-tone-${index % 4}`} aria-hidden="true"><MetricIcon name={metric.icon} /></span><span className="metric-label">{metric.label}</span><strong>{metric.value}</strong></article>) : statsLoading ? <p className="empty-state" role="status">Loading workspace statistics…</p> : statsError ? <p className="empty-state">Workspace statistics are unavailable.</p> : <p className="empty-state">No statistics are available for this role.</p>}</section>
    <div className="dashboard-columns"><section className="glass-card dashboard-panel"><div className="section-heading"><div><h2>{role === "sales_rep" ? "My recent proposals" : "Recent team proposals"}</h2></div><Link href={`/${workspace}/proposals`}>View all →</Link></div>{proposals?.length ? <div className="recent-list">{proposals.map((proposal) => <Link href={`/${workspace}/proposals/${proposal.id}`} className="recent-proposal" key={proposal.id}><span className="recent-mark" aria-hidden="true">▤</span><span className="recent-copy"><b>{proposal.title}</b><small>{proposal.client?.company_name ?? "Client"} · Updated {new Date(proposal.updated_at).toLocaleDateString()}</small></span><span className={`status-chip status-${proposal.status}`}>{proposal.status.replaceAll("_", " ")}</span><span className="recent-arrow" aria-hidden="true">→</span></Link>)}</div> : proposalsLoading ? <div className="empty-state dashboard-empty" role="status">Loading proposals…</div> : proposalsError ? <div className="empty-state dashboard-empty">Proposals are unavailable. <button type="button" className="dashboard-retry" onClick={() => { setStatsLoading(true); setProposalsLoading(true); setStatsError(""); setProposalsError(""); setAttempt((value) => value + 1); }}>Retry</button></div> : <div className="empty-state dashboard-empty">No proposals yet. Create a client proposal to get started.<Link className="primary-button" href={`/${workspace}/proposals/new`}>Create a proposal</Link></div>}</section>
    <aside className="glass-card attention-panel"><div className="section-heading"><h2>Needs attention</h2><span className="attention-badge">{allLoaded ? attention.length : "—"}</span></div>{!allLoaded ? <p className="empty-state">{statsLoading || proposalsLoading ? "Loading workspace activity…" : "Workspace activity is unavailable."}</p> : attention.length ? attention.map((item) => <Link className="attention-item" href={item.href} key={item.label}><span className="attention-dot"/><span><b>{item.label}</b><small>{item.count} item{item.count === 1 ? "" : "s"}</small></span><strong>{item.count}</strong></Link>) : <div className="attention-empty"><span aria-hidden="true">✓</span><b>You’re all caught up</b><small>No items currently need your attention.</small></div>}</aside></div>
  </>;
}
