import "server-only";
import { createPrivilegedClient } from "@/lib/supabase/server";
import { inngest } from "./client";

export async function reconcileGenerationOperations() {
  const admin = createPrivilegedClient();
  const { data, error } = await admin.rpc("reconcile_generation_operations", { p_limit: 50 });
  if (error) throw new Error("Could not reconcile expired generation claims.");
  return data?.[0] ?? { requeued: 0, uncertain: 0, failed: 0 };
}

export async function dispatchOutboxBatch() {
  const admin = createPrivilegedClient();
  const { data, error } = await admin.rpc("claim_generation_outbox", { p_limit: 25 });
  if (error) throw new Error("Could not claim due generation dispatch records.");
  const outcomes = { sent: 0, failed: 0 };
  for (const record of data ?? []) {
    try {
      await inngest.send({ id: record.claim_id, name: record.event_kind, data: { operationId: record.operation_id } });
      const { error: finishError } = await admin.rpc("finish_generation_outbox", { p_outbox_id: record.outbox_id, p_claim_id: record.claim_id, p_sent: true });
      if (finishError) throw new Error("Outbox receipt could not be recorded.");
      outcomes.sent += 1;
    } catch {
      await admin.rpc("finish_generation_outbox", { p_outbox_id: record.outbox_id, p_claim_id: record.claim_id, p_sent: false, p_error_code: "dispatch_failed" });
      outcomes.failed += 1;
    }
  }
  return outcomes;
}

export async function reconcileProposalDeliveries() {
  const admin = createPrivilegedClient();
  const { data, error } = await admin.rpc("reconcile_proposal_delivery_operations", { p_limit: 50 });
  if (error) throw new Error("Could not reconcile proposal email delivery operations.");
  return data ?? { workerRequeued: 0, unknown: 0, dispatchRequeued: 0 };
}

export async function dispatchProposalDeliveryOutbox() {
  const admin = createPrivilegedClient();
  const { data, error } = await admin.rpc("claim_proposal_delivery_outbox", { p_limit: 25 });
  if (error) throw new Error("Could not claim due proposal delivery records.");
  const outcomes = { sent: 0, failed: 0 };
  for (const record of data ?? []) {
    try {
      await inngest.send({ id: record.claim_id, name: record.event_kind, data: { operationId: record.operation_id } });
      const { error: finishError } = await admin.rpc("finish_proposal_delivery_outbox", {
        p_outbox_id: record.outbox_id, p_claim_id: record.claim_id, p_sent: true,
      });
      if (finishError) throw new Error("Proposal delivery outbox receipt could not be recorded.");
      outcomes.sent += 1;
    } catch {
      await admin.rpc("finish_proposal_delivery_outbox", {
        p_outbox_id: record.outbox_id, p_claim_id: record.claim_id, p_sent: false, p_error_code: "dispatch_failed",
      });
      outcomes.failed += 1;
    }
  }
  return outcomes;
}
