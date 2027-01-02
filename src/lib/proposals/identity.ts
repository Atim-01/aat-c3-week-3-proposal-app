export function resolvedClientContactName(input: { intakeContact?: string; clientContact?: string; companyName?: string }): string {
  const intake = String(input.intakeContact ?? "").trim();
  const client = String(input.clientContact ?? "").trim();
  const company = String(input.companyName ?? "").trim();
  if (intake && (!company || intake.localeCompare(company, undefined, { sensitivity: "accent" }) !== 0)) return intake;
  if (client) return client;
  return intake;
}

export function resolvedSalespersonName(input: { intakeName?: string; profileName?: string; email?: string }): string {
  const intake = String(input.intakeName ?? "").trim();
  if (intake) return intake;
  const profile = String(input.profileName ?? "").trim();
  if (profile) return profile;
  return String(input.email ?? "").trim();
}

export function shouldPrefillClientContact(input: { intakeContact?: string; clientContact?: string; companyName?: string }): boolean {
  const intake = String(input.intakeContact ?? "").trim();
  const client = String(input.clientContact ?? "").trim();
  const company = String(input.companyName ?? "").trim();
  if (!client) return false;
  if (!intake) return true;
  return Boolean(company) && intake.localeCompare(company, undefined, { sensitivity: "accent" }) === 0 && client.localeCompare(company, undefined, { sensitivity: "accent" }) !== 0;
}
