import Link from "next/link";
import { formatCanonicalCommercial } from "@/lib/proposals/commercial-presentation";
import { previewTermsBody } from "@/lib/proposals/canonical-sections";
import { PdfExportPanel } from "./pdf-export-panel";
import { DeliveryPanel } from "./delivery-panel";
import { RevisionButton } from "./revision-button";
import type { ProposalSection } from "@/lib/db/database.types";

type Entry = Record<string, unknown>;
function record(value: unknown): Entry { return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {}; }
const labels: Record<string, string> = { executive_summary: "Executive summary", objectives: "Objectives", solution: "Solution", scope: "Scope", deliverables: "Deliverables", timeline: "Timeline", investment: "Investment", assumptions: "Assumptions", terms: "Terms", next_steps: "Next steps" };
const order = Object.keys(labels);

export function FrozenProposalView(props: { orgId: string; workspace: string; proposalId: string; versionId: string; versionNo: number; status: string; snapshot: unknown; snapshotHash: string; ownerId: string; currentUserId: string; history: unknown; canExport: boolean; canResolveDelivery: boolean }) {
  const snapshot = record(props.snapshot);
  const client = record(snapshot.client);
  const salesperson = record(snapshot.salesperson);
  const sections = (Array.isArray(snapshot.sections) ? snapshot.sections : []) as ProposalSection[];
  const facts = record(snapshot.facts);
  const history = Array.isArray(props.history) ? props.history as Entry[] : [];
  return <div className="draft-layout"><section className="draft-editor">
    <div className="lease-bar"><div><strong>Immutable version · {props.status.replaceAll("_", " ")}</strong><small>Version {props.versionNo} · approval is bound to this snapshot hash</small></div><Link className="quiet-button" href={`/${props.workspace}/proposals`}>All proposals</Link></div>
    <p><strong>{String(client.companyName ?? "Client")}</strong> · {String(client.contactName ?? "")}</p>
    <p className="form-hint">Submitted {String(snapshot.submittedAtUtc ?? "").replace("T", " ")} · salesperson {String(salesperson.displayName ?? "")}</p>
    <p className="form-hint">Frozen SHA-256 <code>{props.snapshotHash}</code></p>
    {Object.entries(facts).filter(([, value]) => value !== null && value !== "" && typeof value !== "boolean").map(([key, value]) => <p key={key}><strong>{key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`).replaceAll("_", " ")}:</strong> {String(value)}</p>)}
    {order.map((key) => {
      const section = sections.find((item) => item.key === key);
      if (key === "investment") {
        const commercial = record(snapshot.commercial);
        const frozenInvestment = section?.body ?? "";
        const body = commercial.kind === "fixed" || commercial.kind === "range" || !frozenInvestment.startsWith("Currency:") ? formatCanonicalCommercial(commercial) : frozenInvestment;
        return <article className="team-section" key={key}><h2>{labels[key]}</h2><pre className="frozen-commercial">{body}</pre></article>;
      }
      if (!section && key !== "terms") return null;
      const body = key === "terms" ? previewTermsBody(snapshot.commercial, section?.body ?? "") : section?.body ?? "";
      if (!body.trim()) return null;
      return <article className="team-section" key={key}><h2>{labels[key]}</h2><p className="frozen-body">{body}</p></article>;
    })}
  </section><aside className="draft-sidebar">
    {props.canExport && ["approved", "released"].includes(props.status) && <PdfExportPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} />}
    {props.canExport && ["approved", "released"].includes(props.status) && <DeliveryPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} canResolve={props.canResolveDelivery} />}
    {props.ownerId === props.currentUserId && ["approved", "released", "changes_requested", "rejected"].includes(props.status) && <section className="team-section"><h2>Revision</h2><p>A new version carries forward proposal content and confirmed pricing. Uploaded sources require fresh verification. A new revision returns to independent approval.</p><RevisionButton orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} snapshotHash={props.snapshotHash} /></section>}
    {props.status === "in_review" && <section className="team-section"><h2>Review</h2><Link className="quiet-button" href={`/${props.workspace}/review/${props.proposalId}/${props.versionId}`}>Open review record</Link></section>}
    <section className="team-section"><h2>Version history</h2>{history.length ? history.map((item) => <div className="file-row" key={String(item.versionId)}><strong>Version {String(item.versionNo)}</strong><small>{String(item.status)} · revision {String(item.revision)}</small>{typeof item.snapshotHash === "string" && <small>SHA-256 {String(item.snapshotHash).slice(0, 16)}…</small>}</div>) : <p className="empty-state">No earlier submitted versions.</p>}</section>
  </aside></div>;
}
