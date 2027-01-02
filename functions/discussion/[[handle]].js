// Leafrown discussion link preview — for Discord and other link readers.
// Discord reads the meta tags on this address. Browser visitors go to the app.
/* global Response */
import { censorText, escHtml } from "../_lib/censor.js";
import { EMBED_COLOR } from "../_lib/embed.js";
import { publicOrigin } from "../_lib/origin.js";

function embedPage({ title, description, appUrl }) {
  const t = escHtml(title);
  const d = escHtml(description);
  const metas = [
    `<meta property="og:type" content="article" />`,
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${d}" />`,
    `<meta property="og:url" content="${escHtml(appUrl)}" />`,
    `<meta name="theme-color" content="${EMBED_COLOR}" />`,
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${d}" />`,
    `<meta name="twitter:card" content="summary" />`,
  ];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${t}</title>
<meta http-equiv="refresh" content="0;url=${escHtml(appUrl)}" />
${metas.join("\n")}
<style>body{font-family:system-ui,sans-serif;margin:24px;line-height:1.5;background:${EMBED_COLOR};color:#fff}a{color:#fff}</style>
</head>
<body>
<p>ㅤ</p>
<script>location.replace(${JSON.stringify(appUrl)});</script>
</body>
</html>
`;
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const origin = publicOrigin(request, url);
  const handle = String(params.handle || "").trim();
  const appUrl = origin + "/#/discussion/" + encodeURIComponent(handle);
  const html = (body, status = 200) =>
    new Response(body, {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=300",
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
      },
    });

  if (!env.DB || !handle) {
    return html(
      embedPage({
        title: "Leafrown",
        description: "a small place to share posts.",
        appUrl: origin + "/",
      })
    );
  }

  let row = null;
  try {
    row = await env.DB.prepare(
      "SELECT name, description, handle FROM discussions WHERE handle = ? OR id = ?"
    )
      .bind(handle.toLowerCase(), handle)
      .first();
  } catch (err) {
    row = null;
  }

  if (!row) {
    return html(
      embedPage({
        title: "Leafrown",
        description: "a small place to share posts.",
        appUrl: origin + "/",
      })
    );
  }

  const name = String(row.name || row.handle || "Discussion").trim();
  const descriptionRaw = censorText(String(row.description || "").trim());
  const handleValue = String(row.handle || handle).trim();
  const parts = [];
  if (descriptionRaw) parts.push(descriptionRaw.slice(0, 200));
  parts.push("Discussion @" + handleValue);
  const description = parts.join("\n") || "a small place to share posts.";

  return html(embedPage({ title: name, description, appUrl }));
}
