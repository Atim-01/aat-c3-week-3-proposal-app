export function requestAppOrigin(request: Request, configuredOrigin = process.env.APP_URL): string | null {
  try {
    const configured = configuredOrigin?.trim();
    if (configured) {
      const url = new URL(configured);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
      return url.origin;
    }
    const requestUrl = new URL(request.url);
    const host = request.headers.get("host");
    return host ? new URL(`${requestUrl.protocol}//${host}`).origin : requestUrl.origin;
  } catch { return null; }
}

export function appUrl(path: string, request: Request, configuredOrigin = process.env.APP_URL): string | null {
  const origin = requestAppOrigin(request, configuredOrigin);
  if (!origin) return null;
  try {
    const url = new URL(path, origin);
    return url.origin === origin ? url.toString() : null;
  } catch { return null; }
}

export function requestOriginAllowed(request: Request, configuredOrigin = process.env.APP_URL): boolean {
  const origin = request.headers.get("origin");
  const expected = requestAppOrigin(request, configuredOrigin);
  if (!origin || !expected) return false;
  try { return new URL(origin).origin === expected; } catch { return false; }
}
