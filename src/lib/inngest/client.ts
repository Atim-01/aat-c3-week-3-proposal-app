import "server-only";
import { Inngest } from "inngest";

function firstConfiguredValue(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

export function resolveInngestEventKey(): string | undefined {
  return firstConfiguredValue(process.env.APP_INNGEST_EVENT_KEY, process.env.INNGEST_EVENT_KEY);
}

export function resolveInngestSigningKey(): string | undefined {
  return firstConfiguredValue(process.env.APP_INNGEST_SIGNING_KEY, process.env.INNGEST_SIGNING_KEY);
}

const eventKey = resolveInngestEventKey();
const signingKey = resolveInngestSigningKey();

export const inngest = new Inngest({
  id: "proposal-platform",
  ...(eventKey ? { eventKey } : {}),
  ...(signingKey ? { signingKey } : {}),
});
