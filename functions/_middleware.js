// Cloudflare Pages middleware.
// Discord reads theme-color as the embed color. Browsers still get the
// page color from the static HTML/JS, so only Discordbot gets the gray.
/* global Response */

import { EMBED_COLOR } from "./_lib/embed.js";

export async function onRequest(context) {
  const ua = context.request.headers.get("user-agent") || "";
  if (!/discordbot/i.test(ua)) return context.next();

  const url = new URL(context.request.url);
  const path = url.pathname;
  // Let the per-post and per-discussion functions build their own embeds,
  // but do not let Cloudflare cache the old tags for bots.
  if (path.startsWith("/post/") || path.startsWith("/discussion/")) {
    const response = await context.next();
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  // Leave API and non-HTML assets alone.
  if (path.startsWith("/api/") || (/\.[a-z0-9]+$/i.test(path) && !/\.html?$/i.test(path))) {
    return context.next();
  }

  // For HTML pages fetched directly (200.html, 404.html, index.html, ...),
  // rewrite the theme-color meta to the embed color for Discord bots.
  if (/\.html?$/i.test(path)) {
    const response = await context.next();
    const contentType = response.headers.get("content-type") || "";
    if (!/text\/html/i.test(contentType)) return response;
    const text = await response.text();
    const rewritten = text
      .replace(/<meta\s+name=["']theme-color["']\s+content=["'][^"']*["']/gi, `<meta name="theme-color" content="${EMBED_COLOR}"`)
      .replace(/<meta\s+content=["'][^"']*["']\s+name=["']theme-color["']/gi, `<meta content="${EMBED_COLOR}" name="theme-color"`);
    const headers = new Headers(response.headers);
    headers.set("content-type", "text/html; charset=utf-8");
    headers.set("cache-control", "no-store");
    return new Response(rewritten, { status: response.status, statusText: response.statusText, headers });
  }

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Leafrown</title>
<meta name="description" content="a small place to share posts." />
<meta property="og:type" content="website" />
<meta property="og:title" content="Leafrown" />
<meta property="og:description" content="a small place to share posts." />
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
      "cache-control": "no-store",
    },
  });
}
