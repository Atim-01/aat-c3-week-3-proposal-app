export type DashboardMetricIcon = "draft" | "review" | "changes" | "approved" | "awaiting" | "members" | "invitations";

export type DashboardMetric = {
  key: string;
  label: string;
  icon: DashboardMetricIcon;
  scope: "personal" | "team";
};

const roleMetrics: Record<string, DashboardMetric[]> = {
  sales_rep: [
    { key: "my_active_drafts", label: "My active drafts", icon: "draft", scope: "personal" },
    { key: "my_in_review", label: "My proposals in review", icon: "review", scope: "personal" },
    { key: "my_changes_requested", label: "Changes requested", icon: "changes", scope: "personal" },
    { key: "my_approved", label: "My approved proposals", icon: "approved", scope: "personal" },
  ],
  manager: [
    { key: "awaiting_my_review", label: "Awaiting my review", icon: "awaiting", scope: "personal" },
    { key: "my_active_drafts", label: "My active drafts", icon: "draft", scope: "personal" },
    { key: "org_active_drafts", label: "Team active drafts", icon: "draft", scope: "team" },
    { key: "org_in_review", label: "Team proposals in review", icon: "review", scope: "team" },
  ],
  admin: [
    { key: "org_active_drafts", label: "Team active drafts", icon: "draft", scope: "team" },
    { key: "org_in_review", label: "Team proposals in review", icon: "review", scope: "team" },
    { key: "org_approved", label: "Team approved proposals", icon: "approved", scope: "team" },
    { key: "active_members", label: "Team members", icon: "members", scope: "team" },
  ],
  owner: [
    { key: "awaiting_my_review", label: "Awaiting my review", icon: "awaiting", scope: "personal" },
    { key: "org_active_drafts", label: "Team active drafts", icon: "draft", scope: "team" },
    { key: "org_changes_requested", label: "Team changes requested", icon: "changes", scope: "team" },
    { key: "pending_invitations", label: "Open invitations", icon: "invitations", scope: "team" },
  ],
};

export function dashboardMetricsForRole(role: string): DashboardMetric[] {
  return roleMetrics[role] ?? [];
}

export function visibleDashboardMetrics(role: string, stats: Record<string, number> | null): Array<DashboardMetric & { value: number }> {
  if (!stats) return [];
  return dashboardMetricsForRole(role).map((metric) => ({ ...metric, value: Number(stats[metric.key] ?? 0) }));
}
