export type MembershipRole = "owner" | "admin" | "manager" | "sales_rep";
export type MembershipStatus = "active" | "deactivated";
export type ProposalStatus = "draft" | "archived";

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

export type Database = {
  public: {
    Tables: {
      profiles: Table<ProfileRow>;
      organizations: Table<OrganizationRow>;
      memberships: Table<MembershipRow>;
      organization_settings: Table<{ org_id: string; currency_default: string; created_at: string; updated_at: string }>;
      invitations: Table<never>;
      audit_events: Table<{ id: string; org_id: string; actor_id: string | null; action: string; resource_type: string; resource_id: string | null; metadata: Record<string, unknown>; created_at: string }>;
      clients: Table<{ org_id: string; id: string; company_name: string; contact_name: string; contact_email: string; industry: string; created_by: string; archived_at: string | null; created_at: string; updated_at: string }>;
      proposals: Table<{ org_id: string; id: string; client_id: string; title: string; status: ProposalStatus; owner_id: string; created_by: string; owner_epoch: number; current_version_id: string; archived_at: string | null; created_at: string; updated_at: string }>;
      proposal_versions: Table<{ org_id: string; proposal_id: string; id: string; version_no: number; revision: number; intake: Record<string, unknown>; commercial: Record<string, unknown>; created_by: string; created_at: string; updated_at: string }>;
      proposal_contributors: Table<{ org_id: string; proposal_id: string; user_id: string; first_contributed_at: string; last_contributed_at: string }>;
      supporting_files: Table<{ org_id: string; proposal_id: string; version_id: string; id: string; object_path: string; original_name: string; mime_type: string; byte_size: number; state: string; extracted_text: string | null; extraction_error: string | null; created_by: string; created_at: string; updated_at: string }>;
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
    };
    Enums: { membership_role: MembershipRole; membership_status: MembershipStatus; proposal_status: ProposalStatus };
    CompositeTypes: Record<string, never>;
  };
};
