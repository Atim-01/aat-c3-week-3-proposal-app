export type MembershipRole = "owner" | "admin" | "manager" | "sales_rep";
export type MembershipStatus = "active" | "deactivated";
export type ProposalStatus = "draft" | "in_review" | "approved" | "released" | "changes_requested" | "rejected" | "archived";
export type GenerationStatus = "queued" | "running" | "succeeded" | "failed" | "unknown" | "stale" | "accepted" | "discarded";
export type GenerationKind = "generate_full" | "regenerate_section" | "export_pdf";
export type ProposalSection = { key: string; body: string; sourceRefs: string[] };
export type ProposalDocument = { schemaVersion: "proposal-v1"; sections: ProposalSection[] };
type Json = string | number | boolean | null | Json[] | { [key: string]: Json | undefined };

type Table<Row> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

export type ProfileRow = {
  id: string;
  email: string;
  full_name: string;
  created_at: string;
  updated_at: string;
};

export type OrganizationRow = {
  id: string;
  display_name: string;
  slug: string;
  state: "active" | "archived";
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type MembershipRow = {
  org_id: string;
  user_id: string;
  role: MembershipRole;
  status: MembershipStatus;
  joined_at: string;
  updated_at: string;
};

export type OrganizationSettingsRow = {
  org_id: string;
  currency_default: string;
  brand_name: string | null;
  brand_color: string | null;
  created_at: string;
  updated_at: string;
};

export type Database = {
  public: {
    Tables: {
      profiles: Table<ProfileRow>;
      organizations: Table<OrganizationRow>;
      memberships: Table<MembershipRow>;
      organization_settings: Table<OrganizationSettingsRow>;
      invitations: Table<never>;
      audit_events: Table<{ id: string; org_id: string; actor_id: string | null; action: string; resource_type: string; resource_id: string | null; metadata: Record<string, unknown>; created_at: string }>;
      clients: Table<{ org_id: string; id: string; company_name: string; contact_name: string; contact_email: string; industry: string; created_by: string; archived_at: string | null; created_at: string; updated_at: string }>;
      proposals: Table<{ org_id: string; id: string; client_id: string; title: string; status: ProposalStatus; owner_id: string; created_by: string; owner_epoch: number; current_version_id: string; archived_at: string | null; created_at: string; updated_at: string }>;
      proposal_versions: Table<{ org_id: string; proposal_id: string; id: string; version_no: number; revision: number; intake: Record<string, unknown>; commercial: Record<string, unknown>; proposal_document: ProposalDocument; client_snapshot: Record<string, unknown>; document_gaps: Json[]; document_warnings: Json[]; required_source_digests: Json[]; branding_snapshot: Record<string, unknown> | null; submitted_at: string | null; submitted_by: string | null; submission_request_id: string | null; frozen_snapshot: Record<string, unknown> | null; snapshot_hash: string | null; created_by: string; created_at: string; updated_at: string }>;
      proposal_review_assignments: Table<{ id: string; org_id: string; proposal_id: string; version_id: string; assignment_no: number; reviewer_id: string; assigned_by: string; reason: string; assigned_at: string }>;
      approval_decisions: Table<{ id: string; org_id: string; proposal_id: string; version_id: string; assignment_id: string; actor_id: string; decision: "approved" | "changes_requested" | "rejected"; content_hash: string; request_key: string; reason: string; approval_note: string; created_at: string }>;
      proposal_revision_requests: Table<{ org_id: string; proposal_id: string; request_key: string; requested_by: string; source_version_id: string; source_content_hash: string; new_version_id: string; created_at: string }>;
      proposal_contributors: Table<{ org_id: string; proposal_id: string; user_id: string; first_contributed_at: string; last_contributed_at: string }>;
      supporting_files: Table<{ org_id: string; proposal_id: string; version_id: string; id: string; object_path: string; original_name: string; mime_type: string; byte_size: number; state: string; extracted_text: string | null; extraction_error: string | null; created_by: string; created_at: string; updated_at: string }>;
      generation_operations: Table<{ id: string; org_id: string; proposal_id: string; version_id: string; kind: GenerationKind; section_key: string | null; requested_by: string; request_key: string; request_fingerprint: string; context_fingerprint: string; base_revision: number; owner_epoch: number; editorial_instruction: string; status: GenerationStatus; provider_mode: "mock" | "anthropic" | "system"; model_id: string | null; prompt_version: string; schema_version: string; attempt_count: number; worker_claim_id: string | null; worker_claim_expires_at: string | null; provider_started_at: string | null; reserved_micros: number; retryable: boolean; last_error_code: string | null; candidate_id: string | null; created_at: string; updated_at: string; completed_at: string | null }>;
      generation_candidates: Table<{ id: string; org_id: string; operation_id: string; proposal_id: string; version_id: string; requested_by: string; kind: GenerationKind; section_key: string | null; base_revision: number; owner_epoch: number; context_fingerprint: string; document: ProposalDocument; gaps: Json[]; warnings: Json[]; state: "pending" | "accepted" | "discarded" | "stale"; model_id: string | null; input_tokens: number | null; output_tokens: number | null; created_at: string; resolved_at: string | null }>;
      generation_usage_ledger: Table<{ id: string; org_id: string; operation_id: string; user_id: string; attempt_no: number; provider_mode: "mock" | "anthropic"; model_id: string | null; input_tokens: number | null; output_tokens: number | null; reserved_micros: number; estimate_micros: number | null; state: "reserved" | "in_flight" | "settled" | "released" | "unknown" | "synthetic"; pricing_version: string | null; created_at: string; settled_at: string | null }>;
      generation_dispatch_outbox: Table<{ id: string; org_id: string; operation_id: string; event_kind: string; state: "pending" | "dispatching" | "sent" | "failed"; attempts: number; next_attempt_at: string; claim_id: string | null; claim_expires_at: string | null; sent_at: string | null; last_error_code: string | null; created_at: string; updated_at: string }>;
      proposal_pdf_export_details: Table<{ org_id: string; proposal_id: string; version_id: string; operation_id: string; requested_by: string; approved_content_hash: string; renderer_version: string; template_version: string; state: "queued" | "running" | "ready" | "failed" | "unknown" | "stale"; artifact_id: string | null; attempt_count: number; retryable: boolean; last_error_code: string | null; created_at: string; updated_at: string; completed_at: string | null }>;
      proposal_pdf_artifacts: Table<{ id: string; org_id: string; proposal_id: string; version_id: string; export_operation_id: string; approval_decision_id: string; approved_content_hash: string; renderer_version: string; template_version: string; storage_path: string; pdf_sha256: string; byte_size: number; state: "reserved" | "ready" | "stale" | "failed"; created_at: string; ready_at: string | null }>;
    };
    Views: Record<string, never>;
    Functions: {
      create_organization: { Args: { p_display_name: string }; Returns: { organization_id: string; slug: string }[] };
      create_invitation: { Args: { p_org_id: string; p_email: string; p_role: MembershipRole; p_token_hash: string }; Returns: { invitation_id: string; expires_at: string }[] };
      list_team_members: { Args: { p_org_id: string }; Returns: { user_id: string; email: string; full_name: string; role: MembershipRole; status: MembershipStatus; joined_at: string }[] };
      list_open_invitations: { Args: { p_org_id: string }; Returns: { invitation_id: string; email: string; role: MembershipRole; invited_by: string; expires_at: string; created_at: string }[] };
      revoke_invitation: { Args: { p_org_id: string; p_invitation_id: string }; Returns: undefined };
      accept_invitation: { Args: { p_token: string }; Returns: { organization_id: string; slug: string; display_name: string }[] };
      update_member_access: { Args: { p_org_id: string; p_user_id: string; p_new_role: MembershipRole | null; p_new_status: MembershipStatus | null }; Returns: undefined };
      transfer_ownership: { Args: { p_org_id: string; p_new_owner_id: string }; Returns: undefined };
      create_client: { Args: { p_org_id: string; p_company_name: string; p_contact_name: string; p_contact_email: string; p_industry?: string }; Returns: string };
      update_client: { Args: { p_org_id: string; p_client_id: string; p_company_name: string; p_contact_name: string; p_contact_email: string; p_industry?: string }; Returns: undefined };
      archive_client: { Args: { p_org_id: string; p_client_id: string }; Returns: undefined };
      create_proposal: { Args: { p_org_id: string; p_client_id: string; p_title: string; p_intake: Record<string, unknown>; p_commercial: Record<string, unknown> }; Returns: { proposal_id: string; version_id: string }[] };
      acquire_draft_lease: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_takeover?: boolean }; Returns: { acquired: boolean; fence: number | null; owner_epoch: number; revision: number; expires_at: string | null; read_only_reason: string | null }[] };
      heartbeat_draft_lease: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number; p_idle_seconds: number }; Returns: string };
      release_draft_lease: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number }; Returns: boolean };
      save_draft: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number; p_expected_revision: number; p_intake: Record<string, unknown>; p_commercial: Record<string, unknown> }; Returns: number };
      reassign_draft_owner: { Args: { p_org_id: string; p_proposal_id: string; p_new_owner_id: string; p_reason: string }; Returns: number };
      archive_proposal: { Args: { p_org_id: string; p_proposal_id: string }; Returns: undefined };
      reserve_supporting_file: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number; p_original_name: string; p_mime_type: string; p_byte_size: number; p_sha256_hex: string }; Returns: { file_id: string; object_path: string }[] };
      finalize_supporting_file: { Args: { p_org_id: string; p_file_id: string; p_state: string; p_extracted_text: string | null; p_error?: string | null }; Returns: undefined };
      delete_supporting_file: { Args: { p_org_id: string; p_file_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number }; Returns: undefined };
      begin_supporting_file_removal: { Args: { p_org_id: string; p_file_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number }; Returns: undefined };
      create_generation_operation: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_kind: GenerationKind; p_section_key: string | null; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number; p_expected_revision: number; p_request_key: string; p_request_fingerprint: string; p_editorial_instruction?: string }; Returns: { operation_id: string; status: GenerationStatus; context_fingerprint: string; provider_mode: "mock" | "anthropic" }[] };
      save_proposal_section: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number; p_expected_revision: number; p_section_key: string; p_body: string }; Returns: number };
      accept_generation_candidate: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_candidate_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number; p_expected_revision: number }; Returns: number };
      discard_generation_candidate: { Args: { p_org_id: string; p_candidate_id: string }; Returns: boolean };
      claim_generation_operation: { Args: { p_operation_id: string; p_claim_id: string }; Returns: { operation_id: string; org_id: string; proposal_id: string; version_id: string; claim_id: string }[] };
      load_generation_context: { Args: { p_operation_id: string; p_claim_id: string }; Returns: Json };
      mark_generation_provider_started: { Args: { p_operation_id: string; p_claim_id: string; p_model_id: string }; Returns: boolean };
      finish_generation_operation: { Args: { p_operation_id: string; p_claim_id: string; p_outcome: string; p_document: Json; p_gaps: Json; p_warnings: Json; p_model_id: string; p_input_tokens: number; p_output_tokens: number; p_estimate_micros: number | string; p_error_code?: string }; Returns: string };
      claim_generation_outbox: { Args: { p_limit?: number }; Returns: { outbox_id: string; operation_id: string; claim_id: string; event_kind: string }[] };
      finish_generation_outbox: { Args: { p_outbox_id: string; p_claim_id: string; p_sent: boolean; p_error_code?: string }; Returns: boolean };
      reconcile_generation_operations: { Args: { p_limit?: number }; Returns: { requeued: number; uncertain: number; failed: number }[] };
      configure_organization_ai_budget: { Args: { p_org_id: string; p_enabled: boolean; p_monthly_cap_micros: number; p_max_operation_micros: number; p_max_org_concurrency: number; p_max_user_concurrency: number }; Returns: boolean };
      configure_project_ai_budget: { Args: { p_enabled: boolean; p_provider_mode: "mock" | "anthropic"; p_cap_micros: number; p_max_operation_micros: number }; Returns: boolean };
      list_eligible_proposal_reviewers: { Args: { p_org_id: string; p_proposal_id: string }; Returns: { user_id: string; full_name: string; role: MembershipRole }[] };
      get_proposal_submission_readiness: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string }; Returns: Json };
      submit_proposal_for_review: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_expected_revision: number; p_owner_epoch: number; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_reviewer_id: string; p_request_key: string }; Returns: { status: ProposalStatus; snapshot_hash: string; assignment_id: string; version_no: number }[] };
      list_assigned_proposal_reviews: { Args: { p_org_id: string; p_limit?: number; p_before?: string | null }; Returns: { proposal_id: string; title: string; version_id: string; version_no: number; revision: number; snapshot_hash: string; submitted_at: string; contact_name: string; company_name: string }[] };
      get_proposal_review_detail: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string }; Returns: Json };
      decide_proposal_review: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_expected_hash_hex: string; p_decision: string; p_reason: string; p_approval_note: string; p_request_key: string }; Returns: { decision_id: string; proposal_status: ProposalStatus; idempotent: boolean }[] };
      reassign_proposal_reviewer: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_new_reviewer_id: string; p_reason: string }; Returns: string };
      start_proposal_revision: { Args: { p_org_id: string; p_proposal_id: string; p_expected_version_id: string; p_expected_hash_hex: string; p_request_key: string }; Returns: { version_id: string; version_no: number; revision: number; owner_epoch: number }[] };
      create_proposal_pdf_export: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_request_key: string }; Returns: Json };
      get_proposal_pdf_export: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string }; Returns: Json };
      load_approved_pdf_export_context: { Args: { p_operation_id: string; p_claim_id: string }; Returns: Json };
      reserve_proposal_pdf_artifact: { Args: { p_operation_id: string; p_claim_id: string; p_pdf_sha256_hex: string; p_byte_size: number }; Returns: Json };
      finish_proposal_pdf_export: { Args: { p_operation_id: string; p_claim_id: string; p_outcome: string; p_error_code?: string | null; p_retryable?: boolean }; Returns: string };
      retry_proposal_pdf_export: { Args: { p_org_id: string; p_proposal_id: string; p_operation_id: string }; Returns: Json };
      authorize_proposal_pdf_download: { Args: { p_org_id: string; p_artifact_id: string }; Returns: Json };
      record_proposal_pdf_download: { Args: { p_org_id: string; p_artifact_id: string; p_pdf_sha256_hex: string; p_byte_size: number }; Returns: boolean };
      list_proposal_version_history: { Args: { p_org_id: string; p_proposal_id: string; p_limit?: number }; Returns: Json };
      save_proposal_delivery_preferences: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_client_instance_id: string; p_token_hash_hex: string; p_fence: number; p_owner_epoch: number; p_expected_revision: number; p_delivery_mode: "export_only" | "email"; p_recipient_email: string | null; p_subject: string | null; p_body: string | null; p_confirmed: boolean }; Returns: Json };
      get_proposal_delivery_preferences: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string }; Returns: Json };
      get_proposal_delivery_preview: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_artifact_id: string }; Returns: Json };
      list_proposal_delivery_history: { Args: { p_org_id: string; p_proposal_id: string; p_limit?: number }; Returns: Json };
      create_proposal_email_delivery_intent: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_artifact_id: string; p_actor_id: string; p_pdf_sha256_hex: string; p_byte_size: number; p_request_key: string; p_provider_mode: "mock" }; Returns: Json };
      record_external_proposal_delivery_verified: { Args: { p_org_id: string; p_proposal_id: string; p_version_id: string; p_artifact_id: string; p_actor_id: string; p_pdf_sha256_hex: string; p_byte_size: number; p_request_key: string; p_method: string; p_reported_at: string; p_reason: string; p_note: string | null; p_confirmed: boolean }; Returns: Json };
      claim_proposal_delivery_outbox: { Args: { p_limit?: number }; Returns: { outbox_id: string; operation_id: string; event_kind: string; claim_id: string }[] };
      finish_proposal_delivery_outbox: { Args: { p_outbox_id: string; p_claim_id: string; p_sent: boolean; p_error_code?: string | null }; Returns: boolean };
      claim_proposal_email_delivery: { Args: { p_operation_id: string; p_claim_id: string }; Returns: Json };
      mark_proposal_email_provider_started: { Args: { p_operation_id: string; p_claim_id: string }; Returns: boolean };
      finish_proposal_email_delivery: { Args: { p_operation_id: string; p_claim_id: string; p_outcome: string; p_provider_message_id?: string | null; p_error_code?: string | null; p_retryable?: boolean }; Returns: string };
      reconcile_proposal_delivery_operations: { Args: { p_limit?: number }; Returns: Json };
      resolve_proposal_email_unknown: { Args: { p_org_id: string; p_proposal_id: string; p_operation_id: string; p_resolution: "accepted" | "no_effect"; p_provider_message_id: string | null; p_reason: string; p_confirmed: boolean }; Returns: Json };
      retry_proposal_email_delivery: { Args: { p_org_id: string; p_proposal_id: string; p_operation_id: string }; Returns: Json };
      get_phase5_operations_overview: { Args: { p_org_id: string }; Returns: Json };
      get_dashboard_stats: { Args: { p_org_id: string }; Returns: Json };
      get_workspace_settings: { Args: { p_org_id: string }; Returns: { org_id: string; currency_default: string; brand_name: string | null; brand_color: string | null; ai_enabled: boolean; ai_org_monthly_cap_usd: number; created_at: string; updated_at: string }[] };
      update_workspace_settings: { Args: { p_org_id: string; p_currency_default?: string | null; p_brand_name?: string | null; p_brand_color?: string | null; p_ai_enabled?: boolean | null; p_ai_org_monthly_cap_usd?: number | null }; Returns: undefined };
      list_audit_events: { Args: { p_org_id: string; p_date_from?: string | null; p_date_to?: string | null; p_actor_id?: string | null; p_resource_type?: string | null; p_limit?: number | null; p_offset?: number | null }; Returns: { id: string; actor_id: string | null; actor_name: string | null; actor_email: string | null; action: string; resource_type: string; resource_id: string | null; metadata: Json; created_at: string }[] };
      get_audit_categories: { Args: { p_org_id: string }; Returns: { resource_type: string; event_count: number }[] };
      list_review_reassignment_candidates: { Args: { p_org_id: string; p_proposal_id: string }; Returns: { user_id: string; full_name: string; role: MembershipRole }[] };
    };
    Enums: { membership_role: MembershipRole; membership_status: MembershipStatus; proposal_status: ProposalStatus };
    CompositeTypes: Record<string, never>;
  };
};
