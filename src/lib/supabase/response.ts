import { NextResponse } from "next/server";

export function privateJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
}

export function requestOrigin(request: Request) {
  try {
    const configuredOrigin = process.env.APP_URL?.trim();
    if (configuredOrigin) {
      const configuredUrl = new URL(configuredOrigin);
      if (!["http:", "https:"].includes(configuredUrl.protocol) || configuredUrl.username || configuredUrl.password) return null;
      return configuredUrl.origin;
    }
    const requestUrl = new URL(request.url);
    const host = request.headers.get("host");
    return host ? new URL(`${requestUrl.protocol}//${host}`).origin : requestUrl.origin;
  } catch { return null; }
}

export function originAllowed(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const expectedOrigin = requestOrigin(request);
  if (!expectedOrigin) return false;
  try { return new URL(origin).origin === expectedOrigin; } catch { return false; }
}

export async function readJson(request: Request) {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 16_384) throw new Error("Request too large");
  return request.json();
}
