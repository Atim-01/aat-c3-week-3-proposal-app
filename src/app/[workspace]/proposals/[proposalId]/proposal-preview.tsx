import { formatCanonicalCommercial } from "@/lib/proposals/commercial-presentation";
import { previewTermsBody } from "@/lib/proposals/canonical-sections";
import type { ProposalSection } from "@/lib/db/database.types";

export const proposalSectionLabels: Record<string, string> = {
  executive_summary: "Executive summary",
  objectives: "Objectives",
  solution: "Solution",
  scope: "Scope",
  deliverables: "Deliverables",
  timeline: "Timeline",
  investment: "Investment",
  assumptions: "Assumptions",
  terms: "Terms",
  next_steps: "Next steps",
};
export const proposalSectionOrder = Object.keys(proposalSectionLabels);

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

export function statusBadgeClass(status: string) {
  if (status === "approved" || status === "released") return "demo-badge green";
  if (status === "in_review" || status === "changes_requested") return "demo-badge amber";
  if (status === "rejected") return "demo-badge red";
  if (status === "archived" || status === "historical") return "demo-badge gray";
  return "demo-badge";
}

export function ProposalDocumentPreview(props: {
  title: string;
  company: string;
  contact?: string;
  email?: string;
  salesperson?: string;
  versionNo: number;
  sections: ProposalSection[];
  commercial?: unknown;
  emptyMessage?: string;
}) {
  const commercial = record(props.commercial);
  const hasContent = props.sections.some((section) => section.body.trim());
  if (!hasContent) {
    return <div className="demo-empty">{props.emptyMessage ?? "Generate the proposal and select a version for each section before submitting."}</div>;
  }
  return <article className="docpreview">
    <div className="brandline">
      <div className="preview-logo">PROPOSAL PLATFORM</div>
      <h1>{props.title}</h1>
      <div className="doc-meta">
        Prepared for {props.company}
        {props.contact || props.email ? <><br />{[props.contact, props.email].filter(Boolean).join(" · ")}</> : null}
        <br />
        {props.salesperson ? <>Prepared by {props.salesperson} · </> : null}
        Version {props.versionNo}
      </div>
    </div>
    {proposalSectionOrder.map((key, index) => {
      const section = props.sections.find((item) => item.key === key);
      if (key === "investment") {
        const frozenInvestment = section?.body ?? "";
        const canonicalInvestment = formatCanonicalCommercial(commercial);
      const body = commercial.kind === "fixed" || commercial.kind === "range" || !frozenInvestment
        ? (frozenInvestment && frozenInvestment === canonicalInvestment ? frozenInvestment : canonicalInvestment)
        : frozenInvestment;
        if (!body.trim()) return null;
        return <section key={key}><h3>{String(index + 1).padStart(2, "0")} · {proposalSectionLabels[key]}</h3><p>{body}</p></section>;
      }
      const body = key === "terms" ? previewTermsBody(commercial, section?.body ?? "") : section?.body ?? "";
      if (!body.trim()) return null;
      return <section key={key}><h3>{String(index + 1).padStart(2, "0")} · {proposalSectionLabels[key]}</h3><p>{body}</p></section>;
    })}
  </article>;
}
