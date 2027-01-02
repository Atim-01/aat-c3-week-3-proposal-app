import type { NextRequest } from "next/server";
import type { RequestHandler } from "inngest/next";
import { serve } from "inngest/next";
import { inngest, resolveInngestSigningKey } from "@/lib/inngest/client";
import { proposalGenerationFunctions } from "@/lib/inngest/functions";

export const runtime = "nodejs";
export const maxDuration = 120;

const handlers = serve({ client: inngest, functions: proposalGenerationFunctions });
function configurationFailure() {
  if (process.env.NODE_ENV !== "production") return null;
  if (process.env.INNGEST_DEV) return "INNGEST_DEV cannot be enabled in production.";
  if (!resolveInngestSigningKey()) return "The signed Inngest endpoint is not configured.";
  return null;
}

async function signedHandler(handler: RequestHandler, request: NextRequest, context: unknown) {
  const failure = configurationFailure();
  if (failure) return new Response(failure, { status: 503, headers: { "Cache-Control": "no-store" } });
  return handler(request, context);
}

export const GET: RequestHandler = (request, context) => signedHandler(handlers.GET, request, context);
export const POST: RequestHandler = (request, context) => signedHandler(handlers.POST, request, context);
export const PUT: RequestHandler = (request, context) => signedHandler(handlers.PUT, request, context);
