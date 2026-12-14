// Serves the app shell for clean in-app paths (no /#).
// Root catch-all: functions/[[catchall]].js matches every unmatched path.
// Specific handlers (/api/*, /post/*) still win over this file.
export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  let path = url.pathname;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);

  // API, share-link and static-file requests keep their own handlers.
  if (path.startsWith("/api/") || path.startsWith("/post/")) return context.next();
  if (/\.[a-z0-9]+$/i.test(path)) return context.next();

  const APP_PATHS = ["/", "/global", "/discussions", "/home", "/create", "/feedback", "/settings", "/notifications", "/search", "/friends", "/reset-password", "/dms"];
  const isAppPath = APP_PATHS.includes(path) || path.startsWith("/dm/") || path.startsWith("/u/") || path.startsWith("/discussion/");
  if (!isAppPath) return context.next();

  // Serve the shell without a redirect, so the clean URL stays in the bar.
  // Fetching /200.html (excluded in _routes.json) serves the static file;
  // a _redirects rewrite to /200.html would 308 to /200, which is why this exists.
  const shellUrl = new URL("/200.html", url.origin);
  const res = await fetch(shellUrl.toString(), { headers: { accept: "text/html" } });
  const body = await res.text();
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    },
  });
}
