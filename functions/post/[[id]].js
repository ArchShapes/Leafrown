// Leafrown post link preview — for Discord and other link readers.
// Discord reads the meta tags on this address. Browser visitors go to the app.
/* global Response */

const EMBED_COLOR = "#2b2d31";

/* Blocked words become stars in the embed too, one star per letter.
   The same list and the same folding as the app, so a word that is
   hidden on the site is hidden here as well. */
const PROFANITY_WORDS = new Set([
  "fuck","fucked","fucker","fucking","motherfucker","motherfuckers","fucktard","clusterfuck",
  "shit","shitty","bullshit","shithead","dipshit","horseshit",
  "bitch","bitches","bitchy","asshole","assholes","bastard","bastards","damn","damned","goddamn","goddamned",
  "hell","cunt","cunts","whore","whores","slut","sluts","dick","dicks","cock","cocks",
  "pussy","nigger","niggers","nigga","niggas","faggot","faggots","ass","arse","porn","dildo",
  "wanker","twat","prick","bollocks","dumbass","jackass","smartass","skank",
  "retard","retarded","rape","rapist","pedophile","pedo","tranny","dyke","kike","spic","chink","gook",
  "hoe","hoes",
]);
const PROFANITY_STEMS = ["fuck", "shit", "bitch", "cunt", "nigg", "fagg"];
const LETTER_LOOKALIKES = {
  "\u0430":"a","\u0435":"e","\u043e":"o","\u0440":"p","\u0441":"c","\u0443":"y","\u0445":"x","\u0456":"i","\u0455":"s",
  "\u0458":"j","\u0501":"d","\u0261":"g","\u04bb":"h","\u04cf":"l","\u03bd":"v","\u03b1":"a","\u03bf":"o","\u03b9":"i",
  "\u03ba":"k","\u03c1":"p","\u03c4":"t","\u03c5":"u","\u03bc":"u","\u00b5":"u","\u0251":"a","\u1d00":"a","\u028f":"y",
  "\u222a":"u","\u03bc":"u","\u00b5":"u","\u0251":"a",
};
function foldLetters(text) {
  return String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, "")
    .toLowerCase()
    .replace(/[^\x00-\x7f]/g, (ch) => LETTER_LOOKALIKES[ch] || ch);
}
function swearKey(token) {
  return foldLetters(token).replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e")
    .replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t").replace(/@/g, "a").replace(/\$/g, "s");
}
function isBlockedWord(word) {
  const key = swearKey(word);
  if (PROFANITY_WORDS.has(key)) return true;
  return PROFANITY_STEMS.some((stem) => key.includes(stem));
}
function censorText(text) {
  if (!text) return "";
  return String(text).split(/(\s+)/).map((part) => {
    if (!part) return part;
    const m = part.match(/^([^\p{L}\p{N}@$]*)([\p{L}\p{N}@$]+)([^\p{L}\p{N}@$]*)$/u);
    if (m && isBlockedWord(m[2])) return m[1] + "*".repeat(m[2].length) + m[3];
    return part;
  }).join("");
}

function escHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function embedPage({ title, description, image, appUrl, imageIsPhoto }) {
  const t = escHtml(title);
  const d = escHtml(description);
  const metas = [
    '<meta property="og:site_name" content="Leafrown" />',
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
    metas.push(imageIsPhoto
      ? '<meta name="twitter:card" content="summary_large_image" />'
      : '<meta name="twitter:card" content="summary" />');
    metas.push(`<meta name="twitter:image" content="${escHtml(image)}" />`);
  } else {
    metas.push('<meta name="twitter:card" content="summary" />');
  }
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
<p>Opening <a href="${escHtml(appUrl)}">this post on Leafrown</a>...</p>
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
        image: origin + "/og-default.png",
        appUrl: origin + "/",
        imageIsPhoto: false,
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
        image: origin + "/og-default.png",
        appUrl: origin + "/",
        imageIsPhoto: false,
      })
    );
  }

  const author = censorText(row.authorName || row.username || "Someone");
  const caption = censorText(String(row.caption || "").trim());
  const title = `${author} on Leafrown`;
  const description = caption ? caption.slice(0, 200) : `${author} shared a post on Leafrown.`;
  const hasPhoto = !!row.hasImage;
  const image = hasPhoto
    ? origin + "/api/posts/" + encodeURIComponent(postId) + "/image"
    : origin + "/og-default.png";

  return html(embedPage({ title, description, image, appUrl, imageIsPhoto: hasPhoto }));
}
