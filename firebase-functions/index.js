// Firebase Hosting cannot rewrite to an external URL directly.
// This function proxies /api, /post and /discussion to Cloudflare Pages.
// The database, media and secrets stay in Cloudflare.
const { Readable } = require("node:stream");
const { onRequest } = require("firebase-functions/v2/https");

const UPSTREAM = "https://leafrown.pages.dev";
const PUBLIC_HOSTS = new Set(["leafrown.web.app", "leafrown.pages.dev"]);
const SKIP_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "x-forwarded-host",
  "x-forwarded-proto",
]);
const SKIP_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
]);
const PUBLIC_ORIGINS = new Set(["https://leafrown.web.app", "https://leafrown.pages.dev"]);

/* Keep the real visitor IP in X-Forwarded-For for Cloudflare. Cloudflare's
   own CF-Connecting-IP sees this function, so the Pages API can use the first
   address only when it trusts the proxy. */
function visitorIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  if (forwarded) return forwarded;
  return String(req.ip || req.socket?.remoteAddress || "").trim();
}

exports.pagesProxy = onRequest({ region: "us-central1" }, async (req, res) => {
  const requestedHost = String(req.headers.host || "").split(",")[0].trim().toLowerCase();
  const publicHost = PUBLIC_HOSTS.has(requestedHost) ? requestedHost : "leafrown.web.app";
  const target = new URL(req.originalUrl || req.url || "/", UPSTREAM);
  if (target.origin !== UPSTREAM) {
    res.status(400).json({ error: "Bad path." });
    return;
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue;
    const lower = key.toLowerCase();
    if (SKIP_REQUEST_HEADERS.has(lower)) continue;
    headers.set(lower, Array.isArray(value) ? value.join(", ") : String(value));
  }
  headers.set("x-forwarded-host", publicHost);
  headers.set("x-forwarded-proto", "https");
  const ip = visitorIp(req);
  if (ip) {
    headers.set("x-forwarded-for", ip);
    headers.set("x-leafrown-client-ip", ip);
  }
  if (process.env.PROXY_SECRET) headers.set("x-leafrown-proxy-secret", process.env.PROXY_SECRET);

  const origin = req.headers.origin;
  if (origin && PUBLIC_ORIGINS.has(origin)) headers.set("origin", origin);

  let body;
  if (!["GET", "HEAD"].includes(req.method || "GET")) {
    if (Buffer.isBuffer(req.rawBody)) body = req.rawBody;
    else if (typeof req.rawBody === "string") body = Buffer.from(req.rawBody);
    else if (typeof req.body === "string" || Buffer.isBuffer(req.body)) body = req.body;
    else if (req.body !== undefined) body = JSON.stringify(req.body);
  }

  try {
    const upstream = await fetch(target.href, {
      method: req.method || "GET",
      headers,
      body,
      redirect: "manual",
    });

    res.status(upstream.status);
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (SKIP_RESPONSE_HEADERS.has(lower) || lower === "set-cookie") return;
      res.setHeader(key, value);
    });
    const cookies = typeof upstream.headers.getSetCookie === "function"
      ? upstream.headers.getSetCookie()
      : [];
    if (cookies.length) res.setHeader("set-cookie", cookies);
    else {
      const cookie = upstream.headers.get("set-cookie");
      if (cookie) res.setHeader("set-cookie", cookie);
    }

    if (!upstream.body || req.method === "HEAD") {
      res.end();
      return;
    }
    Readable.fromWeb(upstream.body).on("error", () => res.end()).pipe(res);
  } catch (err) {
    console.error("pagesProxy failed", err && err.message);
    res.status(502).json({ error: "The server had a problem." });
  }
});
