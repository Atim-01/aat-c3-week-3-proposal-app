import "server-only";
import { appUrl } from "@/lib/app-origin";
import { sendWorkflowNotificationEmail, WorkflowEmailError, workflowActionPath, type WorkflowNotificationKind, type WorkflowSmtpTransport } from "@/lib/notifications/email";
import type { createClient } from "@/lib/supabase/server";

type WorkspaceClient = Awaited<ReturnType<typeof createClient>>;

function asKind(value: string): WorkflowNotificationKind | null {
  switch (value) {
    case "client.assigned":
    case "proposal.submitted":
    case "proposal.resubmitted":
    case "proposal.reviewer_reassigned":
    case "proposal.changes_requested":
    case "proposal.approved":
    case "proposal.rejected":
      return value;
    default:
      return null;
  }
}

export async function notifyWorkflowEvent(
  supabase: WorkspaceClient,
  request: Request,
  input: { orgId: string; eventKind: WorkflowNotificationKind; resourceId: string },
  transport?: WorkflowSmtpTransport,
): Promise<void> {
  try {
    const prepared = await supabase.rpc("prepare_workflow_notification", {
      p_org_id: input.orgId,
      p_event_kind: input.eventKind,
      p_resource_id: input.resourceId,
    });
    const row = prepared.data?.[0];
    if (prepared.error || !row?.should_send || !row.intent_id || !row.recipient_email) return;
    const kind = asKind(row.event_kind) ?? input.eventKind;
    const path = workflowActionPath(kind, row.workspace_slug, row.proposal_id, row.version_id);
    const url = path ? appUrl(path, request) : null;
    let status: "accepted" | "failed" | "unknown" = "accepted";
    let errorCode: string | null = null;
    let providerMessageId: string | null = null;
    if (!url) {
      status = "failed";
      errorCode = "app_url_unavailable";
    } else {
      try {
        const result = await sendWorkflowNotificationEmail({
          to: row.recipient_email,
          kind,
          workspaceName: row.workspace_name,
          actorName: row.actor_name,
          clientName: row.client_name,
          proposalTitle: row.proposal_title,
          feedback: row.feedback ?? "",
          url,
        }, transport);
        providerMessageId = result.providerMessageId;
      } catch (error) {
        status = error instanceof WorkflowEmailError ? error.outcome : "unknown";
        errorCode = error instanceof WorkflowEmailError ? error.code : "send_failed";
      }
    }
    await supabase.rpc("record_workflow_notification_status", {
      p_org_id: input.orgId,
      p_intent_id: row.intent_id,
      p_status: status,
      p_error_code: errorCode,
      p_provider_message_id: providerMessageId,
    });
  } catch {
    // Workflow actions stay committed when notification recording or sending fails.
  }
}
