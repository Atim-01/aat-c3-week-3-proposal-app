export function dashboardErrorResponse(code?: string) {
  return code === "42501"
    ? { status: 403, error: "You don't have access to these workspace statistics." }
    : { status: 503, error: "Workspace statistics are temporarily unavailable." };
}
