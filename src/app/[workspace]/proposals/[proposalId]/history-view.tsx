"use client";

import { useState } from "react";
import { statusLabel } from "@/lib/intake/fields";
import { statusBadgeClass } from "./proposal-preview";
import { SectionFeedback } from "../../review/section-feedback";

type Entry = Record<string, unknown>;
function record(value: unknown): Entry {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {};
}
function formatWhen(value: unknown) {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

type Activity = { title: string; detail: string; actor: string; time: string; version: string };

function activityFromHistory(history: Entry[], current: { status: string; versionNo: number }): Activity[] {
  const events: Activity[] = [];
  for (const item of history) {
    const version = String(item.versionNo ?? "");
    const decision = record(item.decision);
    const artifact = record(item.artifact);
    if (item.submittedAt) {
      events.push({
        title: "Submitted for independent review",
        detail: `Version ${version} frozen for review.`,
        actor: String(item.reviewer ?? "Assigned reviewer"),
        time: formatWhen(item.submittedAt),
        version,
      });
    }
    if (decision.value) {
      events.push({
        title: decision.value === "approved" ? "Proposal approved" : decision.value === "rejected" ? "Proposal rejected" : "Changes requested",
        detail: String(decision.reason || decision.approvalNote || `Version ${version} decision recorded.`),
        actor: String(item.reviewer ?? "Assigned reviewer"),
        time: formatWhen(decision.createdAt),
        version,
      });
    }
    if (artifact.id) {
      events.push({
        title: "Approved PDF exported",
        detail: `Version ${version} PDF artifact recorded.`,
        actor: "Workspace",
        time: formatWhen(artifact.createdAt),
        version,
      });
    }
  }
  if (current.status === "draft") {
    events.unshift({
      title: "Current draft",
      detail: "This version is still editable.",
      actor: "Assigned owner",
      time: "",
      version: String(current.versionNo),
    });
  }
  return events;
}

export function ProposalHistoryView(props: {
  history: unknown;
  status: string;
  versionNo: number;
  workspace: string;
  proposalId: string;
}) {
  const history = Array.isArray(props.history) ? props.history as Entry[] : [];
  const activity = activityFromHistory(history, { status: props.status, versionNo: props.versionNo });
  const [openVersion, setOpenVersion] = useState<Entry | null>(null);

  return <div className="demo-split">
    <section className="demo-panel">
      <h2>Activity history</h2>
      {activity.length ? <div className="timeline">{activity.map((event, index) => <div className="event" key={`${event.title}-${event.version}-${index}`}>
        <span className="eventmark" />
        <div>
          <strong>{event.title}</strong>
          <small>{[event.actor, event.time, event.version ? `Version ${event.version}` : ""].filter(Boolean).join(" · ")}</small>
          {event.detail ? <p>{event.detail}</p> : null}
        </div>
      </div>)}</div> : <div className="demo-empty tiny">No proposal activity recorded yet.</div>}
    </section>
    <section className="demo-panel">
      <h2>Version history</h2>
      {history.length ? history.map((item) => {
        const decision = record(item.decision);
        return <div className="source-row" key={String(item.versionId)}>
          <div className="demo-between">
            <strong>Version {String(item.versionNo)}</strong>
            <span className={statusBadgeClass(String(item.status ?? ""))}>{statusLabel(String(item.status ?? ""))}</span>
          </div>
          {decision.reason ? <div className="tiny muted">{String(decision.reason)}</div> : null}
          <div className="tiny muted">{item.submittedAt ? `Submitted ${formatWhen(item.submittedAt)}` : "Submitted version"} · Frozen snapshot</div>
          <button type="button" className="demo-link" onClick={() => setOpenVersion(item)}>View version</button>
        </div>;
      }) : <div className="demo-empty tiny">No submitted versions yet.</div>}
      {props.status === "draft" ? <div className="source-row"><div className="demo-between"><strong>Version {props.versionNo}</strong><span className={statusBadgeClass("draft")}>Draft</span></div><div className="tiny muted">Current editable version</div></div> : null}
    </section>
    {openVersion ? <div className="demo-dialogback" role="presentation" onClick={() => setOpenVersion(null)}>
      <div className="demo-dialog" role="dialog" aria-modal="true" aria-labelledby="history-version-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="history-version-title">Version {String(openVersion.versionNo)} · Read-only</h2>
        <p><span className={statusBadgeClass(String(openVersion.status ?? ""))}>{statusLabel(String(openVersion.status ?? ""))}</span></p>
        <p className="tiny muted">Submitted {formatWhen(openVersion.submittedAt) || "version"}{openVersion.snapshotHash ? ` · SHA-256 ${String(openVersion.snapshotHash)}` : ""}</p>
        {record(openVersion.decision).reason ? <div className="demo-alert">{String(record(openVersion.decision).reason)}</div> : null}
        <SectionFeedback reviews={record(openVersion.decision).sectionReviews} />
        <div className="demo-actions">
          <a className="quiet-button" href={`/${props.workspace}/review/${props.proposalId}/${String(openVersion.versionId)}`}>Open frozen version</a>
          <button type="button" className="quiet-button" onClick={() => setOpenVersion(null)}>Close</button>
        </div>
      </div>
    </div> : null}
  </div>;
}
