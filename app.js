// Leafrown — a small social app.
// Accounts, posts, likes and comments live in Cloudflare D1 (see functions/api).

const APP_VERSION = "17.40";
const TERMS_VERSION = 1;

const EMPTY_DATA = {
  user: null,
  discussions: [],
  users: [],
  posts: [],
  comments: [],
  likes: {},
  dislikes: {},
  commentLikes: {},
  commentDislikes: {},
  following: [],
  friends: [],
  notifications: [],
  feedback: [],
  reports: [],
  ipBans: [],
      settings: { allowComments: true, hideComments: false, filterWords: true, hideFilteredWords: false, allowFriends: true, hideFromSearch: false, desktopNotifications: true, dmNonFriends: true, privateFollowers: false, privateFollowing: false, developerMode: false, socialLinks: false, videoPosts: false, font: "public" },
};
let data = { ...EMPTY_DATA };
let authMode = "in";
let authError = "";
let signupStartedAt = Date.now();
let editingProfile = false;
/* Typed but unsaved edits, so a photo upload does not wipe them. */
let profileDraft = null;
let editingDiscussion = null;
let settingsCategory = ""; // the chosen tab in Settings; empty shows the category list
let draft = { image: null, images: [], gif: null, video: null, videoThumb: null, videoWidth: null, videoHeight: null, videoDuration: null, keepVideo: false, caption: "", tags: "", allowComments: true, allowGifs: true, followersOnly: false, friendsOnly: false, friendsComment: false, asBrand: false };
let editingPostId = null; // the post open in the create form for editing, if any
let editLoadKey = ""; // "id|done" while #/create?edit=<id> loads its post
let editLoadError = ""; // why that edit link could not open
let publishState = null; // {label, pct} while a background post uploads
let publishTimer = 0;
let activeComments = null; // the open comments box, if any
let popPostId = null;
let popCommentId = null;
let lastRouteKey = "";
let userMenuOpen = false;
let userMenuPop = false;
let bootChecked = false; // false until the first login check ends
let loadingData = false; // true while the app loads posts for a signed-in person
/* Posts loading state for the home feed: "idle", "loading", "failed", "ok". */
let postsLoadState = "idle";
let postsLoadMessage = "";
let postsLoadToken = 0;
const SIGNED_IN_KEY = "leafrown-signed-in";
/* "1" signed in, "0" signed out. Saved after the first credential check so
   later visits can paint the app frame without waiting for the network. */
const AUTH_STATE_KEY = "leafrown-auth-state";
const AUTH_TOKEN_KEY = "leafrown-session-token";

function authToken() {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY) || "";
  } catch (err) {
    return "";
  }
}

function setAuthToken(token) {
  try {
    if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch (err) {}
}

function saveAuthState(user) {
  try {
    if (user) {
      localStorage.setItem(SIGNED_IN_KEY, "1");
      localStorage.setItem("leafrown-user", JSON.stringify(user));
      localStorage.setItem(AUTH_STATE_KEY, "1");
    } else {
      localStorage.removeItem(SIGNED_IN_KEY);
      localStorage.removeItem("leafrown-user");
      localStorage.setItem(AUTH_STATE_KEY, "0");
      setAuthToken("");
    }
  } catch (err) {}
}

function savedAuthState() {
  try {
    const value = localStorage.getItem(AUTH_STATE_KEY);
    return value === "1" || value === "0" ? value : null;
  } catch (err) {
    return null;
  }
}


let captchaKey = ""; // Turnstile site key, from /api/config
let captchaChallenge = false; // full-screen captcha gate for spam/weird activity
let captchaToken = ""; // the answer the captcha widget gives
let captchaWidget = null;
let captchaLoading = null;
let captchaPending = null; // while Cloudflare checks, the Sign in click waits here

/* ---------- API ---------- */

/* pages.dev uses relative /api. Firebase Hosting calls the Cloudflare API
   directly. A token in localStorage is the fallback when web.app cannot
   keep the cross-site session cookie. */
const API_HOST = "leafrown.pages.dev";
const API_ORIGIN = "https://" + API_HOST;

function apiBase() {
  return location.hostname.toLowerCase() === API_HOST ? "" : API_ORIGIN;
}

function apiEndpoint(path) {
  return apiBase() + "/api" + path;
}

function apiCredentials() {
  return apiBase() ? "include" : "same-origin";
}

function withAuthHeaders(headers) {
  const out = { ...(headers || {}) };
  if (apiBase()) {
    const token = authToken();
    if (token) out.Authorization = "Bearer " + token;
  }
  return out;
}

/* Server media URLs are relative /api paths. On web.app they must point at
   pages.dev. The private discussion logo also carries the session token,
   because an <img> tag cannot send the Authorization header. */
function normalizeApiPayload(value) {
  if (typeof value === "string") {
    if (!apiBase() || !value.startsWith("/api/")) return value;
    let out = apiBase() + value;
    const token = authToken();
    if (token && /^\/api\/discussions\/[^/]+\/logo(?:\?|$)/.test(value)) {
      out += (out.includes("?") ? "&" : "?") + "lf_token=" + encodeURIComponent(token);
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = normalizeApiPayload(value[i]);
    return value;
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) value[key] = normalizeApiPayload(value[key]);
  }
  return value;
}

function prepareApiPayload(payload) {
  if (payload && typeof payload === "object") {
    if (apiBase() && typeof payload.token === "string") {
      setAuthToken(payload.token);
      delete payload.token;
    }
    normalizeApiPayload(payload);
  }
  return payload;
}

async function api(path, options = {}) {
  const { body, timeout, ...rest } = options;
  const controller = timeout ? new AbortController() : null;
  let timer = null;
  if (controller) timer = setTimeout(() => controller.abort(), timeout);
  const headers = withAuthHeaders(body ? { "content-type": "application/json", ...(rest.headers || {}) } : rest.headers);
  let response;
  try {
    response = await fetch(apiEndpoint(path), {
      credentials: apiCredentials(),
      signal: controller ? controller.signal : rest.signal,
      ...rest,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (controller && controller.signal.aborted) throw new Error("Request timed out, check your connection.");
    throw new Error("Cannot reach the server. Check your connection.");
  }
  if (timer) clearTimeout(timer);

  let payload = null;
  try {
    payload = await response.json();
  } catch (err) {
    payload = null;
  }
  payload = prepareApiPayload(payload);
  if (!response.ok) {
    const error = new Error(payload?.error || "Something went wrong. Try again.");
    error.status = response.status;
    if (response.status === 429 || (response.status === 403 && /blocked/i.test(payload?.error || ""))) {
      captchaChallenge = true;
      setTimeout(() => { try { render(); } catch (e) {} }, 0);
    }
    throw error;
  }
  return payload;
}

function preloadFirstGifs() {
  try {
    const urls = [];
    for (const post of data.posts || []) {
      if (post.isGif && post.imageUrl) urls.push(post.imageUrl);
    }
    for (const c of data.comments || []) {
      if (c.gifUrl) urls.push(c.gifUrl);
    }
    const uniq = [...new Set(urls)];
    // First few get a preload hint. The rest are warmed with a hidden Image
    // so the browser has them ready when they scroll into view. This is
    // gentle: up to 12, and only once per page load.
    uniq.slice(0, 6).forEach((src) => {
      const link = document.createElement("link");
      link.rel = "preload";
      link.as = "image";
      link.href = src;
      document.head.appendChild(link);
    });
    uniq.slice(6, 12).forEach((src) => {
      const im = new Image();
      im.decoding = "async";
      im.src = src;
    });
  } catch (err) { /* preload is only a fast start, never needed */ }
}

async function refresh() {
  const _r = refreshInner();
  _r.then(() => preloadFirstGifs()).catch(() => {});
  return _r;
}

async function refreshInner() {
  try {
    data = (await api("/state", { timeout: 10000 })) || { ...EMPTY_DATA };
    data.posts = uniqueList(data.posts || []);
    applyFont(fontPref());
    saveAuthState(data.user);
  } catch (err) {
    if (err.status === 401) {
      data = { ...EMPTY_DATA };
      saveAuthState(null);
      return;
    }
    throw err;
  }
}

async function reload() {
  /* Update the data in place. No boot screen and no entrance motion, so a
     refresh feels like the server changed the page, not a reload. */
  try {
    await refresh();
    preloadFirstGifs();
  } catch (err) {
    toast(err.message);
  }
  render();
}

/* ---------- helpers ---------- */

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(2)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function spinnerSvg(cls) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "12");
  circle.setAttribute("r", "10");
  circle.setAttribute("pathLength", "100");
  svg.append(circle);
  return svg;
}

/* Icon names used in the app, mapped to Phosphor icon font names. */
const ICON_NAMES = {
  home: "house",
  plus: "plus",
  user: "user",
  heart: "heart",
  comment: "chat-circle",
  bell: "bell",
  users: "users-three",
  globe: "globe",
  hash: "hash",
  gear: "gear",
  check: "check",
  send: "arrow-up",
  mail: "envelope",
  trash: "trash",
  pin: "push-pin",
  x: "x",
  camera: "camera",
  userPlus: "user-plus",
  userMinus: "user-minus",
  userX: "user-circle-minus",
  pencil: "pencil-simple",
  logout: "sign-out",
  reply: "arrow-bend-up-left",
  arrowLeft: "arrow-left",
  share: "export",
  thumbsDown: "thumbs-down",
  thumbsUp: "thumbs-up",
  chevronDown: "caret-down",
  chevronUp: "caret-up",
  chevronRight: "caret-right",
  image: "image",
  video: "video-camera",
  search: "magnifying-glass",
  flag: "flag",
  shield: "shield",
  hammer: "hammer",
  verified: "seal-check",
  ban: "prohibit",
  unban: "check-circle",
  hammers: "gavel",
  monitor: "desktop",
  sun: "sun",
  moon: "moon",
  panelLeft: "sidebar-simple",
  panelRight: "sidebar",
  type: "text-aa",
  clock: "clock",
  layout: "squares-four",
  terminal: "terminal-window",
  filter: "funnel-simple",
  menu: "list",
  info: "info",
  code: "code",
  link: "link",
  twitch: "twitch-logo",
  youtube: "youtube-logo",
  xLogo: "x-logo",
  instagram: "instagram-logo",
  github: "github-logo",
  tiktok: "tiktok-logo",
};

function icon(name) {
  /* The glyph comes from the Phosphor font class, so it never counts as button text. */
  return el("span", { class: "icon ph ph-" + (ICON_NAMES[name] || "circle"), "aria-hidden": "true" });
}

/* Playback preferences shared by every player on the page. Volume and mute
   are saved, so every video (now and later) uses the same state. */
const VP_PREFS = { volume: 1, muted: false, rate: 1 };
const VP_VOLUME_KEY = "leafrown-video-volume";
const VP_VOLUME_SYNC = new Set();
let applyingVpVolume = false;
function loadVpVolume() {
  try {
    const saved = JSON.parse(localStorage.getItem(VP_VOLUME_KEY) || "null");
    if (!saved || typeof saved !== "object") return;
    const volume = Number(saved.volume);
    if (Number.isFinite(volume)) VP_PREFS.volume = Math.min(1, Math.max(0, volume));
    if (typeof saved.muted === "boolean") VP_PREFS.muted = saved.muted;
  } catch (err) {}
}
function saveVpVolume() {
  try { localStorage.setItem(VP_VOLUME_KEY, JSON.stringify({ volume: VP_PREFS.volume, muted: VP_PREFS.muted })); } catch (err) {}
}
/* Copies the shared volume and mute state into every player on the page. */
function broadcastVpVolume() {
  applyingVpVolume = true;
  try {
    for (const sync of [...VP_VOLUME_SYNC]) sync();
  } finally {
    applyingVpVolume = false;
  }
}
loadVpVolume();
const VP_SPEEDS = [1, 1.25, 1.5, 2, 0.5];
// The uploaded clip must be 20 MB or less. A larger source file can still
// be picked, because the browser compresses it before upload.
const VIDEO_MAX_BYTES = 20 * 1024 * 1024;
const VIDEO_SELECT_MAX_BYTES = 150 * 1024 * 1024;

const VP_ICONS = {
  play: { d: "M8 5v14l11-7z", fill: true },
  pause: { d: "M6 5h4v14H6zM14 5h4v14h-4z", fill: true },
  volume: { d: "M11 5L6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14", fill: false },
  muted: { d: "M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6", fill: false },
  fullscreen: { d: "M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3", fill: false },
  exitFullscreen: { d: "M4 14h6m0 0v6m0-6L3 21M20 10h-6m0 0V4m0 6l7-7", fill: false },
  pip: { d: "M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z", fill: false },
  gear: { d: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z", fill: false },
};

function vpIcon(icon) {
  const data = (typeof icon === "string") ? { d: icon, fill: true } : (icon || {});
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", "vp-ico");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", data.d || "");
  if (data.fill) {
    path.setAttribute("fill", "currentColor");
    path.setAttribute("stroke", "none");
  } else {
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.75");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
  }
  svg.append(path);
  return svg;
}

function formatBytes(bytes) {
  return (bytes / 1048576).toFixed(1) + " MB";
}

// Phones often report an empty or wrong MIME type for .mov and .m4v, so normalize it.
function normalizeVideoMime(raw) {
  const m = String(raw || "").toLowerCase().split(";")[0].trim();
  if (m === "video/mp4" || m === "video/x-m4v" || m === "video/m4v") return "video/mp4";
  if (m === "video/webm") return "video/webm";
  if (m === "video/quicktime" || m === "video/mov") return "video/quicktime";
  return "";
}

function videoMimeFor(file) {
  const type = normalizeVideoMime(file && file.type);
  if (type) return type;
  const name = String((file && file.name) || "").toLowerCase();
  if (/\.(mp4|m4v)$/.test(name)) return "video/mp4";
  if (name.endsWith(".webm")) return "video/webm";
  if (name.endsWith(".mov")) return "video/quicktime";
  return null;
}

function videoFileToDataUrl(file, mime) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;,]*/, "data:" + mime));
    reader.onerror = () => reject(new Error("Could not read that video. Try again."));
    reader.readAsDataURL(file);
  });
}

/* Check that a video blob can actually load before we use it. */
function videoCanPlay(src, timeout = 8000) {
  return new Promise((resolve) => {
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.muted = true;
    probe.playsInline = true;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      probe.removeAttribute("src");
      probe.load?.();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeout);
    probe.addEventListener("loadedmetadata", () => finish(true), { once: true });
    probe.addEventListener("error", () => finish(false), { once: true });
    probe.src = src;
  });
}

/* Shrink a video in the browser before it is uploaded, so the server never
   sees the full-size file. Returns the original file if compression is not
   supported, does not help, or produces an unplayable file. */
async function compressVideo(file) {
  if (typeof MediaRecorder === "undefined") return file;
  let url = null;
  let video = null;
  try {
    url = URL.createObjectURL(file);
    video = document.createElement("video");
    video.src = url;
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.style.position = "fixed";
    video.style.left = "-9999px";
    video.style.top = "0";
    video.style.width = "1px";
    video.style.height = "1px";
    document.body.append(video);
    await new Promise((resolve, reject) => {
      const onMeta = () => { cleanup(); resolve(); };
      const onErr = () => { cleanup(); reject(new Error("metadata")); };
      const cleanup = () => {
        video.removeEventListener("loadedmetadata", onMeta);
        video.removeEventListener("error", onErr);
      };
      video.addEventListener("loadedmetadata", onMeta, { once: true });
      video.addEventListener("error", onErr, { once: true });
      setTimeout(() => { cleanup(); resolve(); }, 10000);
    });
    const stream = typeof video.captureStream === "function" ? video.captureStream() : null;
    if (!stream) return file;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const currentBitrate = duration > 0 ? (file.size * 8) / duration : 4000000;
    const targetBitrate = Math.max(500000, Math.min(currentBitrate * 0.5, 2000000));
    const mimeCandidates = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4",
    ];
    const mime = mimeCandidates.find((m) => {
      try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; }
    });
    if (!mime) return file;
    const recorder = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: targetBitrate,
      audioBitsPerSecond: 64000,
    });
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size) chunks.push(event.data);
    };
    const stopped = new Promise((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.start(1000);
    try { await video.play(); } catch (e) {}
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      video.addEventListener("ended", finish, { once: true });
      video.addEventListener("error", finish, { once: true });
      setTimeout(finish, Math.max(15000, (duration + 5) * 1000));
    });
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    const blob = new Blob(chunks, { type: recorder.mimeType || mime });
    if (!blob.size || blob.size >= file.size) return file;
    const checkUrl = URL.createObjectURL(blob);
    const playable = await videoCanPlay(checkUrl);
    URL.revokeObjectURL(checkUrl);
    if (!playable) return file;
    const outMime = videoMimeFor({ name: file.name, type: blob.type }) || videoMimeFor(file) || "video/mp4";
    return new File([blob], file.name, { type: outMime });
  } catch (e) {
    return file;
  } finally {
    try { if (video) { video.pause(); video.removeAttribute("src"); video.load?.(); video.remove(); } } catch (e) {}
    if (url) URL.revokeObjectURL(url);
  }
}

/* Grab one frame as a small JPEG. Discord uses it as the poster image
   in link previews, so a video shows itself instead of the app icon. */
function videoThumbFromSrc(src) {
  return new Promise((resolve) => {
    const probe = document.createElement("video");
    probe.preload = "auto";
    probe.muted = true;
    probe.playsInline = true;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      probe.removeAttribute("src");
      probe.load?.();
      resolve(value || null);
    };
    const timer = setTimeout(() => finish(null), 5000);
    const drawFrame = () => {
      try {
        const vw = probe.videoWidth;
        const vh = probe.videoHeight;
        if (!vw || !vh) return finish(null);
        const w = Math.min(640, vw);
        const h = Math.max(1, Math.round(w * (vh / vw)));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(probe, 0, 0, w, h);
        const out = canvas.toDataURL("image/jpeg", 0.72);
        finish(out.length <= 500000 ? out : null);
      } catch (err) {
        finish(null);
      }
    };
    probe.addEventListener("loadeddata", () => {
      const d = Number.isFinite(probe.duration) ? probe.duration : 0;
      if (d > 0.2) probe.currentTime = Math.min(1, d * 0.1);
      else drawFrame();
    });
    probe.addEventListener("seeked", drawFrame);
    probe.addEventListener("error", () => finish(null));
    probe.src = src;
  });
}

/* Read a video's width, height and duration from its URL. Used to store the
   real shape so the feed can paint the right box before metadata loads. */
function videoMetaFromSrc(src) {
  return new Promise((resolve) => {
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.muted = true;
    probe.playsInline = true;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      probe.removeAttribute("src");
      probe.load?.();
      resolve(value);
    };
    const timer = setTimeout(() => finish({ w: 0, h: 0, duration: 0 }), 8000);
    probe.addEventListener("loadedmetadata", () => {
      let duration = Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 0;
      if (!duration) {
        // MediaRecorder WebM files report Infinity/0 until we seek to the end.
        try { probe.currentTime = 1e101; } catch (e) {}
        const onDur = () => {
          if (Number.isFinite(probe.duration) && probe.duration > 0) {
            duration = probe.duration;
            probe.removeEventListener("durationchange", onDur);
            finish({ w: probe.videoWidth || 0, h: probe.videoHeight || 0, duration });
          }
        };
        probe.addEventListener("durationchange", onDur);
        setTimeout(() => finish({ w: probe.videoWidth || 0, h: probe.videoHeight || 0, duration }), 1500);
        return;
      }
      finish({ w: probe.videoWidth || 0, h: probe.videoHeight || 0, duration });
    }, { once: true });
    probe.addEventListener("error", () => finish({ w: 0, h: 0, duration: 0 }));
    probe.src = src;
  });
}

/* Last known width/height ratio per video URL, so a re-rendered player starts
   at the real shape instead of jumping. */
const VP_RATIOS = new Map();

/* Only one video plays at a time. Ask the live page every time, so new,
   re-rendered or filtered posts also pause each other correctly. */
function pauseOtherVideos(current) {
  for (const other of document.querySelectorAll("video.vp-media")) {
    if (other !== current && !other.paused) other.pause();
  }
}

function videoPlayer(src, meta) {
  meta = meta || {};
  /* Real duration resolved from the clip after metadata loads. Falls back to
     the stored value only when that value is a sensible number. */
  let resolvedDuration = 0;
  const posterSrc = typeof src === "string" ? src.replace(/\/video(\.[a-z0-9]+)?$/, "/thumb") : null;
  const video = el("video", { class: "vp-media", src, poster: posterSrc && posterSrc !== src ? posterSrc : undefined, preload: "auto", muted: true, playsinline: true, "webkit-playsinline": true });
  const bigPlay = el("button", { class: "vp-big", type: "button", "aria-label": "Play video" }, vpIcon(VP_ICONS.play));
  const failRetry = el("button", { class: "vp-fail-retry", type: "button", text: "Try again" });
  const failClose = el("button", { class: "vp-fail-close", type: "button", "aria-label": "Close", text: "\u00d7" });
  const failNote = el("div", { class: "vp-error", hidden: true }, failClose, el("p", { text: "This video could not be played." }), failRetry);
  failClose.addEventListener("click", () => { failNote.hidden = true; });
  failRetry.addEventListener("click", () => {
    failNote.hidden = true;
    bigPlay.hidden = true;
    video.load();
    pauseOtherVideos(video);
    video.play().catch(() => {});
  });
  const playBtn = el("button", { class: "vp-btn", type: "button", "aria-label": "Play" }, vpIcon(VP_ICONS.play));
  const progress = el("input", { class: "vp-progress", type: "range", min: "0", max: "1000", value: "0", step: "1", "aria-label": "Seek" });
  const tip = el("div", { class: "vp-tip", "aria-hidden": "true" });
  const seek = el("div", { class: "vp-seek" }, progress, tip);
  const time = el("span", { class: "vp-time", text: "0:00 / 0:00" });
  const muteBtn = el("button", { class: "vp-btn", type: "button", "aria-label": "Mute" }, vpIcon(VP_ICONS.volume));
  const volume = el("input", { class: "vp-volume", type: "range", min: "0", max: "1", value: "1", step: "0.05", "aria-label": "Volume" });
  const speedBtn = null;
  const fullBtn = el("button", { class: "vp-btn", type: "button", "aria-label": "Fullscreen" }, vpIcon(VP_ICONS.fullscreen));
  const pipBtn = null;
  const controls = el("div", { class: "vp-controls" },
    el("div", { class: "vp-row" }, playBtn, el("div", { class: "vp-vol" }, muteBtn, volume), time, seek, fullBtn)
  );
  const speedMenu = el("div", { hidden: true });
  const speedItems = [];
  const wrap = el(
    "div",
    { class: "video-player", tabindex: "0", role: "group", "aria-label": "Video player" },
    video, bigPlay, failNote, controls,
    el("span", { class: "vp-video-label", "aria-hidden": "true", text: "VIDEO" })
  );

  video.volume = VP_PREFS.volume;
  // Start muted so browsers allow autoplay, like a social feed.
  video.muted = true;
  const inViewport = () => {
    const r = wrap.getBoundingClientRect();
    const h = window.innerHeight || document.documentElement.clientHeight || 0;
    return r.bottom > 0 && r.top < h;
  };
  const tryAutoplay = () => {
    if (!wrap.isConnected) return;
    /* Do not start a video that is off screen. It would steal playback from
       the video the reader is looking at. */
    if (!inViewport()) return;
    pauseOtherVideos(video);
    video.play().catch(() => {});
    // On phones, hide the bottom bar right away; it returns on pause or tap.
    if (window.matchMedia && window.matchMedia("(max-width: 520px)").matches) {
      wrap.classList.add("vp-idle");
    }
    // Restore the shared volume and mute state after playback has started.
    if (!VP_PREFS.muted) {
      setTimeout(() => { if (wrap.isConnected) syncVolume(); }, 300);
    }
  };
  video.addEventListener("loadedmetadata", tryAutoplay, { once: true });
  if (video.readyState >= 1) tryAutoplay();
  let idleTimer = null;
  let overControls = false;
  const setRate = (rate) => {
    VP_PREFS.rate = rate;
    video.playbackRate = rate;
    for (let i = 0; i < speedItems.length; i++) speedItems[i].setAttribute("aria-checked", String(VP_SPEEDS[i] === rate));
  };
  const closeSpeedMenu = () => {
    if (speedMenu.hidden) return;
    speedMenu.hidden = true;
    wake();
  };
  const openSpeedMenu = () => {
    speedMenu.hidden = false;
    wake();
  };

  const fmt = (s) => {
    if (!isFinite(s) || s < 0) s = 0;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(Math.floor(s % 60)).padStart(2, "0");
    return h ? h + ":" + String(m).padStart(2, "0") + ":" + sec : m + ":" + sec;
  };

  const toggle = () => {
    if (video.paused) {
      pauseOtherVideos(video);
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const refreshMuteUi = () => {
    const off = video.muted || video.volume === 0;
    muteBtn.replaceChildren(vpIcon(off ? VP_ICONS.muted : VP_ICONS.volume));
    muteBtn.setAttribute("aria-label", off ? "Unmute" : "Mute");
    volume.value = String(video.muted ? 0 : video.volume);
    wrap.style.setProperty("--v", (video.muted ? 0 : video.volume).toFixed(2));
  };
  /* Every player follows the one shared volume and mute state. */
  const syncVolume = () => {
    if (!wrap.isConnected) { VP_VOLUME_SYNC.delete(syncVolume); return; }
    if (video.volume !== VP_PREFS.volume) video.volume = VP_PREFS.volume;
    if (video.muted !== VP_PREFS.muted) video.muted = VP_PREFS.muted;
    refreshMuteUi();
  };
  VP_VOLUME_SYNC.add(syncVolume);

  const update = () => {
    let d = video.duration;
    if (!isFinite(d) || d <= 0) d = resolvedDuration || 0;
    if (!isFinite(d) || d <= 0) {
      const stored = meta && meta.videoDuration;
      if (Number.isFinite(stored) && stored > 0 && stored < 100000) d = stored;
      else d = 0;
    }
    const played = d ? video.currentTime / d : 0;
    let buffered = 0;
    if (d && video.buffered.length) buffered = video.buffered.end(video.buffered.length - 1) / d;
    progress.value = String(Math.round(Math.min(1, played) * 1000));
    wrap.style.setProperty("--played", (Math.min(1, played) * 100).toFixed(2) + "%");
    wrap.style.setProperty("--buffered", (Math.min(1, buffered) * 100).toFixed(2) + "%");
    time.textContent = fmt(video.currentTime) + " / " + fmt(d);
  };

  const seekBy = (delta) => {
    if (video.duration) video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + delta));
    update();
  };

  const seekTo = (ratio) => {
    if (!video.duration) return;
    video.currentTime = Math.min(1, Math.max(0, ratio)) * video.duration;
    update();
  };

  const nudgeVolume = (delta) => {
    const next = Math.min(1, Math.max(0, (video.muted ? 0 : video.volume) + delta));
    video.volume = next;
    video.muted = next === 0;
  };

  const showTip = (event) => {
    if (!video.duration) return;
    const rect = progress.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    tip.textContent = fmt(ratio * video.duration);
    tip.style.left = (ratio * 100).toFixed(2) + "%";
    seek.classList.add("vp-tip-on");
  };
  const hideTip = () => seek.classList.remove("vp-tip-on");

  // timeupdate fires only about four times a second, so the bar would jump.
  // Step it every frame while the video plays to make the bar glide.
  let rafId = 0;
  const tick = () => {
    rafId = 0;
    if (!wrap.isConnected) return;
    update();
    if (!video.paused && !video.ended) rafId = requestAnimationFrame(tick);
  };
  const startTicker = () => {
    if (!rafId) rafId = requestAnimationFrame(tick);
  };

  // Controls fade out while playing and come back on movement or touch.
  const wake = () => {
    wrap.classList.remove("vp-idle");
    clearTimeout(idleTimer);
    if (!video.paused && !overControls) idleTimer = setTimeout(() => wrap.classList.add("vp-idle"), 3000);
  };

  let firstMobilePlay = true;
  video.addEventListener("play", () => {
    pauseOtherVideos(video);
    playBtn.replaceChildren(vpIcon(VP_ICONS.pause));
    playBtn.setAttribute("aria-label", "Pause");
    bigPlay.hidden = true;
    wrap.classList.add("vp-playing");
    startTicker();
    if (firstMobilePlay && window.matchMedia && window.matchMedia("(max-width: 520px)").matches) {
      firstMobilePlay = false;
      wrap.classList.add("vp-idle");
    } else {
      wake();
    }
  });
  const showPausedUi = () => {
    playBtn.replaceChildren(vpIcon(VP_ICONS.play));
    playBtn.setAttribute("aria-label", "Play");
    bigPlay.hidden = false;
    wrap.classList.remove("vp-playing", "vp-idle", "vp-loading");
    clearTimeout(idleTimer);
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  };
  video.addEventListener("pause", showPausedUi);
  video.addEventListener("ended", showPausedUi);
  video.addEventListener("waiting", () => wrap.classList.add("vp-loading"));
  video.addEventListener("progress", update);
  for (const name of ["playing", "canplay", "seeked"]) {
    video.addEventListener(name, () => {
      wrap.classList.remove("vp-loading");
      wrap.classList.add("vp-ready");
    });
  }
  video.addEventListener("error", () => {
    failNote.hidden = false;
    bigPlay.hidden = true;
    wrap.classList.remove("vp-loading");
  });
  // Until the video reports its size, the browser uses a 2:1 default box.
  // Pin the shape to a known ratio or 16:9, then switch to the true ratio.
  /* Fixed 16:9 frame for every video post; the clip fits inside it. */
  wrap.style.setProperty("--vp-ratio", "16 / 9");
  wrap.style.setProperty("--vp-ar", "1.7777778");
  const applyRatio = () => {};
  video.addEventListener("loadedmetadata", () => {
    video.playbackRate = VP_PREFS.rate;
    applyRatio();
    if (isFinite(video.duration) && video.duration > 0) resolvedDuration = video.duration;
    resolveDuration();
  });
  video.addEventListener("durationchange", () => {
    if (isFinite(video.duration) && video.duration > 0) resolvedDuration = video.duration;
  });
  const resolveDuration = () => {
    if (isFinite(video.duration) && video.duration > 0) {
      resolvedDuration = video.duration;
      update();
      return;
    }
    if (video._seekTried) return;
    video._seekTried = true;
    const onDur = () => {
      video.removeEventListener("durationchange", onDur);
      if (isFinite(video.duration) && video.duration > 0) {
        resolvedDuration = video.duration;
        try { video.currentTime = 0; } catch (e) {}
      }
      update();
    };
    video.addEventListener("durationchange", onDur);
    try { video.currentTime = 1e101; } catch (e) {}
  };
  if (video.readyState >= 1) { applyRatio(); resolveDuration(); }
  for (const name of ["loadedmetadata", "durationchange", "timeupdate", "progress", "seeking"]) {
    video.addEventListener(name, update);
  }
  video.addEventListener("volumechange", () => {
    if (!applyingVpVolume) {
      if (video.volume > 0) VP_PREFS.volume = video.volume;
      VP_PREFS.muted = video.muted;
      saveVpVolume();
      broadcastVpVolume();
    }
    refreshMuteUi();
  });

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
      return;
    }
    // iPhone Safari cannot fullscreen a wrapper, so fall back to the video's own fullscreen.
    if (wrap.requestFullscreen) wrap.requestFullscreen().catch(() => {});
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  };

  bigPlay.addEventListener("click", toggle);
  playBtn.addEventListener("click", toggle);
  video.addEventListener("click", toggle);
  video.addEventListener("dblclick", (event) => {
    event.preventDefault();
    toggleFullscreen();
  });
  wrap.addEventListener("dblclick", (event) => event.stopPropagation());
  progress.addEventListener("input", () => seekTo(Number(progress.value) / 1000));
  progress.addEventListener("pointermove", showTip);
  progress.addEventListener("pointerdown", showTip);
  progress.addEventListener("pointerup", hideTip);
  progress.addEventListener("pointercancel", hideTip);
  progress.addEventListener("pointerleave", hideTip);
  seek.addEventListener("click", (event) => {
    if (event.target !== seek) return;
    const rect = progress.getBoundingClientRect();
    if (rect.width) seekTo((event.clientX - rect.left) / rect.width);
  });
  volume.addEventListener("input", () => {
    video.volume = Number(volume.value);
    video.muted = video.volume === 0;
  });
  muteBtn.addEventListener("click", () => {
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = 1;
    } else {
      video.muted = true;
    }
  });
  if (pipBtn) {
    pipBtn.addEventListener("click", async () => {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await video.requestPictureInPicture();
      } catch (err) {
        // Picture in picture is not always allowed. Keep the player as it is.
      }
    });
    video.addEventListener("enterpictureinpicture", () => pipBtn.setAttribute("aria-label", "Exit picture in picture"));
    video.addEventListener("leavepictureinpicture", () => pipBtn.setAttribute("aria-label", "Picture in picture"));
  }
  fullBtn.addEventListener("click", toggleFullscreen);

  const onDocPointerDown = (event) => {
    if (!wrap.isConnected) {
      document.removeEventListener("pointerdown", onDocPointerDown);
      return;
    }
    if (!speedMenu.hidden && !speedMenu.contains(event.target)) closeSpeedMenu();
  };
  document.addEventListener("pointerdown", onDocPointerDown);

  const onFullscreenChange = () => {
    if (!wrap.isConnected) {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      return;
    }
    const on = document.fullscreenElement === wrap;
    fullBtn.replaceChildren(vpIcon(on ? VP_ICONS.exitFullscreen : VP_ICONS.fullscreen));
    fullBtn.setAttribute("aria-label", on ? "Exit fullscreen" : "Fullscreen");
    closeSpeedMenu();
    wake();
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);

  // Keys work when the player itself has focus (Tab to it, then use the keys).
  wrap.addEventListener("keydown", (event) => {
    if (!speedMenu.hidden && event.key === "Escape") {
      event.preventDefault();
      closeSpeedMenu();
      speedBtn.focus();
      return;
    }
    if (event.target !== wrap && event.target !== video) return;
    if (event.key >= "0" && event.key <= "9") {
      event.preventDefault();
      wake();
      seekTo(Number(event.key) / 10);
      return;
    }
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const actions = {
      " ": toggle,
      k: toggle,
      m: () => muteBtn.click(),
      f: () => fullBtn.click(),
      ArrowLeft: () => seekBy(-5),
      ArrowRight: () => seekBy(5),
      j: () => seekBy(-10),
      l: () => seekBy(10),
      ArrowUp: () => nudgeVolume(0.05),
      ArrowDown: () => nudgeVolume(-0.05),
    };
    const action = actions[key];
    if (!action) return;
    event.preventDefault();
    wake();
    action();
  });

  // A click on the player should not also open the post it sits in.
  wrap.addEventListener("click", (event) => event.stopPropagation());
  wrap.addEventListener("pointermove", wake);
  wrap.addEventListener("touchstart", wake, { passive: true });
  wrap.addEventListener("focusin", wake);
  // Keep the controls up while the pointer rests on them or on the speed menu.
  for (const node of [controls, speedMenu]) {
    node.addEventListener("pointerenter", () => { overControls = true; wake(); });
    node.addEventListener("pointerleave", () => { overControls = false; wake(); });
  }

  // Pause when the player scrolls out of view so audio does not keep playing behind the feed.
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      if (!wrap.isConnected) {
        observer.disconnect();
        return;
      }
      const last = entries[entries.length - 1];
      if (!last) return;
      if (last.isIntersecting) {
        if (video.paused && !video.ended) video.play().catch(() => {});
      } else if (!video.paused) {
        video.pause();
      }
    }, { threshold: 0.2 });
    observer.observe(wrap);
  }

  refreshMuteUi();
  update();
  return wrap;
}


/* A small line drawing for empty pages, with the text below it. */
function emptyState(message, kind = "posts") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 120 84");
  svg.setAttribute("class", "empty-art-svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.innerHTML = kind === "locked"
    ? '<rect x="24" y="12" width="72" height="60" rx="14"/><rect x="49" y="36" width="22" height="18" rx="5"/><path d="M53 36v-5a7 7 0 0 1 14 0v5"/><circle cx="60" cy="45" r="2.2" fill="currentColor" stroke="none"/><path d="M36 27h14M36 60h8" opacity=".5"/>'
    : '<rect x="22" y="10" width="76" height="60" rx="14"/><path d="M36 30h48M36 42h36M36 54h22" opacity=".55"/><circle cx="96" cy="17" r="3" fill="var(--accent)" stroke="none"/><path d="M94 62c5 4 9 4 13 0"/>';
  return el("div", { class: "empty empty-art" }, svg, el("p", { text: message }));
}

const AVATAR_COLORS = ["#8a6f4d", "#6b7f6e", "#8a5f5a", "#607a86", "#7a6a8a", "#8a7d4e", "#5f6f63"];

function colorFor(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function avatar(user, extraClass = "") {
  const cls = "avatar " + extraClass;
  if (String(user.username || "").toLowerCase() === "leafrown") {
    return el("img", { class: cls, src: "/leafrown-pfp.svg?v=1317", alt: "" });
  }
  if (user.avatarUrl) {
    return el("img", { class: cls, src: user.avatarUrl, alt: "", loading: "lazy" });
  }
  const initial = (user.name || user.username || "?").trim().charAt(0).toUpperCase();
  const node = el("span", { class: cls, "aria-hidden": "true" }, initial);
  node.style.background = colorFor(user.username || "leafrown");
  return node;
}

function discussionByHandle(handle) {
  const want = String(handle || "").toLowerCase();
  return (data.discussions || []).find((d) => String(d.handle || "").toLowerCase() === want) || null;
}

function discussionById(id) {
  return (data.discussions || []).find((d) => d.id === id) || null;
}

function discussionLogo(disc, extraClass = "") {
  const cls = "avatar " + extraClass;
  if (disc && disc.logoUrl) return el("img", { class: cls, src: disc.logoUrl, alt: "" });
  const text = (disc && (disc.name || disc.handle)) || "?";
  const node = el("span", { class: cls, "aria-hidden": "true" }, text.trim().charAt(0).toUpperCase());
  node.style.background = colorFor(disc ? disc.handle : "discussion");
  return node;
}

function discussionHref(discOrHandle) {
  const handle = typeof discOrHandle === "string" ? discOrHandle : (discOrHandle && discOrHandle.handle) || "";
  return "/discussion/" + encodeURIComponent(handle.toLowerCase());
}

/* Click an image to zoom it in. Double-click zooms in and out smoothly.
   Two fingers pinch to zoom on a touch screen. Click anywhere outside the
   image to close, the same as the X button. */
function openImageZoom(src, alt) {
  let scale = 1;
  let ox = 0;
  let oy = 0;
  const img = el("img", { class: "zoom-img", src: src, alt: alt || "Image", draggable: "false" });
  const frame = el("div", { class: "zoom-frame" }, img);

  const apply = (smooth) => {
    img.style.transformOrigin = "center center";
    img.style.transform = "scale(" + scale.toFixed(2) + ")";
    frame.style.transform = "translate(" + ox + "px," + oy + "px)";
    frame.classList.toggle("zoomed", scale > 1.01);
    img.style.cursor = scale > 1.01 ? "zoom-out" : "zoom-in";
  };
  const zoomBy = (delta) => {
    scale = Math.min(5, Math.max(0.5, scale + delta));
    if (Math.abs(scale - 1) < 0.01) { scale = 1; ox = 0; oy = 0; }
    apply();
  };
  const toggleZoom = () => {
    if (scale > 1.01) {
      scale = 1;
      ox = 0;
      oy = 0;
    } else {
      scale = 2.5;
    }
    apply();
  };

  const close = () => {
    document.removeEventListener("keydown", onKey);
    back.remove();
  };
  const onKey = (event) => {
    if (event.key === "Escape") close();
    if (event.key === "+" || event.key === "=") { event.preventDefault(); zoomBy(0.2); }
    if (event.key === "-") { event.preventDefault(); zoomBy(-0.2); }
    if (event.key === "0") { event.preventDefault(); scale = 1; ox = 0; oy = 0; apply(); }
  };

  const dialog = el("div", {
    class: "zoom-modal",
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "Image zoom",
  },
    el("div", { class: "zoom-bar" },
      el("button", { type: "button", class: "zoom-close", title: "Close", "aria-label": "Close image", onclick: close }, icon("x"))
    ),
    frame
  );

  frame.addEventListener("wheel", (event) => {
    event.preventDefault();
    zoomBy(event.deltaY < 0 ? 0.15 : -0.15);
  }, { passive: false });

  frame.addEventListener("dblclick", (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleZoom();
  });

  const back = el("div", {
    class: "modal-back zoom-back",
    onclick: (event) => {
      // Close only when the press started outside the image, so a drag or a
      // pinch that ends on the dark area does not close the view.
      const startedOutside = !downInImage;
      downInImage = false;
      if (startedOutside && event.target !== img) close();
    },
  }, dialog);

  // Drag to move the image when zoomed in. A double-click toggles zoom,
  // so dragging must not start on the second click of a double-click.
  // Touch: one finger on the image drags, two fingers anywhere pinch to zoom.
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let downInImage = false;
  const touches = new Map();
  let pinch = null;

  const touchDistance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const touchMid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const firstTwoTouches = () => {
    const it = touches.values();
    return [it.next().value, it.next().value];
  };
  const startPinch = () => {
    dragging = false;
    frame.classList.remove("dragging");
    const [a, b] = firstTwoTouches();
    if (!a || !b) return;
    pinch = { distance: touchDistance(a, b) || 1, scale: scale, ox: ox, oy: oy, mid: touchMid(a, b) };
    frame.classList.add("pinching");
  };
  const endPinch = () => {
    if (!pinch) return;
    pinch = null;
    frame.classList.remove("pinching");
    // Let the finger still on the screen keep dragging the zoomed image.
    const rest = touches.values().next().value;
    if (rest) {
      dragging = true;
      moved = true;
      startX = rest.x - ox;
      startY = rest.y - oy;
    }
  };

  const onDown = (event) => {
    if (event.pointerType === "touch") {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size === 1) downInImage = img.contains(event.target);
      if (touches.size >= 2) {
        if (!pinch) startPinch();
        return;
      }
      // A single tap on the dark area closes the view through the click handler.
      if (!frame.contains(event.target)) return;
    } else {
      if (event.button !== 0 || !frame.contains(event.target)) {
        downInImage = false;
        return;
      }
      downInImage = true;
    }
    dragging = true;
    moved = false;
    startX = event.clientX - ox;
    startY = event.clientY - oy;
  };
  const onMove = (event) => {
    if (event.pointerType === "touch" && touches.has(event.pointerId)) {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch && touches.size >= 2) {
        const [a, b] = firstTwoTouches();
        const ratio = touchDistance(a, b) / pinch.distance;
        let next = Math.min(5, Math.max(0.5, pinch.scale * ratio));
        const mid = touchMid(a, b);
        ox = pinch.ox + (mid.x - pinch.mid.x);
        oy = pinch.oy + (mid.y - pinch.mid.y);
        if (Math.abs(next - 1) < 0.01) { next = 1; ox = 0; oy = 0; }
        scale = next;
        apply();
        return;
      }
    }
    if (!dragging || scale <= 1.01) return;
    const nx = event.clientX - startX;
    const ny = event.clientY - startY;
    if (Math.abs(nx - ox) + Math.abs(ny - oy) > 2) moved = true;
    ox = nx;
    oy = ny;
    frame.style.transform = "translate(" + ox + "px," + oy + "px)";
    frame.classList.add("dragging");
  };
  const onUp = (event) => {
    if (event.pointerType === "touch") {
      touches.delete(event.pointerId);
      if (pinch && touches.size < 2) {
        endPinch();
        return;
      }
    }
    if (!dragging) return;
    dragging = false;
    frame.classList.remove("dragging");
    // If the submit of the second click moved the image, block the dblclick.
    if (moved && event && event.type === "pointerup") {
      event.preventDefault();
    }
  };
  back.addEventListener("pointerdown", onDown);
  back.addEventListener("pointermove", onMove);
  back.addEventListener("pointerup", onUp);
  back.addEventListener("pointercancel", onUp);

  document.body.append(back);
  document.addEventListener("keydown", onKey);
  apply();
}

/* In-app question box. Replaces the browser popup. */
function confirmDialog({ title, body = "", confirmText = "Delete", cancelText = "Cancel", danger = true }) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    let done = false;

    const close = (answer) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey);
      back.remove();
      if (previous && previous.focus) previous.focus();
      resolve(answer);
    };

    const onKey = (event) => {
      if (event.key === "Escape") close(false);
    };

    const cancelButton = el("button", { class: "btn", type: "button", text: cancelText, onclick: () => close(false) });
    const dialog = el(
      "div",
      { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title },
      el("h2", { class: "modal-title", text: title }),
      body ? el("p", { class: "modal-body", text: body }) : null,
      el(
        "div",
        { class: "modal-actions" },
        cancelButton,
        el("button", { class: "btn" + (danger ? " danger" : " primary"), type: "button", text: confirmText, onclick: () => close(true) })
      )
    );
    const back = el("div", {
      class: "modal-back",
      onclick: (event) => {
        if (event.target === back) close(false);
      },
    }, dialog);

    document.body.append(back);
    document.addEventListener("keydown", onKey);
    cancelButton.focus();
  });
}

/* About box: shows app info. */
function aboutDialog() {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    let done = false;
    const close = () => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey);
      back.remove();
      if (previous && previous.focus) previous.focus();
      resolve();
    };
    const onKey = (event) => { if (event.key === "Escape") close(); };

    const start = new Date(2026, 11, 11); /* 12/11/2026 (MM/DD/YYYY) */
    const now = new Date();
    const days = Math.max(0, Math.floor((now - start) / 86400000));

    const line = (label, value) => el("p", { class: "about-line" },
      el("span", { class: "about-label", text: label }),
      " " + value
    );

    const closeButton = el("button", { class: "btn", type: "button", text: "Close", onclick: close });
    const dialog = el(
      "div",
      { class: "modal about-modal", role: "dialog", "aria-modal": "true", "aria-label": "About Leafrown" },
      el("h2", { class: "modal-title", text: "Leafrown" }),
      el("div", { class: "about-lines" },
        line("Created with:", "JavaScript, HTML, and CSS"),
        line("Version:", APP_VERSION),
        line("Hosted with:", "Cloudflare Pages"),
        line("Here since:", days + " day" + (days === 1 ? "" : "s"))
      ),
      el("div", { class: "modal-actions" }, closeButton)
    );
    const back = el("div", { class: "modal-back", onclick: (event) => { if (event.target === back) close(); } }, dialog);
    document.body.append(back);
    document.addEventListener("keydown", onKey);
    closeButton.focus();
  });
}

/* In-app box that asks for one line of text, like a username. */
function promptDialog({ title, body = "", label = "", placeholder = "", confirmText = "Continue", cancelText = "Cancel" }) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    let done = false;

    const close = (answer) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey);
      back.remove();
      if (previous && previous.focus) previous.focus();
      resolve(answer);
    };

    const onKey = (event) => {
      if (event.key === "Escape") close(null);
    };

    const input = el("input", {
      class: "field",
      id: "prompt-field",
      type: "text",
      autocapitalize: "none",
      spellcheck: "false",
      autocomplete: "off",
      placeholder,
      "aria-label": label || title,
      maxlength: "30",
    });
    const form = el("form", { class: "prompt-form" },
      label ? el("label", { class: "label", for: "prompt-field", text: label }) : null,
      input
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      close(input.value.trim());
    });

    const cancelButton = el("button", { class: "btn", type: "button", text: cancelText, onclick: () => close(null) });
    const goButton = el("button", { class: "btn danger", type: "button", text: confirmText, onclick: () => close(input.value.trim()) });
    const dialog = el(
      "div",
      { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title },
      el("h2", { class: "modal-title", text: title }),
      body ? el("p", { class: "modal-body", text: body }) : null,
      form,
      el("div", { class: "modal-actions" }, cancelButton, goButton)
    );
    const back = el("div", {
      class: "modal-back",
      onclick: (event) => {
        if (event.target === back) close(null);
      },
    }, dialog);

    document.body.append(back);
    document.addEventListener("keydown", onKey);
    input.focus();
  });
}

/* Staff get the badge image. */
function staffBadge(user) {
  if (!user || !user.staff) return null;
  return el("img", { class: "staff-badge", src: "staffbadge-D97757.png?v=" + APP_VERSION.replace(".", ""), alt: "Leafrown staff", title: "Leafrown staff" });
}

/* The Comment and Reply buttons stay grey until the box has words or a GIF. */
function saySendButton(input, picker, label) {
  const button = el("button", { class: "btn primary say-send", type: "submit", text: label });
  const sync = () => {
    button.disabled = !input.value.trim() && !picker.chosen();
  };
  input.addEventListener("input", sync);
  sync();
  return { button, sync };
}

/* The check badge for verified accounts. Staff have the shield only. */
const VERIFIED_NAMES = ["bjeoui", "leafrown", "absolutenews"];
function isVerified(user) {
  if (!user) return false;
  if (user.verified !== undefined && user.verified !== null) return !!user.verified;
  return VERIFIED_NAMES.includes(String(user.username || "").toLowerCase()) || VERIFIED_NAMES.includes(String(user.name || "").toLowerCase());
}
/* Verified accounts get the badge image. */
function verifiedBadge(user) {
  if (!isVerified(user)) return null;
  return el("img", { class: "verified-badge", src: "verifiedbadge-D97757.png?v=" + APP_VERSION.replace(".", ""), alt: "Verified account", title: "Verified account" });
}

/* Profile social links. They show when Developer mode and Profile socials are on. */
const SOCIAL_SITES = [
  { id: "twitch", label: "Twitch", icon: "twitch", host: "twitch.tv", base: "https://www.twitch.tv/", placeholder: "Twitch username" },
  { id: "youtube", label: "YouTube", icon: "youtube", host: "youtube.com", base: "https://www.youtube.com/@", placeholder: "YouTube @handle" },
  { id: "x", label: "X", icon: "xLogo", host: "x.com", alt: ["twitter.com"], base: "https://x.com/", placeholder: "X username" },
  { id: "instagram", label: "Instagram", icon: "instagram", host: "instagram.com", base: "https://www.instagram.com/", placeholder: "Instagram username" },
  { id: "github", label: "GitHub", icon: "github", host: "github.com", base: "https://github.com/", placeholder: "GitHub username" },
  { id: "tiktok", label: "TikTok", icon: "tiktok", host: "tiktok.com", base: "https://www.tiktok.com/@", placeholder: "TikTok @username" },
];

function socialsOn() {
  return !!(data.settings && data.settings.developerMode && data.settings.socialLinks);
}

function socialHref(site, raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      const allowed = [site.host].concat(site.alt || []);
      if (!allowed.some((name) => host === name || host.endsWith("." + name))) return null;
      return url.href;
    } catch (err) { return null; }
  }
  const handle = value.replace(/^@+/, "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60);
  if (!handle) return null;
  return site.base + encodeURIComponent(handle);
}

function socialIconForUrl(url) {
  try {
    const host = new URL(String(url || "")).hostname.toLowerCase().replace(/^www\./, "");
    const site = SOCIAL_SITES.find((s) => host === s.host || (s.alt || []).some((a) => host === a || host.endsWith("." + a)) || host.endsWith("." + s.host));
    return site ? site.icon : "link";
  } catch (err) { return "link"; }
}

function normalizeSocials(value) {
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (typeof item === "string") {
        const url = item.trim();
        if (url) out.push({ url, name: socialIconLabel(url) });
      } else if (item && typeof item === "object") {
        const url = String(item.url || item.href || "").trim();
        if (!url) continue;
        const name = String(item.name || item.label || "").trim() || socialIconLabel(url);
        out.push({ url, name });
      }
    }
    return out;
  }
  if (value && typeof value === "object") {
    const out = [];
    for (const site of SOCIAL_SITES) {
      const raw = String(value[site.id] || "").trim();
      if (!raw) continue;
      const href = socialHref(site, raw);
      if (href) out.push({ url: href, name: site.label });
    }
    return out;
  }
  return [];
}

function socialIconLabel(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const site = SOCIAL_SITES.find((s) => host === s.host || (s.alt || []).some((a) => host === a || host.endsWith("." + a)) || host.endsWith("." + s.host));
    return site ? site.label : "Link";
  } catch (err) { return "Link"; }
}

function profileSocials(user, show) {
  if (!show || !user) return null;
  const entries = normalizeSocials(user.socials);
  const links = [];
  for (const entry of entries) {
    const value = String(entry.url || "").trim();
    if (!value) continue;
    let href = null;
    if (/^https?:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        if (url.protocol === "http:" || url.protocol === "https:") href = url.href;
      } catch (err) { href = null; }
    }
    if (!href) continue;
    const label = String(entry.name || "").trim() || socialIconLabel(value);
    links.push(
      el("a", {
        class: "profile-social",
        href,
        target: "_blank",
        rel: "noopener noreferrer nofollow",
        title: value,
        "aria-label": label + ": " + value,
      }, icon(socialIconForUrl(value)), el("span", { class: "profile-social-name", text: label }))
    );
  }
  return links.length ? el("div", { class: "profile-socials" }, ...links) : null;
}

function bannedTag(user, viewer) {
  if (!viewer?.staff || !user?.banned) return null;
  return el("span", { class: "tag tag-banned", title: "This account is banned", "aria-label": "Banned account", text: "Banned" });
}

/* Ban button popup: ban the account or ban their last IP. */
function banChoiceDialog(target, banned, canBanIp) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    let done = false;
    const close = (answer) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey);
      back.remove();
      if (previous && previous.focus) previous.focus();
      resolve(answer);
    };
    const onKey = (event) => { if (event.key === "Escape") close(null); };
    const cancelButton = el("button", { class: "btn", type: "button", text: "Cancel", onclick: () => close(null) });
    const ipButton = canBanIp ? el("button", { class: "btn", type: "button", text: "Ban IP", onclick: () => close("ip") }) : null;
    const accountButton = el("button", { class: "btn primary", type: "button", text: banned ? "Unban account" : "Ban account", onclick: () => close("account") });
    const dialog = el(
      "div",
      { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": "Ban " + target.name },
      el("h2", { class: "modal-title", text: "Ban " + target.name + "?" }),
      el("p", { class: "modal-body", text: banned ? "Choose what to do with this account." : (canBanIp ? "Ban the account, or ban their last IP address." : "Ban this account.") }),
      el("div", { class: "modal-actions ban-actions" }, cancelButton, ipButton, accountButton)
    );
    const back = el("div", {
      class: "modal-back",
      onclick: (event) => { if (event.target === back) close(null); },
    }, dialog);
    document.body.append(back);
    document.addEventListener("keydown", onKey);
    cancelButton.focus();
  });
}

function banButtons(target, viewer) {
  if (!viewer?.staff || !target || target.id === viewer.id || target.staff) return null;
  if (String(target.username || "").toLowerCase() === "leafrown") return null;
  const banned = !!target.banned;
  const canBanIp = !!(viewer && (viewer.archshapes || String(viewer.username || "").toLowerCase() === "archshapes"));
  return el("button", {
    class: "btn icon-only primary ban-btn" + (banned ? " is-banned" : ""),
    type: "button",
    title: banned ? "Unban " + target.name : "Ban " + target.name,
    "aria-label": (banned ? "Unban " : "Ban ") + target.name,
    onclick: async (event) => {
      const choice = await banChoiceDialog(target, banned, canBanIp);
      if (!choice) return;
              if (choice === "ip") {
        await withSpinner(event.currentTarget, async () => {
          try {
            await api("/admin/ip-ban", { method: "POST", body: { userId: target.id, banned: true } });
            toast(target.name + "'s IP is banned.");
            await reload();
          } catch (err) {
            toast(err.message);
          }
        });
        return;
      }
      await withSpinner(event.currentTarget, async () => {
        try {
          await api("/admin/ban", { method: "POST", body: { userId: target.id, banned: !banned } });
          toast(banned ? target.name + " is unbanned." : target.name + " is banned.");
          await reload();
        } catch (err) {
          toast(err.message);
        }
      });
    },
  }, icon(banned ? "unban" : "ban"));
}

/* Staff can delete another account from People, the profile page, or the
   banned list. The server removes the account row, so the username is
   free at once. */
function staffDeleteButton(target, viewer) {
  if (!viewer?.staff || !target || target.id === viewer.id || target.staff) return null;
  if (String(target.username || "").toLowerCase() === "leafrown") return null;
  const handle = String(target.username || "");
  return el("button", {
    class: "btn icon-only danger-btn",
    type: "button",
    title: "Delete " + target.name + "'s account",
    "aria-label": "Delete " + target.name + "'s account",
    onclick: async (event) => {
      const ok = await confirmDialog({
        title: "Delete @" + handle + "?",
        body: "This deletes the account, its posts, comments and feedback. It cannot be undone. The username @" + handle + " becomes free at once.",
        confirmText: "Delete Account",
        cancelText: "Cancel",
      });
      if (!ok) return;
      await withSpinner(event.currentTarget, async () => {
        try {
          await api("/admin/delete", { method: "POST", body: { userId: target.id } });
        } catch (err) {
          toast(err.message);
          return;
        }
        toast("Account deleted. @" + handle + " is free.");
        const here = route();
        if (here.name === "profile" && String(here.username || "").toLowerCase() === handle.toLowerCase()) {
          go("#/");
          return;
        }
        await reload();
      });
    },
  }, icon("trash"));
}

function timeAgo(ts) {
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + "m";
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + "h";
  const days = Math.floor(hours / 24);
  if (days < 7) return days + "d";
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function fullDate(ts) {
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}


/* Swear words become stars (one star per letter). Tap a censored word to see it. */
const SWEAR_WORDS = new Set([
  "fuck","fucked","fucker","fucking","motherfucker","shit","shitty","bullshit",
  "bitch","bitches","bitchy","asshole","assholes","bastard","bastards","damn","damned",
  "hell","cunt","cunts","whore","whores","slut","sluts","dick","dicks","cock","cocks",
  "pussy","nigger","niggers","nigga","niggas","faggot","faggots","ass","arse","porn","dildo",
  "wanker","twat","prick","bollocks","shithead","dumbass","jackass","smartass","skank",
  "retard","retarded","rape","rapist","pedophile","pedo","tranny","dyke","kike","spic","chink","gook",
  "hoe","hoes","motherfuckers","fucktard","clusterfuck","dipshit","horseshit","goddamn","goddamned"
]);
/* Accents and look-alike letters come off first, so "fúck" is caught too. */
const LETTER_LOOKALIKES = {
  "а":"a","е":"e","о":"o","р":"p","с":"c","у":"y","х":"x","і":"i","ѕ":"s",
  "ј":"j","ԁ":"d","ɡ":"g","һ":"h","ӏ":"l","ν":"v","α":"a","ο":"o","ι":"i",
  "κ":"k","ρ":"p","τ":"t","υ":"u","ⅼ":"l","ⅰ":"i",
  "∪":"u","μ":"u","µ":"u","ɑ":"a","ᴀ":"a","ʏ":"y","ᴜ":"u","ᴏ":"o","ᴇ":"e",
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
  return foldLetters(token).replace(/0/g,"o").replace(/1/g,"i").replace(/3/g,"e")
    .replace(/4/g,"a").replace(/5/g,"s").replace(/7/g,"t").replace(/@/g,"a").replace(/\$/g,"s");
}
/* Strong words are also caught inside a made-up form, like "fuckerrr". */
const SWEAR_STEMS = ["fuck", "shit", "bitch", "cunt", "nigg", "fagg"];
function isSwearWord(word) {
  const key = swearKey(word);
  if (SWEAR_WORDS.has(key)) return true;
  return SWEAR_STEMS.some((stem) => key.includes(stem));
}
function filterOn() {
  const s = data.settings || {};
  return !!(s.filterWords || s.hideFilteredWords);
}
function filteredLocked() {
  return !!(data.settings && data.settings.hideFilteredWords);
}
function censoredNodes(text) {
  if (!text) return [];
  if (!filterOn()) return [document.createTextNode(String(text))];
  const nodes = [];
  const parts = String(text).split(/(\s+)/);
  for (const part of parts) {
    if (!part) continue;
    // split punctuation off the word, censor the word itself
    const m = part.match(/^([^\p{L}\p{N}@$]*)([\p{L}\p{N}@$]+)([^\p{L}\p{N}@$]*)$/u);
    if (m && isSwearWord(m[2])) {
      if (m[1]) nodes.push(document.createTextNode(m[1]));
      const word = m[2];
      if (filteredLocked()) {
        const locked = el("span", {
          class: "censored-word locked",
          title: "Filtered word",
          "aria-label": "Filtered word",
          text: "*".repeat(word.length),
        });
        nodes.push(locked);
        if (m[3]) nodes.push(document.createTextNode(m[3]));
        continue;
      }
      const btn = el("button", {
        class: "censored-word", type: "button",
        title: "Tap to view",
        "aria-label": "Censored word. Tap to view.",
        text: "*".repeat(word.length),
        onclick: (event) => {
          event.stopPropagation(); event.preventDefault();
          btn.textContent = word; btn.classList.add("shown");
          btn.setAttribute("aria-label", word);
        },
      });
      nodes.push(btn);
      if (m[3]) nodes.push(document.createTextNode(m[3]));
    } else {
      nodes.push(document.createTextNode(part));
    }
  }
  return nodes;
}
function censoredTextEl(tag, cls, text) {
  return el(tag, { class: cls }, ...censoredNodes(text));
}

/* The same hide, for plain text. Posts show the word list in the app,
   and the embed hides it too, so they agree. */
function censoredPlainText(text) {
  if (!text) return "";
  return String(text).split(/(\s+)/).map((part) => {
    if (!part) return part;
    const m = part.match(/^([^\p{L}\p{N}@$]*)([\p{L}\p{N}@$]+)([^\p{L}\p{N}@$]*)$/u);
    if (m && isSwearWord(m[2])) return m[1] + "*".repeat(m[2].length) + m[3];
    return part;
  }).join("");
}

/* Client-side checks. These answer at once in the browser. The server keeps
   only proof checks it must do: sign-in, bans, ownership and username waits. */
const USERNAME_OK = /^[a-z0-9._]{3,20}$/;
const STAFF_NAME_WORDS = ["archshapes", "zolgomoth", "nobubble"];
function squishNameClient(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
function usesStaffNameClient(value) {
  const squished = squishNameClient(value);
  return STAFF_NAME_WORDS.some((staff) => {
    const s = squishNameClient(staff);
    return squished === s || squished.includes(s) || s.includes(squished) && squished.length >= 4;
  });
}
function nameIsStaffWord(value, self) {
  const low = String(value || "").trim().toLowerCase();
  if (!low) return false;
  if (STAFF_NAME_WORDS.includes(low)) {
    return !(self && STAFF_NAME_WORDS.includes(String(self.username || "").toLowerCase()));
  }
  if (usesStaffNameClient(value)) {
    if (self && STAFF_NAME_WORDS.includes(String(self.username || "").toLowerCase())) return false;
    if (self && (String(self.username || "").toLowerCase() === low || String(self.name || "").toLowerCase() === low)) return false;
    return true;
  }
  return false;
}
function nameLooksBlocked(value) {
  const letters = squishNameClient(value);
  return ["leafrown", "admin", "administrator", "support", "staff", "moderator", "official", "discord", "google", "facebook", "instagram", "twitter", "youtube", "tiktok", "whatsapp", "netflix", "spotify", "amazon", "apple", "microsoft", "disney", "nike"].some((w) => letters.includes(w));
}
function checkUsername(value, self) {
  const wanted = String(value || "").trim().toLowerCase();
  if (!USERNAME_OK.test(wanted)) return "This username is unavailable.";
  if ((wanted.match(/[a-z]/g) || []).length < 3) return "This username is unavailable.";
  if (wanted.startsWith(".") || wanted.endsWith(".") || wanted.includes("..")) return "This username is unavailable.";
  if (nameLooksBlocked(wanted) && !STAFF_NAME_WORDS.includes(wanted)) return "This username is unavailable.";
  if (nameIsStaffWord(wanted, self) && !(self && String(self.username || "").toLowerCase() === wanted)) {
    return "This username is unavailable.";
  }
  return "";
}
function checkDisplayName(value, self) {
  const name = String(value || "").trim();
  if (name && (name.length < 3 || name.length > 20)) return "The display name must be 3 to 20 characters.";
  if (name && nameLooksBlocked(name)) return "That display name is not allowed.";
  if (nameIsStaffWord(name, self) && !(self && String(self.name || "").trim().toLowerCase() === name.toLowerCase())) {
    return "That name is for Leafrown staff. Pick a different name.";
  }
  return "";
}
function usernameTaken(value, selfId) {
  const wanted = String(value || "").trim().toLowerCase();
  return (data.users || []).some((u) => u.username.toLowerCase() === wanted && u.id !== (selfId || null));
}

const LINK_RE = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi;

function linkHref(raw) {
  if (!raw) return null;
  const clean = String(raw).replace(/[).,!?;]+$/, "");
  return clean.toLowerCase().startsWith("www.") ? "https://" + clean : clean;
}

function richTextEl(tag, cls, text, ownerId) {
  const wrap = el(tag, { class: cls });
  const parts = String(text || "").split(LINK_RE);
  for (const part of parts) {
    if (!part) continue;
    const href = linkHref(part) ;
    const isLink = href && part === String(part).replace(/[).,!?;]+$/, "") && (part.toLowerCase().startsWith("http://") || part.toLowerCase().startsWith("https://") || part.toLowerCase().startsWith("www."));
    if (!isLink) {
      wrap.append(...censoredNodes(part));
      continue;
    }
    const clean = href;
    const isExternal = /^https?:\/\//i.test(clean);
    wrap.append(el("a", {
      class: "text-link", href: clean,
      ...(isExternal ? { target: "_blank", rel: "noopener noreferrer" } : {}),
      text: part,
    }));
  }
  return wrap;
}

function me() {
  return data.user;
}

function userById(id) {
  return data.users.find((u) => u.id === id) || null;
}

function postById(id) {
  return data.posts.find((p) => p.id === id) || null;
}

/* Each post decides its own comments, GIFs and followers-only rule.
   The viewer setting hideComments only hides comments for that viewer. */
function commentAllowed(post, viewer) {
  if (!post || !viewer) return false;
  if (post.userId === viewer.id) return true;
  if (post.allowComments === false) return false;
  if (post.friendsComment && !areFriends(post.userId)) return false;
  if (post.followersOnly && !followingInfo(post.userId)) return false;
  return true;
}

function postGifsAllowed(post) {
  return !post || post.allowGifs !== false;
}

/* The signed-in person's own row in the users list (has the viewer settings). */
function viewerRow() {
  const user = me();
  if (!user) return null;
  return (data.users || []).find((u) => u.id === user.id) || user;
}

function viewerHidesComments() {
  const row = viewerRow();
  return !!(row && row.hideComments);
}

/* One toast node stays in place and slides softly. A new message swaps the
   text and restarts the timer, so fast messages never overlap or jump. */
let toastNode = null;
let toastTimer = 0;
let toastRemoveTimer = 0;
function toast(message) {
  clearTimeout(toastTimer);
  clearTimeout(toastRemoveTimer);
  if (!toastNode || !toastNode.isConnected) {
    toastNode = el("div", { class: "toast", role: "status" });
    document.body.append(toastNode);
  }
  toastNode.textContent = message;
  toastNode.classList.add("show");
  toastTimer = setTimeout(() => {
    if (!toastNode) return;
    toastNode.classList.remove("show");
    toastRemoveTimer = setTimeout(() => {
      if (toastNode) toastNode.remove();
      toastNode = null;
    }, 240);
  }, 3200);
}

/* Posting progress uses its own toast so a long upload never closes early. */
let publishToastNode = null;
function clearPublishToast() {
  if (publishToastNode) publishToastNode.remove();
  publishToastNode = null;
}
function showPublishToast(text, pct) {
  if (!publishToastNode || !publishToastNode.isConnected) {
    publishToastNode = el("div", { class: "toast publish-toast", role: "status", "aria-live": "polite" },
      el("span", { class: "publish-toast-text" }),
      el("span", { class: "publish-toast-track", "aria-hidden": "true" }, el("span", { class: "publish-toast-fill" }))
    );
    document.body.append(publishToastNode);
  }
  const textEl = publishToastNode.querySelector(".publish-toast-text");
  const fill = publishToastNode.querySelector(".publish-toast-fill");
  if (textEl) textEl.textContent = text;
  if (fill) fill.style.width = (pct == null ? 100 : pct) + "%";
  publishToastNode.classList.add("show");
}

function publishWithProgress(body) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", apiEndpoint("/posts"));
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", "application/json");
    if (apiBase() && authToken()) xhr.setRequestHeader("Authorization", "Bearer " + authToken());
    let lastPct = -1;
    const tick = () => {
      try {
        let pct = 92;
        if (xhr.upload && xhr.upload.total > 0) {
          pct = Math.min(92, Math.round(92 * (xhr.upload.loaded / xhr.upload.total)));
        }
        if (pct !== lastPct) { lastPct = pct; setPublishProgress(pct); }
      } catch (err) {}
    };
    if (xhr.upload) xhr.upload.onprogress = tick;
    xhr.onerror = () => reject(new Error("Cannot reach the server. Check your connection."));
    xhr.onload = () => {
      let payload = null;
      try { payload = prepareApiPayload(JSON.parse(xhr.responseText || "null")); } catch (err) {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(payload);
      else reject(new Error((payload && payload.error) || "Something went wrong. Try again."));
    };
    xhr.send(JSON.stringify(body));
  });
}

function setPublishProgress(pct) {
    if (!publishState) return;
    publishState.pct = pct;
    showPublishToast("Posting...", pct);
  }

  function startPublishProgress() {
    publishState = { pct: 8 };
    clearTimeout(publishTimer);
    clearPublishToast();
    showPublishToast("Posting...", 8);
    const bump = () => {
      if (!publishState) return;
      if (publishState.pct < 92) setPublishProgress(Math.min(92, publishState.pct + 4));
      publishTimer = setTimeout(bump, 220);
    };
    bump();
  }

  function finishPublishProgress(ok) {
    clearTimeout(publishTimer);
    if (ok) {
      setPublishProgress(100);
      setTimeout(() => { publishState = null; clearPublishToast(); }, 350);
      return;
    }
    publishState = null;
    clearPublishToast();
  }

  function keepAlivePublish(body) {
    // Fire the upload, then move to the profile. The request keeps running
    // even though the form is taken off the page.
    publishWithProgress(body)
      .then(async () => {
        finishPublishProgress(true);
        setTimeout(() => toast("Posted."), 380);
        await reload();
      })
      .catch((err) => {
        finishPublishProgress(false);
        toast(err.message || "That post could not be sent.");
      });
    go("#/u/" + encodeURIComponent((data.user || {}).username || ""));
  }

function go(href) {
  if (location.hash === href) render();
  else location.hash = href;
}

function onPathChange() {
  if (me()) editingProfile = false;
  render();
  const current = route();
  if (current.name === "post") {
    reload();
    return;
  }
  window.scrollTo({ top: 0 });
}

/* Shows a loading circle inside a button while its work runs. */
function spin(button, on) {
  if (!button) return;
  if (on) {
    if (!button._labelNodes) button._labelNodes = [...button.childNodes];
    button.disabled = true;
    button.classList.add("busy");
    button.setAttribute("aria-busy", "true");
    button.replaceChildren(spinnerSvg("spinner"));
    return;
  }
  button.disabled = false;
  button.classList.remove("busy");
  button.removeAttribute("aria-busy");
  if (button._labelNodes) {
    button.replaceChildren(...button._labelNodes);
    button._labelNodes = null;
  }
}

async function withSpinner(button, task) {
  spin(button, true);
  try {
    return await task();
  } finally {
    spin(button, false);
  }
}

/* A checkbox with a drawn tick, in place of the browser one. */
function checkBox(checked, onChange, label, iconName = null) {
  const input = el("input", {
    type: "checkbox",
    class: "check-input",
    checked: checked ? true : null,
    onchange: (event) => onChange(event.currentTarget.checked),
  });
  return el(
    "label",
    { class: "check" },
    input,
    el("span", { class: "check-box", "aria-hidden": "true" }),
    iconName ? el("span", { class: "check-icon", "aria-hidden": "true" }, icon(iconName)) : null,
    label ? el("span", { text: label }) : null
  );
}

/* ---------- theme ---------- */

/* The saved value is "system", "light" or "dark". "system" is the default. */
const THEME_KEY = "leafrown-theme";
const THEME_PREFS = ["system", "light", "dark"];

function systemDark() {
  return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

function themePref() {
  let saved = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
  } catch (err) {
    saved = null;
  }
  return THEME_PREFS.includes(saved) ? saved : "system";
}

function theme() {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function applyTheme() {
  const pref = themePref();
  const next = pref === "system" ? (systemDark() ? "dark" : "light") : pref;
  document.documentElement.dataset.theme = next;
  /* PWA title bar follows the app background. */
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", next === "dark" ? "#0F0F0F" : "#FAFAFA");
  return next;
}

function lightModeWarned() {
  try { return sessionStorage.getItem("leafrown-light-warned") === "1"; }
  catch (err) { return false; }
}
function markLightModeWarned() {
  try { sessionStorage.setItem("leafrown-light-warned", "1"); }
  catch (err) { /* Private mode may block storage. */ }
}

function showLightModeWarning(onConfirm, onCancel) {
  const previous = document.activeElement;
  let done = false;
  const close = (confirmed) => {
    if (done) return;
    done = true;
    document.removeEventListener("keydown", onKey);
    back.remove();
    if (previous && previous.focus) previous.focus();
    if (confirmed) onConfirm();
    else onCancel();
  };
  const onKey = (event) => { if (event.key === "Escape") close(false); };
  const yesButton = el("button", { class: "btn primary", type: "button", text: "Yeah", onclick: () => close(true) });
  const noButton = el("button", { class: "btn", type: "button", text: "Back off", onclick: () => close(false) });
  const dialog = el(
    "div",
    { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": "Enable light mode" },
    el("h2", { class: "modal-title", text: "Do you wish to enable light mode?" }),
    el("p", { class: "modal-body", text: "This may destroy your eyes." }),
    el("div", { class: "modal-actions" }, noButton, yesButton)
  );
  const back = el("div", { class: "modal-back", onclick: (event) => { if (event.target === back) close(false); } }, dialog);
  document.body.append(back);
  document.addEventListener("keydown", onKey);
  yesButton.focus();
}

function applyThemePref(pref) {
  if (!THEME_PREFS.includes(pref)) return;
  try {
    if (pref === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, pref);
  } catch (err) {
    /* Private mode may block storage. The theme still works for this visit. */
  }
  applyTheme();
}

function setThemePref(pref) {
  if (!THEME_PREFS.includes(pref)) return;
  const next = pref === "system" ? (systemDark() ? "dark" : "light") : pref;
  if (next === "light" && theme() === "dark" && !lightModeWarned()) {
    showLightModeWarning(
      () => {
        markLightModeWarned();
        applyThemePref(pref);
        if (typeof render === "function") {
          const scroller = document.querySelector(".main");
          const pos = scroller ? scroller.scrollTop : window.scrollY;
          render();
          const next = document.querySelector(".main");
          if (next) next.scrollTop = pos;
          else window.scrollTo(0, pos);
        }
      },
      () => {
        markLightModeWarned();
      }
    );
    return;
  }
  applyThemePref(pref);
}

window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
  if (themePref() !== "system") return;
  applyTheme();
  render();
});

/* ---------- sidebar position ---------- */

/* "left" is the default. The value is "left" or "right". */
const NAV_KEY = "leafrown-nav";
const NAV_PREFS = ["left", "right"];

function navPref() {
  let saved = null;
  try {
    saved = localStorage.getItem(NAV_KEY);
  } catch (err) {
    saved = null;
  }
  return NAV_PREFS.includes(saved) ? saved : "left";
}

function applyNav() {
  document.documentElement.dataset.nav = navPref();
}

function setNavPref(pref) {
  if (!NAV_PREFS.includes(pref)) return;
  try {
    if (pref === "left") localStorage.removeItem(NAV_KEY);
    else localStorage.setItem(NAV_KEY, pref);
  } catch (err) {
    /* Private mode may block storage. The sidebar still moves for this visit. */
  }
  applyNav();
}

/* ---------- mobile user interface ---------- */

/* On when the link has ?mobile=true, or on a phone or a tall touch screen.
   A desktop browser, and desktop site mode on a phone, never gets it. */
function mobileUiWanted() {
  const param = new URLSearchParams(location.search).get("mobile");
  if (param !== null) {
    const value = String(param).toLowerCase();
    if (["1", "true", "on", "yes"].includes(value)) return true;
    if (["0", "false", "off", "no"].includes(value)) return false;
  }
  const ua = navigator.userAgent || "";
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua);
  const fine = !!(window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches);
  /* Desktop browser, or the wide desktop site view on a phone. */
  if ((fine && !mobileUa) || (!mobileUa && window.innerWidth >= 900)) return false;
  const narrow = !!(window.matchMedia && window.matchMedia("(max-width: 640px)").matches);
  const touch = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  const ratio = window.innerHeight > 0 ? window.innerWidth / window.innerHeight : 1;
  return narrow || touch || ratio <= 0.75;
}

function applyMobileUi() {
  if (mobileUiWanted()) document.documentElement.dataset.mobile = "on";
  else delete document.documentElement.dataset.mobile;
}

window.addEventListener("resize", applyMobileUi);
window.addEventListener("orientationchange", applyMobileUi);

/* ---------- font ---------- */

/* Public Sans is the default. Users can choose Inter, Geist Sans or Lexend instead. */
const FONT_KEY = "leafrown-font";
const FONT_PREFS = ["public", "inter", "geist", "lexend"];
const FONT_NAMES = { inter: "Inter", geist: "Geist Sans", lexend: "Lexend", public: "Public Sans" };
const FONT_CSS = { inter: '"Inter"', geist: '"Geist"', lexend: '"Lexend"', public: '"Public Sans"' };

function fontPref() {
  const fromServer = data.settings && data.settings.font ? data.settings.font : null;
  if (fromServer && FONT_PREFS.includes(fromServer)) return fromServer;
  let saved = null;
  try {
    saved = localStorage.getItem(FONT_KEY);
  } catch (err) {
    saved = null;
  }
  /* People who chose Plus Jakarta Sans keep it. The default is Inter now. */
  const legacy = saved === "plus" ? "public" : saved;
  return FONT_PREFS.includes(legacy) ? legacy : "public";
}

function applyFont(pref) {
  const next = FONT_PREFS.includes(pref) ? pref : "public";
  document.documentElement.dataset.font = next;
  return next;
}

function setFontPref(pref) {
  if (!FONT_PREFS.includes(pref)) return;
  try {
    localStorage.setItem(FONT_KEY, pref);
  } catch (err) {
    /* Private mode may block storage. The font still works for this visit. */
  }
  applyFont(pref);
}

/* ---------- terms ---------- */

let termsModalOpen = false;

function termsBody() {
  return el(
    "div",
    { class: "terms-body" },
    el("h3", { class: "terms-h", text: "Terms of Service" }),
    el("p", { class: "terms-p", text: "Leafrown is a small social app for sharing posts and talking with people. You may use it only if you follow these terms." }),
    el("p", { class: "terms-p", text: "You are responsible for what you post. Do not post anything illegal, hateful, or that harms other people." }),
    el("p", { class: "terms-p", text: "We may remove content or accounts that break these terms. Staff may delete accounts when needed." }),
    el("p", { class: "terms-p", text: "The service is given as is. We do not promise that it will always work or that no data will be lost." }),
    el("h3", { class: "terms-h", text: "Terms of Use" }),
    el("p", { class: "terms-p", text: "Use a respectful name and avatar. Do not spam, scam, or pretend to be someone else." }),
    el("p", { class: "terms-p", text: "Do not try to break the app, read other people's data, or send harmful files." }),
    el("p", { class: "terms-p", text: "You must be old enough to use the app where you live." }),
    el("p", { class: "terms-p", text: "By creating an account you agree to both sets of terms." })
  );
}

function termsDialog(options) {
  options = options || {};
  const onAccept = options.onAccept || null;
  if (termsModalOpen) return;
  termsModalOpen = true;
  const previous = document.activeElement;
  let done = false;
  const close = (accepted) => {
    if (done) return;
    done = true;
    document.removeEventListener("keydown", onKey);
    back.remove();
    termsModalOpen = false;
    if (previous && previous.focus) previous.focus();
    if (accepted && onAccept) onAccept();
  };
  const onKey = (event) => { if (event.key === "Escape" && !onAccept) close(false); };
  const acceptButton = onAccept
    ? el("button", { class: "btn primary", type: "button", text: "I have read and accept", onclick: () => close(true) })
    : null;
  const closeButton = !onAccept
    ? el("button", { class: "btn", type: "button", text: "Close", onclick: () => close(false) })
    : null;
  const dialog = el(
    "div",
    { class: "modal terms-modal", role: "dialog", "aria-modal": "true", "aria-label": "Terms of Service and Terms of Use" },
    el("h2", { class: "modal-title", text: "Terms of Service and Terms of Use" }),
    termsBody(),
    el("div", { class: "modal-actions" + (onAccept ? " center" : ""), }, acceptButton, closeButton)
  );
  const back = el("div", { class: "modal-back", onclick: (event) => { if (event.target === back && !onAccept) close(false); } }, dialog);
  document.body.append(back);
  document.addEventListener("keydown", onKey);
  if (acceptButton) acceptButton.focus();
  else if (closeButton) closeButton.focus();
}

function maybeTermsPrompt() {
  const user = me();
  if (!user) return;
  if (route().name === "landing") return;
  if ((user.termsVersion || 0) >= TERMS_VERSION) return;
  termsDialog({
    onAccept: async () => {
      try {
        const res = await api("/terms/accept", { method: "POST" });
        if (data.user) data.user.termsVersion = (res && res.termsVersion) || TERMS_VERSION;
        const row = viewerRow();
        if (row) row.termsVersion = TERMS_VERSION;
        toast("Thanks. You accepted the terms.");
      } catch (err) {
        toast(err && err.message ? err.message : "Could not accept the terms.");
      }
      render();
    },
  });
}

/* ---------- routing ---------- */

function route(hash) {
  const where = hash === undefined ? location.hash : String(hash || "");
  let raw = where.replace(/^#\/?/, "");
  /* A hash like #/ is the home page. Only a page with no hash at all
     reads the path, like /landing. */
  if (!raw && where.length < 2) {
    const clean = location.pathname.replace(/^\//, "");
    if (clean && !["index.html", "200.html", "post.html", "landing.html"].includes(clean)) raw = clean + location.search;
  }
  const [namePart, restPart] = raw.split("?");
  const [name, rest] = namePart.split("/");
  targetCommentId = name === "post" && restPart ? (new URLSearchParams(restPart).get("c") || null) : null;
  if (name === "create") return { name: "create", edit: restPart ? (new URLSearchParams(restPart).get("edit") || "") : "" };
  if (name === "settings") return { name: "settings" };
  if (name === "terminal") return { name: "terminal" };
  if (name === "landing") return { name: "landing" };
  if (name === "friends") return { name: "friends" };
  if (name === "notifications") return { name: "notifications" };
  if (name === "feedback") return { name: "feedback" };
  if (name === "search") return { name: "search" };
  if (name === "post" && rest) {
    const source = restPart ? (new URLSearchParams(restPart).get("source") || "") : "";
    return { name: "post", id: decodeURIComponent(rest), source };
  }
  if (name === "u" && rest) return { name: "profile", username: decodeURIComponent(rest) };
  if (name === "discussion" && rest) return { name: "discussion", handle: decodeURIComponent(rest) };
  if (name === "discussions") return { name: "discussions" };
  if (name === "global") return { name: "global" };
  return { name: "home" };
}

/* ---------- auth ---------- */

/* The captcha (Cloudflare Turnstile), drawn by Leafrown. The widget on the
   server side is set to run with no box at all. This code makes our own
   box, in the app's style, and starts the real Cloudflare check when the
   person taps it. The answer still comes from Cloudflare, and the server
   still checks it. With no key, no box shows and the login works as before. */
function loadCaptchaScript() {
  if (window.turnstile) return Promise.resolve();
  if (!captchaLoading) {
    captchaLoading = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => resolve();
      document.head.append(script);
    });
  }
  return captchaLoading;
}

function captchaPaint(box) {
  const check = box.querySelector(".captcha-check");
  const label = box.querySelector(".captcha-label");
  const mark = box.querySelector(".captcha-mark");
  if (!check || !label || !mark) return;
  check.classList.toggle("busy", !!captchaPending);
  check.classList.toggle("done", !!captchaToken && !captchaPending);
  check.setAttribute("aria-checked", captchaToken && !captchaPending ? "true" : "false");
  check.setAttribute("aria-label", captchaToken && !captchaPending ? "Captcha passed" : "Confirm you are human");
  label.textContent = captchaPending ? "Checking you are human..." : captchaToken ? "You are human" : "Confirm you are human";
  mark.textContent = captchaToken && !captchaPending ? "\u2713" : "";
}

function mountCaptcha(box) {
  captchaToken = "";
  captchaWidget = null;
  captchaPending = null;
  if (!box) return;
  if (!captchaKey) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.replaceChildren(
    el(
      "button",
      {
        class: "captcha-check",
        type: "button",
        "aria-checked": "false",
        "aria-label": "Confirm you are human",
        title: "Confirm you are human",
        onclick: () => runCaptcha(box),
      },
      el("span", { class: "captcha-mark", "aria-hidden": "true" })
    ),
    el("span", { class: "captcha-label", text: "Confirm you are human" }),
    el("span", { class: "captcha-note", text: "Protected by Cloudflare" })
  );
  captchaPaint(box);
  loadCaptchaScript().then(() => {
    if (!window.turnstile || !box.isConnected) return;
    captchaWidget = window.turnstile.render(box, {
      sitekey: captchaKey,
      /* This widget runs with no box. Our own box above does the talking.
         The run waits for a tap (execution: "execute"), and we start it
         from runCaptcha(). The token comes back through the callback. */
      execution: "execute",
      appearance: "interaction-only",
      size: "flexible",
      theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
      callback: (token) => {
        captchaToken = token || "";
        const pending = captchaPending;
        captchaPending = null;
        captchaPaint(box);
        if (pending) pending.resolve(!!captchaToken);
      },
      "expired-callback": () => {
        captchaToken = "";
        const pending = captchaPending;
        captchaPending = null;
        captchaPaint(box);
        if (pending) pending.resolve(false);
      },
      "error-callback": () => {
        captchaToken = "";
        const pending = captchaPending;
        captchaPending = null;
        captchaPaint(box);
        if (pending) pending.resolve(false);
      },
    });
  });
}

/* Starts the real check. Resolves true when Cloudflare passes the person.
   When the box is tapped with no submit waiting, it just fills the token. */
function runCaptcha(box) {
  if (!captchaKey) return Promise.resolve(true);
  if (captchaToken) return Promise.resolve(true);
  if (captchaPending) return captchaPending.promise;
  let settle;
  const promise = new Promise((resolve) => { settle = resolve; });
  captchaPending = { promise, resolve: settle };
  captchaPaint(box);
  loadCaptchaScript().then(() => {
    if (!window.turnstile || captchaWidget === null) {
      const pending = captchaPending;
      captchaPending = null;
      captchaPaint(box);
      if (pending) pending.resolve(false);
      return;
    }
    try {
      window.turnstile.execute(captchaWidget);
    } catch (err) {
      const pending = captchaPending;
      captchaPending = null;
      captchaPaint(box);
      if (pending) pending.resolve(false);
    }
  });
  return promise;
}

/* A used captcha answer works once. Ask for a fresh one after each try. */
function resetCaptcha() {
  captchaToken = "";
  if (window.turnstile && captchaWidget !== null) {
    try { window.turnstile.reset(captchaWidget); } catch (err) {}
  }
  const box = document.querySelector(".captcha-box");
  if (box) captchaPaint(box);
}

/* The captcha box, in the app's style. The real check runs behind it. */
function captchaBox() {
  return el("div", { class: "captcha-box", hidden: !captchaKey });
}

/* Full-screen captcha gate for unusual activity. */
function captchaGateView() {
  const wrap = el("div", { class: "auth" });
  const card = el("div", { class: "auth-card captcha-gate-card" });
  const msg = el("p", { class: "notice", text: "We noticed unusual activity. Finish the captcha to continue." });
  const err = el("p", { class: "err", role: "alert", text: "", hidden: true });
  const box = captchaBox();
  const go = el("button", { class: "btn primary block", type: "button", text: "Continue" });
  go.addEventListener("click", () => {
    if (!captchaKey) { captchaChallenge = false; render(); return; }
    if (!captchaToken) { err.textContent = "Finish the captcha first, then try again."; err.hidden = false; return; }
    err.textContent = ""; err.hidden = true;
    captchaChallenge = false;
    resetCaptcha();
    render();
  });
  card.append(el("h1", { class: "auth-brand", text: "Leafrown" }), msg, box, err, go);
  wrap.append(card);
  setTimeout(() => mountCaptcha(box), 0);
  return wrap;
}

/* ---------- landing ---------- */

/* The landing page shows to logged-out people who are new here.
   It is always open at /landing and #/landing. */
const LANDING_KEY = "leafrown-landing-seen";

function landingSeen() {
  try {
    return localStorage.getItem(LANDING_KEY) === "1";
  } catch (err) {
    return false;
  }
}

function markLandingSeen() {
  try {
    localStorage.setItem(LANDING_KEY, "1");
  } catch (err) {
    /* Private mode may block storage. The landing still works this visit. */
  }
}

/* Light reveal for the landing sections below the hero. */
function initLandingReveal(root) {
  if (!root || !("IntersectionObserver" in window)) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const section = root.querySelector(".lp-points");
  if (!section) return;
  section.classList.add("lp-reveal");
  const show = () => section.classList.add("lp-in");
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      show();
      observer.disconnect();
    }
  }, { threshold: 0.12 });
  observer.observe(section);
  requestAnimationFrame(() => {
    const box = section.getBoundingClientRect();
    const height = window.innerHeight || document.documentElement.clientHeight || 0;
    if (box.top < height && box.bottom > 0) show();
  });
}

function landingView(user) {
  const signedIn = !!user;
  const leaveLanding = () => {
    const here = route().name;
    if (here === "post" || here === "discussion") render();
    else go("#/");
  };
  const startAuth = (mode) => {
    markLandingSeen();
    authMode = mode;
    authError = "";
    signupStartedAt = Date.now();
    leaveLanding();
  };
  const openApp = () => {
    leaveLanding();
  };
  const button = (text, onclick, cls) => el("button", { class: cls, type: "button", text, onclick });
  const themeSwitch = el("div", { class: "lp-theme", role: "group", "aria-label": "Theme" });
  const modes = ["light", "dark"].map((mode) => {
    const b = button(mode === "light" ? "Light" : "Dark", () => {
      setThemePref(mode);
      mark();
    });
    b.dataset.mode = mode;
    return b;
  });
  const mark = () => {
    const pref = themePref();
    const now = pref === "system" ? (systemDark() ? "dark" : "light") : pref;
    modes.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === now)));
  };
  mark();
  themeSwitch.append(...modes);
  const photo = (file, cls, alt) =>
    el("img", { class: cls, src: "/sample-posts/" + file + ".jpg?v=1333", alt });
  const point = (title, text) => el("div", {}, el("h2", { text: title }), el("p", { text }));
  const view = el(
    "div",
    { class: "lp" },
    el(
      "header",
      { class: "lp-top" },
      el(
        "div",
        { class: "lp-brand" },
        el("img", { src: "/favicon.svg?v=1588", alt: "" }),
        el("span", { text: "Leafrown" })
      ),
      el(
        "div",
        { class: "lp-top-right" },
        themeSwitch,
        signedIn ? null : button("Sign in", () => startAuth("in"), "link-btn lp-signin")
      )
    ),
    el(
      "main",
      {},
      el(
        "section",
        { class: "lp-hero" },
        el(
          "div",
          {},
          el("h1", {}, "Small posts, kept close."),
          el("p", { class: "lp-lead", text: "Share posts with the internet." }),
          signedIn
            ? button("Open Leafrown", openApp, "btn primary lp-go")
            : button("Create account", () => startAuth("up"), "btn primary lp-go")
        ),
        el(
          "div",
          { class: "lp-art" },
          photo("juniper", "lp-main-photo", "A potted fern on a sunny windowsill"),
          photo("moss", "lp-inset", "A seedling in morning light"),
          el("p", { class: "lp-card" }, el("strong", { text: "new fronds!" }), el("span", { text: "Shared with friends" }))
        )
      ),
      el(
        "section",
        { class: "lp-points", "aria-label": "What you can do" },
        point("Pick your audience", "Keep a post to your followers or your friends when it isn\u2019t for everyone."),
        point("Set the tone", "Decide whether a post takes comments or GIFs."),
        point("Join a discussion", "Talk things over with others, away from your own posts.")
      )
    )
  );
  initLandingReveal(view);
  return view;
}

function authView() {
  const isIn = authMode === "in";
  const form = el("form", { class: "form", novalidate: true });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submitAuth(form, isIn);
  });

  form.append(
    el(
      "div",
      {},
      el("label", { class: "label", for: "auth-username", text: "Username" }),
      el("input", {
        class: "field",
        id: "auth-username",
        name: "username",
        autocomplete: "username",
        autocapitalize: "none",
        spellcheck: "false",
        placeholder: "yourname",
        maxlength: "20",
      })
    )
  );

  if (!isIn) {
    form.append(
      el(
        "div",
        { class: "trap-field", "aria-hidden": "true" },
        el("label", { for: "auth-contact-email", text: "Contact email (leave empty)" }),
        el("input", {
          class: "field",
          id: "auth-contact-email",
          name: "leafrownField",
          type: "text",
          tabindex: "-1",
          autocomplete: "off",
        })
      )
    );
    form.append(
      el(
        "div",
        {},
        el("label", { class: "label", for: "auth-name", text: "Display name" }),
        el("input", {
          class: "field",
          id: "auth-name",
          name: "name",
          autocomplete: "name",
          placeholder: "Your name (optional)",
          maxlength: "20",
        })
      )
    );
  }

  form.append(
    el(
      "div",
      {},
      el("label", { class: "label", for: "auth-password", text: "Password" }),
      el("input", {
        class: "field",
        id: "auth-password",
        name: "password",
        type: "password",
        autocomplete: isIn ? "current-password" : "new-password",
        placeholder: isIn ? "Your password" : "At least 6 characters",
      })
    )
  );

  form.append(captchaBox());
  form.append(el("p", { class: "err", role: "alert", text: authError || "", hidden: !authError }));

  form.append(el("button", { class: "btn primary block", type: "submit", text: isIn ? "Sign in" : "Create account" }));
  if (!isIn) {
    form.append(
      el(
        "p",
        { class: "switch", style: "white-space: nowrap; font-size: 12px;" },
        "By creating an account, you agree to the ",
        el("a", { class: "text-link terms-link", href: "#", text: "Terms of Service & Terms of Use.", onclick: (e) => { e.preventDefault(); termsDialog({}); } })
      )
    );
  }
  signupStartedAt = Date.now();
  mountCaptcha(form.querySelector(".captcha-box"));

  return el(
    "div",
    { class: "auth" },
    el(
      "div",
      { class: "auth-card" },
      el("h1", { class: "auth-brand", text: "Leafrown" }),
      el("p", {
        class: "auth-sub",
        text: isIn ? "Sign in to share posts with people." : "Make an account to post text and images.",
      }),
      form,
      el(
        "p",
        { class: "switch" },
        isIn ? "No account yet? " : "Already have an account? ",
        el("button", {
          type: "button",
          text: isIn ? "Create one" : "Sign in",
          onclick: () => {
            authMode = isIn ? "up" : "in";
            authError = "";
            signupStartedAt = Date.now();
            render();
          },
        })
      )
    )
  );
}

async function submitAuth(form, isIn) {
  const button = form.querySelector('button[type="submit"]');
  return withSpinner(button, () => submitAuthInner(form, isIn));
}

async function submitAuthInner(form, isIn) {
  const username = form.elements.username.value.trim().toLowerCase();
  const password = form.elements.password.value;
  const name = isIn ? "" : form.elements.name.value.trim();
  /* Show the problem under the fields and keep what you typed. */
  const fail = (message) => {
    authError = message;
    const box = form.querySelector(".err");
    if (!box) {
      render();
      return;
    }
    box.textContent = message;
    box.hidden = !message;
    const input = form.querySelector("input");
    if (input) input.focus({ preventScroll: true });
  };

  if (!isIn) {
    const nameProblem = checkDisplayName(name, null);
    if (nameProblem) return fail(nameProblem);
    const userProblem = checkUsername(username, null);
    if (userProblem) return fail(userProblem);
    if (usernameTaken(username, null)) return fail("This username is unavailable.");
  } else if (!username) {
    return fail("Type your username.");
  }
  if (password.length < 6) return fail("Use a password with at least 6 characters.");
  if (captchaKey && !captchaToken) {
    const passed = await runCaptcha(form.querySelector(".captcha-box"));
    if (!passed) return fail("Finish the captcha first, then try again.");
  }

  const body = { username, password, name, cfToken: captchaToken };
  if (!isIn) {
    body.leafrownField = form.elements.leafrownField ? form.elements.leafrownField.value : "";
    body.startedMs = signupStartedAt;
    body.acceptedTerms = true;
  }
  try {
    await api(isIn ? "/signin" : "/signup", { method: "POST", body });
    await refresh();
  } catch (err) {
    resetCaptcha();
    return fail(err.message);
  }

  authError = "";
  if (!isIn) {
    draft = { image: null, images: [], gif: null, video: null, keepVideo: false, caption: "", tags: "", allowComments: true, allowGifs: true, followersOnly: false, friendsOnly: false, friendsComment: false, asBrand: false };
    toast("Account created.");
  }
  /* A shared post or discussion link still works after the sign-in. */
  const here = route().name;
  if (here === "post" || here === "discussion") render();
  else go("#/");
}

async function signOut() {
  try {
    await api("/signout", { method: "POST" });
  } catch (err) {
    toast(err.message);
  }
  data = { ...EMPTY_DATA };
  saveAuthState(null);
  authMode = "in";
  authError = "";
  editingProfile = false;
  if (activeComments) activeComments.close();
  go("#/");
  render();
}

/* ---------- posts ---------- */

/* A reaction paints at once. The server answer comes later.
   This set stops a second tap while the first one is on its way. */
const reactionPending = new Set();

/* Writes a post reaction into the local data and repaints the buttons.
   pop is "like", "dislike" or false: which button may bounce. */
function applyPostReaction(postId, userId, liked, disliked, pop) {
  data.likes = data.likes || {};
  data.dislikes = data.dislikes || {};
  setReaction(data.likes, postId, userId, liked);
  setReaction(data.dislikes, postId, userId, disliked);
  updatePostButtons(postId, pop);
}

/* The same for a comment. */
function applyCommentReaction(commentId, userId, liked, disliked, pop) {
  data.commentLikes = data.commentLikes || {};
  data.commentDislikes = data.commentDislikes || {};
  setCommentReaction(data.commentLikes, commentId, userId, liked);
  setCommentReaction(data.commentDislikes, commentId, userId, disliked);
  updateCommentButtons(commentId, pop);
  if (activeComments) activeComments.paint();
}

async function toggleLike(postId) {
  const user = me();
  if (!user) return;
  const key = "post:" + postId;
  if (reactionPending.has(key)) return;
  const likedBefore = ((data.likes || {})[postId] || []).includes(user.id);
  const dislikedBefore = ((data.dislikes || {})[postId] || []).includes(user.id);
  applyPostReaction(postId, user.id, !likedBefore, false, likedBefore ? false : "like");
  if (!likedBefore) {
    popPostId = postId;
    setTimeout(() => {
      popPostId = null;
      document.querySelectorAll(".post .act.pop").forEach((b) => b.classList.remove("pop"));
    }, 420);
  }
  reactionPending.add(key);
  try {
    const result = await api("/posts/" + encodeURIComponent(postId) + "/like", { method: "POST" });
    /* Use the server answer in case the guess was wrong. */
    applyPostReaction(postId, user.id, !!result.on, false, false);
  } catch (err) {
    /* Put the old state back. */
    applyPostReaction(postId, user.id, likedBefore, dislikedBefore, false);
    toast(err.message);
  } finally {
    reactionPending.delete(key);
  }
}

/* Like YouTube: only the number and the heart change. The post stays. */
function paintCount(span, n) {
  if (!span) return;
  span.textContent = String(n);
  span.hidden = !n;
}
function animateCount(span) {
  if (!span) return;
  span.classList.remove("count-bump");
  void span.offsetWidth;
  span.classList.add("count-bump");
}
function updatePostButtons(postId, pop) {
  const node = document.querySelector('.post[data-post-id="' + postId.replace(/"/g, "") + '"]');
  if (!node) return false;
  const viewer = me();
  if (!viewer) return false;
  const likes = (data.likes || {})[postId] || [];
  const dislikes = (data.dislikes || {})[postId] || [];
  /* Only top-level comments count. Replies do not add to the number. */
  const comments = (data.comments || []).filter((c) => c.postId === postId && !c.parentId);
  const liked = likes.includes(viewer.id);
  const disliked = dislikes.includes(viewer.id);
  const popLike = pop === true || pop === "like";
  const popDislike = pop === "dislike";
  const btns = node.querySelectorAll(".post-actions .act");
  const [likeBtn, dislikeBtn, commentBtn] = btns;
  if (likeBtn) {
    const was = likeBtn.classList.contains("liked");
    likeBtn.classList.toggle("liked", liked);
    likeBtn.setAttribute("aria-pressed", liked ? "true" : "false");
    likeBtn.title = liked ? "Unlike" : "Like";
    likeBtn.setAttribute("aria-label", (liked ? "Unlike" : "Like") + (likes.length ? ", " + likes.length + " likes" : ""));
    if (popLike && liked && !was) likeBtn.classList.add("pop");
    const span = likeBtn.querySelector(".act-count");
    paintCount(span, likes.length);
    if (popLike) animateCount(span);
  }
  if (dislikeBtn) {
    const wasDisliked = dislikeBtn.classList.contains("disliked");
    dislikeBtn.classList.toggle("disliked", disliked);
    dislikeBtn.setAttribute("aria-pressed", disliked ? "true" : "false");
    dislikeBtn.title = disliked ? "Remove dislike" : "Dislike";
    dislikeBtn.setAttribute("aria-label", (disliked ? "Remove dislike" : "Dislike") + (dislikes.length ? ", " + dislikes.length + " dislikes" : ""));
    if (popDislike && disliked && !wasDisliked) dislikeBtn.classList.add("pop");
    const spanD = dislikeBtn.querySelector(".act-count");
    paintCount(spanD, dislikes.length);
    if (popDislike) animateCount(spanD);
  }
  if (commentBtn) {
    commentBtn.setAttribute("aria-label", "Comments" + (comments.length ? ", " + comments.length : ""));
    paintCount(commentBtn.querySelector(".act-count"), comments.length);
  }
  return true;
}
function updateCommentButtons(commentId, pop) {
  const node = document.getElementById("comment-" + commentId);
  if (!node) return false;
  const viewer = me();
  if (!viewer) return false;
  const likes = (data.commentLikes || {})[commentId] || [];
  const dislikes = (data.commentDislikes || {})[commentId] || [];
  const liked = likes.includes(viewer.id);
  const disliked = dislikes.includes(viewer.id);
  // Order is fixed: like is the first action, dislike the second.
  const popLike = pop === true || pop === "like";
  const popDislike = pop === "dislike";
  const acts = node.querySelectorAll(".comment-meta .comment-act");
  const likeB = acts[0];
  const dislikeB = acts[1];
  if (likeB) {
    const was = likeB.classList.contains("liked");
    likeB.classList.toggle("liked", liked);
    likeB.setAttribute("aria-pressed", liked ? "true" : "false");
    likeB.title = liked ? "Unlike" : "Like";
    likeB.setAttribute("aria-label", (liked ? "Unlike" : "Like") + (likes.length ? ", " + likes.length + " likes" : ""));
    if (popLike && liked && !was) likeB.classList.add("pop");
    const span = likeB.querySelector(".act-count");
    paintCount(span, likes.length);
    if (popLike) animateCount(span);
  }
  if (dislikeB) {
    const wasDisliked = dislikeB.classList.contains("disliked");
    dislikeB.classList.toggle("disliked", disliked);
    dislikeB.setAttribute("aria-pressed", disliked ? "true" : "false");
    dislikeB.title = disliked ? "Remove dislike" : "Dislike";
    dislikeB.setAttribute("aria-label", (disliked ? "Remove dislike" : "Dislike") + (dislikes.length ? ", " + dislikes.length + " dislikes" : ""));
    if (popDislike && disliked && !wasDisliked) dislikeB.classList.add("pop");
    const spanD = dislikeB.querySelector(".act-count");
    paintCount(spanD, dislikes.length);
    if (popDislike) animateCount(spanD);
  }
  return true;
}

/* Rebuilds one post card in place. The rest of the page stays as it is. */
function repaintPost(postId) {
  const node = document.querySelector('.post[data-post-id="' + postId.replace(/"/g, '') + '"]');
  const viewer = me();
  const post = postById(postId);
  if (!node || !viewer || !post) return false;
  node.replaceWith(postCard(post, viewer, false));
  return true;
}

/* Keeps one reaction list in line with the server answer. */
function setReaction(map, postId, userId, on) {
  if (!map[postId]) map[postId] = [];
  const list = map[postId];
  const at = list.indexOf(userId);
  if (on && at === -1) list.push(userId);
  if (!on && at !== -1) list.splice(at, 1);
}

async function toggleDislike(postId) {
  const user = me();
  if (!user) return;
  const key = "post:" + postId;
  if (reactionPending.has(key)) return;
  const likedBefore = ((data.likes || {})[postId] || []).includes(user.id);
  const dislikedBefore = ((data.dislikes || {})[postId] || []).includes(user.id);
  applyPostReaction(postId, user.id, false, !dislikedBefore, dislikedBefore ? false : "dislike");
  if (!dislikedBefore) {
    setTimeout(() => {
      document.querySelectorAll(".post .act.pop").forEach((b) => b.classList.remove("pop"));
    }, 420);
  }
  reactionPending.add(key);
  try {
    const result = await api("/posts/" + encodeURIComponent(postId) + "/dislike", { method: "POST" });
    applyPostReaction(postId, user.id, false, !!result.on, false);
  } catch (err) {
    applyPostReaction(postId, user.id, likedBefore, dislikedBefore, false);
    toast(err.message);
  } finally {
    reactionPending.delete(key);
  }
}

/* Keeps one comment reaction list in line with the server answer. */
function setCommentReaction(map, commentId, userId, on) {
  if (!map[commentId]) map[commentId] = [];
  const list = map[commentId];
  const at = list.indexOf(userId);
  if (on && at === -1) list.push(userId);
  if (!on && at !== -1) list.splice(at, 1);
}

async function toggleCommentLike(commentId) {
  const user = me();
  if (!user) return;
  const key = "comment:" + commentId;
  if (reactionPending.has(key)) return;
  const likedBefore = ((data.commentLikes || {})[commentId] || []).includes(user.id);
  const dislikedBefore = ((data.commentDislikes || {})[commentId] || []).includes(user.id);
  applyCommentReaction(commentId, user.id, !likedBefore, false, likedBefore ? false : "like");
  if (!likedBefore) {
    popCommentId = commentId;
    setTimeout(() => {
      popCommentId = null;
    }, 420);
  }
  reactionPending.add(key);
  let on = !likedBefore;
  try {
    const result = await api("/comments/" + encodeURIComponent(commentId) + "/like", { method: "POST" });
    on = !!result.on;
    applyCommentReaction(commentId, user.id, on, false, false);
  } catch (err) {
    applyCommentReaction(commentId, user.id, likedBefore, dislikedBefore, false);
    toast(err.message);
    return;
  } finally {
    reactionPending.delete(key);
  }
  const target = (data.comments || []).find((c) => c.id === commentId);
  if (target && route().name === "post") updatePostButtons(target.postId, false);
}

async function toggleCommentDislike(commentId) {
  const user = me();
  if (!user) return;
  const key = "comment:" + commentId;
  if (reactionPending.has(key)) return;
  const likedBefore = ((data.commentLikes || {})[commentId] || []).includes(user.id);
  const dislikedBefore = ((data.commentDislikes || {})[commentId] || []).includes(user.id);
  applyCommentReaction(commentId, user.id, false, !dislikedBefore, dislikedBefore ? false : "dislike");
  reactionPending.add(key);
  try {
    const result = await api("/comments/" + encodeURIComponent(commentId) + "/dislike", { method: "POST" });
    applyCommentReaction(commentId, user.id, false, !!result.on, false);
  } catch (err) {
    applyCommentReaction(commentId, user.id, likedBefore, dislikedBefore, false);
    toast(err.message);
    return;
  } finally {
    reactionPending.delete(key);
  }
  const target = (data.comments || []).find((c) => c.id === commentId);
  if (target && route().name === "post") updatePostButtons(target.postId, false);
}

async function togglePinComment(commentId) {
  const target = (data.comments || []).find((c) => c.id === commentId);
  if (!target) return;
  try {
    await api("/comments/" + encodeURIComponent(commentId) + "/pin", { method: "POST" });
  } catch (err) {
    toast(err.message);
    return;
  }
  await reload();
  if (activeComments) activeComments.paint();
  toast(target.pinned ? "Comment unpinned." : "Comment pinned.");
}

async function deleteComment(commentId) {
  const sure = await confirmDialog({
    title: "Delete this comment?",
    body: "The replies under it go too. This cannot be undone.",
  });
  if (!sure) return;
  const gone = (data.comments || []).find((c) => c.id === commentId);
  try {
    await api("/comments/" + encodeURIComponent(commentId), { method: "DELETE" });
  } catch (err) {
    toast(err.message);
    return;
  }
  const dropIds = new Set([commentId]);
  for (const c of data.comments || []) if (c.parentId === commentId) dropIds.add(c.id);
  for (const c of data.comments || []) if (dropIds.has(c.parentId)) dropIds.add(c.id);
  data.comments = (data.comments || []).filter((c) => !dropIds.has(c.id));
  data.commentLikes = data.commentLikes || {};
  data.commentDislikes = data.commentDislikes || {};
  delete data.commentLikes[commentId];
  delete data.commentDislikes[commentId];
  if (activeComments) activeComments.paint();
  if (gone && repaintPost(gone.postId)) toast("Comment deleted.");
  else await reload();
}

async function addComment(postId, text, parentId = null, gif = null) {
  const user = me();
  const body = String(text || "").trim();
  const gifUrl = gif && typeof gif.gifUrl === "string" ? gif.gifUrl : null;
  if (!user || (!body && !gifUrl)) return;
  try {
    await api("/posts/" + encodeURIComponent(postId) + "/comments", {
      method: "POST",
      body: { text: body.slice(0, 500), parentId, gifUrl, asBrand: leafrownMode && maySwitchBrand() },
    });
  } catch (err) {
    toast(err.message);
    return;
  }
  try {
    await refresh();
  } catch (err) {
    toast(err.message);
    return;
  }
  if (!updatePostButtons(postId, false)) repaintPost(postId);
  if (activeComments) activeComments.paint();
}

function canEditPost(post, viewer) {
  if (!post || !viewer) return false;
  if (post.userId === viewer.id) return true;
  return !!post.asBrand && String(viewer.username || "").toLowerCase() === "archshapes";
}

async function fetchAsDataUrl(src) {
  const headers = apiBase() && src.startsWith(apiBase() + "/api/") ? withAuthHeaders({}) : undefined;
  const res = await fetch(src, { credentials: apiCredentials(), headers });
  if (!res.ok) throw new Error("That image could not be loaded.");
  return readFileAsDataUrl(await res.blob());
}

/* Edit loads a post into the shared draft. The create page reads the post
   id from the link: #/create?edit=<post id>. */
async function loadDraftForEdit(post) {
  const images = post.imageUrls?.length ? post.imageUrls : post.imageUrl ? [post.imageUrl] : [];
  let gif = null;
  let photos = [];
  if (post.isGif && images.length) {
    gif = { dataUrl: await fetchAsDataUrl(images[0]) };
  } else {
    for (const src of images) photos.push(await fetchAsDataUrl(src));
  }
  // A video post keeps its existing clip on the server; we only need to
  // edit caption/tags/etc. Fetching the whole clip back often fails, so do
  // not load it into the draft.
  let keepVideo = false;
  if (post.videoUrl) keepVideo = true;
  draft = {
    image: photos[0] || null,
    images: photos,
    gif,
    video: null,
    videoThumb: null,
    keepVideo,
    caption: post.caption || "",
    tags: (post.tags || []).join(", "),
    allowComments: post.allowComments !== false,
    allowGifs: post.allowGifs !== false,
    followersOnly: !!post.followersOnly,
    friendsOnly: !!post.friendsOnly,
    friendsComment: !!post.friendsComment,
    asBrand: !!post.asBrand,
  };
  editingPostId = post.id;
  createView._choice = "post";
}

async function startEditPost(post) {
  const user = me();
  if (!canEditPost(post, user)) return;
  editLoadError = "";
  try {
    await loadDraftForEdit(post);
  } catch (err) {
    toast(err.message || "That post could not be opened for editing.");
    return;
  }
  editLoadKey = "id:" + post.id + "|done";
  go("#/create?edit=" + encodeURIComponent(post.id));
}

async function deletePost(postId) {
  const post = postById(postId);
  const user = me();
  if (!post || !user) return;
  if (post.userId !== user.id && !user.staff) return;
  const sure = await confirmDialog({
    title: "Delete this post?",
    body: "This cannot be undone.",
    confirmText: "Delete",
  });
  if (!sure) return;
  try {
    await api("/posts/" + encodeURIComponent(postId), { method: "DELETE" });
  } catch (err) {
    toast(err.message);
    return;
  }
  toast("Post deleted.");

  if (route().name === "post") {
    go("#/");
    await reload();
    return;
  }

  data.posts = (data.posts || []).filter((p) => p.id !== postId);
  for (const c of data.comments || []) {
    if (c.postId === postId) {
      delete (data.commentLikes || {})[c.id];
      delete (data.commentDislikes || {})[c.id];
    }
  }
  data.comments = (data.comments || []).filter((c) => c.postId !== postId);
  delete (data.likes || {})[postId];
  delete (data.dislikes || {})[postId];
  const node = document.querySelector('.post[data-post-id="' + postId + '"]');
  if (node) node.remove();
  else await reload();
}

function postLink(postId) {
  return location.origin + "/post/" + encodeURIComponent(postId) + "/?source=link";
}

/* Link to a post page, with where you came from. The post page reads it
   and shows the right Back link. */
/* The source for the page we are on now. "" falls back to plain Home. */
function currentSource() {
  const name = route().name;
  if (name === "global") return "global";
  if (name === "home") return "home";
  if (name === "discussions") return "discussions";
  if (name === "discussion") return "discussion";
  if (name === "profile") return "profile";
  if (name === "search") return "search";
  if (name === "notifications") return "notifications";
  return "";
}

function postHref(postId, source, extra = "") {
  const base = "#/post/" + encodeURIComponent(postId);
  const params = [];
  if (source) params.push("source=" + encodeURIComponent(source));
  if (extra) params.push(extra);
  return params.length ? base + "?" + params.join("&") : base;
}

/* Where "source" points, and the words for it. "link" and anything not
   known go back to Home. */
function postSourceInfo(source) {
  const known = {
    home: { label: "Back to Home", href: "#/" },
    global: { label: "Back to Global posts", href: "#/global" },
    discussions: { label: "Back to Discussions", href: "#/discussions" },
    discussion: null,
    profile: null,
    create: { label: "Back to Create", href: "#/create" },
    notifications: { label: "Back to Notifications", href: "#/notifications" },
    search: { label: "Back to Search", href: "#/search" },
    link: { label: "Back to Home", href: "#/" },
  };
  if (source === "discussions") return known.discussions;
  if (known[source]) return known[source];
  return known.home;
}

function copyText(text) {
  const field = el("textarea", { class: "copy-field", "aria-hidden": "true" });
  field.value = text;
  document.body.append(field);
  field.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (err) {
    ok = false;
  }
  field.remove();
  return ok;
}

async function sharePost(post) {
  const url = postLink(post.id);
  const author = userById(post.userId);
  const title = (author ? author.name || author.username : "Leafrown") + " on Leafrown";

  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }

  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied.");
    return;
  } catch (err) {
    /* Older browsers need the copy field. */
  }
  if (copyText(url)) toast("Link copied.");
  else toast("Could not copy the link.");
}

/* One GIF picker, shared by every comment box.
   It searches Giphy through our server, so the key stays on the server. */
const gifPickerRegistry = new Map();
const gifResultCache = new Map();

async function fetchGifs(query, page) {
  const key = (query || "") + "|" + page;
  if (gifResultCache.has(key)) return gifResultCache.get(key);
  const path = query ? "/gifs?q=" + encodeURIComponent(query) + "&page=" + page : "/gifs?page=" + page;
  const result = await api(path);
  const results = result.results || [];
  if (gifResultCache.size > 60) gifResultCache.clear();
  gifResultCache.set(key, results);
  return results;
}

function gifPicker(owner) {
  let entry = gifPickerRegistry.get(owner);
  if (entry) return entry;

  const search = el("input", {
    class: "field gif-search",
    type: "search",
    placeholder: "Search GIFs",
    "aria-label": "Search GIFs",
  });
  const grid = el("div", { class: "gif-grid", role: "listbox", "aria-label": "GIF results" });
  const colA = el("div", { class: "gif-col" });
  const colB = el("div", { class: "gif-col" });
  grid.append(colA, colB);
  let nextCol = 0;
  const status = el("p", { class: "notice gif-status", role: "status", text: "Loading GIFs…" });
  const panel = el("div", { class: "gif-panel", hidden: true }, search, status, grid);

  let timer = 0;
  let seq = 0;
  let selected = null;
  let onPick = null;

  let loadedQuery = null;
  let loadedPage = 0;
  let loadingMore = false;
  let noMore = false;

  const addResults = (results) => {
    for (const gif of results) {
      const targetCol = nextCol % 2 === 0 ? colA : colB;
      nextCol++;
        const button = el(
          "button",
          {
            class: "gif-thumb" + (selected && selected.gifUrl === gif.gifUrl ? " picked" : ""),
            type: "button",
            role: "option",
            "aria-selected": selected && selected.gifUrl === gif.gifUrl ? "true" : "false",
            title: gif.title || "GIF",
            "aria-label": "Use GIF: " + (gif.title || "GIF"),
          },
          (() => {
            const im = el("img", {
              src: gif.imageUrl,
              alt: "",
              loading: "lazy",
              decoding: "async",
              fetchpriority: "low",
              width: gif.width || undefined,
              height: gif.height || undefined,
            });
            im.addEventListener("load", () => im.classList.add("loaded"));
            if (im.complete && im.naturalWidth) im.classList.add("loaded");
            return im;
          })()
        );
        button.addEventListener("click", () => {
          selected = gif;
          entry.button.classList.add("has-gif");
          if (onPick) onPick(gif);
          panel.hidden = true;
          entry.button.setAttribute("aria-expanded", "false");
          entry.button.classList.remove("active");
        });
        targetCol.append(button);
      }
    };

  const load = async (query) => {
    const mine = ++seq;
    loadedQuery = query;
    loadedPage = 0;
    noMore = false;
    grid.scrollTop = 0;
    colA.replaceChildren();
    colB.replaceChildren();
    nextCol = 0;
    status.textContent = "";
    grid.querySelectorAll(".gif-loading").forEach((n) => n.remove());
    const loader = el("div", { class: "gif-loading", role: "status", "aria-label": "Loading GIFs" },
      spinnerSvg("spinner")
    );
    grid.append(loader);
    try {
      const results = await fetchGifs(query, 0);
      if (mine !== seq) return;
      if (!results.length) {
        grid.querySelectorAll(".gif-loading").forEach((n) => n.remove());
        status.textContent = "No GIFs found.";
        return;
      }
      grid.querySelectorAll(".gif-loading").forEach((n) => n.remove());
      status.textContent = "";
      addResults(results);
    } catch (err) {
      if (mine !== seq) return;
      colA.replaceChildren();
      colB.replaceChildren();
      nextCol = 0;
      grid.querySelectorAll(".gif-loading").forEach((n) => n.remove());
      status.textContent = err.message || "GIF search did not work.";
    }
  };

  /* Scroll near the bottom: load the next page and add it. */
  const loadMore = async () => {
    if (loadingMore || noMore || loadedQuery === null) return;
    loadingMore = true;
    const mine = seq;
    const next = loadedPage + 1;
    try {
      const query = loadedQuery;
      const results = await fetchGifs(query, next);
      if (mine !== seq) return;
      if (!results.length) {
        noMore = true;
        return;
      }
      loadedPage = next;
      addResults(results);
    } catch (err) {
      if (mine !== seq) return;
      noMore = true;
    } finally {
      loadingMore = false;
    }
  };

  grid.addEventListener("scroll", () => {
    if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 240) loadMore();
  });

  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => load(search.value.trim()), 200);
  });

  const button = el(
    "button",
    {
      class: "btn gif-button",
      type: "button",
      title: "Add a GIF",
      "aria-label": "Add a GIF",
      "aria-expanded": "false",
      "aria-controls": "",
      text: "GIF",
    }
  );
  const panelId = "gif-panel-" + Math.random().toString(36).slice(2, 9);
  panel.id = panelId;
  button.setAttribute("aria-controls", panelId);
  button.addEventListener("click", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    button.setAttribute("aria-expanded", open ? "true" : "false");
    button.classList.toggle("active", open);
    if (open) {
      load(search.value.trim());
      search.focus();
    }
  });

  entry = {
    button,
    panel,
    search,
    chosen: () => selected,
    clear: () => {
      selected = null;
      entry.button.classList.remove("has-gif");
      grid.querySelectorAll(".gif-thumb").forEach((n) => n.classList.remove("picked"));
    },
    setChosen: (gif) => {
      selected = gif;
      entry.button.classList.toggle("has-gif", !!gif);
    },
    setOnPick: (fn) => {
      onPick = fn;
    },
  };
  gifPickerRegistry.set(owner, entry);
  return entry;
}

const REPORT_REASONS = ["Spam", "Hate or bullying", "Violence or threats", "Sexual content", "Scam or fake", "Other"];

function reportDialog(target) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    let chosen = "";
    const reasonGroup = el("div", { class: "set-options", role: "radiogroup", "aria-label": "Report reason" });
    const sendButton = el("button", { class: "btn danger", type: "button", text: "Send report", disabled: true });
    const cancelButton = el("button", { class: "btn", type: "button", text: "Cancel" });
    for (const reason of REPORT_REASONS) {
      const input = el("input", {
        type: "radio", name: "report-reason", value: reason,
        onchange: () => { chosen = reason; sendButton.disabled = false; },
      });
      reasonGroup.append(
        el("label", { class: "set-opt" }, input,
          el("span", { class: "set-opt-name", text: reason }))
      );
    }
    const dialog = el(
      "div",
      { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": "Report" },
      el("h2", { class: "modal-title", text: "Report" }),
      el("p", { class: "modal-body", text: "Pick a reason." }),
      reasonGroup,
      el("div", { class: "modal-actions" }, cancelButton, sendButton)
    );
    const back = el("div", { class: "modal-back" }, dialog);
    const close = (value) => {
      document.removeEventListener("keydown", onKey);
      back.remove();
      if (previous && previous.focus) previous.focus();
      resolve(value);
    };
    const onKey = (event) => { if (event.key === "Escape") close(false); };
    cancelButton.onclick = () => close(false);
    back.onclick = (event) => { if (event.target === back) close(false); };
    sendButton.onclick = async () => {
      if (!chosen) { toast("Pick a reason for this report."); return; }
      spin(sendButton, true);
      try {
        await api("/reports", { method: "POST", body: { kind: target.kind, postId: target.postId || null, commentId: target.commentId || null, reason: chosen } });
      } catch (err) {
        spin(sendButton, false);
        toast(err.message);
        return;
      }
      toast("Report sent. Thank you.");
      close(true);
    };
    document.body.append(back);
    document.addEventListener("keydown", onKey);
    cancelButton.focus();
  });
}

let pageLoadedAt = Date.now();

function postCard(post, viewer, alwaysOpen = false, source = "") {
  const authorRow = userById(post.userId);
  const brand = !!post.asBrand || String((authorRow || {}).username || "").toLowerCase() === "leafrown";
  const author = brand
    ? (authorRow && authorRow.username.toLowerCase() === "leafrown" ? authorRow : { id: post.userId, name: "Leafrown", username: "leafrown", brand: true, verified: true })
    : authorRow;
  if (!author) return el("div");
  const likes = data.likes[post.id] || [];
  const liked = likes.includes(viewer.id);
  const dislikes = (data.dislikes || {})[post.id] || [];
  const disliked = dislikes.includes(viewer.id);
  const comments = data.comments
    .filter((c) => c.postId === post.id)
    .sort((a, b) => a.createdAt - b.createdAt);
  /* The number on the comment button counts comments only, not replies. */
  const commentCount = comments.filter((c) => !c.parentId).length;
  const showComments = false; // comments always open in the box, even on the post page

  const postDiscussion = post.discussionId ? discussionById(post.discussionId) : null;

  const card = el("article", { class: "post" + (brand ? " post-brand" : "") + (post.createdAt && post.createdAt >= pageLoadedAt - 2000 ? " new-post-in" : ""), "data-post-id": post.id });

  const headFace = el("a", { href: "#/u/" + encodeURIComponent(author.username), "aria-label": author.username, title: author.username }, avatar(author));
  const headName = el("a", { class: "who", href: "#/u/" + encodeURIComponent(author.username), text: author.name || author.username });

  card.append(
    el(
      "div",
      { class: "post-head" },
      headFace,
      el(
        "div",
        { class: "post-head-text" },
        el("span", { class: "name-line" }, headName, staffBadge(author), brand ? verifiedBadge({ ...author, verified: true }) : verifiedBadge(author)),
        el(
          "div",
          { class: "sub", title: fullDate(post.createdAt) },
          "@" + author.username + " · ",
          el("a", {
            class: "post-time-link",
            href: postHref(post.id, source || currentSource()),
            title: "Open post",
            "aria-label": "Open post",
          }, timeAgo(post.createdAt)),
          postDiscussion
            ? el("a", { class: "post-discussion", href: "#" + discussionHref(postDiscussion), title: "Discussion: @" + postDiscussion.handle, text: " · in @" + postDiscussion.handle })
            : null,
          post.editedAt ? el("span", { class: "post-edited", text: " · (edited)" }) : null
        )
      )
    )
  );

  if (post.caption) {
    card.append(el("div", { class: "post-body" }, richTextEl("p", "post-text", post.caption, post.id)));
  }

  if (post.tags && post.tags.length) {
    card.append(
      el(
        "div",
        { class: "post-tags" },
        ...post.tags.map((tag) => el("span", { class: "post-tag", text: "#" + tag }))
      )
    );
  }

  const postImages = post.imageUrls?.length ? post.imageUrls : post.imageUrl ? [post.imageUrl] : [];
  if (post.videoUrl) {
    const videoWrap = el("div", { class: "post-img-wrap post-video-wrap" }, videoPlayer(post.videoUrl, post));
    videoWrap.style.setProperty("--vp-ratio", "16 / 9");
    videoWrap.style.setProperty("--vp-ar", "1.7777778");
    if (post.videoDuration && post.videoDuration > 0) videoWrap.style.setProperty("--vp-duration", String(post.videoDuration));
    card.append(videoWrap);
  }
  if (!(post.imageUrls?.length || post.gifUrl || post.videoUrl)) card.classList.add("post-text-only");
  if (post.isGif && postImages.length) {
    const gifImg = el("img", {
      class: "post-img post-gif smooth-gif",
      src: postImages[0],
      alt: post.caption || "GIF",
      loading: "eager",
      fetchpriority: "high",
      decoding: "async",
      onerror: (event) => { event.currentTarget.closest(".post-img-wrap, .post-img-grid")?.remove(); },
      onclick: () => openImageZoom(postImages[0], post.caption || "GIF"),
    });
    gifImg.addEventListener("load", () => gifImg.classList.add("loaded"));
    if (gifImg.complete && gifImg.naturalWidth) gifImg.classList.add("loaded");
    card.append(el("div", { class: "post-img-wrap post-gif-wrap" }, gifImg));
  } else if (postImages.length) {
    const img = (src, alt) => {
      const node = el("img", {
        class: "post-img",
        alt: alt || post.caption || "Post image",
        loading: "eager",
        decoding: "async",
        onerror: (event) => { const t = event.currentTarget; const p = t.parentElement; t.remove(); if (p && p.tagName !== "ARTICLE" && !p.children.length) p.remove(); },
        onclick: () => openImageZoom(src, alt || post.caption || "Post image"),
        src,
      });
      node.addEventListener("load", () => node.classList.add("loaded"));
      if (node.complete && node.naturalWidth) node.classList.add("loaded");
      return node;
    };
    if (postImages.length === 1) {
      const photo = img(postImages[0]);
      const expandLabel = el("span", { class: "btn picture-btn expand-label", text: "Expandable", hidden: true });
      const wrap = el("div", { class: "post-img-wrap" }, photo, expandLabel);
      const fitPhoto = () => {
        if (!photo.naturalWidth || !photo.naturalHeight) return;
        const ratio = photo.naturalWidth / photo.naturalHeight;
        const fits = Math.abs(ratio - 4 / 3) < 0.03;
        expandLabel.hidden = fits;
      };
      photo.addEventListener("load", fitPhoto);
      if (photo.complete && photo.naturalWidth) fitPhoto();
      card.append(wrap);
    } else {
      card.append(
        el(
          "div",
          { class: "post-img-grid n" + Math.min(postImages.length, 7) },
          ...postImages.map((src, i) => img(src, "Photo " + (i + 1) + " of " + postImages.length))
        )
      );
    }
  }

  const likeLabel = liked ? "Unlike" : "Like";
  const actions = el(
    "div",
    { class: "post-actions" },
    el(
      "button",
      {
        class: "act" + (liked ? " liked" : "") + (popPostId === post.id ? " pop" : ""),
        type: "button",
        title: likeLabel,
        "aria-label": likeLabel + (likes.length ? ", " + likes.length + " likes" : ""),
        "aria-pressed": liked ? "true" : "false",
        onclick: () => toggleLike(post.id),
      },
      icon("thumbsUp"),
      el("span", { class: "act-count", hidden: !likes.length, text: String(likes.length) })
    ),
    el(
      "button",
      {
        class: "act" + (disliked ? " disliked" : ""),
        type: "button",
        title: disliked ? "Remove dislike" : "Dislike",
        "aria-label": (disliked ? "Remove dislike" : "Dislike") + (dislikes.length ? ", " + dislikes.length + " dislikes" : ""),
        "aria-pressed": disliked ? "true" : "false",
        onclick: () => toggleDislike(post.id),
      },
      icon("thumbsDown"),
      el("span", { class: "act-count", hidden: !dislikes.length, text: String(dislikes.length) })
    ),
    el(
      "button",
      {
        class: "act",
        type: "button",
        title: "Comments",
        "aria-label": "Comments" + (commentCount ? ", " + commentCount : ""),
        onclick: () => openCommentsModal(post.id),
      },
      icon("comment"),
      el("span", { class: "act-count", hidden: !commentCount, "data-comments-count": "1", text: String(commentCount) })
    ),
    el(
      "button",
      {
        class: "act",
        type: "button",
        title: "Share post",
        "aria-label": "Share post",
        onclick: () => sharePost(post),
      },
      icon("share")
    )
  );

  if (canEditPost(post, viewer)) {
    actions.append(
      el("button", {
        class: "act edit-post-btn",
        type: "button",
        title: "Edit post",
        "aria-label": "Edit post",
        onclick: () => startEditPost(post),
      }, icon("pencil")),
      el("button", {
        class: "act spacer",
        type: "button",
        title: "Delete post",
        "aria-label": "Delete post",
        onclick: () => deletePost(post.id),
      }, icon("trash"))
    );
  } else if (viewer.staff) {
    actions.append(
      el("button", {
        class: "act spacer",
        type: "button",
        title: "Delete post",
        "aria-label": "Delete post",
        onclick: () => deletePost(post.id),
      }, icon("trash"))
    );
  } else {
    actions.append(
      el("button", {
        class: "act spacer",
        type: "button",
        title: "Report post",
        "aria-label": "Report post",
        onclick: () => reportDialog({ kind: "post", postId: post.id }),
      }, icon("flag"))
    );
  }
  card.append(actions);

  if (showComments) {
    const box = el("div", { class: "comments" });
    const top = comments.filter((c) => !c.parentId);
    if (top.length) {
      for (const comment of top) box.append(commentThread(post, comment, comments));
    } else if (commentAllowed(post, viewer)) {
      box.append(el("div", { class: "comment muted", text: "No comments yet." }));
    }

    const hiddenForViewer = author.id !== viewer.id && viewerHidesComments();
    if (hiddenForViewer || !commentAllowed(post, viewer)) {
      box.append(el("div", { class: "comment muted", text: "Comments are turned off for this post." }));
      card.append(box);
      return card;
    }

    const input = el("input", {
      class: "field",
      placeholder: "Add a comment…",
      maxlength: "500",
      "aria-label": "Write a comment",
    });
    const picker = gifPicker("post:" + post.id);
    const preview = el("div", { class: "gif-preview", hidden: true });
    const paintPreview = () => {
      const chosen = picker.chosen();
      preview.replaceChildren();
      preview.hidden = !chosen;
      if (chosen) {
        const thumb = el("img", { src: chosen.imageUrl, alt: "GIF", onclick: () => openImageZoom(chosen.imageUrl, "GIF") });
        const remove = el(
          "button",
          {
            class: "link-btn icon-only gif-clear",
            type: "button",
            title: "Remove GIF",
            "aria-label": "Remove GIF",
          },
          icon("x")
        );
        remove.addEventListener("click", () => {
          picker.clear();
          paintPreview();
        });
        preview.append(thumb, remove);
      }
    };
    const send = saySendButton(input, picker, "Comment");
    picker.setOnPick(() => { paintPreview(); send.sync(); });
    const sendInline = async (event) => {
      event.preventDefault();
      const text = input.value;
      const gif = picker.chosen();
      if (!text.trim() && !gif) { toast("Write a comment first."); return; }
      input.value = "";
      picker.clear();
      paintPreview();
      await withSpinner(event.currentTarget.querySelector('button[type="submit"]'), () =>
        addComment(post.id, text, null, gif)
      );
    };
    if (!postGifsAllowed(post)) picker.button.hidden = true;
    box.append(
      el("div", { class: "gif-wrap" },
        picker.panel,
        el(
          "form",
          { class: "comment-form", onsubmit: sendInline },
          sayFace(),
          el(
            "div",
            { class: "say-main" },
            input,
            el(
              "div",
              { class: "say-row" },
              picker.button,
              send.button
            )
          )
        ),
        preview
      )
    );
    card.append(box);
  }

  return card;
}

/* Comments box: opens over the page with a blurred backdrop.
   Sort by Top (most likes, then most dislikes removed) or Newest. */
function openCommentsModal(postId) {
  const post = postById(postId);
  const viewer = me();
  if (!post || !viewer) return;
  if (activeComments) activeComments.close();

  const author = userById(post.userId);
  const previous = document.activeElement;
  const previousOverflow = document.body.style.overflow;
  let sort = "top";

  const title = el("h2", { class: "modal-title" });
  const list = el("div", { class: "comments-list" });
  const scroller = el("div", { class: "comments-scroll" }, list);

  const sortButton = (key, label) =>
    el("button", {
      class: "sort-chip",
      type: "button",
      text: label,
      onclick: () => {
        sort = key;
        paint();
        scroller.scrollTop = 0;
      },
    });
  const chips = { top: sortButton("top", "Top"), new: sortButton("new", "Newest") };

  let closed = false;
  let closing = false;
  const close = () => {
    if (closed || closing) return;
    closing = true;
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("hashchange", close);
    /* Play the close animation first, then take the box off the page. */
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wait = reduced ? 0 : 200;
    back.classList.add("closing");
    setTimeout(() => {
      closed = true;
      document.body.style.overflow = previousOverflow;
      back.remove();
      if (activeComments && activeComments.back === back) activeComments = null;
      if (previous && previous.focus && document.contains(previous)) previous.focus();
    }, wait);
  };

  /* A question box opened from here (delete) sits on top and takes Escape first. */
  const onKey = (event) => {
    if (event.key !== "Escape") return;
    const layers = document.querySelectorAll(".modal-back");
    if (layers[layers.length - 1] === back) close();
  };

  const paint = () => {
    if (!postById(postId)) {
      close();
      return;
    }
    const all = (data.comments || [])
      .filter((c) => c.postId === postId)
      .sort((a, b) => a.createdAt - b.createdAt);
    const score = (c) =>
      ((data.commentLikes || {})[c.id] || []).length - ((data.commentDislikes || {})[c.id] || []).length;
    const pinned = all.find((c) => c.pinned && !c.parentId) || null;
    const top = all.filter((c) => !c.parentId && c.id !== (pinned && pinned.id));
    top.sort(
      sort === "top"
        ? (a, b) => score(b) - score(a) || b.createdAt - a.createdAt
        : (a, b) => b.createdAt - a.createdAt
    );

    title.textContent = "Comments" + (top.length ? " · " + top.length : "");
    for (const key of Object.keys(chips)) {
      chips[key].classList.toggle("active", key === sort);
      chips[key].setAttribute("aria-pressed", key === sort ? "true" : "false");
    }

    const keep = scroller.scrollTop;
    list.replaceChildren();
    if (pinned) {
      list.append(
        el("div", { class: "pinned-section" },
          el("div", { class: "pinned-label" }, icon("pin"), el("span", { text: "Pinned" })),
          commentThread(post, pinned, all))
      );
    }
    if (top.length) {
      for (const comment of top) list.append(commentThread(post, comment, all));
    } else if (!pinned) {
      list.append(el("div", { class: "comments-empty", text: "No comments yet. Be the first." }));
    }
    scroller.scrollTop = keep;
  };

  const viewerHides = author && author.id !== viewer.id && viewerHidesComments();
  const canComment = author && commentAllowed(post, viewer) && !viewerHides;
  let footer;
  if (canComment) {
    const input = el("input", {
      class: "field",
      placeholder: "Add a comment…",
      maxlength: "500",
      "aria-label": "Write a comment",
    });
    const picker = gifPicker("modal:" + postId);
    if (!postGifsAllowed(post)) picker.button.hidden = true;
    const preview = el("div", { class: "gif-preview", hidden: true });
    const paintPreview = () => {
      const chosen = picker.chosen();
      preview.replaceChildren();
      preview.hidden = !chosen;
      if (chosen) {
        const thumb = el("img", { src: chosen.imageUrl, alt: "GIF", onclick: () => openImageZoom(chosen.imageUrl, "GIF") });
        const remove = el(
          "button",
          {
            class: "link-btn icon-only gif-clear",
            type: "button",
            title: "Remove GIF",
            "aria-label": "Remove GIF",
          },
          icon("x")
        );
        remove.addEventListener("click", () => {
          picker.clear();
          paintPreview();
        });
        preview.append(thumb, remove);
      }
    };
    const send = saySendButton(input, picker, "Comment");
    picker.setOnPick(() => { paintPreview(); send.sync(); });
    footer = el(
      "div",
      { class: "gif-wrap comments-foot" },
      picker.panel,
      el(
        "form",
        {
          class: "comment-form",
          onsubmit: async (event) => {
            event.preventDefault();
            const text = input.value;
            const gif = picker.chosen();
            if (!text.trim() && !gif) { toast("Write a comment first."); return; }
            input.value = "";
            picker.clear();
            paintPreview();
            await withSpinner(event.currentTarget.querySelector('button[type="submit"]'), () =>
              addComment(postId, text, null, gif)
            );
            sort = "new";
            paint();
            scroller.scrollTop = 0;
          },
        },
        sayFace(),
        el(
          "div",
          { class: "say-main" },
          input,
          el(
            "div",
            { class: "say-row" },
            picker.button,
            send.button
          )
        )
      ),
      preview
    );
  } else if (viewerHides && commentAllowed(post, viewer)) {
    footer = el("div", { class: "comments-foot comments-off", text: "You hid comments. Turn it off in Settings > Parental Controls." });
  } else {
    footer = el("div", { class: "comments-foot comments-off", text: "Comments are turned off for this post." });
  }

  const dialog = el(
    "div",
    { class: "modal comments-modal", role: "dialog", "aria-modal": "true", "aria-label": "Comments" },
    el(
      "div",
      { class: "comments-head" },
      title,
      el(
        "button",
        { class: "link-btn icon-only", type: "button", title: "Close", "aria-label": "Close comments", onclick: close },
        icon("x")
      )
    ),
    el("div", { class: "sort-chips", role: "group", "aria-label": "Sort comments" }, chips.top, chips.new),
    scroller,
    footer
  );
  const back = el("div", {
    class: "modal-back comments-back",
    onclick: (event) => {
      if (event.target === back) close();
    },
  }, dialog);

  activeComments = { back, close, paint, postId };
  document.body.style.overflow = "hidden";
  document.body.append(back);
  document.addEventListener("keydown", onKey);
  window.addEventListener("hashchange", close);
  paint();
}


/* The small face on the left of a comment box. */
function sayFace() {
  const viewer = me();
  if (viewer && maySwitchBrand()) {
    const btn = el("button", { class: "say-face say-face-btn", type: "button" });
    btn.addEventListener("click", toggleLeafrownMode);
    paintSayFace(btn, viewer);
    return btn;
  }
  return el("span", { class: "say-face" }, viewer ? avatar(viewer, "sm") : null);
}

/* Shows who the next comment posts as. Only @archshapes gets this switch. */
function paintSayFace(btn, viewer) {
  const title = leafrownMode ? "Commenting as Leafrown. Click to go back." : "Click to comment as Leafrown.";
  btn.classList.toggle("on", leafrownMode);
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.setAttribute("aria-pressed", leafrownMode ? "true" : "false");
  btn.replaceChildren(avatar(leafrownMode ? { username: "leafrown", name: "Leafrown" } : viewer, "sm"));
  const form = btn.closest(".comment-form");
  const field = form && form.querySelector(".field");
  if (field) {
    if (!field.dataset.placeholder) field.dataset.placeholder = field.placeholder;
    field.placeholder = leafrownMode ? "Comment as Leafrown\u2026" : field.dataset.placeholder;
  }
}

/* @archshapes can write comments as the Leafrown account.
   He clicks his own photo in a comment to switch, and clicks it again to go back. */
let leafrownMode = false;
try {
  leafrownMode = localStorage.getItem("leafrown.brandMode") === "1";
} catch (err) {}

function maySwitchBrand() {
  const user = me();
  return !!user && String(user.username || "").toLowerCase() === "archshapes";
}

function toggleLeafrownMode() {
  if (!maySwitchBrand()) return;
  leafrownMode = !leafrownMode;
  try {
    localStorage.setItem("leafrown.brandMode", leafrownMode ? "1" : "0");
  } catch (err) {}
  const viewer = me();
  document.querySelectorAll(".say-face-btn").forEach((btn) => paintSayFace(btn, viewer));
  toast(leafrownMode ? "Comments now post as Leafrown. Click your photo next to the comment box to go back." : "Comments post as @" + me().username + " again.");
}

function commentItem(comment, post) {
  const commenter = userById(comment.userId);
  const viewer = me();
  const href = commenter ? "#/u/" + encodeURIComponent(commenter.username) : "#/";
  const name = commenter ? commenter.name || commenter.username : "Someone";
  const mayDelete =
    !!viewer && (comment.userId === viewer.id || (post && post.userId === viewer.id) || viewer.staff);
  const mayPin = !!viewer && !comment.parentId && !!post && (post.userId === viewer.id || viewer.staff);

  const likes = (data.commentLikes || {})[comment.id] || [];
  const dislikes = (data.commentDislikes || {})[comment.id] || [];
  const liked = !!viewer && likes.includes(viewer.id);
  const disliked = !!viewer && dislikes.includes(viewer.id);
  const likeLabel = liked ? "Unlike comment" : "Like comment";
  const dislikeLabel = disliked ? "Remove dislike" : "Dislike comment";

  const canReportComment = !!viewer && comment.userId !== viewer.id;
  const meta = el(
    "div",
    { class: "comment-meta" },
    el("span", { text: timeAgo(comment.createdAt) }),
    el(
      "button",
      {
        class: "comment-act" + (liked ? " liked" : "") + (popCommentId === comment.id ? " pop" : ""),
        type: "button",
        title: likeLabel,
        "aria-label": likeLabel + (likes.length ? ", " + likes.length + " likes" : ""),
        "aria-pressed": liked ? "true" : "false",
        onclick: () => toggleCommentLike(comment.id),
      },
      icon("heart"),
      el("span", { class: "act-count", hidden: !likes.length, text: String(likes.length) })
    ),
    el(
      "button",
      {
        class: "comment-act" + (disliked ? " disliked" : ""),
        type: "button",
        title: dislikeLabel,
        "aria-label": dislikeLabel + (dislikes.length ? ", " + dislikes.length + " dislikes" : ""),
        "aria-pressed": disliked ? "true" : "false",
        onclick: () => toggleCommentDislike(comment.id),
      },
      icon("thumbsDown"),
      el("span", { class: "act-count", hidden: !dislikes.length, text: String(dislikes.length) })
    ),
    mayPin
      ? el(
          "button",
          {
            class: "comment-act" + (comment.pinned ? " pinned-on" : ""),
            type: "button",
            title: comment.pinned ? "Unpin comment" : "Pin comment",
            "aria-label": comment.pinned ? "Unpin comment" : "Pin comment",
            "aria-pressed": comment.pinned ? "true" : "false",
            onclick: () => togglePinComment(comment.id),
          },
          icon("pin")
        )
      : null,
    canReportComment
      ? el(
          "button",
          {
            class: "comment-act",
            type: "button",
            title: "Report comment",
            "aria-label": "Report comment",
            onclick: () => reportDialog({ kind: "comment", commentId: comment.id }),
          },
          icon("flag")
        )
      : null
  );

  const bubbleParts = [
    el("span", { class: "name-line" }, el("a", { class: "comment-name", href, text: name }), staffBadge(commenter), verifiedBadge(commenter)),
  ];
  if (comment.text) bubbleParts.push(richTextEl("p", "comment-text", comment.text, comment.id));

  const bubble = el(
    "div",
    { class: "comment-bubble" + (comment.pinned ? " is-pinned" : "") },
    ...bubbleParts
  );

  const gifEl = (() => {
    if (!comment.gifUrl) return null;
    const node = el("img", {
      class: "comment-gif smooth-gif",
      src: comment.gifUrl,
      alt: "GIF",
      loading: "eager",
      decoding: "async",
      onerror: (event) => event.currentTarget.remove(),
    });
    node.addEventListener("load", () => node.classList.add("loaded"));
    if (node.complete && node.naturalWidth) node.classList.add("loaded");
    return node;
  })();

  const isTarget = targetCommentId && comment.id === targetCommentId;
  const commentNode = el(
    "div",
    { class: "comment" + (isTarget ? " comment-target" : ""), id: "comment-" + comment.id },
    commenter
      ? el("a", { href, "aria-label": commenter.username }, avatar(commenter, "xs"))
      : null,
    // Name (with badge, if any) and text stay in the card, even for a
    // GIF-only comment. The GIF sits free below the card.
    el("div", { class: "comment-main" }, bubble, ...(comment.gifUrl ? [gifEl] : []), meta)
  );
  if (mayDelete) meta.append(el(
          "button",
          {
            class: "comment-trash",
            type: "button",
            title: "Delete comment",
            "aria-label": "Delete comment",
            onclick: () => deleteComment(comment.id),
          },
          icon("trash")
        ));
  return commentNode;
}

function commentThread(post, comment, all, depth = 0) {
  const node = commentItem(comment, post);
  const main = node.querySelector(".comment-main");
  const meta = main.querySelector(".comment-meta");
  const commenter = userById(comment.userId);
  const replyTo = commenter ? commenter.name || commenter.username : "this comment";

  const replies = all.filter((c) => c.parentId === comment.id);
  if (replies.length) {
    const list = el("div", { class: "replies" + (depth > 0 ? " replies-nested" : ""), hidden: true });
    for (const reply of replies) {
      list.append(depth === 0 ? commentThread(post, reply, all, 1) : commentItem(reply, post));
    }
    const replyWord = replies.length === 1 ? " reply" : " replies";
    const toggle = el(
      "button",
      {
        class: "replies-toggle",
        type: "button",
        title: "View " + replies.length + replyWord,
        "aria-expanded": "false",
        "aria-label": "View " + replies.length + " replies",
      },
      icon("chevronDown"),
      el("span", { text: "View " + replies.length + replyWord })
    );
    let open = false;
    toggle.addEventListener("click", () => {
      open = !open;
      list.hidden = !open;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.setAttribute("aria-label", open ? "Hide all replies" : "View " + replies.length + " replies");
      toggle.setAttribute("title", open ? "Hide all replies" : "View " + replies.length + replyWord);
      toggle.replaceChildren(
        icon(open ? "chevronUp" : "chevronDown"),
        el("span", { text: open ? "Hide all replies" : "View " + replies.length + replyWord })
      );
    });
    main.append(toggle, list);
  }

  /* A reply to a reply has no reply form. commentItem children have none. */
  if (depth > 1) return node;

  const replyButton = el(
    "button",
    { class: "comment-reply", type: "button", title: "Reply", "aria-label": "Reply to this comment" },
    icon("reply")
  );
  replyButton.addEventListener("click", () => {
    if (main.querySelector(".reply-form")) return;
    const input = el("input", {
      class: "field",
      placeholder: "Reply to " + replyTo + "\u2026",
      maxlength: "500",
      "aria-label": "Write a reply",
    });
    const picker = gifPicker("reply:" + comment.id);
    if (!postGifsAllowed(post)) picker.button.hidden = true;
    const preview = el("div", { class: "gif-preview", hidden: true });
    const paintPreview = () => {
      const chosen = picker.chosen();
      preview.replaceChildren();
      preview.hidden = !chosen;
      if (chosen) {
        const thumb = el("img", { src: chosen.imageUrl, alt: "GIF", onclick: () => openImageZoom(chosen.imageUrl, "GIF") });
        const remove = el(
          "button",
          {
            class: "link-btn icon-only gif-clear",
            type: "button",
            title: "Remove GIF",
            "aria-label": "Remove GIF",
          },
          icon("x")
        );
        remove.addEventListener("click", () => {
          picker.clear();
          paintPreview();
        });
        preview.append(thumb, remove);
      }
    };
    const send = saySendButton(input, picker, "Reply");
    picker.setOnPick(() => { paintPreview(); send.sync(); });
    const form = el(
      "form",
      { class: "comment-form reply-form" },
      sayFace(),
      el(
        "div",
        { class: "say-main" },
        input,
        el(
          "div",
          { class: "say-row" },
          picker.button,
          el("button", { class: "link-btn say-cancel", type: "button", text: "Cancel", onclick: () => form.remove() }),
          send.button
        )
      )
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const text = input.value.trim();
      const gif = picker.chosen();
      if (!text && !gif) { toast("Write a comment first."); return; }
      input.value = "";
      picker.clear();
      paintPreview();
      withSpinner(form.querySelector('button[type="submit"]'), () => addComment(post.id, text, comment.id, gif));
    });
    const wrap = el("div", { class: "gif-wrap reply-wrap" }, picker.panel, form, preview);
    main.append(wrap);
    input.focus();
  });
  meta.append(replyButton);

  return node;
}



/* ---------- follows, friends and alerts ---------- */

let targetCommentId = null;


let homeQuery = "";
let topbarSearchOpen = false;
let topbarSearchValue = "";
let profileQuery = "";
let friendsQuery = "";
let feedFilter = "all"; // Home and Global posts filter
let discussionFilter = "most"; // Discussions filter

function unreadCount() {
  return (data.notifications || []).filter((n) => !n.read).length;
}

function followingInfo(userId) {
  return (data.following || []).find((f) => f.userId === userId) || null;
}

/* True when the signed-in person and this user are friends. */
function areFriends(userId) {
  const user = me();
  if (!user || !userId) return false;
  return (data.friends || []).some(
    (f) =>
      f.status === "accepted" &&
      ((f.fromId === user.id && f.toId === userId) || (f.toId === user.id && f.fromId === userId))
  );
}

function friendLink(userId) {
  return (
    (data.friends || []).find((f) => (f.fromId === userId || f.toId === userId) && f.status !== "declined") || null
  );
}

function matchesQuery(post, query) {
  if (!query) return true;
  const author = userById(post.userId);
  const commentText = (data.comments || []).filter((c) => c.postId === post.id).map((c) => c.text || "").join(" ");
  const hay = [post.caption, author?.name, author?.username, author?.bio, author?.pronouns, ...(post.tags || []), commentText].filter(Boolean).join(" ").toLowerCase();
  return query.split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

function discussionRow(disc) {
  const count = disc.postCount || 0;
  return el(
    "a",
    { class: "person discussion-row", href: "#" + discussionHref(disc) },
    discussionLogo(disc, "lg"),
    el(
      "div",
      { class: "person-main" },
      el("span", { class: "name-line" }, el("span", { class: "person-name", text: disc.name || disc.handle })),
      el("span", { class: "person-sub", text: "@" + disc.handle }),
      disc.description ? el("span", { class: "person-sub discussion-sub", text: disc.description.slice(0, 90) }) : null
    ),
    el("span", { class: "person-meta", text: count + (count === 1 ? " post" : " posts") })
  );
}


/* Paint one search answer into a box. Used by the Search page and by the
   Home search bar, so both show the same result groups. */
function paintSearchResults(box, user, result) {
  const people = (result.people || []).filter((u) => !u.banned);
  const posts = result.posts || [];
  const comments = result.comments || [];
  const discussionsFound = result.discussions || [];
  const aiTerms = Array.isArray(result.aiTerms) ? result.aiTerms : [];
  box.replaceChildren();

  /* Show the related words the AI added, so the extra matches make sense. */
  if (aiTerms.length) {
    box.append(el("p", { class: "search-ai-note", text: "AI also searched: " + aiTerms.join(", ") }));
  }

  if (discussionsFound.length) {
    box.append(el("h2", { class: "section-title", text: "Discussions" }));
    for (const d of discussionsFound) box.append(discussionRow(d));
  }

  if (people.length) {
    box.append(el("h2", { class: "section-title", text: "People" }));
    for (const person of people) box.append(personRow(person, friendButtons(person, user)));
  }

  if (posts.length) {
    box.append(el("h2", { class: "section-title", text: "Posts" }));
    const saved = { likes: data.likes, dislikes: data.dislikes, commentLikes: data.commentLikes, commentDislikes: data.commentDislikes, comments: data.comments };
    if (result.likes) data.likes = { ...saved.likes, ...result.likes };
    if (result.commentLikes) data.commentLikes = { ...saved.commentLikes, ...result.commentLikes };
    if (result.commentDislikes) data.commentDislikes = { ...saved.commentDislikes, ...result.commentDislikes };
    const have = new Set((data.comments || []).map((c) => c.id));
    const extra = comments.filter((c) => !have.has(c.id));
    if (extra.length) {
      const byPost = {};
      for (const c of comments) (byPost[c.postId] = byPost[c.postId] || []).push(c);
      for (const post of posts) data.comments = [...(data.comments || []), ...(byPost[post.id] || []).filter((c) => !have.has(c.id))];
    }
    for (const post of posts) box.append(postCard(post, user));
    data.likes = saved.likes; data.dislikes = saved.dislikes;
    data.commentLikes = saved.commentLikes; data.commentDislikes = saved.commentDislikes;
    if (extra.length) data.comments = saved.comments;
  }

  const matchedIds = new Set(posts.map((p) => p.id));
  const lone = comments.filter((c) => !matchedIds.has(c.postId));
  if (lone.length) {
    box.append(el("h2", { class: "section-title", text: "Comments" }));
    const savedComments = data.comments;
    const savedLikes = data.commentLikes;
    const savedDislikes = data.commentDislikes;
    if (result.commentLikes) data.commentLikes = { ...(savedLikes || {}), ...result.commentLikes };
    if (result.commentDislikes) data.commentDislikes = { ...(savedDislikes || {}), ...result.commentDislikes };
    data.comments = [...(savedComments || []), ...lone.filter((c) => !(savedComments || []).some((x) => x.id === c.id))];
    for (const comment of lone) {
      const post = { id: comment.postId, userId: comment.userId };
      const node = commentItem(comment, post);
      box.append(el("div", { class: "search-comment" }, node,
        el("a", { class: "link-btn", href: postHref(comment.postId, "search"), text: "Open post" })));
    }
    data.comments = savedComments;
    data.commentLikes = savedLikes;
    data.commentDislikes = savedDislikes;
  }

  if (!people.length && !posts.length && !comments.length && !discussionsFound.length) {
    box.replaceChildren(emptyState("No posts found!"));
  }
}

/* Live search for one box. Any non-empty query runs, starting at one
   character. A new query drops the answer of an older one. */
function makeSearch(user, box) {
  let seq = 0;
  const paintEmpty = (text) => box.replaceChildren(el("div", { class: "empty" }, el("p", { text })));
  const run = async (raw) => {
    const q = String(raw || "").trim();
    const mine = ++seq;
    if (!q) {
      box.replaceChildren();
      return;
    }
    box.replaceChildren(
      el("div", { class: "search-loading", role: "status", "aria-label": "Searching" },
        spinnerSvg("spinner")
      )
    );
    let result;
    try {
      result = await api("/search?q=" + encodeURIComponent(q));
    } catch (err) {
      if (mine === seq) paintEmpty(err.message || "Search did not work.");
      return;
    }
    if (mine !== seq) return;
    paintSearchResults(box, user, result);
  };
  const clear = () => {
    seq++;
    box.replaceChildren();
  };
  return { run, clear };
}

function searchView(user) {
  const wrap = el("div", { class: "search-view" });
  const params = new URLSearchParams(location.hash.split("?")[1] || location.search || "");
  let current = params.get("q") || "";

  const input = el("input", {
    class: "field search-field",
    type: "search",
    placeholder: "Search posts, people and comments",
    "aria-label": "Search posts, people and comments",
    value: current || null,
  });
  const box = el("div", { class: "search-results" });
  const search = makeSearch(user, box);
  let timer = 0;

  const paint = (value) => {
    const q = String(value || "").trim();
    current = q;
    const urlQuery = q ? "?q=" + encodeURIComponent(q) : "";
    if (location.hash !== "#/search" + urlQuery) history.replaceState(null, "", location.pathname + "#/search" + urlQuery);
    if (q) search.run(q);
    else search.clear();
  };

  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => paint(input.value), 250);
  });

  wrap.append(el("div", { class: "search search-page" }, el("span", { class: "search-icon", "aria-hidden": "true" }, icon("search")), input));
  wrap.append(box);
  if (current) search.run(current);
  setTimeout(() => input.focus(), 0);
  return wrap;
}

async function runAction(fn, message) {
  try {
    await fn();
  } catch (err) {
    toast(err.message);
    return false;
  }
  if (message) toast(message);
  await reload();
  return true;
}

function toggleFollow(user) {
  return runAction(async () => {
    const result = await api("/follow", { method: "POST", body: { username: user.username } });
    toast(result.following ? "You follow " + user.name + "." : "You no longer follow " + user.name + ".");
  });
}

async function setFollowNotify(user, notify) {
  try {
    await api("/follow/notify", { method: "POST", body: { username: user.username, notify } });
  } catch (err) {
    toast(err.message);
    return;
  }
  const info = followingInfo(user.id);
  if (info) info.notify = notify;
  toast(notify ? "You will get notifications from " + user.name + "." : "Notifications from " + user.name + " are off.");
}

async function requestFriend(user) {
  const sure = await confirmDialog({
    title: "Send friend request?",
    body: "Send a friend request to " + user.name + " (@" + user.username + ")?",
    confirmText: "Send request",
    danger: false,
  });
  if (!sure) return;
  return runAction(async () => {
    const result = await api("/friends", { method: "POST", body: { username: user.username } });
    toast(result.status === "accepted" ? "You are friends now." : "Friend request sent.");
  });
}

function answerFriend(id, accept) {
  return runAction(async () => {
    await api("/friends/" + encodeURIComponent(id) + "/" + (accept ? "accept" : "decline"), { method: "POST" });
    toast(accept ? "You are friends now." : "Request declined.");
  });
}

async function dropFriend(id, person) {
  const who = person ? person.name + " (@" + person.username + ")" : "this person";
  const sure = await confirmDialog({
    title: "Remove friend?",
    body: "Remove " + who + " as a friend?",
    confirmText: "Remove friend",
  });
  if (!sure) return;
  return runAction(async () => {
    await api("/friends/" + encodeURIComponent(id), { method: "DELETE" });
    toast("Friend removed.");
  });
}

async function markNotificationsRead() {
  try {
    await api("/notifications/read", { method: "POST" });
  } catch (err) {
    toast(err.message);
    return;
  }
  await reload();
}

/* Opening the Notifications page counts as seeing every one. */
async function markAlertsSeen() {
  if (unreadCount() <= 0) return;
  for (const notification of data.notifications || []) notification.read = true;
  render();
  try {
    await api("/notifications/read", { method: "POST" });
  } catch (err) {
    /* The next poll brings the real state back. */
  }
}

function notificationAction(n) {
  if (n.kind === "reply") return "replied to your comment.";
  if (n.kind === "comment") return "commented on your post.";
  if (n.kind === "post") return "posted something new.";
  if (n.kind === "follow") return "started following you.";
  if (n.kind === "friend_request") return "sent you a friend request.";
  if (n.kind === "friend_accept") return "accepted your friend request.";
  if (n.kind === "feedback") return "sent you feedback.";
  return "sent you new activity.";
}

function notificationText(n) {
  const actor = userById(n.actorId);
  return (actor ? actor.name : "Someone") + " " + notificationAction(n);
}

function notificationHref(n) {
  if (n.postId) {
    return postHref(n.postId, "notifications", n.commentId ? "c=" + encodeURIComponent(n.commentId) : "");
  }
  const actor = userById(n.actorId);
  return actor ? "#/u/" + encodeURIComponent(actor.username) : "#/notifications";
}

let feedbackDraft = { text: "", image: null };

const seenNotifications = new Set();

function desktopNotification(notification) {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  if (!data.settings?.desktopNotifications) return;
  try {
    const note = new Notification("Leafrown", {
      body: notificationText(notification),
      icon: "/favicon.svg?v=1506",
      tag: notification.id,
    });
    note.onclick = () => {
      window.focus();
      go(notificationHref(notification));
      note.close();
    };
  } catch (err) {
    /* Some browsers block this. The alerts page still works. */
  }
}

function rememberNotifications() {
  for (const notification of data.notifications || []) seenNotifications.add(notification.id);
}

function checkNewNotifications() {
  for (const notification of data.notifications || []) {
    if (notification.read || seenNotifications.has(notification.id)) continue;
    seenNotifications.add(notification.id);
    if (Date.now() - notification.createdAt > 120000) continue;
    desktopNotification(notification);
  }
}

async function pollNotifications() {
  if (document.hidden || !me()) return;
  try {
    const result = await api("/notifications");
    if (result && Array.isArray(result.notifications)) data.notifications = result.notifications;
  } catch (err) {
    return;
  }
  if (!me()) return;
  checkNewNotifications();
  const link = document.querySelector('.navlink[href="#/notifications"]');
  if (!link) return;
  const count = unreadCount();
  let badge = link.querySelector(".nav-badge");
  if (!count) {
    if (badge) badge.remove();
    return;
  }
  if (!badge) {
    badge = el("span", { class: "nav-badge" });
    link.append(badge);
  }
  badge.textContent = String(count);
}

function searchField(placeholder, value, onInput, enterHint) {
  return el(
    "div",
    { class: "search" },
    el("span", { class: "search-icon", "aria-hidden": "true" }, icon("search")),
    el("input", {
      class: "field search-field",
      type: "search",
      placeholder,
      value: value || null,
      "aria-label": placeholder,
      enterkeyhint: enterHint || null,
      oninput: onInput,
    })
  );
}

function personRow(user, actions) {
  const href = "#/u/" + encodeURIComponent(user.username);
  const viewer = data.user;
  const ban = banButtons(user, viewer);
  const del = staffDeleteButton(user, viewer);
  const all = [...(actions || []), ...(ban ? [ban] : []), ...(del ? [del] : [])];
  return el(
    "div",
    { class: "person" },
    el("a", { href, "aria-label": user.username }, avatar(user, "sm")),
    el(
      "div",
      { class: "person-main" },
      el("span", { class: "name-line" }, el("a", { class: "person-name", href, text: user.name }), staffBadge(user), verifiedBadge(user), bannedTag(user, viewer)),
      el("div", { class: "sub", text: "@" + user.username })
    ),
    all.length ? el("div", { class: "person-actions" }, ...all) : null
  );
}

function friendButtons(target, viewer) {
  const link = friendLink(target.id);
  if (!link) {
    return [
      el("button", {
        class: "btn small icon-only",
        type: "button",
        title: "Add friend",
        "aria-label": "Add " + target.name + " as a friend",
        onclick: (event) => withSpinner(event.currentTarget, () => requestFriend(target)),
      }, icon("userPlus")),
    ];
  }
  if (link.status === "accepted") {
    return [
      el("button", {
        class: "link-btn icon-only",
        type: "button",
        title: "Remove friend",
        "aria-label": "Remove " + target.name + " as a friend",
        onclick: (event) => withSpinner(event.currentTarget, () => dropFriend(link.id, target)),
      }, icon("userMinus")),
    ];
  }
  if (link.fromId === viewer.id)
    return [
      el(
        "span",
        { class: "tag tag-icon tag-icon-only", title: "Request sent", "aria-label": "Request sent" },
        icon("check")
      ),
    ];
  return [
    el("button", {
      class: "btn small primary icon-only",
      type: "button",
      title: "Accept request",
      "aria-label": "Accept the friend request from " + target.name,
      onclick: (event) => withSpinner(event.currentTarget, () => answerFriend(link.id, true)),
    }, icon("check")),
    el("button", {
      class: "link-btn icon-only",
      type: "button",
      title: "Decline request",
      "aria-label": "Decline the friend request from " + target.name,
      onclick: (event) => withSpinner(event.currentTarget, () => answerFriend(link.id, false)),
    }, icon("userX")),
  ];
}

/* ---------- views ---------- */

/* Home feed ranking.
   A post goes up when it is new, and when people like it or comment on it.
   score = (1 + likes * 2 + comments * 3) / (age in hours + 2) ^ 1.5
   Posts you liked or commented on get a small extra lift. */
function rankPosts(posts, viewer) {
  const now = Date.now();
  const score = (post) => {
    const likes = data.likes[post.id] || [];
    const comments = data.comments.filter((c) => c.postId === post.id && !c.parentId).length;
    const ageHours = Math.max(0, now - post.createdAt) / 3600000;
    let value = (1 + likes.length * 2 + comments * 3) / Math.pow(ageHours + 2, 1.5);
    const mine = likes.includes(viewer.id) || data.comments.some((c) => c.postId === post.id && c.userId === viewer.id);
    if (mine) value *= 1.15;
    return value;
  };
  return uniqueList([...posts]).sort((a, b) => score(b) - score(a) || b.createdAt - a.createdAt);
}

function postFeed(user, posts, query, source = "") {
  const feed = el("div", { class: "feed" });
  if (!posts.length) {
    feed.append(emptyState(query ? "No post matches “" + query + "”." : "No posts here."));
    return feed;
  }
  for (const post of posts) feed.append(postCard(post, user, false, source));
  return feed;
}


/* Doomscrolling. The first page paints at once. As you near the end the
   app asks the server for older posts and adds them below. It stops at
   the last post, so it never asks for the same page twice. */
const FEED_PAGE = 15;
/* Start loading the next page this far before it reaches the screen.
   Then the next posts are ready before the person reaches the end. */
const FEED_PREFETCH_PX = 1000;
let feedState = null;

/* Shuffle a list, so the next loop of the feed has a new pattern. */
function shuffleList(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/* The loading circle at the end of a feed. It shows while posts load. */
function feedLoader() {
  return el(
    "div",
    { class: "feed-loading" },
    spinnerSvg("spinner"),
    el("span", { class: "feed-loading-text", text: "Loading posts\u2026" })
  );
}

/* The marker at the end of a feed. It holds the scroll watcher and the loader. */
function feedSentinel() {
  return el("div", { class: "feed-sentinel" }, feedLoader());
}

/* YouTube-style placeholder cards while the first page of posts loads.
   Each card has an avatar circle and two text bars on top, then a media block,
   like a real post. */
function feedSkeletonView() {
  const feed = el("div", { class: "feed feed-skeleton", role: "status", "aria-label": "Loading posts" });
  for (let i = 0; i < 5; i++) {
    feed.append(
      el(
        "div",
        { class: "post skeleton-card", "aria-hidden": "true" },
        el(
          "div",
          { class: "skeleton-row" },
          el("span", { class: "skeleton-avatar skeleton-shimmer" }),
          el(
            "div",
            { class: "skeleton-lines" },
            el("span", { class: "skeleton-bar skeleton-bar-long skeleton-shimmer" }),
            el("span", { class: "skeleton-bar skeleton-bar-short skeleton-shimmer" })
          )
        ),
        el("div", { class: "skeleton-media skeleton-shimmer" }),
        el(
          "div",
          { class: "skeleton-text-lines" },
          el("span", { class: "skeleton-bar skeleton-bar-long skeleton-shimmer" }),
          el("span", { class: "skeleton-bar skeleton-bar-mid skeleton-shimmer" })
        ),
        el(
          "div",
          { class: "skeleton-actions" },
          el("span", { class: "skeleton-action skeleton-shimmer" }),
          el("span", { class: "skeleton-action skeleton-shimmer" }),
          el("span", { class: "skeleton-action skeleton-shimmer" })
        )
      )
    );
  }
  return feed;
}

/* The failure block shown when the first posts cannot load. */
function postsLoadingView() {
  const wrap = el("div", { class: "posts-loading", role: "status", "aria-label": "Loading posts" });
  wrap.append(el("span", { class: "posts-loading-text", text: "The server had a problem." }));
  wrap.append(el("button", { class: "btn primary", type: "button", text: "Try again", onclick: () => { postsLoadState = "loading"; postsLoadMessage = ""; render(); boot(); } }));
  return wrap;
}

/* Only the posts that were not seen before, in order. */
function uniqueList(posts) {
  const seen = new Set();
  const out = [];
  for (const post of posts || []) {
    if (seen.has(post.id)) continue;
    seen.add(post.id);
    out.push(post);
  }
  return out;
}

function feedHas(posts, id) {
  return (posts || []).some((p) => p.id === id);
}

function sentinelFeed(user, posts, query, source, globalOnly) {
  posts = uniqueList(posts || []);
  const feed = el("div", { class: "feed" });
  if (!posts.length) {
    feed.append(emptyState(query ? "No post matches \u201c" + query + "\u201d." : "No posts here."));
    return feed;
  }

  const st = {
    user, source, globalOnly: !!globalOnly, query: query || "",
    shown: [], cursor: null, more: true, busy: false,
  };
  feedState = st;

  /* The feed's own scroll area on desktop is .main. On mobile the page
     itself scrolls. Use the right one so the prefetch margin works. */
  let scrollRoot = null;
  const getScrollRoot = () => {
    if (scrollRoot) return scrollRoot;
    const main = feed.closest(".main");
    if (main) {
      const oy = getComputedStyle(main).overflowY;
      if (oy === "auto" || oy === "scroll") { scrollRoot = main; return scrollRoot; }
    }
    return null;
  };
  const getScrollPos = () => {
    const root = getScrollRoot();
    return root ? root.scrollTop : (window.scrollY || document.documentElement.scrollTop || 0);
  };
  const setScrollPos = (pos) => {
    const root = getScrollRoot();
    if (root) root.scrollTop = pos;
    else window.scrollTo(0, pos);
  };

  /* Add cards through one path for the first page and every later page. */
  const appendPosts = (list) => {
    if (!list.length) return;
    const sentinel = feed.querySelector(".feed-sentinel");
    const before = getScrollPos();
    for (const post of list) {
      st.shown.push(post);
      const card = postCard(post, user, false, source);
      if (sentinel) feed.insertBefore(card, sentinel);
      else feed.append(card);
    }
    /* Adding posts below must not move the reader's scroll position. */
    if (getScrollPos() !== before) setScrollPos(before);
  };

  /* True when the loading circle is on the screen or close to it. */
  const nearScreen = (node, pad = FEED_PREFETCH_PX) => {
    if (!node || !document.contains(node)) return false;
    const rect = node.getBoundingClientRect();
    const root = getScrollRoot();
    const bottom = root ? root.getBoundingClientRect().bottom : (window.innerHeight || document.documentElement.clientHeight || 0);
    return rect.top <= bottom + pad;
  };

  const loadMore = async () => {
    if (st.busy) return;
    st.busy = true;
    const loadingNode = feed.querySelector(".feed-sentinel");
    if (loadingNode) loadingNode.classList.add("busy");
    try {
      const qs = "before=" + encodeURIComponent(st.cursor || "") + (st.globalOnly ? "&global=1" : "");
      const page = await api("/posts/page?" + qs);
      if (feedState !== st) return;
      const fresh = (page.posts || []).filter((post) => !feedHas(st.shown, post.id));
      if (page.comments) {
        for (const [postId, list] of Object.entries(page.comments)) {
          for (const c of list) if (!feedHas(data.comments, c.id)) data.comments.push(c);
        }
      }
      if (page.likes) for (const [id, list] of Object.entries(page.likes)) data.likes[id] = list;
      if (page.dislikes) for (const [id, list] of Object.entries(page.dislikes)) data.dislikes[id] = list;
      if (page.commentLikes) { data.commentLikes = data.commentLikes || {}; for (const [id, list] of Object.entries(page.commentLikes)) data.commentLikes[id] = list; }
      if (page.commentDislikes) { data.commentDislikes = data.commentDislikes || {}; for (const [id, list] of Object.entries(page.commentDislikes)) data.commentDislikes[id] = list; }
      data.posts = data.posts || [];
      for (const post of fresh) {
        if (!feedHas(data.posts, post.id)) data.posts.push(post);
      }
      appendPosts(fresh);
      if (page.nextCursor !== null && page.nextCursor !== undefined) st.cursor = page.nextCursor;
      /* The feed never ends. When the server has no more posts, show the
         posts again in a new order. */
      st.more = true;
      if (fresh.length === 0) {
        /* Loop only after every post has been shown. Never put the same
           post right after itself, including the wrap to the first post. */
        const lastId = st.shown.length ? st.shown[st.shown.length - 1].id : null;
        const candidates = uniqueList(st.shown).filter((post) => post.id !== lastId);
        const again = shuffleList(candidates).slice(0, FEED_PAGE);
        if (again.length) appendPosts(again);
      }
    } catch (err) {
      if (feedState === st) toast(err.message);
    } finally {
      st.busy = false;
      const now = feed.querySelector(".feed-sentinel");
      if (now) now.classList.remove("busy");
      /* If the end is still close after new posts, ask for the next page now. */
      if (now && nearScreen(now)) {
        setTimeout(() => {
          if (feedState === st) loadMore();
        }, 60);
      }
    }
  };

  /* The first page starts from the data we already have. */
  const first = posts.slice(0, FEED_PAGE);
  st.cursor = first.length ? first[first.length - 1].createdAt : null;
  feed.append(feedSentinel());
  appendPosts(first);

  let io = null;
  let scrollTarget = null;
  const onScroll = () => {
    if (feedState !== st || !document.contains(feed)) { stop(); return; }
    const node = feed.querySelector(".feed-sentinel");
    if (node && nearScreen(node)) loadMore();
  };
  const stop = () => {
    if (io) { io.disconnect(); io = null; }
    if (scrollTarget) scrollTarget.removeEventListener("scroll", onScroll);
    scrollTarget = null;
    document.removeEventListener("scroll", onGone);
  };
  const onGone = () => { if (!document.contains(feed)) stop(); };

  /* Attach after the view is in the document, so .main can be found. */
  setTimeout(() => {
    if (feedState !== st || !document.contains(feed)) return;
    const root = getScrollRoot();
    const sentinel = feed.querySelector(".feed-sentinel");
    if (io) io.disconnect();
    io = ("IntersectionObserver" in window && sentinel)
      ? new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) loadMore(); }, { root: root || null, rootMargin: FEED_PREFETCH_PX + "px 0px" })
      : null;
    if (io && sentinel) io.observe(sentinel);
    scrollTarget = root || window;
    scrollTarget.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("scroll", onGone, { passive: true });
    onScroll();
  }, 0);

  return feed;
}


function feedPage(user, posts, source) {
  posts = uniqueList(posts || []);
  const feed = el("div", { class: "feed" });
  if (!posts.length) {
    feed.append(emptyState("No posts here."));
    return feed;
  }
  let shown = 0;
  let lastAppendedId = null;
  /* True when the loading circle is on the screen or close to it. */
  const nearScreen = (node, pad = FEED_PREFETCH_PX) => {
    if (!node || !document.contains(node)) return false;
    const rect = node.getBoundingClientRect();
    const height = window.innerHeight || document.documentElement.clientHeight || 0;
    return rect.top <= height + pad;
  };
  const addBatch = () => {
    const batch = posts.slice(shown, shown + FEED_PAGE);
    shown += batch.length;
    const sentinel = feed.querySelector(".feed-sentinel");
    for (const post of batch) {
      const card = postCard(post, user, false, source);
      if (sentinel) feed.insertBefore(card, sentinel); else feed.append(card);
      lastAppendedId = post.id;
    }
    if (shown >= posts.length) {
      /* All posts are shown. Start again in a new order, with no end.
         Never repeat the last post right after itself. */
      shown = 0;
      const candidates = uniqueList(posts).filter((post) => post.id !== lastAppendedId);
      for (const post of shuffleList(candidates).slice(0, FEED_PAGE)) {
        const card = postCard(post, user, false, source);
        if (sentinel) feed.insertBefore(card, sentinel); else feed.append(card);
        lastAppendedId = post.id;
      }
    }
    /* The loading circle may still be in view, and then no new event comes. */
    const end = feed.querySelector(".feed-sentinel");
    if (end && nearScreen(end)) setTimeout(addBatch, 60);
  };
  addBatch();
  if (true) {
    feed.append(feedSentinel());
    const io = ("IntersectionObserver" in window)
      ? new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) addBatch(); }, { rootMargin: FEED_PREFETCH_PX + "px 0px" })
      : null;
    const sentinel = feed.querySelector(".feed-sentinel");
    const stop = () => { if (io) io.disconnect(); document.removeEventListener("scroll", onGone); };
    const onGone = () => { if (!document.contains(feed)) stop(); };
    if (io && sentinel) io.observe(sentinel);
    document.addEventListener("scroll", onGone, { passive: true });
  }
  return feed;
}

/* A small popup that asks for the browser permission while the person is on
   the home page. It floats over the page, so the search bar sits right under
   the Home title. Close hides it until the tab is closed. */
function notificationNudge(user) {
  if (!("Notification" in window)) return null;
  if (Notification.permission !== "default") return null;
  try {
    if (sessionStorage.getItem("leafrown-notify-popup") === "1") return null;
  } catch (err) {}

  let pop;
  const button = el("button", {
    class: "btn primary",
    type: "button",
    onclick: async () => {
      await withSpinner(button, async () => {
        let answer = "denied";
        try {
          answer = await Notification.requestPermission();
        } catch (err) {
          answer = "denied";
        }
        if (answer !== "granted") {
          toast("Your browser did not allow notifications.");
          render();
          return;
        }
        try {
          const result = await api("/settings", { method: "PATCH", body: { desktopNotifications: true } });
          if (result?.settings) data.settings = result.settings;
        } catch (err) {
          /* The permission is on. The setting can wait. */
        }
        toast("You will get notifications on this device.");
        render();
      });
    },
  }, icon("bell"), "Allow");
  const close = el("button", {
    class: "notify-pop-close",
    type: "button",
    title: "Close",
    "aria-label": "Close notification popup",
    onclick: () => {
      try { sessionStorage.setItem("leafrown-notify-popup", "1"); } catch (err) {}
      pop.remove();
    },
  }, icon("x"));

  pop = el(
    "div",
    { class: "notify-pop", role: "dialog", "aria-label": "Receive notifications" },
    el(
      "div",
      { class: "nudge-main" },
      el("p", { class: "nudge-title", text: "Receive notifications!" }),
      el("p", { class: "nudge-text", text: "Receive notifications from Leafrown by allowing notifications." })
    ),
    el("div", { class: "notify-pop-actions" }, button, close)
  );
  return pop;
}

function feedTabs(active) {
  const tab = (href, label, name) =>
    el("a", { class: "btn feed-tab" + (active === name ? " primary" : ""), href, title: label, "aria-label": label, "aria-current": active === name ? "page" : null }, el("span", { text: label }));
  return el("div", { class: "feed-tabs", role: "navigation", "aria-label": "Feeds" }, tab("#/", "Home", "home"), tab("#/global", "Global posts", "global"), tab("#/discussions", "Discussions", "discussions"));
}

const POST_FILTERS = [
  { value: "all", label: "All posts" },
  { value: "following", label: "People you follow" },
  { value: "photos", label: "With photos" },
  { value: "text", label: "Text only" },
];

const DISCUSSION_FILTERS = [
  { value: "most", label: "Most posts" },
  { value: "newest", label: "Newest" },
  { value: "name", label: "Name A-Z" },
];

/* A small filter button with a menu of choices. The caller stores the pick. */
function filterMenu(options, current, onPick, label) {
  const wrap = el("div", { class: "filter-wrap" });
  const menu = el("div", { class: "filter-menu", role: "menu", hidden: true });
  const button = el(
    "button",
    { class: "btn icon-only filter-btn", type: "button", title: label, "aria-label": label, "aria-expanded": "false" },
    icon("filter")
  );
  let closeDoc = null;
  let closeKey = null;
  const close = () => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (closeDoc) document.removeEventListener("click", closeDoc);
    if (closeKey) document.removeEventListener("keydown", closeKey);
    closeDoc = null;
    closeKey = null;
  };
  const open = () => {
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    closeDoc = (event) => { if (!wrap.contains(event.target)) close(); };
    closeKey = (event) => { if (event.key === "Escape") close(); };
    document.addEventListener("click", closeDoc);
    document.addEventListener("keydown", closeKey);
  };
  for (const option of options) {
    menu.append(
      el("button", {
        class: "filter-option" + (option.value === current ? " on" : ""),
        type: "button",
        role: "menuitemradio",
        "aria-checked": option.value === current ? "true" : "false",
        text: option.label,
        onclick: () => { close(); onPick(option.value); },
      })
    );
  }
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (menu.hidden) open(); else close();
  });
  wrap.append(button, menu);
  return wrap;
}

function postHasPhoto(post) {
  return !!((post.imageUrls && post.imageUrls.length) || post.imageUrl || post.gifUrl || post.isGif);
}

function filterPostsByChoice(posts) {
  if (feedFilter === "following") {
    const ids = new Set((data.following || []).map((f) => f.userId));
    return posts.filter((post) => ids.has(post.userId));
  }
  if (feedFilter === "photos") return posts.filter(postHasPhoto);
  if (feedFilter === "text") return posts.filter((post) => !postHasPhoto(post));
  return posts;
}

function sortDiscussionsByChoice(list) {
  const out = list.slice();
  if (discussionFilter === "newest") out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  else if (discussionFilter === "name") out.sort((a, b) => String(a.name || a.handle || "").localeCompare(String(b.name || b.handle || "")));
  else out.sort((a, b) => (b.postCount || 0) - (a.postCount || 0) || (b.createdAt || 0) - (a.createdAt || 0));
  return out;
}

function homeView(user, globalOnly = false) {
  const wrap = el("div", { class: "home-view" });
  wrap.append(
    el("div", { class: "page-head" },
      el("h1", { text: globalOnly ? "Global posts" : "Home" }),
      filterMenu(POST_FILTERS, feedFilter, (value) => { feedFilter = value; render(); }, "Filter posts"))
  );
  const nudge = notificationNudge(user);

  const feed = el("div");
  const results = el("div", { class: "search-results home-search-results", hidden: true });
  const search = makeSearch(user, results);
  let timer = 0;

  const paintFeed = () => {
    if (postsLoadState === "loading") {
      feed.replaceChildren(feedSkeletonView());
      return;
    }
    if (postsLoadState === "failed") {
      feed.replaceChildren(postsLoadingView());
      return;
    }
    const posts = filterPostsByChoice(rankPosts(globalOnly ? data.posts.filter((p) => !p.discussionId) : data.posts, user));
    if (!posts.length) {
      feed.replaceChildren(emptyState(globalOnly ? "No posts here." : (homeQuery ? "No post matches \u201c" + homeQuery + "\u201d." : "No posts here.")));
    } else {
      feed.replaceChildren(sentinelFeed(user, posts, "", globalOnly ? "global" : "home", globalOnly));
    }
  };

  /* Search stays on this page. The feed hides while a query is shown. */
  const showQuery = (value) => {
    clearTimeout(timer);
    homeQuery = value;
    const q = value.trim();
    if (!q) {
      search.clear();
      results.hidden = true;
      feed.hidden = false;
      return;
    }
    feed.hidden = true;
    results.hidden = false;
    search.run(q);
  };

  wrap.append(
    el("form", { class: "search-form", onsubmit: (event) => { event.preventDefault(); showQuery(homeQuery); } },
      searchField("Search posts, people and comments", homeQuery, (event) => {
        /* Search as you type, starting from the first character. */
        homeQuery = event.currentTarget.value;
        const value = homeQuery;
        clearTimeout(timer);
        timer = setTimeout(() => showQuery(value), 250);
      }, "search"))
  );
  wrap.append(feed, results);
  /* The permission ask floats in the corner and never pushes the feed down. */
  if (nudge) wrap.append(nudge);
  paintFeed();
  if (homeQuery.trim()) showQuery(homeQuery);
  return wrap;
}

/* The Back link at the top of the post page. It follows ?source=. */
function backToSource(post, source) {
  let info = postSourceInfo(source);
  if (source === "discussion" && post.discussionId) {
    const disc = discussionById(post.discussionId);
    if (disc) info = { label: "Back to " + (disc.name || disc.handle), href: "#" + discussionHref(disc) };
  }
  if (source === "profile") {
    const author = userById(post.userId);
    if (author) info = { label: "Back to " + (author.name || author.username), href: "#/u/" + encodeURIComponent(author.username) };
  }
  if (!info) info = { label: "Back to Home", href: "#/" };
  return el(
    "a",
    {
      class: "btn back-link",
      href: info.href,
      title: info.label,
      "aria-label": info.label,
    },
    icon("arrowLeft"),
    el("span", { text: info.label })
  );
}

function postView(user, id, source = "") {
  const post = postById(id);
  if (!post) {
    setTimeout(() => { if (route().name === "post") reload(); }, 0);
    return notFound("This post is not here anymore.");
  }
  const wrap = el("div");
  wrap.append(backToSource(post, source));
  /* The tab title names the author: "[Name] on Leafrown". */
  const brand = !!post.asBrand || String((userById(post.userId) || {}).username || "").toLowerCase() === "leafrown";
  const author = userById(post.userId);
  const who = brand ? "Leafrown" : author ? author.name || author.username : "";
  document.title = who ? who + " on Leafrown" : "Leafrown";
  wrap.append(postCard(post, user, false));
  if (targetCommentId) {
    setTimeout(() => {
      const node = document.getElementById("comment-" + targetCommentId);
      if (node) node.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  }
  return wrap;
}

/* The owner, or staff, may edit or delete a discussion. */
function canEditDiscussion(disc, viewer) {
  return !!viewer && !!disc && (disc.ownerId === viewer.id || viewer.staff);
}

async function deleteDiscussion(disc) {
  const sure = await confirmDialog({
    title: "Delete this discussion?",
    body: "The posts in it stay. They move back to Global. This cannot be undone.",
    confirmText: "Delete",
  });
  if (!sure) return;
  try {
    await api("/discussions/" + encodeURIComponent(disc.handle), { method: "DELETE" });
  } catch (err) {
    toast(err.message);
    return;
  }
  data.discussions = (data.discussions || []).filter((d) => d.id !== disc.id);
  for (const post of data.posts || []) {
    if (post.discussionId === disc.id) post.discussionId = null;
  }
  editingDiscussion = null;
  toast("Discussion deleted.");
  await reload();
  go("#/discussions");
}

function discussionView(user, handle) {
  const disc = discussionByHandle(handle);
  if (!disc) return notFound("No discussion with that link.");
  const posts = data.posts
    .filter((p) => p.discussionId === disc.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  const owner = userById(disc.ownerId);
  const joined = disc.createdAt ? new Date(disc.createdAt).toLocaleDateString(undefined, { month: "long", year: "numeric" }) : "";
  const stats =
    posts.length +
    (posts.length === 1 ? " post" : " posts") +
    (joined ? " \· made " + joined : "");

  const mayEdit = canEditDiscussion(disc, user);

  const cover = disc.bannerUrl
    ? el(
        "div",
        { class: "profile-cover" },
        el("img", { class: "profile-cover-img", src: disc.bannerUrl, alt: (disc.name || disc.handle) + "\u2019s cover photo" }),
        mayEdit ? discussionPictureButton(disc, "banner", "cover-edit", "Edit cover photo") : null
      )
    : null;

  const wrap = el("div");
  wrap.append(
    el(
      "div",
      { class: "profile-card" + (cover ? "" : " no-cover") },
      el(
        "div",
        { class: "profile-media" },
        cover,
        mayEdit && !disc.bannerUrl ? discussionPictureButton(disc, "banner", "cover-add", "Add cover photo") : null,
        el("div", { class: "profile-face" }, discussionLogo(disc, "xl"))
      ),
      el(
        "div",
        { class: "profile-meta" },
        el("div", { class: "profile-name name-line" }, el("span", { text: disc.name || disc.handle })),
        el("div", { class: "profile-user" }, "@" + disc.handle),
        disc.description ? richTextEl("p", "profile-bio", disc.description, disc.id) : null,
        disc.tags && disc.tags.length
          ? el("div", { class: "post-tags discussion-tags" }, ...disc.tags.map((tag) => el("span", { class: "post-tag", text: "#" + tag })))
          : null,
        el("div", { class: "profile-stats", text: stats }),
        owner
          ? el("p", { class: "discussion-owner" }, "Made by ", el("a", { class: "name-line-link", href: "#/u/" + encodeURIComponent(owner.username), text: "@" + owner.username }))
          : null,
        el(
          "div",
          { class: "profile-actions" },
          el("a", {
            class: "btn primary",
            href: "#/create?discussion=" + encodeURIComponent(disc.handle),
            title: "Post in this discussion",
            "aria-label": "Post in " + (disc.name || disc.handle),
          }, icon("plus"), el("span", { text: "Post here" })),
          mayEdit
            ? el("button", {
                class: "btn icon-only",
                type: "button",
                title: editingDiscussion ? "Close editor" : "Edit discussion",
                "aria-label": editingDiscussion ? "Close editor" : "Edit discussion",
                onclick: () => {
                  editingDiscussion = editingDiscussion ? null : disc.id;
                  render();
                },
              }, icon(editingDiscussion ? "x" : "pencil"))
            : null,
          mayEdit
            ? el("button", {
                class: "btn icon-only danger-btn",
                type: "button",
                title: "Delete discussion",
                "aria-label": "Delete discussion",
                onclick: () => deleteDiscussion(disc),
              }, icon("trash"))
            : null
        )
      )
    )
  );
  if (mayEdit && editingDiscussion === disc.id) wrap.append(wrapEditLikeComments({ className: "edit-discussion-modal", title: "Edit discussion", form: editDiscussionForm(disc), close: () => { editingDiscussion = null; render(); } }));

  wrap.append(el("h2", { class: "section-title", text: "Posts" }));
  wrap.append(feedPage(user, posts, "discussion"));
  return wrap;
}

function editDiscussionForm(disc) {
  const form = el("form", { class: "card edit-form edit-discussion-form" });
  let logoData = null;      /* null = keep the logo. "remove" takes it off. */
  let logoTouched = false;

  const letterLogo = (nameText) => {
    const text = String(nameText || "").trim();
    const node = el("span", { class: "avatar lg", "aria-hidden": "true" }, text ? text.charAt(0).toUpperCase() : "?");
    node.style.background = colorFor(handleInput.value || text || "discussion");
    return node;
  };
  const dLogoPreview = el("div", { class: "discussion-logo-preview" });
  const paintLogo = () => {
    if (logoTouched && logoData === "remove") dLogoPreview.replaceChildren(letterLogo(nameInput.value));
    else if (logoTouched && logoData) dLogoPreview.replaceChildren(el("img", { src: logoData, alt: "Discussion logo preview" }));
    else if (disc.logoUrl) dLogoPreview.replaceChildren(el("img", { src: disc.logoUrl, alt: "Discussion logo" }));
    else dLogoPreview.replaceChildren(letterLogo(nameInput.value));
  };

  const photoInput = el("input", {
    type: "file",
    accept: ".jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif",
    class: "hidden-input",
    "aria-label": "Choose a discussion logo",
    onchange: async (event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (!file) return;
      try {
        logoData = await imageToDataUrl(file, 320);
        logoTouched = true;
        paintLogo();
        removeLogoButton.hidden = false;
        syncSave();
      } catch (err) {
        toast(err.message);
      }
    },
  });

  const removeLogoButton = el("button", {
    class: "link-btn",
    type: "button",
    text: "Remove logo",
    hidden: disc.logoUrl ? null : true,
    onclick: () => {
      logoData = "remove";
      logoTouched = true;
      removeLogoButton.hidden = true;
      paintLogo();
      syncSave();
    },
  });

  const nameInput = el("input", {
    class: "field", id: "edit-discussion-name", name: "name", maxlength: "60",
    value: disc.name || disc.handle, placeholder: "Retro gaming",
    oninput: () => paintLogo(),
  });
  const handleInput = el("input", {
    class: "field", id: "edit-discussion-handle", name: "handle", maxlength: "30",
    value: disc.handle, placeholder: "your-link",
    oninput: () => paintLogo(),
  });
  const handleNote = el("span", { class: "handle-note", text: location.host + "/discussion/" });
  const paintHandleNote = () => {
    handleNote.textContent = location.host + "/discussion/" + (handleInput.value.trim().toLowerCase() || "");
  };
  handleInput.addEventListener("input", paintHandleNote);
  paintHandleNote();
  paintLogo();

  /* Save stays off until a field or the logo differs from the saved values. */
  const baselineDisc = {
    name: String(disc.name || disc.handle || "").trim(),
    handle: String(disc.handle || "").trim().toLowerCase(),
    description: String(disc.description || "").trim(),
    tags: String((disc.tags || []).join(", ")).trim(),
  };
  const saveButton = el("button", { class: "btn primary check-white edit-save", type: "submit", title: "Save discussion", "aria-label": "Save discussion", text: "Save", disabled: true });
  const syncSave = () => {
    const changed =
      logoTouched ||
      String(nameInput.value || "").trim() !== baselineDisc.name ||
      String(handleInput.value || "").trim().toLowerCase() !== baselineDisc.handle ||
      String(form.elements.description.value || "").trim() !== baselineDisc.description ||
      String(form.elements.tags.value || "").trim() !== baselineDisc.tags;
    saveButton.disabled = !changed;
  };

  form.append(
    el(
      "div",
      { class: "field-group" },
      el("span", { class: "label", text: "Logo" }),
      el(
        "div",
        { class: "edit-photo" },
        dLogoPreview,
        el(
          "div",
          { class: "edit-photo-side" },
          el("button", {
            class: "btn", type: "button", text: "Choose logo",
            title: "Choose a logo", "aria-label": "Choose a discussion logo",
            onclick: () => photoInput.click(),
          }),
          removeLogoButton,
          el("p", { class: "notice small", text: "Skip it and the first letter is the logo." })
        ),
        photoInput
      )
    ),
    el(
      "div",
      { class: "field-group" },
      el("label", { class: "label", for: "edit-discussion-name", text: "Name" }),
      nameInput
    ),
    el(
      "div",
      { class: "field-group" },
      el("label", { class: "label", for: "edit-discussion-handle", text: "Link" }),
      handleInput,
      el("p", { class: "notice small handle-line" }, handleNote)
    ),
    el(
      "div",
      { class: "field-group" },
      el("label", { class: "label", for: "edit-discussion-description", text: "Description" }),
      el("textarea", { class: "field", id: "edit-discussion-description", name: "description", maxlength: "280", placeholder: "What is this discussion about?" }, disc.description || "")
    ),
    el(
      "div",
      { class: "field-group" },
      el("label", { class: "label", for: "edit-discussion-tags", text: "Tags" }),
      el("input", {
        class: "field", id: "edit-discussion-tags", name: "tags", maxlength: "120",
        placeholder: "nature, art", value: (disc.tags || []).join(", ") || null,
      }),
      el("p", { class: "notice small", text: "Up to 5 tags, split with commas." })
    ),
    el(
      "div",
      { class: "create-foot" },
      el("button", {
        class: "link-btn danger-link", type: "button", text: "Delete discussion",
        title: "Delete discussion", "aria-label": "Delete discussion",
        onclick: () => deleteDiscussion(disc),
      }),
      el("span", { class: "create-foot-spacer" }),
      saveButton
    )
  );

  form.addEventListener("input", syncSave);
  syncSave();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    const handle = form.elements.handle.value.trim().toLowerCase();
    const description = form.elements.description.value.trim();
    const tags = form.elements.tags.value.trim();
    if (!name) { toast("Give the discussion a name."); return; }
    if (!handle) { toast("Give the discussion a link."); return; }
    if (handle !== disc.handle) {
      const taken = (data.discussions || []).find(
        (d) => d.id !== disc.id && String(d.handle || "").toLowerCase() === handle
      );
      if (taken) { toast("That link is taken. Pick a different one."); return; }
    }
    const body = { name, handle, description, tags };
    if (logoTouched) body.logo = logoData === "remove" ? null : logoData;
    const saveButton = form.querySelector('button[type="submit"]');
    spin(saveButton, true);
    let result;
    try {
      result = await api("/discussions/" + encodeURIComponent(disc.handle), { method: "PATCH", body });
    } catch (err) {
      spin(saveButton, false);
      toast(err.message);
      return;
    }
    spin(saveButton, false);
    const fresh = result && result.discussion;
    if (fresh) {
      const i = (data.discussions || []).findIndex((d) => d.id === disc.id);
      if (i >= 0) data.discussions[i] = fresh; else data.discussions.push(fresh);
    }
    editingDiscussion = null;
    toast("Discussion saved.");
    await reload();
    if (fresh && fresh.handle !== disc.handle) go("#" + discussionHref(fresh));
  });

  return form;
}

function discussionsView(user) {
  const wrap = el("div");
  wrap.append(
    el("div", { class: "page-head" },
      el("h1", { text: "Discussions" }),
      el("div", { class: "page-head-actions" },
        filterMenu(DISCUSSION_FILTERS, discussionFilter, (value) => { discussionFilter = value; render(); }, "Filter discussions"),
        el("a", {
          class: "btn primary",
          href: "#/create",
          title: "Make a new discussion",
          "aria-label": "Make a new discussion",
          onclick: () => { createView._choice = "discussion"; createView._discStep = 1; },
        }, icon("plus"), el("span", { text: "New discussion" }))))
  );
  const list = sortDiscussionsByChoice(data.discussions || []);
  if (!list.length) {
    wrap.append(el("div", { class: "empty" }, el("p", { text: "No discussions yet. Make the first one." })));
  } else {
    for (const d of list) wrap.append(discussionRow(d));
  }
  return wrap;
}

function profileView(viewer, username) {
  const user = data.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (!user) return notFound("No account with that name.");

  const own = user.id === viewer.id;
  const posts = data.posts.filter((p) => p.userId === user.id).sort((a, b) => b.createdAt - a.createdAt);
  const joined = new Date(user.createdAt).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const follow = followingInfo(user.id);
  const friendCount = (data.friends || []).filter((f) => f.status === "accepted" && (f.fromId === user.id || f.toId === user.id)).length;

  const parts = [];
  if (typeof user.followerCount === "number") {
    parts.push(user.followerCount + (user.followerCount === 1 ? " follower" : " followers"));
  }
  if (typeof user.followingCount === "number") {
    parts.push(user.followingCount + " following");
  }
  parts.push(friendCount + (friendCount === 1 ? " friend" : " friends"));
  parts.push("joined " + joined);
  const stats = parts.join(" · ");

  const actions = own
    ? el(
        "div",
        { class: "profile-actions" },
        el(
          "button",
          {
            class: "btn icon-only",
            type: "button",
            title: editingProfile ? "Close editor" : "Edit profile",
            "aria-label": editingProfile ? "Close editor" : "Edit profile",
            onclick: () => {
              editingProfile = !editingProfile;
              render();
            },
          },
          icon(editingProfile ? "x" : "pencil")
        ),
        el(
          "a",
          { class: "btn icon-only", href: "#/friends", title: "People", "aria-label": "People" },
          icon("users")
        ),
        el(
          "button",
          { class: "btn icon-only", type: "button", title: "Sign out", "aria-label": "Sign out", onclick: signOut },
          icon("logout")
        )
      )
    : el(
        "div",
        { class: "profile-actions" },
        el("button", {
          class: "btn icon-only follow-btn" + (follow ? " followed" : " primary"),
          type: "button",
          title: follow ? "Following" : "Follow",
          "aria-label": follow ? "You follow " + user.name : "Follow " + user.name,
          onclick: (event) => withSpinner(event.currentTarget, () => toggleFollow(user)),
        }, icon("heart")),
        friendButtons(user, viewer),
        banButtons(user, viewer),
        staffDeleteButton(user, viewer),
        follow
          ? el(
              "div",
              { class: "follow-tools" },
              el(
                "button",
                {
                  class: "icon-btn",
                  type: "button",
                  "aria-label": "Alert settings",
                  "aria-expanded": "false",
                  onclick: (event) => {
                    const button = event.currentTarget;
                    const panel = button.parentElement.querySelector(".follow-menu");
                    const open = panel.hidden;
                    panel.hidden = !open;
                    button.setAttribute("aria-expanded", open ? "true" : "false");
                    if (open) {
                      /* Keep the menu inside the screen, even on a phone. */
                      const rect = button.getBoundingClientRect();
                      const width = Math.min(250, window.innerWidth - 16);
                      const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
                      panel.style.position = "fixed";
                      panel.style.width = width + "px";
                      panel.style.left = left + "px";
                      panel.style.right = "auto";
                      panel.style.top = (rect.bottom + 8) + "px";
                    }
                  },
                },
                icon("gear")
              ),
              el(
                "div",
                { class: "follow-menu", hidden: true },
                el("p", { class: "follow-menu-title", text: "Notifications from " + user.name }),
                checkBox(follow.notify, (on) => setFollowNotify(user, on), "Notify me about new posts")
              )
            )
          : null
      );

  const wrap = el("div");
  if (!editingProfile) profileDraft = null;

  const cover = user.bannerUrl
    ? el(
        "div",
        { class: "profile-cover" },
        el("img", { class: "profile-cover-img", src: user.bannerUrl, alt: user.name + "\u2019s cover photo" }),
        own ? pictureButton("banner", "cover-edit", "Edit cover photo") : null
      )
    : null;
  wrap.append(
    el(
      "div",
      { class: "profile-card" + (cover ? "" : " no-cover") },
      el(
        "div",
        { class: "profile-media" },
        cover,
        own && !user.bannerUrl ? pictureButton("banner", "cover-add", "Add cover photo") : null,
        el("div", { class: "profile-face" }, avatar(user, "xl"), own ? pictureButton("avatar", "face-edit", "Change profile photo", true) : null)
      ),
      el(
        "div",
        { class: "profile-meta" },
        el("div", { class: "profile-name name-line" }, user.name, staffBadge(user), verifiedBadge(user), bannedTag(user, viewer)),
        user.bio ? richTextEl("p", "profile-bio", user.bio, user.id) : null,
        el("div", { class: "profile-user" }, "@" + user.username, user.pronouns ? " \u00b7 " + user.pronouns : ""),
        el("div", { class: "profile-stats", text: stats }),
        profileSocials(user, socialsOn()),
        actions
      )
    )
  );

  if (own && editingProfile) wrap.append(wrapEditLikeComments({ className: "edit-profile-modal", title: "Edit profile", form: editProfileForm(user), close: () => { editingProfile = false; render(); } }));

  const feed = el("div");
  const paint = () => {
    const query = profileQuery.trim().toLowerCase();
    const shown = posts.filter((post) => matchesQuery(post, query));
    feed.replaceChildren(postFeed(viewer, shown, query, "profile"));
  };

  /* The profile search filters the posts in place. It stays on the profile. */
  wrap.append(
    el("form", { class: "search-form", onsubmit: (event) => { event.preventDefault(); paint(); } },
      searchField("Search this profile", profileQuery, (event) => {
        profileQuery = event.currentTarget.value;
        paint();
      }, "search"))
  );
  wrap.append(feed);
  paint();
  return wrap;
}

/* Wrap an edit form like the comments popup: a modal with a head
   (title and a close button) and the form inside. */
function wrapEditLikeComments({ className, title, form, close }) {
  const body = el("div", { class: "edit-modal-body" }, form);
  const dialog = el("div", {
    class: "modal comments-modal " + className,
    role: "dialog",
    "aria-modal": "true",
    "aria-label": title,
  },
    el("div", { class: "comments-head" },
      el("h2", { class: "modal-title", text: title }),
      el("button", {
        class: "link-btn icon-only",
        type: "button",
        title: "Close " + title,
        "aria-label": "Close " + title,
        onclick: close,
      }, icon("x"))
    ),
    body
  );
  const back = el("div", {
    class: "modal-back comments-back " + className + "-back",
    onclick: (event) => { if (event.target === back) close(); },
  }, dialog);
  return back;
}

/* Save or remove the profile photo ("avatar") or cover photo ("banner"). */
async function savePicture(kind, value) {
  const label = kind === "banner" ? "Cover photo" : "Profile photo";
  try {
    const result = await api("/me", { method: "PATCH", body: { [kind]: value } });
    if (result?.user) data.user = result.user;
  } catch (err) {
    toast(err.message);
    return;
  }
  toast(label + (value ? " saved." : " removed."));
  await reload();
}

/* Save or remove a discussion cover photo ("banner"). */
async function saveDiscussionPicture(disc, kind, value) {
  const label = kind === "banner" ? "Cover photo" : "Picture";
  try {
    const result = await api("/discussions/" + encodeURIComponent(disc.handle), { method: "PATCH", body: { [kind]: value } });
    if (result?.discussion) {
      const idx = (data.discussions || []).findIndex((d) => d.id === disc.id);
      if (idx >= 0) data.discussions[idx] = result.discussion;
    }
  } catch (err) {
    toast(err.message);
    return;
  }
  toast(label + (value ? " saved." : " removed."));
  await reload();
}

/* A button that opens the file picker and uploads a discussion picture. */
function discussionPictureButton(disc, kind, className, label, iconOnly = false) {
  const input = el("input", {
    type: "file",
    accept: ".jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif",
    class: "hidden-input",
    "aria-label": label,
    onchange: async (event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (!file) return;
      button.disabled = true;
      try {
        await saveDiscussionPicture(disc, kind, await imageToDataUrl(file, kind === "banner" ? 1600 : 320));
      } catch (err) {
        toast(err.message);
      }
      button.disabled = false;
    },
  });
  const button = el(
    "button",
    { class: "btn picture-btn", type: "button", title: label, "aria-label": label, onclick: () => input.click() },
    icon("camera"),
    iconOnly ? null : el("span", { text: label })
  );
  return el("div", { class: className }, button, input);
}

/* A button that opens the file picker and uploads the chosen picture. */
function pictureButton(kind, className, label, iconOnly = false) {
  const input = el("input", {
    type: "file",
    accept: ".jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif",
    class: "hidden-input",
    "aria-label": label,
    onchange: async (event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (!file) return;
      button.disabled = true;
      try {
        await savePicture(kind, await imageToDataUrl(file, kind === "banner" ? 1600 : 320));
      } catch (err) {
        toast(err.message);
      }
      button.disabled = false;
    },
  });
  const button = el(
    "button",
    { class: "btn picture-btn", type: "button", title: label, "aria-label": label, onclick: () => input.click() },
    icon("camera"),
    iconOnly ? null : el("span", { text: label })
  );
  return el("div", { class: className }, button, input);
}

function editProfileForm(user) {
  const form = el("form", { class: "card edit-form profile-form" });
  const draft = profileDraft || {};

  /* Team accounts can keep one display name. @nobubble stays "nobubble". */
  const fixedName = String(user.username || "").toLowerCase() === "nobubble";

  const nextChange = user.usernameChangedAt ? user.usernameChangedAt + 7 * 24 * 60 * 60 * 1000 : 0;
  const usernameNote =
    !nextChange || Date.now() >= nextChange
      ? "You can change your username once a week."
      : "You can change your username on " +
        new Date(nextChange).toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
        ".";

  /* Social fields show only when the developer options are on. */
  const socialVisible = socialsOn();
  const savedSocials = normalizeSocials(user.socials);


  /* Save stays off until a field differs from the saved profile. */
  const baselineProfile = {
    name: String(user.name || "").trim(),
    username: String(user.username || "").trim().toLowerCase(),
    bio: String(user.bio || "").trim(),
    pronouns: String(user.pronouns || "").trim(),
  };
  const saveButton = el("button", { class: "btn primary check-white edit-save", type: "submit", text: "Save", disabled: true });
  const collectSocials = () => {
    if (!socialVisible) return [];
    const box = form.querySelector(".social-fields");
    if (!box) return [];
    const rows = [...box.querySelectorAll(".social-field")];
    const out = [];
    for (const row of rows) {
      const inputs = [...row.querySelectorAll("input")];
      const url = String(inputs[0]?.value || "").trim();
      if (!url) continue;
      const name = String(inputs[1]?.value || "").trim();
      out.push({ url, name: name || socialIconLabel(url) });
    }
    return out;
  };
  const syncSave = () => {
    const name = String(form.elements.name.value || "").trim();
    const username = String(form.elements.username.value || "").trim().toLowerCase();
    const bio = String(form.elements.bio.value || "").trim();
    const pronouns = String(form.elements.pronouns.value || "").trim();
    const socialsChanged = socialVisible && JSON.stringify(collectSocials()) !== JSON.stringify(savedSocials);
    const changed =
      name !== baselineProfile.name ||
      username !== baselineProfile.username ||
      bio !== baselineProfile.bio ||
      pronouns !== baselineProfile.pronouns ||
      socialsChanged;
    saveButton.disabled = !changed;

    const rows = [...form.querySelectorAll(".social-field")].map((row) => {
      const [url, label] = row.querySelectorAll("input");
      return { url: url.value, name: label.value };
    });
    profileDraft = {
      name: form.elements.name.value,
      username: form.elements.username.value,
      bio: form.elements.bio.value,
      pronouns: form.elements.pronouns.value,
      ...(socialVisible ? { socials: rows } : {}),
    };
    for (const counter of form.querySelectorAll("[data-count]")) {
      const field = form.elements[counter.dataset.count];
      counter.textContent = field.value.length + "/" + field.maxLength;
    }
  };

  const socialFieldRow = (entry) => {
    const urlValue = entry && typeof entry === "object" ? entry.url : entry;
    const nameValue = entry && typeof entry === "object" ? entry.name : "";
    const urlInput = el("input", {
      class: "field social-url",
      maxlength: "160",
      placeholder: "Paste a social link",
      value: urlValue || null,
      "aria-label": "Social link",
    });
    const nameInput = el("input", {
      class: "field social-label",
      maxlength: "40",
      placeholder: "Name",
      value: nameValue || null,
      "aria-label": "Social name",
    });
    const iconSpan = el("span", { class: "social-field-icon", "aria-hidden": "true" }, icon(socialIconForUrl(String(urlValue || "").trim()) || "link"));
    const row = el(
      "div",
      { class: "social-field" },
      iconSpan,
      urlInput,
      nameInput,
      el("button", {
        class: "link-btn",
        type: "button",
        text: "Remove",
        onclick: () => {
          row.remove();
          syncSave();
        },
      })
    );
    urlInput.addEventListener("input", () => {
      iconSpan.replaceChildren(icon(socialIconForUrl(urlInput.value.trim()) || "link"));
      if (!nameInput.value.trim()) {
        nameInput.value = socialIconLabel(urlInput.value.trim());
      }
      syncSave();
    });
    nameInput.addEventListener("input", () => { syncSave(); });
    return row;
  };

  form.append(
    el(
      "div",
      { class: "edit-media" },
      el(
        "div",
        { class: "profile-cover" },
        user.bannerUrl ? el("img", { class: "profile-cover-img", src: user.bannerUrl, alt: "Your cover photo" }) : null,
        pictureButton("banner", "cover-edit", user.bannerUrl ? "Change cover" : "Add cover photo")
      ),
      el("div", { class: "profile-face" }, avatar(user, "xl"), pictureButton("avatar", "face-edit", "Change profile photo", true)),
      el(
        "div",
        { class: "edit-media-links" },
        user.avatarUrl ? el("button", { class: "link-btn", type: "button", text: "Remove photo", onclick: () => savePicture("avatar", null) }) : null,
        user.bannerUrl ? el("button", { class: "link-btn", type: "button", text: "Remove cover", onclick: () => savePicture("banner", null) }) : null
      )
    ),
    el(
      "div",
      {},
      el("label", { class: "label", for: "edit-name", text: "Display name" }),
      el("input", {
        class: "field",
        id: "edit-name",
        name: "name",
        maxlength: "20",
        value: draft.name ?? user.name,
        readonly: fixedName ? "readonly" : null,
      }),
      fixedName ? el("p", { class: "notice", text: "This name is fixed." }) : null
    ),
    el(
      "div",
      {},
      el("label", { class: "label", for: "edit-username", text: "Username" }),
      el("input", { class: "field", id: "edit-username", name: "username", maxlength: "20", value: draft.username ?? user.username }),
      el("p", { class: "notice", text: usernameNote })
    ),
    el(
      "div",
      {},
      el("label", { class: "label", for: "edit-bio", text: "Bio" }),
      el("textarea", { class: "field", id: "edit-bio", name: "bio", maxlength: "160", placeholder: "A short bio" }, draft.bio ?? user.bio ?? ""),
      el("span", { class: "field-count", "data-count": "bio" })
    ),
    el(
      "div",
      {},
      el("label", { class: "label", for: "edit-pronouns", text: "Pronouns" }),
      el("input", {
        class: "field",
        id: "edit-pronouns",
        name: "pronouns",
        maxlength: "40",
        placeholder: "e.g. she/her — or anything you like",
        value: (draft.pronouns ?? user.pronouns) || null,
        "aria-label": "Pronouns",
      }),
      el("p", { class: "notice", text: "Free text. Type any words you like." })
    ),
    socialVisible
      ? el(
          "div",
          {},
          el("label", { class: "label", text: "Socials" }),
          el("div", { class: "social-fields" }, ...(draft.socials ?? savedSocials).map((value) => socialFieldRow(value))),
          el(
            "div",
            { class: "social-add-row" },
            el("button", {
              class: "btn small",
              type: "button",
              text: "+ Add social",
              onclick: () => {
                const box = form.querySelector(".social-fields");
                if (box) box.append(socialFieldRow({ url: "", name: "" }));
                syncSave();
              },
            })
          ),
          null
        )
      : null,
    el(
      "div",
      { class: "create-foot" },
      saveButton
    )
  );

  form.addEventListener("input", syncSave);
  syncSave();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    const bio = form.elements.bio.value.trim();
    const pronouns = form.elements.pronouns.value.trim();
    const username = form.elements.username.value.trim().toLowerCase();
    const saveButton = form.querySelector('button[type="submit"]');
    const self = data.user || user;
    const nameProblem = checkDisplayName(name, self);
    if (nameProblem) { toast(nameProblem); return; }
    const pronounsProblem = String(pronouns || "").trim() && nameLooksBlocked(pronouns) ? "Those pronouns are not allowed." : "";
    if (pronounsProblem) { toast(pronounsProblem); return; }
    if (username !== user.username.toLowerCase()) {
      const userProblem = checkUsername(username, self);
      if (userProblem) { toast(userProblem); return; }
      if (usernameTaken(username, user.id)) { toast("This username is unavailable."); return; }
    }
    const socials = socialVisible ? collectSocials() : undefined;
    let result;
    spin(saveButton, true);
    try {
      result = await api("/me", { method: "PATCH", body: { name, bio, pronouns, username, ...(socialVisible ? { socials } : {}) } });
    } catch (err) {
      spin(saveButton, false);
      toast(err.message);
      return;
    }
    spin(saveButton, false);
    if (result?.user) data.user = result.user;
    editingProfile = false;
    toast("Profile saved.");
    await reload();
    if (result?.user && result.user.username !== user.username) {
      go("#/u/" + encodeURIComponent(result.user.username));
    }
  });

  return form;
}

function createEditView(user, postId) {
  const key = "id:" + postId;
  // Already loaded this post for editing.
  if (editingPostId === postId && editLoadKey === key + "|done") {
    const post = postById(postId);
    const disc = post && post.discussionId ? discussionById(post.discussionId) : null;
    return createView(user, disc, { editMode: true });
  }
  if (editLoadKey === key + "|err") {
    return wrapEditLikeComments({
      className: "create-modal",
      title: "Edit post",
      form: el("div", {},
        emptyState(editLoadError || "This post could not be opened.", "locked"),
        el("div", { class: "not-found-back" },
          el("a", { class: "btn back-link", href: "#/" }, icon("arrowLeft"), el("span", { text: "Back to home" })))
      ),
      close: closeCreateModal,
    });
  }
  // Load once per edit link.
  if (editLoadKey !== key + "|loading" && editLoadKey !== key + "|done") {
    editLoadKey = key + "|loading";
    editLoadError = "";
    (async () => {
      try {
        const post = postById(postId);
        if (!post) {
          editLoadError = "This post was not found.";
          editLoadKey = key + "|err";
          render();
          return;
        }
        if (!canEditPost(post, user)) {
          editLoadError = "You cannot edit this post.";
          editLoadKey = key + "|err";
          render();
          return;
        }
        await loadDraftForEdit(post);
        // If the person left this edit link while it loaded, stop here.
        if (!(location.hash || "").includes("edit=" + encodeURIComponent(postId))) return;
        editLoadKey = key + "|done";
        render();
      } catch (err) {
        editLoadError = "That post could not be opened for editing.";
        editLoadKey = key + "|err";
        render();
      }
    })();
  }
  return wrapEditLikeComments({
    className: "create-modal",
    title: "Edit post",
    form: bootView(),
    close: closeCreateModal,
  });
}

/* The page shown behind the Create popup. It is the page the person came from. */
function createBackgroundView(user) {
  let bgHash = createBackHash;
  if (!bgHash || route(bgHash).name === "create") bgHash = "#/";
  const bg = route(bgHash);
  if (bg.name === "landing") return homeView(user);
  return viewFor(user, bg);
}

let createBackHash = "#/";
let lastRouteHash = location.hash || "#/";

function closeCreateModal() {
  createView._choice = null;
  createView._discStep = 1;
  if (editingPostId) {
    editingPostId = null;
    editLoadKey = "";
    editLoadError = "";
  }
  const back = createBackHash && route(createBackHash).name !== "create" ? createBackHash : "#/";
  if ((location.hash || "#/") === back) render();
  else go(back);
}

function createView(user, forDiscussion = null, options = {}) {
  if (createView._choice === undefined) createView._choice = null;
  const wrap = el("div", { class: "create-modal-body" });

  let draftDiscussionId = forDiscussion ? forDiscussion.id : "global";

  /* Choice step: the person picks Global Post or Discussion first. */
  let createChoice = options.editMode || forDiscussion ? "post" : (createView._choice || null);

  const choiceWrap = el("div", { class: "create-choices" });
  const choiceGlobal = el(
    "button",
    {
      class: "create-choice-option",
      type: "button",
      "aria-pressed": "false",
      onclick: () => { createView._choice = "post"; render(); },
    },
    icon("globe"),
    el("span", { class: "create-choice-name", text: "Global Post" }),
    el("span", { class: "create-choice-hint", text: "A normal post for everyone." })
  );
  const choiceDiscussion = el(
    "button",
    {
      class: "create-choice-option",
      type: "button",
      "aria-pressed": "false",
      onclick: () => { createView._choice = "discussion"; render(); },
    },
    icon("hash"),
    el("span", { class: "create-choice-name", text: "Discussion" }),
    el("span", { class: "create-choice-hint", text: "A place like a profile, for one topic. People post inside it." })
  );
  choiceWrap.append(choiceGlobal, choiceDiscussion);
  if (!forDiscussion && !createChoice) {
    wrap.append(el("p", { class: "notice page-sub", text: "What do you want to create?" }));
    wrap.append(choiceWrap);
  }

  /* Card 1: a new discussion, made in three short steps.
     Step 1: name. Step 2: logo (or Skip for the first letter).
     Step 3: the full form, pre-filled. You can change anything there.
     The draft lives on createView, so a re-render never loses it. */
  const discCard = el("div", { class: "card create-choice-card" });
  if (!forDiscussion && createChoice === "discussion") {
    if (!createView._discDraft) createView._discDraft = { name: "", handle: "", description: "", tags: "", logo: null, skipped: false };
    if (!createView._discStep) createView._discStep = 1;
    const discDraft = createView._discDraft;
    const discStep = createView._discStep;
    const setDiscStep = (n) => { createView._discStep = Math.min(3, Math.max(1, n)); render(); };
    const dHandleInput = el("input", {
      class: "field",
      id: "discussion-handle",
      maxlength: "30",
      placeholder: "your-link",
      "aria-label": "Discussion link",
      autocomplete: "off",
    });
    const dNameInput = el("input", {
      class: "field",
      id: "discussion-name",
      maxlength: "60",
      placeholder: "Retro gaming",
      "aria-label": "Discussion name",
    });
    const dDescInput = el("textarea", {
      class: "field",
      id: "discussion-description",
      maxlength: "280",
      rows: "3",
      placeholder: "What is this discussion about?",
      "aria-label": "Discussion description",
    });
    const dTagsInput = el("input", {
      class: "field",
      id: "discussion-tags",
      maxlength: "120",
      placeholder: "gaming, retro",
      "aria-label": "Discussion tags",
    });
    const dLogoInput = el("input", {
      type: "file",
      accept: ".jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif",
      class: "hidden-input",
      "aria-label": "Choose a discussion logo",
    });
    /* The logo preview paints the chosen picture, or the first letter of
       the name on a coloured disc, like a profile picture with no photo. */
    const letterLogo = (nameText) => {
      const text = String(nameText || "").trim();
      const node = el("span", { class: "avatar lg", "aria-hidden": "true" }, text ? text.charAt(0).toUpperCase() : "?");
      node.style.background = colorFor(discDraft.handle || text || "discussion");
      return node;
    };
    const dLogoPreview = el("div", { class: "discussion-logo-preview" });
    const paintLogo = () => {
      dLogoPreview.replaceChildren(discDraft.logo ? el("img", { src: discDraft.logo, alt: "Discussion logo preview" }) : letterLogo(discDraft.name));
    };
    paintLogo();
    const dLogoButton = el(
      "button",
      {
        class: "btn",
        type: "button",
        title: "Choose a logo",
        "aria-label": "Choose a discussion logo",
        onclick: () => dLogoInput.click(),
      },
      icon("image"),
      el("span", { text: "Choose logo" })
    );
    dLogoInput.addEventListener("change", async () => {
      const file = dLogoInput.files?.[0];
      dLogoInput.value = "";
      if (!file) return;
      try {
        discDraft.logo = await imageToDataUrl(file, 512);
        discDraft.skipped = false;
      } catch (err) {
        toast(err.message);
        return;
      }
      paintLogo();
      if (nextLogoButton) nextLogoButton.disabled = false;
    });

    const dCreateButton = el("button", {
      class: "btn primary",
      type: "button",
      text: "Create discussion",
      onclick: async () => {
        const handle = dHandleInput.value.trim().toLowerCase();
        const name = dNameInput.value.trim();
        if (!handle) { toast("Give the discussion a link."); dHandleInput.focus(); return; }
        if (!name) { toast("Give the discussion a name."); dNameInput.focus(); return; }
        const taken = discussionByHandle(handle);
        if (taken) { toast("That link is taken. Pick a different one."); dHandleInput.focus(); return; }
        discDraft.name = name;
        discDraft.handle = handle;
        discDraft.description = dDescInput.value.trim();
        discDraft.tags = dTagsInput.value;
        await withSpinner(dCreateButton, async () => {
          let result;
          try {
            result = await api("/discussions", {
              method: "POST",
              body: {
                handle,
                name,
                description: discDraft.description,
                tags: discDraft.tags,
                logo: discDraft.logo,
              },
            });
          } catch (err) {
            toast(err.message || "Could not make the discussion.");
            return;
          }
          toast("Discussion made.");
          createView._choice = null;
          createView._discStep = 1;
          createView._discDraft = { name: "", handle: "", description: "", tags: "", logo: null, skipped: false };
          await reload();
          go("#" + discussionHref({ handle: result.handle || handle }));
          render();
        });
      },
    });

    /* Pre-fill the inputs from the draft, so steps 1 and 2 land here. */
    dNameInput.value = discDraft.name || "";
    dHandleInput.value = discDraft.handle || "";
    dDescInput.value = discDraft.description || "";
    dTagsInput.value = discDraft.tags || "";
    const dHandleNote = discCard.querySelector(".handle-note");
    dHandleInput.addEventListener("input", () => {
      discDraft.handle = dHandleInput.value;
      if (dHandleNote) dHandleNote.textContent = location.host + "/discussion/" + dHandleInput.value.trim().toLowerCase();
    });

    const backToChoices = () => { createView._choice = null; createView._discStep = 1; render(); };
    /* The step text sits above the title, in the same place in every
       step. One line, small and gray, so it reads as a label. */
    const stepInfo = el("p", { class: "disc-step-info", text: "Step " + discStep + " of 3" });
    const discHead = (title, noteText) => [
      stepInfo,
      el("h2", { class: "section-title create-choice-title", text: title }),
      el("p", { class: "notice", text: noteText }),
    ];

    if (discStep === 1) {
      const nextNameButton = el("button", {
        class: "btn primary",
        type: "button",
        text: "Next",
        onclick: () => {
          const name = dNameInput.value.trim();
          if (!name) { toast("Name your discussion first."); dNameInput.focus(); return; }
          discDraft.name = name;
          setDiscStep(2);
        },
      });
      discCard.append(
        ...discHead("Name your discussion", "Pick a name people will see. You can change it in the last step."),
        el(
          "div",
          { class: "field-group" },
          el("label", { class: "label", for: "discussion-name", text: "Name" }),
          dNameInput
        ),
        dLogoInput,
        el(
          "div",
          { class: "create-choice-foot" },
          el("button", { class: "btn", type: "button", text: "Back", onclick: backToChoices }),
          nextNameButton
        ),
      );
    } else if (discStep === 2) {
      var nextLogoButton = el("button", {
        class: "btn primary",
        type: "button",
        text: "Next",
        disabled: discDraft.logo ? null : true,
        onclick: () => { if (discDraft.logo) setDiscStep(3); },
      });
      const skipButton = el("button", {
        class: "btn",
        type: "button",
        text: "Skip",
        title: "Use the first letter of the name as the logo",
        "aria-label": "Skip the logo and use the first letter",
        onclick: () => {
          discDraft.logo = null;
          discDraft.skipped = true;
          setDiscStep(3);
        },
      });
      discCard.append(
        ...discHead("Give it a logo.", "Add a picture, or skip and we use the first letter of your discussion name, like a profile picture with no photo."),
        el(
          "div",
          { class: "field-group" },
          el("label", { class: "label", text: "Logo" }),
          el("div", { class: "discussion-logo-row" }, dLogoPreview, dLogoButton)
        ),
        dLogoInput,
        el(
          "div",
          { class: "create-choice-foot" },
          el("button", { class: "btn", type: "button", text: "Back", onclick: () => { discDraft.name = dNameInput.value.trim(); setDiscStep(1); } }),
          skipButton,
          nextLogoButton
        ),
      );
    } else {
      discCard.append(
        ...discHead("Discussion", "Here is the full form. Change anything you like, then make the discussion. The link must be free."),
        el(
          "div",
          { class: "field-group" },
          el("label", { class: "label", text: "Logo" }),
          el("div", { class: "discussion-logo-row" }, dLogoPreview, dLogoButton)
        ),
        dLogoInput,
        el(
          "div",
          { class: "field-group" },
          el("label", { class: "label", for: "discussion-name", text: "Name" }),
          dNameInput
        ),
        el(
          "div",
          { class: "field-group" },
          el("label", { class: "label", for: "discussion-handle", text: "Link (handle)" }),
          dHandleInput,
          el("p", { class: "notice handle-note", text: location.host + "/discussion/" + (discDraft.handle || dHandleInput.value || "").trim().toLowerCase() })
        ),
        el(
          "div",
          { class: "field-group" },
          el("label", { class: "label", for: "discussion-description", text: "Description" }),
          dDescInput
        ),
        el(
          "div",
          { class: "field-group" },
          el("label", { class: "label", for: "discussion-tags", text: "Tags (comma separate)" }),
          dTagsInput
        ),
        el(
          "div",
          { class: "create-choice-foot" },
          el("button", { class: "btn", type: "button", text: "Back", onclick: () => setDiscStep(2) }),
          dCreateButton
        ),
      );
    }
    wrap.append(discCard);
  }

  const card = el("div", { class: "card create-card" });
  const showPostCard = !!forDiscussion || createChoice === "post";
  if (showPostCard) wrap.append(card);
  const fileInput = el("input", {
    type: "file",
    accept: ".jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif",
    multiple: true,
    class: "hidden-input",
    "aria-label": "Choose photos",
    onchange: async (event) => {
      const files = [...(event.currentTarget.files || [])];
      event.currentTarget.value = "";
      for (const file of files) await takeImage(file);
    },
  });
  const videoInput = el("input", {
    type: "file",
    accept: "video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov",
    class: "hidden-input",
    "aria-label": "Choose a video",
    onchange: async (event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (!file) return;
      const mime = videoMimeFor(file);
      if (!mime) {
        toast("That file is not a video we can play. Try MP4, WebM, or MOV.");
        return;
      }
      if (file.size > VIDEO_SELECT_MAX_BYTES) {
        toast("That video is too large. Use a clip under " + formatBytes(VIDEO_SELECT_MAX_BYTES) + ".");
        return;
      }
      /* Show the picked file at once with a local preview. It is compressed
         on the client when the person posts, before any upload starts. */
      if (draft.videoPreviewUrl) URL.revokeObjectURL(draft.videoPreviewUrl);
      draft.videoFile = file;
      draft.videoPreviewUrl = URL.createObjectURL(file);
      draft.video = null;
      draft.videoThumb = null;
      draft.keepVideo = false;
      render();
      const preview = draft.videoPreviewUrl;
      const thumb = await videoThumbFromSrc(preview);
      const meta = await videoMetaFromSrc(preview);
      if (draft.videoPreviewUrl === preview) {
        draft.videoThumb = thumb;
        draft.videoWidth = meta.w || null;
        draft.videoHeight = meta.h || null;
        draft.videoDuration = meta.duration || null;
      }
    },
  });

  if (!forDiscussion) {
    card.append(
      el(
        "div",
        { class: "create-back-row" },
        el("button", {
          class: "link-btn",
          type: "button",
          "aria-label": editingPostId ? "Back to the post" : "Back to what to create",
          title: editingPostId ? "Back to the post" : "Back to what to create",
          onclick: () => {
            if (editingPostId) {
              const id = editingPostId;
              editingPostId = null;
              editLoadKey = "";
              editLoadError = "";
              createView._choice = "post";
              go("#/post/" + encodeURIComponent(id));
              return;
            }
            createView._choice = null;
            render();
          },
        }, icon("arrowLeft"), el("span", { text: "Back" }))
      )
    );
  }

  /* EUI post form: no title row. An author line sits on top instead. */
  card.append(
    el(
      "div",
      { class: "create-author" },
      avatar(user, "sm"),
      el(
        "div",
        { class: "create-author-text" },
        el("span", { class: "create-author-name name-line" }, el("span", { text: user.name || user.username }), staffBadge(user), verifiedBadge(user)),
        el("span", { class: "create-author-sub", text: forDiscussion ? "Posting in @" + (forDiscussion.handle || forDiscussion.name) : "Global Post" })
      )
    )
  );

  card.append(
    el(
      "div",
      { class: "field-group" },
      el("label", { class: "label", for: "caption", text: "Caption" }),
      el(
        "textarea",
        {
          class: "field",
          id: "caption",
          maxlength: "10000",
          placeholder: "Write something…",
          oninput: (event) => {
            draft.caption = event.currentTarget.value;
            syncButton();
          },
        },
        draft.caption
      )
    )
  );

  const draftImages = draft.images?.length ? draft.images : draft.image ? [draft.image] : [];
  const tagsInput = el("input", {
    class: "field",
    id: "tags",
    maxlength: "120",
    placeholder: "Add tags\u2026",
    value: draft.tags || null,
    oninput: (event) => { draft.tags = event.currentTarget.value; },
    "aria-label": "Tags",
  });

  if (draft.gif) {
    card.append(
      el(
        "div",
        { class: "preview-wrap post-gif-preview" },
        el("img", { src: draft.gif.dataUrl || draft.gif.gifUrl || draft.gif.imageUrl, alt: draft.gif.title || "GIF preview" }),
        el("button", {
          class: "preview-x",
          type: "button",
          "aria-label": "Remove GIF",
          title: "Remove GIF",
          text: "\u00d7",
          onclick: () => { draft.gif = null; render(); },
        })
      ),
      el("p", { class: "notice", text: "This GIF file will be saved in the GIF database when you post." })
    );
  }
  if (draft.video || draft.videoPreviewUrl) {
    const previewSrc = draft.videoPreviewUrl || draft.video;
    card.append(
      el(
        "div",
        { class: "preview-wrap video-preview" },
        videoPlayer(previewSrc),
        el("button", {
          class: "preview-x",
          type: "button",
          "aria-label": "Remove video",
          title: "Remove video",
          text: "\u00d7",
          onclick: () => {
            if (draft.videoPreviewUrl) URL.revokeObjectURL(draft.videoPreviewUrl);
            draft.video = null; draft.videoFile = null; draft.videoPreviewUrl = null; draft.videoThumb = null; draft.keepVideo = false; render();
          },
        })
      )
    );
  } else if (draft.keepVideo) {
    card.append(
      el("div", { class: "preview-wrap video-preview" },
        el("p", { class: "notice", text: "This post already has a video. It will be kept unless you add a new one." })
      )
    );
  }

  if (draftImages.length) {
    const tiles = draftImages.map((src, i) =>
      el(
        "div",
        { class: "preview-wrap" },
        el("img", { src, alt: "Photo " + (i + 1) + " preview" }),
        el("button", {
          class: "preview-x",
          type: "button",
          "aria-label": "Remove photo " + (i + 1),
          title: "Remove photo",
          text: "×",
          onclick: () => {
            draft.images = draftImages.filter((unused, j) => j !== i);
            draft.image = draft.images[0] || null;
            render();
          },
        })
      )
    );
    card.append(el("div", { class: "preview-grid n" + Math.min(draftImages.length, 7) }, ...tiles));
  }

  /* The EUI composer keeps the same toolbar with and without photos. */
  const dropButton = el("button", {
    class: "drop",
    type: "button",
    "aria-label": draftImages.length ? "Add another photo" : "Choose a photo",
    title: draftImages.length ? "Add another photo" : "Choose a photo",
    onclick: () => fileInput.click(),
  }, icon("camera"), el("span", { class: "drop-label", text: draftImages.length ? "Add photo" : "Photo" }));
  card.append(
    el(
      "div",
      { class: "create-toolbar" },
      el("span", { class: "create-toolbar-label", text: "Add to Your Post" }),
      el("div", { class: "create-toolbar-actions" }, tagsInput, dropButton,
        el("button", {
          class: "drop",
          type: "button",
          "aria-label": "Choose a video",
          title: "Choose a video",
          onclick: () => videoInput.click(),
        }, icon("video"), el("span", { class: "drop-label", text: "Video" })))
    )
  );
  card.append(
    el(
      "div",
      { class: "post-options" },
      checkBox(draft.allowComments, (on) => { draft.allowComments = on; }, "Allow comments"),
      checkBox(draft.allowGifs, (on) => { draft.allowGifs = on; }, "Allow GIFs in comments"),
      checkBox(draft.friendsOnly, (on) => { draft.friendsOnly = on; }, "Only allow friends to view my post"),
      checkBox(draft.friendsComment, (on) => { draft.friendsComment = on; }, "Make non-friends not able to comment"),
      checkBox(draft.followersOnly, (on) => { draft.followersOnly = on; }, "Make non-followers not able to comment"),
      String(user.username || "").toLowerCase() === "archshapes"
        ? checkBox(draft.asBrand, (on) => { draft.asBrand = on; }, "Post as Leafrown")
        : null
    )
  );

  card.append(fileInput, videoInput);

  const isEditing = !!editingPostId;
  const submit = el("button", { class: "btn primary", type: "submit", text: isEditing ? "Edit" : "Post" });
  const syncButton = () => {
    submit.disabled = !(draft.images?.length || draft.image || draft.gif || draft.video || draft.videoFile || draft.keepVideo) && !draft.caption.trim();
  };

  syncButton();

  const form = el(
    "form",
    { class: "create-form" },
    card,
    el(
      "div",
      { class: "create-foot" },
      el("a", {
        class: "link-btn",
        href: forDiscussion ? "#" + discussionHref(forDiscussion) : editingPostId ? "#/post/" + encodeURIComponent(editingPostId) : "#",
        text: "Cancel",
        onclick: (event) => { event.preventDefault(); closeCreateModal(); },
      }),
      submit
    )
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const caption = draft.caption.trim();
    const images = draft.images?.length ? draft.images : draft.image ? [draft.image] : [];
    if (!images.length && !caption && !draft.gif && !draft.video && !draft.videoFile && !draft.keepVideo) {
      toast("Add a photo, a GIF, a video, or some text.");
      return;
    }
    if (images.length > 7) {
      toast("You can add up to 7 photos.");
      return;
    }
    if ((images || []).some((one) => !String(one).startsWith("data:image/"))) {
      toast("That image format is not supported.");
      return;
    }
    if ((images || []).some((one) => String(one).length > 900000)) {
      toast("That image is too large. Use a smaller one.");
      return;
    }
    const gifDataUrl = draft.gif && typeof draft.gif.dataUrl === "string" && draft.gif.dataUrl ? draft.gif.dataUrl : null;
    if (gifDataUrl && draft.gif.dataUrl.length > 11000000) {
      toast("That GIF is too large. Pick a smaller one.");
      return;
    }

    /* One state for the whole post: the button shows "Posting..." while the
       video is compressed, converted, and uploaded. */
    const setPosting = () => {
      if (isEditing) { spin(submit, true); return; }
      submit.textContent = "Posting...";
      submit.disabled = true;
    };
    const clearPosting = () => {
      if (isEditing) { spin(submit, false); return; }
      submit.textContent = "Post";
      syncButton();
    };
    setPosting();

    /* Compress the picked video in the browser BEFORE the upload starts.
       If compression fails or makes a file we cannot load, use the original. */
    let videoDataUrl = draft.video || null;
    if (draft.videoFile) {
      let compressed = draft.videoFile;
      try { compressed = await compressVideo(draft.videoFile); } catch (err) { compressed = draft.videoFile; }
      const outMime = videoMimeFor(compressed) || videoMimeFor(draft.videoFile) || "video/mp4";
      if (!compressed || compressed.size > VIDEO_MAX_BYTES) {
        clearPosting();
        toast("That video is " + formatBytes((compressed && compressed.size) || 0) + " after compression. The limit is " + formatBytes(VIDEO_MAX_BYTES) + ". Trim it and try again.");
        return;
      }
      try {
        videoDataUrl = await videoFileToDataUrl(compressed, outMime);
      } catch (err) {
        clearPosting();
        toast(err.message || "Could not read that video. Try again.");
        return;
      }
      draft.video = videoDataUrl;
    }

    /* Never post an empty post if the video step failed. */
    if (!images.length && !caption && !draft.gif && !videoDataUrl && !draft.keepVideo) {
      clearPosting();
      toast("Add a photo, a GIF, a video, or some text.");
      return;
    }

    const body = {
      caption,
      discussionId: draftDiscussionId && draftDiscussionId !== "global" ? draftDiscussionId : null,
      image: gifDataUrl ? null : (images[0] || null),
      images: gifDataUrl ? [] : images,
      gifDataUrl,
      gifUrl: draft.gif && !gifDataUrl ? (draft.gif.gifUrl || draft.gif.imageUrl || null) : null,
      videoDataUrl: videoDataUrl || null,
      videoThumb: videoDataUrl ? (draft.videoThumb || null) : null,
      videoWidth: videoDataUrl ? (draft.videoWidth || null) : null,
      videoHeight: videoDataUrl ? (draft.videoHeight || null) : null,
      videoDuration: videoDataUrl ? (draft.videoDuration || null) : null,
      removeVideo: draft.keepVideo === false && editingPostId ? true : false,
      tags: draft.tags || "",
      allowComments: draft.allowComments,
      allowGifs: draft.allowGifs,
      followersOnly: draft.followersOnly,
      friendsOnly: draft.friendsOnly,
      friendsComment: draft.friendsComment,
      asBrand: !!draft.asBrand,
    };
    if (isEditing) {
      await withSpinner(submit, async () => {
        try {
          await api("/posts/" + encodeURIComponent(editingPostId), { method: "PATCH", body });
          editingPostId = null;
          editLoadKey = "";
          editLoadError = "";
          createView._choice = null;
          if ((location.hash || "").includes("edit=")) history.replaceState(null, "", location.pathname + "#/create");
          if (draft.videoPreviewUrl) URL.revokeObjectURL(draft.videoPreviewUrl);
          draft = { image: null, images: [], gif: null, video: null, videoThumb: null, videoWidth: null, videoHeight: null, videoDuration: null, keepVideo: false, caption: "", tags: "", allowComments: true, allowGifs: true, followersOnly: false, friendsOnly: false, friendsComment: false, asBrand: false };
          toast("Post updated.");
          await reload();
          go("#/");
        } catch (err) {
          toast(err.message || "That post could not be saved.");
        }
      });
      return;
    }
    if (draft.videoPreviewUrl) URL.revokeObjectURL(draft.videoPreviewUrl);
    draft = { image: null, images: [], gif: null, video: null, videoThumb: null, videoWidth: null, videoHeight: null, videoDuration: null, keepVideo: false, caption: "", tags: "", allowComments: true, allowGifs: true, followersOnly: false, friendsOnly: false, friendsComment: false, asBrand: false };
    createView._choice = null;
    keepAlivePublish(body);
    startPublishProgress();
  });

    if (showPostCard) wrap.append(form);
  const modalTitle = options.editMode
    ? "Edit post"
    : forDiscussion
      ? "New post in @" + (forDiscussion.handle || forDiscussion.name)
      : createView._choice === "discussion"
        ? "New discussion"
        : createView._choice === "post"
          ? "New post"
          : "Create";
  return wrapEditLikeComments({
    className: "create-modal",
    title: modalTitle,
    form: wrap,
    close: closeCreateModal,
  });
}


let settingsSaveSeq = 0;

function settingsView() {
  const pref = themePref();
  const wrap = el("div");
  const rerender = () => {
    const scroller = document.querySelector(".main");
    const pos = scroller ? scroller.scrollTop : window.scrollY;
    rerender();
    const next = document.querySelector(".main");
    if (next) next.scrollTop = pos;
    else window.scrollTo(0, pos);
  };
  const staffPage = settingsCategory === "staff";
  wrap.append(el("div", { class: "page-head" }, el("h1", { text: staffPage ? "Staff" : "Settings" })));
  /* Cards go into one bucket each. The text sidebar shows one bucket at a time. */
  const sections = {
    appearance: [],
    notifications: [],
    controls: [],
    preferences: [],
    feedback: [],
    staff: [],
    account: [],
    developer: [],
  };

  const card = el("div", { class: "card set-card" });
  card.append(el("h2", { class: "section-title", text: "Theme" }));
  card.append(el("p", { class: "notice", text: "System follows the theme of your device." }));

  const group = el("div", { class: "set-options", role: "radiogroup", "aria-label": "Theme" });
  const options = [
    { value: "system", name: "System", hint: "Match my device", icon: "monitor" },
    { value: "light", name: "Light", hint: "Always light", icon: "sun" },
    { value: "dark", name: "Dark", hint: "Always dark", icon: "moon" },
  ];
  for (const option of options) {
    const on = pref === option.value;
    const input = el("input", {
      type: "radio",
      name: "theme",
      value: option.value,
      checked: on ? true : null,
      onchange: () => {
        setThemePref(option.value);
        rerender();
      },
    });
    group.append(
      el(
        "label",
        { class: "set-opt" + (on ? " on" : "") },
        el("span", { class: "set-opt-icon", "aria-hidden": "true" }, icon(option.icon)),
        input,
        el("span", { class: "set-opt-text" },
          el("span", { class: "set-opt-name", text: option.name }),
          el("span", { class: "set-opt-hint", text: option.hint })
        )
      )
    );
  }
  card.append(group);
  sections.appearance.push(card);

  const nav = navPref();
  /* Hidden on phones: the menu is always at the bottom there. */
  const navCard = el("div", { class: "card set-card set-card-nav" });
  navCard.append(el("h2", { class: "section-title", text: "Sidebar" }));
  navCard.append(el("p", { class: "notice", text: "Choose where the menu sits." }));

  const navGroup = el("div", { class: "set-options", role: "radiogroup", "aria-label": "Sidebar position" });
  for (const option of [
    { value: "left", name: "Left", hint: "Menu on the left", icon: "panelLeft" },
    { value: "right", name: "Right", hint: "Menu on the right", icon: "panelRight" },
  ]) {
    const on = nav === option.value;
    const input = el("input", {
      type: "radio",
      name: "sidebar",
      value: option.value,
      checked: on ? true : null,
      onchange: () => {
        setNavPref(option.value);
        rerender();
      },
    });
    navGroup.append(
      el(
        "label",
        { class: "set-opt" + (on ? " on" : "") },
        el("span", { class: "set-opt-icon", "aria-hidden": "true" }, icon(option.icon)),
        input,
        el("span", { class: "set-opt-text" },
          el("span", { class: "set-opt-name", text: option.name }),
          el("span", { class: "set-opt-hint", text: option.hint })
        )
      )
    );
  }
  navCard.append(navGroup);
  sections.appearance.push(navCard);

  const fontCard = el("div", { class: "card set-card" });
  fontCard.append(el("h2", { class: "section-title", text: "Font" }));
  
  const fontGroup = el("div", { class: "set-options", role: "radiogroup", "aria-label": "Font" });
  for (const value of FONT_PREFS) {
    const on = fontPref() === value;
    fontGroup.append(
      el(
        "label",
        { class: "set-opt" + (on ? " on" : "") },
        el("span", { class: "set-opt-icon", "aria-hidden": "true" }, icon("type")),
        el("input", {
          type: "radio",
          name: "font",
          value,
          checked: on ? true : null,
          onchange: () => {
            setFontPref(value);
            if (me()) saveSettings({ font: value }, "Font set to " + FONT_NAMES[value] + ".");
            else rerender();
          },
        }),
        el("span", { class: "set-opt-text" },
          el("span", { class: "set-opt-name", style: "font-family:" + FONT_CSS[value], text: FONT_NAMES[value] + (value === "public" ? " (Default)" : "") })
        )
      )
    );
  }
  fontCard.append(fontGroup);
  sections.appearance.push(fontCard);

  const settings = data.settings || EMPTY_DATA.settings;
  const perm = "Notification" in window ? Notification.permission : "unsupported";

  const syncSettingRows = (next) => {
    const row = (data.users || []).find((u) => me() && u.id === me().id);
    if (!row) return;
    row.hideComments = !!next.hideComments;
    row.filterWords = !!next.filterWords;
    row.hideFilteredWords = !!next.hideFilteredWords;
  };

  const saveSettings = async (patch, message) => {
    /* Paint the chosen option first, then save it. A slow network must not
       hold back the orange mark or the changed behaviour. */
    const before = { ...(data.settings || {}) };
    const mine = ++settingsSaveSeq;
    data.settings = { ...before, ...patch };
    applyFont(fontPref());
    syncSettingRows(data.settings);
    rerender();
    if (message) toast(message);
    try {
      const result = await api("/settings", { method: "PATCH", body: patch });
      if (mine !== settingsSaveSeq) return;
      if (result?.settings) {
        data.settings = result.settings;
        applyFont(fontPref());
        syncSettingRows(data.settings);
      }
    } catch (err) {
      if (mine !== settingsSaveSeq) return;
      data.settings = before;
      applyFont(fontPref());
      syncSettingRows(data.settings);
      rerender();
      toast(err.message);
      return;
    }
    rerender();
  };

  const toggleRow = (label, hint, checked, onChange, iconName = "gear", disabled = false, extraClass = "") => {
    const input = el("input", {
      type: "checkbox",
      class: "check-input",
      checked: checked ? true : null,
      disabled: disabled ? true : null,
      onchange: (event) => onChange(event.currentTarget.checked),
    });
    return el(
      "label",
      { class: "set-opt" + (checked ? " on" : "") + (disabled ? " locked-opt" : "") + (extraClass ? " " + extraClass : "") },
      el("span", { class: "set-opt-icon", "aria-hidden": "true" }, icon(iconName)),
      input,
      el("span", { class: "check-box", "aria-hidden": "true" }),
      el("span", { class: "set-opt-text" },
        el("span", { class: "set-opt-name", text: label }),
        el("span", { class: "set-opt-hint", text: hint })
      )
    );
  };

  const noticeCard = el("div", { class: "card set-card" });
  noticeCard.append(el("h2", { class: "section-title", text: "Notifications" }));
  noticeCard.append(el("p", { class: "notice", text: "Get an alert on this device when someone replies to you." }));
  noticeCard.append(
    el(
      "div",
      { class: "set-options" },
      toggleRow("Desktop notifications", "Show a system popup", settings.desktopNotifications, (on) =>
        saveSettings({ desktopNotifications: on }, on ? "Desktop notifications on." : "Desktop notifications off."),
        "bell"
      ),
      el(
        "div",
        { class: "set-opt" },
        el("span", { class: "set-opt-icon", "aria-hidden": "true" }, icon("shield")),
        el("span", { class: "set-opt-text" },
          el("span", { class: "set-opt-name", text: "Browser permission" }),
          el("span", {
            class: "set-opt-hint",
            text: perm === "granted" ? "Allowed" : perm === "denied" ? "Blocked in your browser" : perm === "unsupported" ? "This browser cannot do it" : "Not asked yet",
          })
        ),
        perm === "granted" || perm === "unsupported"
          ? null
          : el("button", {
              class: "btn small",
              type: "button",
              text: "Allow",
              onclick: async () => {
                try {
                  await Notification.requestPermission();
                } catch (err) {
                  toast("Your browser did not answer. Check the site settings.");
                }
                rerender();
              },
            })
      )
    )
  );
  sections.notifications.push(noticeCard);

  const parentCard = el("div", { class: "card set-card" });
  parentCard.append(el("h2", { class: "section-title", text: "Parental Controls" }));
  const feedbackText = el("textarea", {
    class: "field",
    maxlength: "10000",
    placeholder: "Tell us what to fix or add…",
    "aria-label": "Your feedback",
    value: feedbackDraft.text || null,
    oninput: (event) => {
      feedbackDraft.text = event.currentTarget.value;
    },
  });

  const feedbackFile = el("input", {
    type: "file",
    accept: ".jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif",
    class: "hidden-input",
    "aria-label": "Choose an image for your feedback",
    onchange: async (event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      await takeFeedbackImage(file);
    },
  });

  const feedbackButton = el(
    "button",
    {
      class: "btn primary icon-only feedback-send",
      type: "button",
      title: "Send feedback",
      "aria-label": "Send feedback",
      onclick: async () => {
        const text = feedbackText.value.trim();
        if (!text && !feedbackDraft.image) { toast("Write your feedback first."); return; }
        if (feedbackDraft.image && !String(feedbackDraft.image).startsWith("data:image/")) { toast("That image format is not supported."); return; }
        if (feedbackDraft.image && String(feedbackDraft.image).length > 900000) { toast("That image is too large. Use a smaller one."); return; }
        await withSpinner(feedbackButton, async () => {
          try {
            await api("/feedback", { method: "POST", body: { text, image: feedbackDraft.image } });
          } catch (err) {
            toast(err.message);
            return;
          }
          feedbackDraft = { text: "", image: null };
          toast("Feedback sent. Thank you.");
          rerender();
        });
      },
    },
    icon("send")
  );

  const attach = el(
    "div",
    { class: "attach" },
    el(
      "button",
      {
        class: "btn small icon-only",
        type: "button",
        title: feedbackDraft.image ? "Change image" : "Add image",
        "aria-label": feedbackDraft.image ? "Change image" : "Add image",
        onclick: () => feedbackFile.click(),
      },
      icon("camera")
    ),
    feedbackDraft.image
      ? el(
          "div",
          { class: "attach-preview" },
          el("img", { src: feedbackDraft.image, alt: "Attached image" }),
          el("button", {
            class: "link-btn",
            type: "button",
            onclick: () => {
              feedbackDraft.image = null;
              rerender();
            },
          }, icon("x"), "Remove")
        )
      : el("span", { class: "attach-hint", text: "Ctrl + V to paste an image" }),
    feedbackFile
  );

  const feedbackCard = el("div", { class: "card set-card" });
  feedbackCard.append(el("h2", { class: "section-title", text: "Feedback" }));

  feedbackCard.append(el("div", { class: "feedback-form" }, feedbackText, el("div", { class: "feedback-tools" }, attach, feedbackButton)));
  sections.feedback.push(feedbackCard);

  parentCard.append(
    el("p", { class: "notice", text: "These rules are for your account only. They do not change other people's posts." }),
    el(
      "div",
      { class: "set-options" },
      toggleRow("Hide comments", "You cannot view or add comments on any post", settings.hideComments, (on) =>
        saveSettings({ hideComments: on }, on ? "Comments are hidden for you." : "Comments are shown for you."),
        "comment"
      ),
      toggleRow("Disable viewing filtered words", "Filtered words stay as *****. You cannot see them", settings.hideFilteredWords, (on) =>
        saveSettings({ hideFilteredWords: on }, on ? "Filtered words are hidden. You cannot view them." : "Filtered words can be tapped to view."),
        "ban"
      )
    )
  );
  sections.controls.push(parentCard);

  const prefCard = el("div", { class: "card set-card" });
  prefCard.append(el("h2", { class: "section-title", text: "Other Preferences" }));
  prefCard.append(
    el(
      "div",
      { class: "set-options" },
      toggleRow(
        "Filter possible swears, slurs & more",
        settings.hideFilteredWords ? "Always on. Parental Controls blocks filtered words" : "Hide swear words and slurs in posts and comments",
        !!(settings.filterWords || settings.hideFilteredWords),
        (on) => saveSettings({ filterWords: on }, on ? "Word filter is on." : "Word filter is off."),
        "flag",
        settings.hideFilteredWords
      ),
      toggleRow("Allow friend requests", "People can ask to be your friend", settings.allowFriends, (on) =>
        saveSettings({ allowFriends: on }, on ? "Friend requests are on." : "Friend requests are off."),
        "userPlus"
      ),
      toggleRow("Hide me from search", "Your name stays out of search lists", settings.hideFromSearch, (on) =>
        saveSettings({ hideFromSearch: on }, on ? "You are hidden from search." : "You can be found in search."),
        "search"
      ),
      toggleRow("Keep my follower count private", "Other people cannot see how many followers you have", settings.privateFollowers, (on) =>
        saveSettings({ privateFollowers: on }, on ? "Your follower count is private." : "Your follower count is public."),
        "users"
      ),
      toggleRow("Keep who I follow private", "Others cannot see your following count, and the people you follow get no alert", settings.privateFollowing, (on) =>
        saveSettings({ privateFollowing: on }, on ? "Who you follow is private." : "Who you follow is public."),
        "user"
      )
    )
  );
  sections.preferences.push(prefCard);

  if (me() && me().staff) {
    const terminalCard = el("div", { class: "card set-card" });
    terminalCard.append(el("h2", { class: "section-title", text: "Terminal" }));
    terminalCard.append(el("p", { class: "notice", text: "Run staff commands from the Leafrown terminal." }));
    terminalCard.append(el("button", { class: "btn", type: "button", onclick: () => go("#/terminal") }, icon("terminal"), "Open Terminal"));
    sections.staff.push(terminalCard);

    const inboxCard = el("div", { class: "card set-card" });
    inboxCard.append(el("h2", { class: "section-title", text: "Feedback inbox" }));
    inboxCard.append(el("p", { class: "notice", text: "Read feedback that people sent." }));
    inboxCard.append(el("button", { class: "btn", type: "button", onclick: () => go("#/feedback") }, icon("comment"), "Open Feedback"));
    sections.staff.push(inboxCard);

    const reportCard = el("div", { class: "card set-card" });
    reportCard.append(el("h2", { class: "section-title", text: "Reports" }));
    const reports = data.reports || [];
    if (!reports.length) {
      reportCard.append(el("p", { class: "notice", text: "No reports yet." }));
    } else {
      const list = el("div", { class: "report-list" });
      for (const report of reports) {
        const reporter = userById(report.reporterId);
        const targetUser = userById(report.kind === "post" ? report.postUserId : report.commentUserId);
        const targetText = report.kind === "post"
          ? (report.postCaption ? "\u201c" + report.postCaption + "\u201d" : "a post with no text")
          : (report.commentText ? "\u201c" + report.commentText + "\u201d" : report.commentGifUrl ? "a GIF comment" : "a comment");
        const openHref = report.kind === "post" && report.postId ? postHref(report.postId, "home") : null;
        list.append(
          el(
            "div",
            { class: "report-row" },
            el("span", { class: "report-reason", text: report.reason }),
            el(
              "div",
              { class: "report-main" },
              el("p", { class: "alert-text" },
                reporter ? el("a", { class: "alert-name", href: "#/u/" + encodeURIComponent(reporter.username), text: reporter.name }) : "Someone",
                " reported ",
                targetUser ? el("a", { class: "alert-name", href: "#/u/" + encodeURIComponent(targetUser.username), text: targetUser.name }) : "someone",
                "'s " + report.kind + ": " + targetText
              ),
              el("div", { class: "sub", text: timeAgo(report.createdAt) }),
              openHref ? el("a", { class: "link-btn", href: openHref, text: "Open " + report.kind }) : null
            )
          )
        );
      }
      reportCard.append(list);
    }
    sections.staff.push(reportCard);

  }

  const accountCard = el("div", { class: "card set-card" });
  accountCard.append(el("h2", { class: "section-title", text: "Account" }));
  accountCard.append(
    el("div", { class: "set-options" },
      toggleRow("Developer mode", "Show extra developer options in Settings and on your profile", settings.developerMode, (on) =>
        saveSettings({ developerMode: on }, on ? "Developer mode is on." : "Developer mode is off."),
        "code", false, "appearance-like"
      )
    )
  );
  sections.account.push(accountCard);

  if (settings.developerMode) {
    const devCard = el("div", { class: "card set-card" });
    devCard.append(el("h2", { class: "section-title", text: "Developer Options" }));
    devCard.append(
      el("div", { class: "set-options" },
        toggleRow("Profile socials", "Show social icons on your profile and add them in the profile editor", settings.socialLinks, (on) =>
          saveSettings({ socialLinks: on }, on ? "Profile socials are on." : "Profile socials are off."),
          "link", false, "appearance-like"
        )
      )
    );
    sections.developer.push(devCard);
  }

  const viewer = me();
  if (viewer && String(viewer.username || "").toLowerCase() !== "leafrown") {
    const deleteCard = el("div", { class: "card set-card danger-card" });
    deleteCard.append(el("h2", { class: "section-title", text: "Danger Zone" }));
    deleteCard.append(el("p", { class: "notice", text: "Disable signs you out and hides your posts. Sign in again to bring them back. Delete is permanent." }));
    const dangerActions = el("div", { class: "danger-actions" });
    const delBtn = el("button", { class: "btn danger", type: "button", text: "Delete Account" });
    delBtn.addEventListener("click", async () => {
      const typed = await promptDialog({
        title: "Delete your account",
        body: "Type your username to continue.",
        label: "Username",
        placeholder: String(viewer.username || ""),
        confirmText: "Continue",
      });
      if (!typed) return;
      if (typed.toLowerCase() !== String(viewer.username || "").toLowerCase()) {
        toast("That username is not right.");
        return;
      }
      const yes = await confirmDialog({
        title: "Delete your account?",
        body: "This deletes your account and your posts. It cannot be undone.",
        confirmText: "Delete Account",
        cancelText: "Keep my account",
      });
      if (!yes) return;
      try {
        await api("/me/delete", { method: "POST", body: { username: typed } });
      } catch (e) { toast(e.message); return; }
      data = { ...EMPTY_DATA };
      saveAuthState(null);
      authMode = "in"; authError = ""; editingProfile = false;
      if (activeComments) activeComments.close();
      go("#/"); render();
      toast("Account deleted.");
    });
    const disBtn = el("button", { class: "btn danger", type: "button", text: "Disable Account" });
    disBtn.addEventListener("click", async () => {
      const yes = await confirmDialog({
        title: "Disable your account?",
        body: "This signs you out and hides your posts. Sign in again to bring your account and posts back.",
        confirmText: "Disable Account",
        cancelText: "Keep my account",
      });
      if (!yes) return;
      try {
        await api("/me/disable", { method: "POST" });
      } catch (e) { toast(e.message); return; }
      data = { ...EMPTY_DATA };
      saveAuthState(null);
      authMode = "in"; authError = ""; editingProfile = false;
      if (activeComments) activeComments.close();
      go("#/"); render();
      toast("Account disabled. Sign in again to bring it back.");
    });
    dangerActions.append(delBtn, disBtn);
    deleteCard.append(dangerActions);
    sections.account.push(deleteCard);
  }

  const tabs = [
    { id: "appearance", label: "Appearance", icon: "monitor" },
    { id: "notifications", label: "Notifications", icon: "bell" },
    { id: "controls", label: "Parental Controls", icon: "shield" },
    { id: "preferences", label: "Preferences", icon: "gear" },
    { id: "account", label: "Account", icon: "user" },
    { id: "developer", label: "Developer Options", icon: "code" },
  ].filter((tab) => sections[tab.id].length);
  /* Feedback and Staff open from the account menu, but still show here as a detail view. */
  const active = sections[settingsCategory] && sections[settingsCategory].length ? settingsCategory : "";

  /* Category list: all categories with an icon. Click one to open it. */
  if (!active) {
    const list = el("nav", { class: "settings-cats", "aria-label": "Settings categories" });
    for (const tab of tabs) {
      list.append(
        el("button", {
          class: "settings-cat",
          type: "button",
          onclick: () => {
            settingsCategory = tab.id;
            rerender();
          },
        },
          icon(tab.icon),
          el("span", { class: "settings-cat-label", text: tab.label }),
          icon("chevronRight")
        )
      );
    }
    wrap.append(list);
    return wrap;
  }

  /* Detail view: a Back button, then the category's cards. */
  const back = el("a", {
    class: "link-btn settings-back",
    href: "#",
    onclick: (event) => {
      event.preventDefault();
      settingsCategory = "";
      rerender();
    },
  }, icon("arrowLeft"), staffPage ? " Settings" : " Back");
  const content = el("div", { class: "settings-content" }, ...(sections[active] || []));
  wrap.append(el("div", { class: "settings-detail" }, back, content));
  return wrap;
}

/* ---------- terminal (staff) ---------- */

let terminalPipCleanup = null;
function closeTerminalPip() {
  if (!terminalPipCleanup) return;
  const fn = terminalPipCleanup;
  terminalPipCleanup = null;
  try { fn(); } catch (err) {}
}

function terminalView(user) {
  const wrap = el("div");
  wrap.append(
    el(
      "div",
      { class: "page-head" },
      el("h1", { text: "Terminal" }),
      el("a", { class: "link-btn terminal-back", href: "#/settings", onclick: (event) => { event.preventDefault(); settingsCategory = "staff"; go("#/settings"); } }, icon("arrowLeft"), " Staff")
    )
  );

  const admin = !!(user.archshapes || String(user.username || "").toLowerCase() === "archshapes");
  const prompt = String(user.username || "staff") + "@" + (admin ? "admin" : "staff") + " $";
  const output = el("div", { class: "terminal-output", role: "log", "aria-live": "polite" });
  const history = [];
  let historyIndex = -1;
  let busy = false;

  const input = el("input", {
    class: "terminal-input",
    id: "terminal-input",
    type: "text",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
    "aria-label": "Terminal command",
  });
  const mirror = el("span", { class: "terminal-mirror", "aria-hidden": "true" });
  const caret = el("span", { class: "terminal-caret", "aria-hidden": "true" });
  const field = el("span", { class: "terminal-field" }, mirror, caret, input);
  /* Each command step is its own output line: a spinner while it runs, then
     a checkmark, or an x mark with the command's exit code on failure. */
  const SPIN_FRAMES = ["|", "/", "-", "\\"];
  const reduceMotion = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  /* A running step always shows a readable label, even if the server sends
     an empty one, so the spinner is never the only thing on the line. */
  const stepLabel = (label) => String(label == null ? "" : label).trim() || "Running\u2026";

  const createStepLine = () => {
    const stepIcon = el("span", { class: "terminal-step-icon", "aria-hidden": "true" });
    const stepText = el("span", { class: "terminal-step-text" });
    const node = el("div", { class: "terminal-line terminal-step running" }, stepIcon, stepText);
    let timer = null;
    let isRunning = true;
    const stopTimer = () => { if (timer) { clearInterval(timer); timer = null; } };
    const paint = (status, mark, label) => {
      stopTimer();
      isRunning = false;
      node.className = "terminal-line terminal-step " + status;
      stepIcon.className = "terminal-step-icon " + status;
      stepIcon.textContent = mark;
      stepText.textContent = stepLabel(label);
    };
    output.append(node);
    body.scrollTop = body.scrollHeight;
    return {
      start(label) {
        isRunning = true;
        node.className = "terminal-line terminal-step running";
        stepIcon.className = "terminal-step-icon running";
        stepText.textContent = stepLabel(label);
        output.append(node);
        body.scrollTop = body.scrollHeight;
        if (reduceMotion()) { stepIcon.textContent = "|"; return; }
        let frame = 0;
        stepIcon.textContent = SPIN_FRAMES[frame];
        stopTimer();
        timer = setInterval(() => {
          if (!node.isConnected) { stopTimer(); return; }
          frame = (frame + 1) % SPIN_FRAMES.length;
          stepIcon.textContent = SPIN_FRAMES[frame];
        }, 90);
      },
      done(label) { paint("ok", "\u2713", label); },
      fail(label) { paint("fail", "\u2717", label); },
      failIfRunning(label) { if (isRunning) paint("fail", "\u2717", label); },
      remove() { stopTimer(); if (node.parentNode) node.remove(); },
    };
  };

  /* Reads the terminal's live newline-delimited JSON stream. */
  const streamTerminal = async (command, onEvent) => {
    const response = await fetch(apiEndpoint("/terminal"), {
      method: "POST",
      credentials: apiCredentials(),
      headers: withAuthHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ command, stream: true }),
    });
    const type = response.headers.get("content-type") || "";
    if (!response.ok || !type.includes("ndjson")) {
      let payload = null;
      try { payload = await response.json(); } catch (err) {}
      throw Object.assign(new Error(payload?.error || "Something went wrong. Try again."), { exitCode: payload?.exitCode || 1 });
    }
    if (!response.body) throw Object.assign(new Error("The terminal stream is not available."), { exitCode: 1 });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const handle = (raw) => {
      let event = null;
      try { event = JSON.parse(raw); } catch (err) { return; }
      if (event && typeof event === "object") onEvent(event);
    };
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let cut = buffer.indexOf("\n");
      while (cut >= 0) {
        const raw = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (raw) handle(raw);
        cut = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handle(buffer.trim());
  };

  /* Errors read like a shell: a short reason, then the command's real exit
     code. HTTP status codes are never shown. */
  const errorLine = (err) => {
    let message = String(err?.message || "The command failed.").trim();
    let code = Number.isInteger(err?.exitCode) ? err.exitCode : null;
    const missing = message.match(/^No account named @(.+?)\.?$/i);
    const unknown = message.match(/^Command not found: ([^.\s]+)/i);
    if (missing) {
      message = "User not found: @" + missing[1];
      if (code == null) code = 1;
    } else if (unknown) {
      message = "Command not found: " + unknown[1];
      if (code == null) code = 127;
    } else {
      message = message.replace(/\.$/, "");
    }
    return message + ", exit code " + (code == null ? 1 : code);
  };

  const addLine = (content, extraClass) => {
    const node = el("div", { class: "terminal-line" + (extraClass ? " " + extraClass : "") });
    if (content && content.nodeType) node.append(content);
    else node.textContent = String(content);
    output.append(node);
    body.scrollTop = body.scrollHeight;
  };

  /* The block cursor sits under the next character, like a classic terminal. */
  const syncCaret = () => {
    const pos = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
    mirror.textContent = input.value.slice(0, pos);
    const width = caret.offsetWidth || 8;
    const x = Math.max(0, Math.min(mirror.offsetWidth, field.clientWidth - width));
    caret.style.transform = "translate(" + x + "px, -50%)";
  };

  const form = el(
    "form",
    {
      class: "terminal-form",
      onsubmit: async (event) => {
        event.preventDefault();
        if (busy) return;
        const line = input.value.trim();
        if (!line) return;
        history.unshift(line);
        historyIndex = -1;
        input.value = "";
        syncCaret();
        if (line.toLowerCase() === "clear") {
          output.replaceChildren();
          return;
        }
        addLine(el("span", { class: "terminal-echo" }, el("span", { class: "terminal-user", text: prompt }), " " + line), "command");
        /* Lock the input until the answer is on screen, so commands keep their order. */
        busy = true;
        form.classList.add("busy");
        form.classList.remove("focused");
        input.disabled = true;
        const stepLines = new Map();
        /* Show a running line right away, before the first server byte. If
           the network or a proxy buffers the stream, the reader still sees
           that the command is running until the answer arrives. */
        const pendingStep = createStepLine();
        pendingStep.start("Running " + line.split(/\s+/)[0] + "\u2026");
        let pendingUsed = false;
        try {
          await streamTerminal(line, (event) => {
            if (event.type === "step") {
              let entry = stepLines.get(event.id);
              if (event.status === "start") {
                if (!entry) {
                  if (!pendingUsed) { entry = pendingStep; pendingUsed = true; }
                  else entry = createStepLine();
                  stepLines.set(event.id, entry);
                }
                entry.start(event.text || "");
              } else if (entry) {
                if (event.status === "ok") entry.done(event.text || "");
                else entry.fail(event.text || "Failed, exit code " + (event.exitCode || 1));
              }
            } else if (event.type === "line") {
              addLine(event.text || "");
            } else if (event.type === "error") {
              if (event.stepId) {
                if (event.message) addLine(String(event.message).trim(), "error");
              } else {
                addLine(errorLine(event), "error");
              }
            }
          });
        } catch (err) {
          const code = Number.isInteger(err?.exitCode) ? err.exitCode : 1;
          for (const entry of stepLines.values()) entry.failIfRunning("Failed, exit code " + code);
          addLine(errorLine(err), "error");
        } finally {
          if (!pendingUsed) pendingStep.remove();
          busy = false;
          input.disabled = false;
          form.classList.remove("busy");
          input.focus();
          form.classList.add("focused");
          syncCaret();
        }
        if (/^(ban|banip|unban|unbanip|staff|verified)\b/i.test(line)) refresh().catch(() => {});
      },
    },
    el("label", { class: "terminal-prompt", for: "terminal-input", text: prompt }),
    field
  );

  input.addEventListener("keydown", (event) => {
    if (busy) {
      event.preventDefault();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (!history.length) return;
    event.preventDefault();
    if (event.key === "ArrowUp") historyIndex = Math.min(history.length - 1, historyIndex + 1);
    else historyIndex = Math.max(-1, historyIndex - 1);
    input.value = historyIndex >= 0 ? history[historyIndex] : "";
    syncCaret();
  });
  input.addEventListener("focus", () => {
    form.classList.add("focused");
    syncCaret();
  });
  input.addEventListener("blur", () => form.classList.remove("focused"));
  input.addEventListener("input", syncCaret);
  input.addEventListener("keyup", syncCaret);
  input.addEventListener("click", syncCaret);

  const body = el("div", { class: "terminal-body" }, output, form);
  const section = el(
    "section",
    { class: "terminal", "aria-label": "Leafrown terminal" },
    el(
      "div",
      { class: "terminal-bar" },
      el("span", { class: "terminal-dot", "aria-hidden": "true" }),
      el("span", { class: "terminal-dot", "aria-hidden": "true" }),
      el("span", { class: "terminal-dot", "aria-hidden": "true" }),
      el("span", { class: "terminal-glyph", "aria-hidden": "true" }, icon("terminal")),
      el("span", { class: "terminal-title", text: "leafrown terminal" })
    ),
    body
  );
  const slot = el("div", { class: "terminal-slot" }, section);
  wrap.append(slot);

  /* Press P (not while typing in a field) to pull the terminal into a
     floating, always-on-top window with the Document Picture-in-Picture API. */
  const pipSupport = !!(window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === "function");
  let pipWindow = null;

  const typingInField = (node) => {
    if (!node || !node.tagName) return false;
    const tag = node.tagName.toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || node.isContentEditable;
  };

  const stopPip = () => {
    if (!pipWindow) return;
    const pip = pipWindow;
    pipWindow = null;
    try { pip.close(); } catch (err) {}
  };

  const removePipHooks = () => {
    document.removeEventListener("keydown", onPipKey);
    window.removeEventListener("hashchange", onRouteChange);
    stopPip();
    if (terminalPipCleanup === removePipHooks) terminalPipCleanup = null;
  };

  const openPip = async () => {
    if (!pipSupport || pipWindow || !slot.isConnected) return;
    try {
      const pip = await window.documentPictureInPicture.requestWindow({ width: 660, height: 440 });
      pipWindow = pip;
      const doc = pip.document;
      doc.title = "Leafrown Terminal";
      doc.documentElement.lang = document.documentElement.lang || "en";
      for (const [key, value] of Object.entries(document.documentElement.dataset)) doc.documentElement.dataset[key] = value;
      for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
        const copy = node.cloneNode(true);
        if (copy.tagName === "LINK" && node.getAttribute("href")) copy.href = new URL(node.getAttribute("href"), location.href).href;
        doc.head.append(copy);
      }
      doc.body.className = "terminal-pip";
      doc.body.append(section);
      pip.addEventListener("pagehide", () => {
        if (pipWindow === pip) pipWindow = null;
        if (section.parentNode !== slot) slot.append(section);
        syncCaret();
        try { input.focus(); } catch (err) {}
      });
      syncCaret();
      try { input.focus(); } catch (err) {}
    } catch (err) {
      pipWindow = null;
    }
  };

  const onRouteChange = () => {
    if (!slot.isConnected) removePipHooks();
  };

  const onPipKey = (event) => {
    if (!slot.isConnected) { removePipHooks(); return; }
    if (event.key !== "p" && event.key !== "P") return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (typingInField(event.target)) return;
    if (!pipSupport || pipWindow) return;
    event.preventDefault();
    openPip();
  };

  document.addEventListener("keydown", onPipKey);
  window.addEventListener("hashchange", onRouteChange);
  terminalPipCleanup = removePipHooks;

  addLine("Connected to Leafrown Terminal. Type help for commands.", "muted");
  addLine("Signed in as @" + user.username + " (" + (admin ? "admin" : "staff") + ").", "muted");
  setTimeout(() => {
    input.focus();
    syncCaret();
  }, 0);
  return wrap;
}

function feedbackView(user) {
  const wrap = el("div");
  wrap.append(el("div", { class: "page-head" }, el("h1", { text: "Feedback" })));

  const list = data.feedback || [];
  if (!list.length) {
    wrap.append(el("div", { class: "empty" }, el("p", { text: "No feedback yet." })));
    return wrap;
  }

  const box = el("div", { class: "alerts" });
  for (const item of list) {
    const author = userById(item.userId);
    box.append(
      el(
        "div",
        { class: "alert" },
        author ? avatar(author, "sm") : null,
        el(
          "div",
          { class: "alert-main" },
          el(
            "div",
            { class: "feedback-head" },
            el(
              "p",
              { class: "alert-text" },
              author ? el("a", { class: "alert-name", href: "#/u/" + encodeURIComponent(author.username), text: author.name }) : "Someone",
              " wrote:"
            ),
            el("span", { class: "feedback-date", title: fullDate(item.createdAt), text: timeAgo(item.createdAt) })
          ),
          item.text ? richTextEl("p", "feedback-text", item.text, item.id) : null,
          item.imageUrl ? el("img", { class: "feedback-img", src: item.imageUrl, alt: "Feedback image", loading: "lazy", onclick: () => openImageZoom(item.imageUrl, "Feedback image") }) : null
        )
      )
    );
  }
  wrap.append(box);
  return wrap;
}


/* ---------- direct messages (staff only for now) ----------
   The two people in a chat see the real words. The server only sends a
   thread to one of those two people. */

let dmListCache = null;
let dmListAt = 0;
let dmUnreadCache = 0;

async function dmConversations(force) {
  if (!force && dmListCache && Date.now() - dmListAt < 8000) return dmListCache;
  const payload = await api("/dms");
  dmListCache = payload.conversations || [];
  dmListAt = Date.now();
  dmUnreadCache = Number(payload.unread || 0);
  return dmListCache;
}

function dmSnippet(item, viewer) {
  if (!item.lastAt && !item.lastBody) return "Say hello.";
  const mine = item.lastSenderId === viewer.id;
  const who = mine ? "You" : (item.otherName || "They");
  if (!item.lastBody) return item.lastGif ? who + ": GIF" : "No message yet.";
  const text = String(item.lastBody).replace(/\s+/g, " ").trim();
  const short = text.length > 60 ? text.slice(0, 60) + "…" : text;
  return who + ": " + short;
}

/* A loading circle for the chat pages. */
function dmLoading(label) {
  return el(
    "div",
    { class: "empty dm-loading", role: "status", "aria-label": label, title: label },
    spinnerSvg("spinner")
  );
}

function dmView(user) {
  const wrap = el("div");
  wrap.append(el("div", { class: "page-head" }, el("h1", { text: "Direct Messages" })));

  /* Search results sit under the search box. The chat list hides while you
     search, so the two lists never mix. */
  const peopleBox = el("div", { class: "dm-people" });
  const list = el("div", { class: "people-list dm-list" });
  list.append(dmLoading("Loading chats"));
  wrap.append(peopleBox, list);

  const messageButton = (person) =>
    el("a", {
      class: "btn small icon-only",
      href: "#/dm/" + encodeURIComponent(person.id),
      title: "Message " + person.name,
      "aria-label": "Message " + person.name,
    }, icon("mail"));

  const peopleTitle = () => el("h2", { class: "section-title", text: "Search results" });

  /* People to start a chat with, when you are not searching. */
  const paintStarters = () => {
    const people = (data.users || [])
      .filter((person) => person.id !== user.id && !person.hidden && !person.banned)
      .slice(0, 12);
    if (!people.length) return;
    list.append(el("h2", { class: "section-title", text: "Start a chat" }));
    for (const person of people) list.append(personRow(person, [messageButton(person)]));
  };

  let seq = 0;
  let timer = 0;

  const paintPeople = async (query) => {
    const mine = ++seq;
    peopleBox.replaceChildren();
    list.hidden = !!query;
    if (!query) return;
    peopleBox.append(peopleTitle());
    if (query.length < 2) {
      peopleBox.append(el("div", { class: "empty" }, el("p", { text: "Type at least 2 letters." })));
      return;
    }
    peopleBox.append(dmLoading("Searching people"));
    let people = [];
    try {
      const result = await api("/search?q=" + encodeURIComponent(query));
      people = (result.people || []).filter((person) => person.id !== user.id && !person.banned);
    } catch (err) {
      if (mine === seq) peopleBox.replaceChildren(el("div", { class: "empty" }, el("p", { text: err.message || "Search did not work." })));
      return;
    }
    if (mine !== seq) return;
    peopleBox.replaceChildren(peopleTitle());
    if (!people.length) {
      peopleBox.append(el("p", { text: "Nobody found." }));
      return;
    }
    for (const person of people.slice(0, 12)) peopleBox.append(personRow(person, [messageButton(person)]));
  };

  const paint = async () => {
    try {
      const conversations = await dmConversations(true);
      list.replaceChildren();
      if (!conversations.length) {
        list.append(el("div", { class: "empty" }, el("p", { text: "No chats yet. Pick a person below to start one." })));
      } else {
        list.append(el("h2", { class: "section-title", text: "Chats" }));
        for (const item of conversations) {
          const other = userById(item.otherId);
          const name = other ? other.name : (item.otherName || "Someone");
          const sub = other ? "@" + other.username : "";
          list.append(
            el(
              "div",
              { class: "person dm-row" + (item.unread ? " unread" : "") },
              other ? avatar(other, "sm") : null,
              el(
                "div",
                { class: "person-main" },
                el("span", { class: "name-line" }, el("a", { class: "person-name", href: "#/dm/" + encodeURIComponent(item.otherId), text: name }), item.unread ? el("span", { class: "tag", text: item.unread + " new" }) : null),
                el("div", { class: "sub", text: dmSnippet(item, user) }),
                el("div", { class: "sub", text: (sub ? sub + " · " : "") + timeAgo(item.lastAt) })
              ),
              el("a", {
                class: "btn small icon-only",
                href: "#/dm/" + encodeURIComponent(item.otherId),
                title: "Open chat with " + name,
                "aria-label": "Open chat with " + name,
              }, icon("mail"))
            )
          );
        }
      }
      paintStarters();
    } catch (err) {
      list.replaceChildren();
      list.append(el("div", { class: "empty" }, el("p", { text: err.message || "Could not load chats." })));
    }
  };

  wrap.append(searchField("Search people by name or @username", "", (event) => {
    const query = event.currentTarget.value.trim().toLowerCase();
    clearTimeout(timer);
    timer = setTimeout(() => paintPeople(query), 250);
  }, "search"));
  paint();
  return wrap;
}

/* Make the chat fill the screen: the list scrolls, the box stays below it. */
function fitDmThread() {
  const thread = document.querySelector(".dm-thread");
  if (!thread) return;
  const top = thread.getBoundingClientRect().top + window.scrollY;
  const small = window.matchMedia("(max-width: 780px)").matches;
  const bottomGap = small ? 80 : 16;
  const height = Math.max(240, Math.round(document.documentElement.clientHeight - top - bottomGap));
  thread.style.height = height + "px";
}

window.addEventListener("resize", fitDmThread);

function dmThreadView(user, otherId) {
  const wrap = el("div");
  wrap.append(el("a", { class: "back", href: "#/dms", text: "← All chats" }));
  const box = el("div", { class: "dm-thread" });
  wrap.append(box);
  box.append(dmLoading("Loading chat"));

  let listEl = null;

  const bubble = (message) => {
    const mine = message.senderId === user.id;
    const body = String(message.body || "");
    const words = body
      ? richTextEl("p", "dm-msg-text", body, message.senderId)
      : (message.gifUrl ? null : el("p", { class: "dm-msg-text", text: "This message cannot be shown." }));
    const time = el("p", { class: "sub", title: fullDate(message.createdAt), text: timeAgo(message.createdAt) });
    /* A GIF alone looks like a comment GIF: just the picture and the time. */
    if (message.gifUrl && !body.trim()) {
      return el(
        "div",
        { class: "dm-msg dm-media" + (mine ? " mine" : "") },
        el("img", { class: "dm-gif", src: message.gifUrl, alt: "GIF", loading: "lazy" }),
        time
      );
    }
    return el(
      "div",
      { class: "dm-msg" + (mine ? " mine" : "") },
      message.gifUrl ? el("img", { class: "dm-gif", src: message.gifUrl, alt: "GIF", loading: "lazy" }) : null,
      words,
      time
    );
  };

  /* Build the chat once. New messages go in at the end, so the page does not
     jump or flash while you write. */
  const paint = async () => {
    let payload;
    try {
      payload = await api("/dms/" + encodeURIComponent(otherId));
    } catch (err) {
      box.replaceChildren(el("div", { class: "empty" }, el("p", { text: err.message || "Could not load this chat." })));
      return;
    }
    const other = payload.other || userById(otherId);
    const label = other ? other.name : "Someone";
    const at = other ? "@" + other.username : "";

    listEl = el("div", { class: "dm-messages" });
    const messages = payload.messages || [];
    if (!messages.length) {
      listEl.append(el("div", { class: "empty dm-empty" }, el("p", { text: "No messages yet. Say hello." })));
    }
    for (const message of messages) listEl.append(bubble(message));

    const form = el("form", { class: "dm-form", novalidate: true });
    const input = el("input", {
      class: "field dm-input",
      type: "text",
      name: "text",
      maxlength: "2000",
      placeholder: "Write a message...",
      autocomplete: "off",
      "aria-label": "Write a message to " + label,
    });
    const button = el("button", { class: "btn primary icon-only dm-send", type: "submit", title: "Send", "aria-label": "Send message" }, icon("send"));

    const picker = gifPicker("dm:" + otherId);
    const preview = el("div", { class: "gif-preview", hidden: true });
    const paintPreview = () => {
      const chosen = picker.chosen();
      preview.replaceChildren();
      preview.hidden = !chosen;
      if (chosen) {
        preview.append(
          el("img", { src: chosen.imageUrl, alt: "GIF", onclick: () => openImageZoom(chosen.imageUrl, "GIF") }),
          el(
            "button",
            { class: "link-btn icon-only gif-clear", type: "button", title: "Remove GIF", "aria-label": "Remove GIF",
              onclick: () => { picker.clear(); paintPreview(); } },
            icon("x")
          )
        );
      }
    };
    picker.setOnPick(() => paintPreview());

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      const gif = picker.chosen();
      if (!text && !gif) return;
      if (!listEl) return;

      /* Show the message at once, then save it. No full page rebuild. */
      const pending = bubble({ senderId: user.id, body: text, gifUrl: gif ? (gif.gifUrl || gif.imageUrl) : null, createdAt: Date.now() });
      pending.classList.add("sending");
      const empty = listEl.querySelector(".dm-empty");
      if (empty) empty.remove();
      listEl.append(pending);
      listEl.scrollTop = listEl.scrollHeight;
      input.value = "";
      picker.clear();
      paintPreview();
      spin(button, true);
      try {
        await api("/dms", { method: "POST", body: { toId: otherId, text, gifUrl: gif ? (gif.gifUrl || gif.imageUrl) : null } });
        pending.classList.remove("sending");
        dmListCache = null;
        dmListAt = 0;
        dmUnreadCache = 0;
        updateDmBadge();
        rememberDmSeen(otherId);
      } catch (err) {
        pending.remove();
        input.value = text;
        if (!listEl.querySelector(".dm-msg, .dm-empty")) {
          listEl.append(el("div", { class: "empty dm-empty" }, el("p", { text: "No messages yet. Say hello." })));
        }
        toast(err.message);
      } finally {
        spin(button, false);
        input.focus({ preventScroll: true });
      }
    });

    form.append(picker.button, input, button);
    const compose = el("div", { class: "dm-compose" }, picker.panel, preview, form);
    box.replaceChildren(
      el(
        "div",
        { class: "page-head dm-head" },
        other ? avatar(other, "sm") : null,
        el("div", null, el("h1", { text: label }), at ? el("p", { class: "sub", text: at }) : null)
      ),
      listEl,
      compose
    );
    requestAnimationFrame(() => {
      fitDmThread();
      listEl.scrollTop = listEl.scrollHeight;
    });
  };

  paint();
  return wrap;
}

/* ---------- new message popups (browser, not the tab) ---------- */

/* The last message time we already know for each chat, so we only pop up
   for messages that are really new. */
const dmSeen = new Map();
let dmSeenReady = false;

function rememberDmSeen(otherId) {
  const item = (dmListCache || []).find((row) => row.otherId === otherId);
  dmSeen.set(otherId, Number(item?.lastAt || Date.now()));
}

function updateDmBadge() {
  const link = document.querySelector('.navlink[href="/dms"]');
  if (!link) return;
  let badge = link.querySelector(".nav-badge");
  if (!dmUnreadCache) {
    if (badge) badge.remove();
    return;
  }
  if (!badge) {
    badge = el("span", { class: "nav-badge" });
    link.append(badge);
  }
  badge.textContent = String(dmUnreadCache);
}

function dmPopup(item) {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  if (!data.settings?.desktopNotifications) return;
  const name = item.otherName || "Someone";
  const words = String(item.lastBody || "").replace(/\s+/g, " ").trim().slice(0, 120);
  try {
    const note = new Notification(name + " sent you a message", {
      body: words || "Open Leafrown to read it.",
      icon: "/favicon.svg?v=1506",
      tag: "dm-" + item.otherId,
    });
    note.onclick = () => {
      window.focus();
      go("#/dm/" + encodeURIComponent(item.otherId));
      note.close();
    };
  } catch (err) {
    /* Some browsers block this. The chat still works. */
  }
}

async function pollDms() {
  if (!me() || !me().staff) return;
  let payload;
  try {
    payload = await api("/dms");
  } catch (err) {
    return;
  }
  const conversations = payload.conversations || [];
  const firstRun = !dmSeenReady;
  dmUnreadCache = Number(payload.unread || 0);
  updateDmBadge();
  const current = route();
  for (const item of conversations) {
    const before = Number(dmSeen.get(item.otherId) || 0);
    const at = Number(item.lastAt || 0);
    const fresh = at > before;
    const mine = item.lastSenderId === me().id;
    const open = current.name === "dm" && current.userId === item.otherId;
    if (fresh && !mine && !open && Number(item.unread || 0) > 0 && Date.now() - at < 300000) {
      if (!firstRun) dmPopup(item);
    }
    if (fresh) dmSeen.set(item.otherId, at);
  }
  dmSeenReady = true;
  dmListCache = conversations;
  dmListAt = Date.now();
}

function notificationsView(user) {
  const wrap = el("div");
  wrap.append(
    el(
      "div",
      { class: "page-head" },
      el("h1", { text: "Notifications" }),
      unreadCount()
        ? el("button", { class: "btn small icon-only", type: "button", title: "Mark all as read", "aria-label": "Mark all as read", onclick: () => markNotificationsRead() }, icon("check"))
        : null
    )
  );

  const list = data.notifications || [];
  if (!list.length) {
    wrap.append(
      el(
        "div",
        { class: "empty" },
        el("p", { text: "No notifications yet." }),
        el("p", { class: "notice", text: "Follow people to hear about their new posts." })
      )
    );
    return wrap;
  }

  const box = el("div", { class: "alerts" });
  for (const notification of list) {
    const actor = userById(notification.actorId);
    box.append(
      el(
        "a",
        { class: "alert" + (notification.read ? "" : " unread"), href: notificationHref(notification) },
        actor ? avatar(actor, "sm") : null,
        el(
          "div",
          { class: "alert-main" },
          el(
            "p",
            { class: "alert-text" },
            el("span", { class: "alert-name", text: actor ? actor.name : "Someone" }),
            " " + notificationAction(notification)
          ),
          el("div", { class: "sub", text: timeAgo(notification.createdAt) })
        )
      )
    );
  }
  wrap.append(box);
  return wrap;
}

function friendsView(user) {
  const wrap = el("div");
  wrap.append(el("div", { class: "page-head" }, el("h1", { text: "People" })));

  const list = el("div", { class: "people" });
  const paint = () => {
    list.replaceChildren();
    const query = friendsQuery.trim().toLowerCase();
    const links = data.friends || [];

    const requests = links
      .filter((l) => l.status === "pending" && l.toId === user.id)
      .map((l) => ({ link: l, person: userById(l.fromId) }))
      .filter((r) => r.person && !r.person.banned);
    if (requests.length) {
      list.append(el("h2", { class: "section-title", text: "Requests" }));
      for (const r of requests) {
        list.append(
          personRow(r.person, [
            el("button", { class: "btn small primary icon-only", type: "button", title: "Accept request", "aria-label": "Accept the friend request from " + r.person.name, onclick: (event) => withSpinner(event.currentTarget, () => answerFriend(r.link.id, true)) }, icon("check")),
            el("button", { class: "link-btn icon-only", type: "button", title: "Decline request", "aria-label": "Decline the friend request from " + r.person.name, onclick: (event) => withSpinner(event.currentTarget, () => answerFriend(r.link.id, false)) }, icon("userX")),
          ])
        );
      }
    }

    const friends = links
      .filter((l) => l.status === "accepted")
      .map((l) => ({ link: l, person: userById(l.fromId === user.id ? l.toId : l.fromId) }))
      .filter((r) => r.person && !r.person.banned);
    if (friends.length) {
      list.append(el("h2", { class: "section-title", text: "Your friends" }));
      for (const f of friends) {
        list.append(
          personRow(f.person, [
            el("button", { class: "link-btn icon-only", type: "button", title: "Remove friend", "aria-label": "Remove " + f.person.name + " as a friend", onclick: (event) => withSpinner(event.currentTarget, () => dropFriend(f.link.id, f.person)) }, icon("userMinus")),
          ])
        );
      }
    }

    const listedAbove = new Set(
      links
        .filter((l) => l.status === "accepted" || (l.status === "pending" && l.toId === user.id))
        .map((l) => (l.fromId === user.id ? l.toId : l.fromId))
    );
    const people = data.users
      .filter((u) => u.id !== user.id && !u.hidden && !u.banned)
      .filter((u) => query || !listedAbove.has(u.id))
      .filter((u) => !query || (u.name + " " + u.username).toLowerCase().includes(query));

    list.append(el("h2", { class: "section-title", text: query ? "Search results" : "People" }));
    const shown = query ? people : people.slice(0, 12);
    if (!shown.length) {
      list.append(el("p", { class: "people-empty", text: "Nobody found." }));
    }
    for (const person of shown) list.append(personRow(person, friendButtons(person, user)));
  };

  wrap.append(
    searchField("Search people by name or @username", friendsQuery, (event) => {
      friendsQuery = event.currentTarget.value;
      paint();
    })
  );
  wrap.append(list);
  paint();
  return wrap;
}

function notFound(message) {
  return el(
    "div",
    { class: "not-found" },
    el(
      "div",
      { class: "not-found-back" },
      el("a", { class: "btn back-link", href: "#/" }, icon("arrowLeft"), el("span", { text: "Back to home" }))
    ),
    emptyState(message)
  );
}

/* ---------- top bar ---------- */

function toggleUserMenu() {
  userMenuOpen = !userMenuOpen;
  render();
}

/* The mobile navigation drawer. It opens over the page from the left. */
function toggleMobileNav(open) {
  const side = document.getElementById("side-nav");
  const scrim = document.querySelector(".side-scrim");
  const button = document.querySelector(".topbar-menu");
  if (!side) return;
  const next = open === undefined ? !side.classList.contains("open") : !!open;
  side.classList.toggle("open", next);
  if (scrim) scrim.classList.toggle("open", next);
  document.documentElement.classList.toggle("nav-open", next);
  if (button) {
    button.setAttribute("aria-expanded", next ? "true" : "false");
    button.setAttribute("aria-label", next ? "Close menu" : "Open menu");
  }
}

function topbar(user) {
  const popAvatar = userMenuPop;
  userMenuPop = false;
  const menuItems = [
    { href: "#/u/" + encodeURIComponent(user.username), label: "Profile", name: "user" },
    { href: "#/settings", label: "Settings", name: "gear" },
    { href: "#/settings", label: "Feedback", name: "comment", cat: "feedback" },
  ];
  if (user.staff) {
    menuItems.push({ href: "#/settings", label: "Staff", name: "terminal", cat: "staff" });
  }
  menuItems.push({ href: "#", label: "About", name: "info", dialog: true });
  return el(
    "header",
    { class: "topbar" },
    el(
      "div",
      { class: "topbar-left" },
      el(
        "button",
        {
          class: "topbar-menu",
          type: "button",
          "aria-label": "Open menu",
          "aria-controls": "side-nav",
          "aria-expanded": "false",
          onclick: () => toggleMobileNav(),
        },
        icon("menu")
      ),
      el("a", { class: "topbar-brand", href: "#/", text: "Leafrown" })
    ),
    el(
      "div",
      { class: "topbar-right" },
      el("a", { class: "btn topbar-create", href: "#/create" }, icon("plus"), el("span", { class: "topbar-create-label", text: "Create" })),
      el(
        "div",
        { class: "user-menu" + (userMenuOpen ? " open" : "") },
        el(
          "button",
          {
            class: "user-menu-toggle" + (popAvatar ? " avatar-pop" : ""),
            type: "button",
            "aria-label": "Account menu",
            "aria-expanded": userMenuOpen ? "true" : "false",
            onclick: (event) => {
              event.stopPropagation();
              userMenuPop = true;
              toggleUserMenu();
            },
          },
          avatar(user, "sm")
        ),
        userMenuOpen
          ? el(
              "div",
              { class: "user-menu-panel", role: "menu" },
              ...menuItems.map((item) =>
                el(
                  "a",
                  {
                    class: "user-menu-item",
                    href: item.href,
                    role: "menuitem",
                    onclick: (event) => {
                      event.preventDefault();
                      userMenuOpen = false;
                      if (item.dialog) {
                        render();
                        aboutDialog();
                        return;
                      }
                      settingsCategory = item.cat || "";
                      go(item.href);
                    },
                  },
                  icon(item.name),
                  el("span", { text: item.label })
                )
              ),
              el("div", { class: "user-menu-sep" }),
              el(
                "button",
                {
                  class: "user-menu-item",
                  type: "button",
                  role: "menuitem",
                  onclick: async () => {
                    userMenuOpen = false;
                    await signOut();
                  },
                },
                icon("logout"),
                el("span", { text: "Log out" })
              )
            )
          : null
      )
    )
  );
}

/* ---------- sidebar ---------- */

const TICKER_SAMPLES = [
  { name: "Moss", username: "moss", caption: "First sprout of spring.", img: "/sample-posts/moss.jpg" },
  { name: "Fern", username: "fern", caption: "New fronds unfurling.", img: "/sample-posts/fern.jpg" },
  { name: "Juniper", username: "juniper", caption: "Planted this last weekend.", img: "/sample-posts/juniper.jpg" },
  { name: "Cedar", username: "cedar", caption: "Sunlight through the canopy.", img: "/sample-posts/cedar.jpg" },
  { name: "Rowan", username: "rowan", caption: "What is growing in your garden this week?", img: "/sample-posts/rowan.jpg" },
];

function tickerPosts() {
  const wrap = el("div", { class: "create-ticker", "aria-hidden": "true" });
  const items = TICKER_SAMPLES;
  const card = (item) =>
    el("div", { class: "ticker-post" },
      el("div", { class: "ticker-head" }, avatar(item, "sm"), el("span", { class: "ticker-name", text: item.name }), el("span", { class: "ticker-user", text: "@" + item.username })),
      el("p", { class: "ticker-caption", text: item.caption }),
      el("img", { class: "ticker-img", src: item.img + "?v=1333", alt: "", loading: "lazy" }));
  const group = () => {
    const g = el("div", { class: "ticker-row" });
    for (const item of items) g.append(card(item));
    return g;
  };
  /* The same row twice, back to back. The move is one row long, so the
     reset lands on the same card. It never ends and never jumps. */
  wrap.append(el("div", { class: "ticker-track ticker-track-row" }, group(), group(), group(), group()));
  return wrap;
}

function sidebar(user) {
  const current = route();
  const items = [
    { href: "#/", label: "Home", name: "home", active: current.name === "home" },
    { href: "#/global", label: "Global posts", name: "globe", active: current.name === "global", cls: "nav-global" },
    { href: "#/discussions", label: "Discussions", name: "hash", active: current.name === "discussions" || current.name === "discussion", cls: "nav-discussions" },
    { href: "#/friends", label: "People", name: "users", active: current.name === "friends", cls: "nav-people" },
    {
      href: "#/notifications",
      label: "Notifications",
      name: "bell",
      active: current.name === "notifications",
      badge: unreadCount(),
    },
    {
      href: "#/u/" + encodeURIComponent(user.username),
      label: "Profile",
      name: "user",
      active:
        current.name === "profile" &&
        String(current.username).toLowerCase() === user.username.toLowerCase(),
    },
    { href: "#/settings", label: "Settings", name: "gear", active: current.name === "settings" },
  ];

  const nav = el("nav", { class: "nav", "aria-label": "Main" });
  for (const item of items) {
    nav.append(
      el(
        "a",
        {
          href: item.href,
          class:
            "navlink" +
            (item.active ? " active" : "") +
            (item.href === "/create" ? " nav-create" : "") +
            (item.href === "/notifications" ? " nav-notifications" : "") +
            (item.cls ? " " + item.cls : ""),
          "aria-label": item.label,
          title: item.label,
          "aria-current": item.active ? "page" : null,
          onclick: () => toggleMobileNav(false),
        },
        icon(item.name),
        el("span", { text: item.label }),
        item.badge ? el("span", { class: "nav-badge", text: String(item.badge) }) : null
      )
    );
  }

  const followerCount = typeof user.followerCount === "number" ? user.followerCount : null;

  const mini = el(
    "div",
    { class: "side-mini" },
    el(
      "div",
      { class: "side-mini-top" },
      avatar(user, "md"),
      el(
        "div",
        { class: "side-mini-meta" },
        el("div", { class: "side-mini-name", text: user.name || user.username }),
        el("div", { class: "side-mini-handle", text: "@" + user.username })
      )
    ),
    followerCount !== null
      ? el("div", { class: "side-mini-counts" }, el("span", { text: followerCount + (followerCount === 1 ? " follower" : " followers") }))
      : null
  );

  const footer = el(
    "div",
    { class: "side-foot" },
    el(
      "div",
      { class: "side-foot-row" },
      el("span", { class: "side-foot-version", text: "v" + APP_VERSION }),
      el(
        "button",
        {
          class: "btn side-foot-btn",
          type: "button",
          "aria-label": "Toggle theme",
          onclick: () => {
            setThemePref(theme() === "dark" ? "light" : "dark");
            render();
          },
        },
        icon(theme() === "dark" ? "sun" : "moon")
      ),
      el(
        "button",
        {
          class: "btn side-foot-btn",
          type: "button",
          "aria-label": "Sign out",
          onclick: signOut,
        },
        icon("logout")
      )
    )
  );

  return el(
    "aside",
    { class: "side" + (user.staff ? " side-staff" : ""), id: "side-nav" },
    mini,
    nav,
    footer
  );
}

/* ---------- images ---------- */

async function takeImage(file) {
  if (!file) return;
  if (file.type === "image/gif" || /\.gif$/i.test(file.name || "")) {
    try {
      draft.gif = { dataUrl: await readFileAsDataUrl(file) };
      render();
    } catch (err) {
      toast(err.message || "That GIF could not be opened.");
    }
    return;
  }
  if ((draft.images || []).length >= 7) {
    toast("You can add up to 7 photos.");
    return;
  }
  try {
    const url = await imageToDataUrl(file);
    draft.images = [...(draft.images || []), url];
    draft.image = draft.images[0];
    render();
  } catch (err) {
    toast(err.message || "That image could not be opened.");
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("That file could not be opened."));
    reader.readAsDataURL(file);
  });
}

async function takeFeedbackImage(file) {
  if (!file) return;
  try {
    feedbackDraft.image = await imageToDataUrl(file, 1200);
  } catch (err) {
    toast(err.message || "That image could not be opened.");
    return;
  }
  render();
}

async function pasteImage(event) {
  if (!me()) return;
  const where = route().name;
  if (where !== "create" && where !== "settings") return;
  const items = event.clipboardData?.items || [];
  const files = [];
  for (const item of items) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (!files.length) return;
  event.preventDefault();
  if (where === "create") {
    for (const f of files) await takeImage(f);
  } else takeFeedbackImage(files[0]);
}

function imageToDataUrl(file, size = 1400) {
  return new Promise((resolve, reject) => {
    if (file.type === "image/svg+xml" || /\.svg($|\?)/i.test(file.name || "")) {
      reject(new Error("SVG files are not allowed. Use JPG, PNG or GIF."));
      return;
    }
    /* WebP files are not allowed. */
    if (file.type === "image/webp" || /\.webp($|\?)/i.test(file.name || "")) {
      reject(new Error("WebP files are not allowed. Use a JPG, PNG or GIF."));
      return;
    }
    if (!file.type.startsWith("image/")) {
      reject(new Error("Choose an image file."));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = size;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const draw = (w, h) => {
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, 0, 0, w, h);
          return canvas;
        };
        // Compress to fit well under the server limit. Try good quality
        // first, then lower quality, then a smaller picture if needed.
        const targetChars = size <= 400 ? 260000 : size <= 1200 ? 650000 : 820000;
        let canvas = draw(width, height);
        let out = canvas.toDataURL("image/jpeg", 0.82);
        for (const q of [0.72, 0.62, 0.52, 0.42]) {
          if (out.length <= targetChars) break;
          out = canvas.toDataURL("image/jpeg", q);
        }
        let w = width;
        let h = height;
        while (out.length > targetChars && w > 320 && h > 320) {
          w = Math.round(w * 0.75);
          h = Math.round(h * 0.75);
          canvas = draw(w, h);
          out = canvas.toDataURL("image/jpeg", 0.62);
        }
        URL.revokeObjectURL(url);
        resolve(out);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(new Error("That image could not be opened."));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That image could not be opened."));
    };
    img.src = url;
  });
}

/* ---------- render ---------- */

const app = document.getElementById("app");

function viewFor(user, current = route()) {
  if (current.name === "create") {
    const q = new URLSearchParams(location.hash.split("?")[1] || location.search || "");
    const editId = q.get("edit") || "";
    let page;
    if (editId) page = createEditView(user, editId);
    else {
      /* "+ New post" opens the Global Post form at once. Clean the link after. */
      if (q.get("type") === "post") {
        createView._choice = "post";
        history.replaceState(null, "", location.pathname + location.search + "#/create");
      }
      const discussHandle = q.get("discussion") || "";
      page = createView(user, discussHandle ? discussionByHandle(discussHandle) : null);
    }
    /* The Create popup floats over the page the person came from. */
    return el("div", {}, createBackgroundView(user), page);
  }
  if (current.name === "settings") return settingsView();
  if (current.name === "terminal") return user.staff ? terminalView(user) : notFound("This page is for the team.");
  if (current.name === "friends") return friendsView(user);
  if (current.name === "notifications") return notificationsView(user);
  if (current.name === "feedback") return user.staff ? feedbackView(user) : notFound("This page is for the team.");
  if (current.name === "search") return searchView(user);
  if (current.name === "post") return postView(user, current.id, current.source || "");
  if (current.name === "profile") return profileView(user, current.username);
  if (current.name === "discussion") return discussionView(user, current.handle);
  if (current.name === "discussions") return discussionsView(user);
  if (current.name === "global") return homeView(user, true);
  return homeView(user);
}

/* The Leafrown leaf while the login check runs. No sign-in flash. */
const BOOT_LEAF = [
  "M6.5 26C3.8 15.5 9.5 7.2 25.5 6C27.2 14.5 24.2 21.6 17.6 24.6C13.4 26.5 9.6 27.2 6.5 26Z",
  "M8 24.5L22 10.5",
  "M11.2 21.3V16.2M11.2 21.3H16M14.6 17.9V12.4M14.6 17.9H19.6M18 14.5V10.4M18 14.5H21.8",
];
function bootLeaf() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 32 32");
  svg.setAttribute("width", "56");
  svg.setAttribute("height", "56");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "boot-leaf");
  const fill = document.createElementNS("http://www.w3.org/2000/svg", "path");
  fill.setAttribute("d", BOOT_LEAF[0]);
  fill.setAttribute("fill", "#C45E3D");
  svg.append(fill);
  const veins = document.createElementNS("http://www.w3.org/2000/svg", "g");
  veins.setAttribute("fill", "none");
  veins.setAttribute("stroke", "#FBF3EC");
  veins.setAttribute("stroke-linecap", "round");
  veins.setAttribute("stroke-linejoin", "round");
  const main = document.createElementNS("http://www.w3.org/2000/svg", "path");
  main.setAttribute("d", BOOT_LEAF[1]);
  main.setAttribute("stroke-width", "1.7");
  veins.append(main);
  const side = document.createElementNS("http://www.w3.org/2000/svg", "path");
  side.setAttribute("d", BOOT_LEAF[2]);
  side.setAttribute("stroke-width", "1.4");
  veins.append(side);
  svg.append(veins);
  return svg;
}

function bootView() {
  return el(
    "div",
    { class: "boot-loading", role: "status", "aria-label": "Loading Leafrown" },
    spinnerSvg("spinner boot-spinner")
  );
}

function render() {
  closeTerminalPip();
  app.replaceChildren();
  if (captchaChallenge) {
    app.append(captchaGateView());
    return;
  }
  const user = me();
  let current = route();
  if (!user) {
    lastRouteKey = "";
    if (current.name === "landing" || !landingSeen()) {
      app.append(landingView());
      return;
    }
    app.append(authView());
    return;
  }
  if (current.name === "landing") {
    /* Staff can look at the landing page while signed in. */
    if (user.staff) {
      lastRouteKey = "";
      app.append(landingView(user));
      return;
    }
    history.replaceState(null, "", "/#/");
    current = route();
  }
  document.title = "Leafrown";
  if (current.name !== "profile") editingProfile = false;
  if (current.name !== "discussion") editingDiscussion = null;
  // The create edit form is tied to the #/create?edit=<id> link.
  if (!(current.name === "create" && current.edit)) {
    if (editingPostId) editingPostId = null;
    editLoadKey = "";
    editLoadError = "";
  }
  const key = current.name + ":" + (current.id || current.username || current.handle || "");
  // Opening or closing the Create popup keeps the page still: no slide-in shake.
  const isCreate = current.name === "create";
  const wasCreate = String(lastRouteKey || "").startsWith("create:");
  const enter = key !== lastRouteKey && !isCreate && !wasCreate;
  lastRouteKey = key;
  const mainNode = el("main", { class: "main" + (enter ? " enter" : "") }, viewFor(user));
  app.append(
    el("div", { class: "shell" },
      topbar(user),
      el("div", { class: "side-scrim", "aria-hidden": "true", onclick: () => toggleMobileNav(false) }),
      sidebar(user),
      mainNode
    )
  );
  if (current.name === "notifications") markAlertsSeen();
  maybeTermsPrompt();
  /* The DM pages load their own chats. Do not re-render here after that load:
     a re-render would start the load again, and the page would flash and
     never let you tap a person or the search box. */
}

document.addEventListener("paste", pasteImage);

window.addEventListener("hashchange", () => {
  userMenuOpen = false;
  toggleMobileNav(false);
  const next = route();
  if (next.name === "create" && route(lastRouteHash).name !== "create") createBackHash = lastRouteHash || "#/";
  lastRouteHash = location.hash || "#/";
  if (me()) editingProfile = false;
  render();
  const current = route();
  if (current.name === "post") {
    reload();
  }
});

/* A short fingerprint of the state. A quiet refresh paints again only when
   something really changed, so the page does not flash on its own. */
function stateStamp() {
  const posts = data.posts || [];
  const unread = (data.notifications || []).filter((n) => !n.read).map((n) => n.id).join(",");
  const last = posts.length ? posts[posts.length - 1].id : "";
  return [
    posts.length,
    last,
    (data.comments || []).length,
    unread,
    (data.users || []).length,
    (data.friends || []).length,
    (data.following || []).length,
    JSON.stringify(data.settings || {}),
  ].join("|");
}

/* Coming back to the tab: load fresh state, so a ban made elsewhere shows here. */
let lastFreshAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (!bootChecked || !me()) return;
  if (Date.now() - lastFreshAt < 4000) return;
  lastFreshAt = Date.now();
  const before = stateStamp();
  refresh()
    .then(() => {
      if (stateStamp() === before) return;
      render();
    })
    .catch(() => {});
});

/* Wait for the fonts, so the page never shows with the wrong font first.
   Quotes: never wait forever. */
async function waitForFonts() {
  if (!document.fonts || !document.fonts.load) return;
  const wanted = [
    document.fonts.load('700 34px "Lexend"'),
    document.fonts.load('400 15px "Lexend"'),
    document.fonts.load('600 15px "Lexend"'),
    document.fonts.load('400 15px ' + FONT_CSS[fontPref()]),
    document.fonts.load('600 15px ' + FONT_CSS[fontPref()]),
    document.fonts.ready,
  ];
  await Promise.race([
    Promise.allSettled(wanted),
    new Promise((resolve) => setTimeout(resolve, 700)),
  ]);
}

/* Fetch the public captcha key and warm the fonts. Never blocks the frame. */
function loadBootConfig() {
  return fetch(apiEndpoint("/config"), { headers: { accept: "application/json" }, credentials: apiCredentials() })
    .then((answer) => answer.json())
    .then((config) => {
      captchaKey = String((config && config.turnstileSiteKey) || "");
    })
    .catch(() => {
      captchaKey = "";
    });
}

let notificationPollTimer = 0;
function startNotificationPolling() {
  if (notificationPollTimer) return;
  notificationPollTimer = setInterval(() => {
    pollNotifications();
  }, 15030);
}

function bootErrorCard(message) {
  return el(
    "div",
    { class: "auth" },
    el(
      "div",
      { class: "auth-card" },
      el("h1", { class: "auth-brand", text: "Leafrown" }),
      el("p", { class: "auth-sub", text: message }),
      el("button", { class: "btn primary block", type: "button", text: "Try again", style: "min-height: 48px", onclick: boot })
    )
  );
}

async function boot() {
  applyTheme();
  applyNav();
  applyMobileUi();
  applyFont(fontPref());
  try { localStorage.removeItem("leafrown-pending-verification"); } catch (err) {}
  try { localStorage.removeItem("leafrown-verified-email"); } catch (err) {}
  try { localStorage.removeItem("leafrown-ui"); } catch (err) {}
  try { localStorage.removeItem("leafrown-ui-tried"); } catch (err) {}
  try { localStorage.removeItem("leafrown-ui-dismissed"); } catch (err) {}
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js?v=1740").catch(() => {});
  }

  /* Restore the cached signed-in user so the frame can paint right away. */
  let cachedUser = null;
  try {
    const cached = localStorage.getItem("leafrown-user");
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.id) cachedUser = parsed;
    }
  } catch (err) {}

  const savedState = savedAuthState();
  const hasSavedState = savedState === "0" || (savedState === "1" && cachedUser);
  loadingData = false;

  if (!hasSavedState) {
    /* First visit: show the spinner once while the app checks credentials. */
    data = { ...EMPTY_DATA };
    bootChecked = false;
    postsLoadState = "idle";
    app.replaceChildren(bootView());
    loadBootConfig();
    waitForFonts().catch(() => {});
    try {
      await refresh();
    } catch (err) {
      if (err.status !== 401) {
        app.replaceChildren(bootErrorCard(err.message));
        return;
      }
      data = { ...EMPTY_DATA };
    }
    saveAuthState(data.user);
    bootChecked = true;
    postsLoadState = "ok";
    render();
    if (data.user) {
      rememberNotifications();
      startNotificationPolling();
    }
    return;
  }

  /* Later visits: paint the frame from the saved state, then refresh quietly. */
  if (savedState === "1" && cachedUser) data.user = cachedUser;
  bootChecked = true;
  if (data.user) {
    postsLoadState = "loading";
    postsLoadMessage = "";
  } else {
    postsLoadState = "idle";
  }
  render();

  loadBootConfig();
  waitForFonts().catch(() => {});

  /* The first feed load gets a timeout and an error block. */
  if (data.user) {
    const token = ++postsLoadToken;
    setTimeout(() => {
      if (postsLoadToken !== token || postsLoadState !== "loading") return;
      postsLoadState = "failed";
      postsLoadMessage = "Request timed out, check your connection.";
      render();
    }, 10000);
  }

  const wasSignedIn = !!data.user;
  try {
    await refresh();
  } catch (err) {
    if (wasSignedIn && data.user) {
      postsLoadState = "failed";
      postsLoadMessage = (err && err.message) ? err.message : "Request timed out, check your connection.";
      render();
    }
    return;
  }

  if (!wasSignedIn && !data.user) {
    /* Still logged out: the frame already matches the saved state. */
    postsLoadState = "idle";
    return;
  }
  if (!data.user) {
    postsLoadState = "idle";
    saveAuthState(null);
    render();
    return;
  }
  postsLoadState = "ok";
  saveAuthState(data.user);
  render();
  rememberNotifications();
  startNotificationPolling();
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") toggleMobileNav(false);
});

document.addEventListener("click", (event) => {
  if (!userMenuOpen) return;
  const menu = document.querySelector(".user-menu");
  if (menu && menu.contains(event.target)) return;
  userMenuOpen = false;
  render();
});

boot();
