// Cloudflare Pages middleware.
// Discord reads theme-color as the embed color. Browsers still get the
// page color from the static HTML/JS, so only Discordbot gets the gray.
/* global Response */

const EMBED_COLOR = "#6E7377";

export async function onRequest(context) {
  const ua = context.request.headers.get("user-agent") || "";
  if (!/discordbot/i.test(ua)) return context.next();

  const url = new URL(context.request.url);
  const path = url.pathname;
  // Let the per-post and per-discussion functions build their own embeds.
  if (path.startsWith("/post/") || path.startsWith("/discussion/")) {
    return context.next();
  }
  // Leave API and static assets alone.
  if (path.startsWith("/api/") || /\.[a-z0-9]+$/i.test(path)) {
    return context.next();
  }

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Leafrown</title>
<meta property="og:site_name" content="Leafrown" />
<meta name="description" content="Leafrown - a small place to share posts." />
<meta property="og:type" content="website" />
<meta property="og:title" content="Leafrown" />
<meta property="og:description" content="Leafrown - a small place to share posts." />
<meta property="og:url" content="${url.origin}/" />
<meta name="theme-color" content="${EMBED_COLOR}" />
<meta name="twitter:card" content="summary" />
</head>
<body></body>
</html>
`;
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}
