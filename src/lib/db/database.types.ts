export type MembershipRole = "owner" | "admin" | "manager" | "sales_rep";
export type MembershipStatus = "active" | "deactivated";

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
    };
    Enums: { membership_role: MembershipRole; membership_status: MembershipStatus };
    CompositeTypes: Record<string, never>;
  };
};
