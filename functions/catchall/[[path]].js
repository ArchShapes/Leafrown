// Serves the app shell for clean in-app paths. Only for browser page loads.
// The shell is a static file, so no database is needed here.
export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const path = url.pathname;

  // API and image requests keep their own handlers.
  if (path.startsWith("/api/") || path.startsWith("/post/")) return context.next();

  // Static files (js, css, images, fonts) keep working.
  if (/\.[a-z0-9]+$/i.test(path)) return context.next();

  const APP_PATHS = ["/", "/global", "/discussions", "/home", "/create", "/feedback", "/settings", "/notifications", "/search", "/friends", "/reset-password", "/dms"];
  const isAppPath = APP_PATHS.includes(path) || path.startsWith("/dm/") || path.startsWith("/u/") || path.startsWith("/discussion/") || path.startsWith("/catchall/");
  if (!isAppPath) return context.next();

  // Serve the shell without a redirect, so the clean URL stays in the bar.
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
