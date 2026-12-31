// Leafrown post link preview — for Discord and other link readers.
// Discord reads the meta tags on this address. Browser visitors go to the app.
/* global Response */

const EMBED_COLOR = "#2b2d31";

/* Badge lists match the app. Staff and verified changes from the terminal win. */
const STAFF_NAMES = ["archshapes", "zolgomoth", "nobubble"];
const VERIFIED_NAMES = ["bjeoui", "leafrown", "absolutenews"];

async function badgeAccess(env) {
  const read = async (table) => {
    const grants = new Set();
    const removed = new Set();
    const rows = await env.DB.prepare("SELECT username, allowed FROM " + table).all().catch(() => ({ results: [] }));
    for (const row of rows.results || []) {
      const name = String(row.username || "").toLowerCase();
      if (!name) continue;
      if (row.allowed) grants.add(name);
      else removed.add(name);
    }
    return { grants, removed };
  };
  const [staff, verified] = await Promise.all([read("staff_access"), read("verified_access")]);
  return { staff, verified };
}

/* New videos live in Neon Postgres. Old ones stay in the D1 video databases. */
async function neonVideoInfo(env, postId) {
  if (!env.NEON_DATABASE_URL) return null;
  try {
    const parsed = new URL(env.NEON_DATABASE_URL);
    const res = await fetch("https://" + parsed.hostname + "/sql", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Neon-Connection-String": String(env.NEON_DATABASE_URL),
        "Neon-Raw-Text-Output": "true",
        "Neon-Array-Mode": "false",
      },
      body: JSON.stringify({
        query: "SELECT header, thumb FROM leafrown_post_videos WHERE post_id = $1",
        params: [postId],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const row = data && data.rows ? data.rows[0] : null;
    if (!row) return null;
    const m = /^data:(video\/[a-z0-9.+-]+);/i.exec(String(row.header || "").slice(0, 80));
    return {
      mime: m && /^video\/(mp4|webm|quicktime)$/i.test(m[1]) ? m[1].toLowerCase() : "",
      hasThumb: /^data:image\/(jpeg|png);base64,/.test(String(row.thumb || "")),
    };
  } catch (err) {
    return null;
  }
}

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

function embedPage({ title, description, image, appUrl, imageIsPhoto, video, videoType }) {
  const t = escHtml(title);
  const d = escHtml(description);
  const metas = [
    `<meta property="og:type" content="${video ? "video.other" : "article"}" />`,
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${d}" />`,
    `<meta property="og:url" content="${escHtml(appUrl)}" />`,
    `<meta name="theme-color" content="${EMBED_COLOR}" />`,
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${d}" />`,
  ];
  // A direct file URL plus its type lets Discord play the clip inline, like YouTube.
  if (video) {
    metas.push(`<meta property="og:video" content="${escHtml(video)}" />`);
    metas.push(`<meta property="og:video:url" content="${escHtml(video)}" />`);
    metas.push(`<meta property="og:video:secure_url" content="${escHtml(video)}" />`);
    metas.push(`<meta property="og:video:type" content="${escHtml(videoType)}" />`);
    metas.push(`<meta name="twitter:player:stream" content="${escHtml(video)}" />`);
    metas.push(`<meta name="twitter:player:stream:content_type" content="${escHtml(videoType)}" />`);
  }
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
<p>ㅤ</p>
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
        image: "",
        appUrl: origin + "/",
        imageIsPhoto: false,
      })
    );
  }

  let row = null;
  try {
    row = await env.DB.prepare(
      `SELECT p.caption, (p.image IS NOT NULL) AS hasImage, p.video AS hasVideo,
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
        image: "",
        appUrl: origin + "/",
        imageIsPhoto: false,
      })
    );
  }

  const caption = censorText(String(row.caption || "").trim());
  const title = "Leafrown";
  const username = String(row.username || "").trim();
  const names = [username.toLowerCase(), String(row.authorName || "").trim().toLowerCase()].filter(Boolean);
  const access = await badgeAccess(env);
  const staff = names.includes("archshapes") || (names.length > 0 && !names.some((n) => access.staff.removed.has(n)) && names.some((n) => access.staff.grants.has(n) || STAFF_NAMES.includes(n)));
  const verified = names.length > 0 && !names.some((n) => access.verified.removed.has(n)) && names.some((n) => access.verified.grants.has(n) || VERIFIED_NAMES.includes(n));
  const badge = staff ? " \u2692\ufe0f" : verified ? " \u2714\ufe0f" : "";
  const parts = [];
  if (caption) parts.push(caption.slice(0, 200));
  if (username) parts.push("-# Post by @" + username + badge);
  const description = parts.join("\n") || "Leafrown - a small place to share posts.";
  const hasPhoto = !!row.hasImage;
  let videoMime = "";
  let hasThumb = false;
  if (row.hasVideo) {
    // First look in Neon, then in the older D1 video databases.
    const fromNeon = await neonVideoInfo(env, postId);
    if (fromNeon) {
      videoMime = fromNeon.mime;
      hasThumb = fromNeon.hasThumb;
    }
    for (const key of ["VIDEOS", "VIDEOS2", "VIDEOS3", "VIDEOS4", "VIDEOS5"]) {
      const db = env[key];
      if (!db || videoMime) continue;
      try {
        const vrow = await db.prepare("SELECT video, thumb FROM post_videos WHERE post_id = ?").bind(postId).first();
        const m = vrow && /^data:(video\/[a-z0-9.+-]+);/i.exec(String(vrow.video || "").slice(0, 80));
        if (m && /^video\/(mp4|webm|quicktime)$/i.test(m[1])) videoMime = m[1].toLowerCase();
        if (vrow) hasThumb = /^data:image\/(jpeg|png);base64,/.test(String(vrow.thumb || ""));
      } catch (err) {
        // Before the thumb column exists, fall back to the older query.
        try {
          const vrow = await db.prepare("SELECT video FROM post_videos WHERE post_id = ?").bind(postId).first();
          const m = vrow && /^data:(video\/[a-z0-9.+-]+);/i.exec(String(vrow.video || "").slice(0, 80));
          if (m && /^video\/(mp4|webm|quicktime)$/i.test(m[1])) videoMime = m[1].toLowerCase();
        } catch (err2) {
          videoMime = videoMime || "";
        }
      }
    }
  }
  // Give the file a video extension. Discord reads the format from the link.
  const videoExt = videoMime === "video/webm" ? "webm" : videoMime === "video/quicktime" ? "mov" : "mp4";
  const video = videoMime ? origin + "/api/posts/" + encodeURIComponent(postId) + "/video." + videoExt : "";
  // Show the real video frame as the poster. Use the app icon only when no frame exists yet.
  const image = hasPhoto
    ? origin + "/api/posts/" + encodeURIComponent(postId) + "/image"
    : (video && hasThumb
      ? origin + "/api/posts/" + encodeURIComponent(postId) + "/thumb"
      : (video ? origin + "/icon-512.png" : ""));

  return html(embedPage({ title, description, image, appUrl, imageIsPhoto: hasPhoto || (!!video && hasThumb), video, videoType: videoMime }));
}
