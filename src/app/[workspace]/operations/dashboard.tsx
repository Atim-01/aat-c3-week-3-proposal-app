import Link from "next/link";
import type { ReactNode } from "react";
import {
  auditActionLabel,
  availabilityLabel,
  buildStatusIndicators,
  countNoun,
  deliveryChannelLabel,
  deliveryEventLabel,
  entries,
  formatUsdFromMicros,
  formatWhen,
  generationKindLabel,
  jobLimitLabel,
  microsBigInt,
  providerLabel,
  record,
  recoveryAction,
  remainingMicros,
  statusLabel,
  statusTone,
  usagePercent,
  usageStateLabel,
  usageStateTone,
  type ActivityItem,
  type AttentionItem,
  type OperationsTone,
} from "@/lib/operations/overview";

type ProposalRef = { id: string; title: string; clientName: string };
type GenerationRow = {
  id: string;
  proposal_id: string;
  kind: string;
  section_key: string | null;
  status: string;
  last_error_code: string | null;
  updated_at: string;
};
type FileRow = {
  id: string;
  proposal_id: string;
  original_name: string;
  state: string;
  updated_at: string;
};
type DeliveryRow = {
  operationId: string;
  proposalId: string;
  channel: string;
  status: string;
  updatedAt: string;
  errorCode?: string | null;
};

function proposalCopy(proposals: Map<string, ProposalRef>, proposalId: string) {
  const proposal = proposals.get(proposalId);
  return proposal ? `${proposal.title} · ${proposal.clientName}` : "Authorized proposal";
}

function countStates(rows: { status?: string; state?: string }[], field: "status" | "state") {
  return rows.reduce<Record<string, number>>((counts, row) => {
    const key = String(row[field] ?? "");
    if (key) counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
}

function ToneBadge({ tone, label }: { tone: OperationsTone; label: string }) {
  return <span className={`status-chip operations-tone-${tone}`}>{label}</span>;
}

function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="operations-advanced-fact"><dt>{label}</dt><dd>{children}</dd></div>;
}

export function OperationsDashboard(props: {
  workspace: string;
  workspaceName: string;
  role: string;
  overview: Record<string, unknown>;
  generationRows: GenerationRow[];
  pdfRows: GenerationRow[];
  fileRows: FileRow[];
  generationCountRows: { status: string }[];
  pdfCountRows: { status: string }[];
  fileCountRows: { state: string }[];
  deliveryHistory: DeliveryRow[];
  proposals: Map<string, ProposalRef>;
  loadWarning: string;
}) {
  const generation = record(props.overview.generation);
  const budget = record(props.overview.organizationBudget);
  const delivery = record(props.overview.delivery);
  const deliveryStates = record(delivery.states);
  const usage = entries(generation.usage);
  const audit = entries(props.overview.auditCounts);
  const eventCounts = entries(delivery.eventCounts);
  const unresolved = entries(delivery.recent).map((item) => ({
    operationId: String(item.operationId ?? ""),
    proposalId: String(item.proposalId ?? ""),
    channel: String(item.channel ?? ""),
    status: String(item.status ?? ""),
    updatedAt: String(item.updatedAt ?? ""),
    errorCode: item.errorCode ? String(item.errorCode) : null,
  }));
  const aiEnabled = generation.enabled === true && budget.enabled === true;
  const availability = availabilityLabel(generation.enabled === true, budget.enabled === true, generation.providerMode);
  const monthlyCap = budget.monthlyCapMicros;
  const spent = budget.committedMicros;
  const reserved = budget.reservedMicros;
  const remaining = remainingMicros(monthlyCap, spent, reserved);
  const usedPercent = usagePercent(monthlyCap, spent, reserved);
  const generationStates = countStates(props.generationCountRows, "status");
  const pdfStates = countStates(props.pdfCountRows, "status");
  const fileStates = countStates(props.fileCountRows, "state");
  const indicators = buildStatusIndicators({
    aiEnabled,
    generationStates,
    fileStates,
    pdfStates,
    deliveryStates,
    emailEnabled: props.overview.liveEmailEnabled === true,
  });
  const proposalHref = (proposalId: string) => `/${props.workspace}/proposals/${proposalId}`;
  const attention: AttentionItem[] = [];

  if (!aiEnabled) {
    attention.push({
      id: "ai-paused",
      title: "AI generation is paused",
      detail: "New proposal drafts cannot be generated until availability is restored.",
      actionLabel: ["owner", "admin"].includes(props.role) ? recoveryAction("settings", "paused") : "Ask a workspace owner or administrator",
      href: ["owner", "admin"].includes(props.role) ? `/${props.workspace}/settings` : `/${props.workspace}/operations`,
      tone: "warn",
    });
  }
  if (remaining === BigInt(0) && microsBigInt(monthlyCap) > BigInt(0)) {
    attention.push({
      id: "budget-exhausted",
      title: "Monthly AI budget is fully used",
      detail: `Spent ${formatUsdFromMicros(spent)} of ${formatUsdFromMicros(monthlyCap)}. Reserved ${formatUsdFromMicros(reserved)}.`,
      actionLabel: ["owner", "admin"].includes(props.role) ? "Review workspace settings" : "Ask a workspace owner or administrator",
      href: ["owner", "admin"].includes(props.role) ? `/${props.workspace}/settings` : `/${props.workspace}/operations`,
      tone: "bad",
    });
  }
  for (const row of props.generationRows.filter((item) => ["failed", "unknown", "queued", "running"].includes(item.status)).slice(0, 8)) {
    attention.push({
      id: `generation-${row.id}`,
      title: `${generationKindLabel(row.kind, row.section_key)} ${statusLabel(row.status).toLowerCase()}`,
      detail: proposalCopy(props.proposals, row.proposal_id),
      actionLabel: recoveryAction("generation", row.status),
      href: proposalHref(row.proposal_id),
      tone: statusTone(row.status),
    });
  }
  for (const row of props.fileRows.filter((item) => ["failed", "reserved"].includes(item.state)).slice(0, 6)) {
    attention.push({
      id: `file-${row.id}`,
      title: row.state === "failed" ? "Document processing failed" : "Document still processing",
      detail: `${row.original_name} · ${proposalCopy(props.proposals, row.proposal_id)}`,
      actionLabel: recoveryAction("document", row.state),
      href: proposalHref(row.proposal_id),
      tone: statusTone(row.state),
    });
  }
  for (const row of props.pdfRows.filter((item) => ["failed", "unknown", "queued", "running"].includes(item.status)).slice(0, 6)) {
    attention.push({
      id: `pdf-${row.id}`,
      title: `PDF export ${statusLabel(row.status).toLowerCase()}`,
      detail: proposalCopy(props.proposals, row.proposal_id),
      actionLabel: recoveryAction("pdf", row.status),
      href: proposalHref(row.proposal_id),
      tone: statusTone(row.status),
    });
  }
  for (const row of unresolved) {
    attention.push({
      id: `delivery-${row.operationId}`,
      title: `${deliveryChannelLabel(row.channel)} ${statusLabel(row.status).toLowerCase()}`,
      detail: proposalCopy(props.proposals, row.proposalId),
      actionLabel: recoveryAction("delivery", row.status),
      href: proposalHref(row.proposalId),
      tone: statusTone(row.status),
    });
  }

  const generationActivity: ActivityItem[] = props.generationRows.slice(0, 8).map((row) => ({
    id: row.id,
    title: generationKindLabel(row.kind, row.section_key),
    subtitle: proposalCopy(props.proposals, row.proposal_id),
    status: row.status,
    statusLabel: statusLabel(row.status),
    tone: statusTone(row.status),
    when: formatWhen(row.updated_at),
    href: proposalHref(row.proposal_id),
  }));
  const deliveryItems: ActivityItem[] = props.deliveryHistory.slice(0, 8).map((row) => ({
    id: row.operationId,
    title: deliveryChannelLabel(row.channel),
    subtitle: proposalCopy(props.proposals, row.proposalId),
    status: row.status,
    statusLabel: statusLabel(row.status),
    tone: statusTone(row.status),
    when: formatWhen(row.updatedAt),
    href: proposalHref(row.proposalId),
  }));

  return <section className="operations-page">
    <div className="page-title-row dashboard-title">
      <div>
        {/* <p className="eyebrow">Workspace operations</p> */}
        <h1>Operations</h1>
        <p>AI availability, budget, document processing, PDF export, and delivery for {props.workspaceName}.</p>
      </div>
    </div>
    {props.loadWarning ? <p className="callout-error" role="alert">{props.loadWarning}</p> : null}

    <section className="metric-grid" aria-label="Operations summary">
      <article className="metric-card glass-card">
        <span className="metric-icon metric-tone-0" aria-hidden="true">✦</span>
        <span className="metric-label">AI availability</span>
        <strong>{availability.value}</strong>
        <small className="metric-detail">{availability.detail}</small>
      </article>
      <article className="metric-card glass-card">
        <span className="metric-icon metric-tone-1" aria-hidden="true">▣</span>
        <span className="metric-label">Monthly budget</span>
        <strong>{formatUsdFromMicros(monthlyCap)}</strong>
        <small className="metric-detail">Workspace spending limit for this month</small>
      </article>
      <article className="metric-card glass-card">
        <span className="metric-icon metric-tone-3" aria-hidden="true">↗</span>
        <span className="metric-label">Amount spent</span>
        <strong>{formatUsdFromMicros(spent)}</strong>
        <small className="metric-detail">Reserved {formatUsdFromMicros(reserved)}</small>
      </article>
      <article className="metric-card glass-card">
        <span className="metric-icon metric-tone-2" aria-hidden="true">◌</span>
        <span className="metric-label">Remaining balance</span>
        <strong>{formatUsdFromMicros(remaining)}</strong>
        <small className="metric-detail">Available after spend and reservations</small>
      </article>
    </section>

    <section className="glass-card operations-budget" aria-labelledby="budget-usage-heading">
      <div className="section-heading">
        <div>
          <h2 id="budget-usage-heading">Budget usage</h2>
          <p>{formatUsdFromMicros(spent)} spent · {formatUsdFromMicros(reserved)} reserved · {formatUsdFromMicros(remaining)} remaining</p>
        </div>
        <strong>{usedPercent.toFixed(0)}%</strong>
      </div>
      <div className="operations-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usedPercent)} aria-label="Monthly AI budget used">
        <span style={{ width: `${usedPercent}%` }} />
      </div>
    </section>

    <section className="operations-status-grid" aria-label="Service status">
      {indicators.map((item) => <article className={`glass-card operations-status tone-${item.tone}`} key={item.key}>
        <div>
          <h2>{item.label}</h2>
          <p>{item.detail}</p>
        </div>
        <span className={`status-chip operations-tone-${item.tone}`}>{item.status}</span>
      </article>)}
    </section>

    <div className="dashboard-columns">
      <div className="operations-activity">
        <section className="glass-card dashboard-panel">
          <div className="section-heading"><div><h2>Recent generation activity</h2><p>Latest proposal drafts created with AI.</p></div></div>
          {generationActivity.length ? <div className="recent-list">{generationActivity.map((item) => <Link className="recent-proposal" href={item.href} key={item.id}><span className="recent-copy"><b>{item.title}</b><small>{item.subtitle} · {item.when}</small></span><span className={`status-chip operations-tone-${item.tone}`}>{item.statusLabel}</span></Link>)}</div> : <p className="empty-state">No generation activity recorded yet.</p>}
        </section>
        <section className="glass-card dashboard-panel">
          <div className="section-heading"><div><h2>Delivery history</h2><p>Recent email and recorded proposal releases.</p></div></div>
          {deliveryItems.length ? <div className="recent-list">{deliveryItems.map((item) => <Link className="recent-proposal" href={item.href} key={item.id}><span className="recent-copy"><b>{item.title}</b><small>{item.subtitle} · {item.when}</small></span><span className={`status-chip operations-tone-${item.tone}`}>{item.statusLabel}</span></Link>)}</div> : <p className="empty-state">No delivery history recorded yet.</p>}
        </section>
      </div>
      <aside className="glass-card attention-panel">
        <div className="section-heading"><h2>Needs attention</h2><span className="attention-badge">{attention.length}</span></div>
        {attention.length ? attention.map((item) => item.href.endsWith("/operations")
          ? <div className="attention-item operations-attention" key={item.id}><span className={`attention-dot tone-${item.tone}`} /><span><b>{item.title}</b><small>{item.detail}</small><small className="operations-action">{item.actionLabel}</small></span></div>
          : <Link className="attention-item operations-attention" href={item.href} key={item.id}><span className={`attention-dot tone-${item.tone}`} /><span><b>{item.title}</b><small>{item.detail}</small><small className="operations-action">{item.actionLabel}</small></span></Link>) : <div className="attention-empty"><span aria-hidden="true">✓</span><b>You’re all caught up</b><small>No failed or pending operations currently need attention.</small></div>}
      </aside>
    </div>

    <details className="glass-card operations-advanced">
      <summary>
        <span className="operations-advanced-copy">
          <span className="operations-advanced-title">Advanced details</span>
          <span className="operations-advanced-intro">Technical limits, usage records, and history counts for this workspace.</span>
        </span>
        <span className="operations-advanced-chevron" aria-hidden="true" />
      </summary>
      <div className="operations-advanced-grid">
        <section className="operations-advanced-panel is-service" aria-labelledby="advanced-service-heading">
          <h3 id="advanced-service-heading">Generation limits</h3>
          <dl className="operations-advanced-facts">
            <FactRow label="Maximum jobs at the same time"><span className="operations-advanced-value">{jobLimitLabel(budget.activeLimit)}</span></FactRow>
            <FactRow label="Maximum jobs per person"><span className="operations-advanced-value">{jobLimitLabel(budget.perUserActiveLimit)}</span></FactRow>
          </dl>
        </section>
        <section className="operations-advanced-panel is-usage" aria-labelledby="advanced-usage-heading">
          <h3 id="advanced-usage-heading">Usage records</h3>
          <div className="table-scroll"><table className="operations-advanced-table">
            <thead><tr><th>Service</th><th>Status</th><th>Records</th><th className="is-right">Reserved</th><th className="is-right">Estimated cost</th></tr></thead>
            <tbody>{usage.length ? usage.map((item) => {
              const state = String(item.state ?? "");
              return <tr key={`${String(item.providerMode)}-${state}`}>
                <td>{providerLabel(item.providerMode)}</td>
                <td><ToneBadge tone={usageStateTone(state)} label={usageStateLabel(state)} /></td>
                <td>{countNoun(item.entries, "record")}</td>
                <td className="is-right">{formatUsdFromMicros(item.reservedMicros)}</td>
                <td className="is-right">{formatUsdFromMicros(item.estimatedMicros)}</td>
              </tr>;
            }) : <tr><td colSpan={5} className="operations-advanced-empty">No usage records yet.</td></tr>}</tbody>
          </table></div>
        </section>
        <section className="operations-advanced-panel is-events" aria-labelledby="advanced-events-heading">
          <h3 id="advanced-events-heading">Delivery events</h3>
          <div className="table-scroll"><table className="operations-advanced-table">
            <thead><tr><th>Event</th><th className="is-right">Count</th></tr></thead>
            <tbody>{eventCounts.length ? eventCounts.map((item) => <tr key={String(item.eventKind)}>
              <td>{deliveryEventLabel(String(item.eventKind ?? ""))}</td>
              <td className="is-right">{countNoun(item.events, "event")}</td>
            </tr>) : <tr><td colSpan={2} className="operations-advanced-empty">No delivery events recorded.</td></tr>}</tbody>
          </table></div>
        </section>
        <section className="operations-advanced-panel is-activity" aria-labelledby="advanced-history-heading">
          <h3 id="advanced-history-heading">Proposal history, last 30 days</h3>
          <div className="table-scroll"><table className="operations-advanced-table">
            <thead><tr><th>Activity</th><th className="is-right">Count</th></tr></thead>
            <tbody>{audit.length ? audit.map((item) => <tr key={String(item.action)}>
              <td>{auditActionLabel(String(item.action ?? ""))}</td>
              <td className="is-right">{countNoun(item.events, "event")}</td>
            </tr>) : <tr><td colSpan={2} className="operations-advanced-empty">No proposal history recorded in the last 30 days.</td></tr>}</tbody>
          </table></div>
        </section>
      </div>
    </details>
  </section>;
}
