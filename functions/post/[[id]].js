// Leafrown post link preview — for Discord and other link readers.
// Discord reads the meta tags on this address. Browser visitors go to the app.
/* global Response */

const EMBED_COLOR = "#2b2d31";

function escHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function embedPage({ title, description, image, appUrl }) {
  const t = escHtml(title);
  const d = escHtml(description);
  const metas = [
    '<meta property="og:type" content="article" />',
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${d}" />`,
    `<meta property="og:url" content="${escHtml(appUrl)}" />`,
    `<meta name="theme-color" content="${EMBED_COLOR}" />`,
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${d}" />`,
  ];
  if (image) {
    metas.push(`<meta property="og:image" content="${escHtml(image)}" />`);
    metas.push('<meta name="twitter:card" content="summary_large_image" />');
    metas.push(`<meta name="twitter:image" content="${escHtml(image)}" />`);
  } else {
    metas.push('<meta name="twitter:card" content="summary" />');
  }
  const bodyImage = image
    ? `<p><img src="${escHtml(image)}" alt="" style="max-width:560px;width:100%;border-radius:12px"></p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${t}</title>
${metas.join("\n")}
<style>body{font-family:system-ui,sans-serif;margin:24px;line-height:1.5;background:${EMBED_COLOR};color:#fff}a{color:#fff}</style>
</head>
<body>
<h1>${t}</h1>
<p>${d}</p>
${bodyImage}
<p><a href="${escHtml(appUrl)}">Open on Leafrown</a></p>
<script>location.replace(${JSON.stringify(appUrl)});</script>
</body>
</html>
`;
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const origin = url.origin;
  const postId = String(params.id || "");
  const source = url.searchParams.get("source") || "link";
  const appUrl = origin + "/#/post/" + encodeURIComponent(postId) + "?source=" + encodeURIComponent(source);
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

  if (!env.DB || !postId) {
    return html(
      embedPage({
        title: "Leafrown",
        description: "Leafrown - a small place to share posts.",
        image: origin + "/favicon.svg",
        appUrl: origin + "/",
      })
    );
  }

  let row = null;
  try {
    row = await env.DB.prepare(
      `SELECT p.caption, (p.image IS NOT NULL) AS hasImage,
              u.name AS authorName, u.username
         FROM posts p JOIN users u ON u.id = p.user_id
         LEFT JOIN user_settings s ON s.user_id = u.id
        WHERE p.id = ?`
    )
      .bind(postId)
      .first();
  } catch (err) {
    row = null;
  }

  if (!row) {
    return html(
      embedPage({
        title: "Leafrown",
        description: "Leafrown - a small place to share posts.",
        image: origin + "/favicon.svg",
        appUrl: origin + "/",
      })
    );
  }

  const author = row.authorName || row.username || "Someone";
  const caption = String(row.caption || "").trim();
  const title = `${author} on Leafrown`;
  const description = caption ? caption.slice(0, 200) : `${author} shared a post on Leafrown.`;
  const image = row.hasImage
    ? origin + "/api/posts/" + encodeURIComponent(postId) + "/image"
    : origin + "/favicon.svg";

  return html(embedPage({ title, description, image, appUrl }));
}
