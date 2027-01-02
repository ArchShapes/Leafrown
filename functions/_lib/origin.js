// Public hosts that serve Leafrown. Keep the Cloudflare Pages host and the
// Firebase Hosting host. The API accepts browser writes from either one.
export const PUBLIC_ORIGINS = ["https://leafrown.pages.dev", "https://leafrown.web.app"];
export const PUBLIC_HOSTS = ["leafrown.pages.dev", "leafrown.web.app"];

/* The Firebase proxy sends X-Forwarded-Host so embed pages know the public
   address the visitor used. Only trust hosts on the allow-list. */
export function forwardedHost(request) {
  const raw = request.headers.get("x-forwarded-host") || "";
  const host = raw.split(",")[0].trim().toLowerCase();
  return PUBLIC_HOSTS.includes(host) ? host : "";
}

/* The public origin for links inside an HTML response. */
export function publicOrigin(request, fallbackUrl) {
  const url = fallbackUrl ? new URL(fallbackUrl) : new URL(request.url);
  const host = forwardedHost(request);
  if (host) return "https://" + host;
  return url.origin;
}

export function allowedOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return "";
  try {
    const originUrl = new URL(origin);
    return PUBLIC_ORIGINS.includes(originUrl.origin) ? originUrl.origin : "";
  } catch (err) {
    return "";
  }
}

/* CORS headers for the two public hosts. Other origins get no header. */
export function corsHeaders(request) {
  const origin = allowedOrigin(request);
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Range, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
