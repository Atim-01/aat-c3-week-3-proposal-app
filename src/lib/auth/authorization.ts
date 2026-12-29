import type { MembershipRole } from "@/lib/db/database.types";

export function canManageTeam(role: MembershipRole) { return role === "owner" || role === "admin"; }
export function canSell(role: MembershipRole) { return role === "owner" || role === "admin" || role === "manager" || role === "sales_rep"; }
export function canReview(role: MembershipRole, isCreatorOrContributor: boolean) {
  return (role === "owner" || role === "manager") && !isCreatorOrContributor;
}
