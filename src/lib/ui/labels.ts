export function roleLabel(role: string): string {
  switch (role) {
    case "sales_rep": return "Sales Rep";
    case "manager": return "Sales Manager";
    case "admin": return "Administrator";
    case "owner": return "Organization Owner";
    default: return role;
  }
}
