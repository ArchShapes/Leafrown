// Leafrown API — Cloudflare Pages Functions + D1.
// All routes live under /api.

const SESSION_COOKIE = "lf_session";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_IMAGE_CHARS = 900000;
const MAX_AVATAR_CHARS = 400000;
const USERNAME_CHANGE_MS = 7 * 24 * 60 * 60 * 1000;
// Cloudflare Workers rejects PBKDF2 above 100000 rounds.
const PBKDF2_ROUNDS = 100000;
const textEncoder = new TextEncoder();

// Names may not contain these words, in any letter case.
const BLOCKED_WORDS = [
  "fuck",
  "shit",
  "bitch",
  "cunt",
  "asshole",
  "bastard",
  "dick",
  "pussy",
  "whore",
  "slut",
  "nigger",
  "nigga",
  "faggot",
  "retard",
  "rape",
  "porn",
  "leafrown",
];

// Accounts that show the Staff badge.
const STAFF_NAMES = ["archshapes"];

function isBlocked(text) {
  const low = String(text || "").toLowerCase();
  return BLOCKED_WORDS.some((word) => low.includes(word));
}

function isStaff(fields) {
  return (
    STAFF_NAMES.includes(String(fields.username || "").toLowerCase()) ||
    STAFF_NAMES.includes(String(fields.name || "").toLowerCase())
  );
}

/* ---------- small helpers ---------- */

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function fail(message, status = 400) {
  return json({ error: message }, status);
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function readJson(request) {
  try {
    return await request.json();
  } catch (err) {
    return null;
  }
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

function sessionCookie(request, token, maxAgeSeconds) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

/* ---------- passwords and sessions ---------- */

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ROUNDS, hash: "SHA-256" },
    key,
    256
  );
  return `pbkdf2$${PBKDF2_ROUNDS}$${toHex(salt)}$${toHex(bits)}`;
}

async function checkPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000) return false;
  const salt = new Uint8Array(parts[2].match(/../g).map((h) => parseInt(h, 16)));
  const expected = parts[3];
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    256
  );
  const got = toHex(bits);
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest("SHA-256", textEncoder.encode(text)));
}

async function startSession(request, env, userId) {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, now, now + SESSION_MS)
    .run();
  return sessionCookie(request, token, Math.floor(SESSION_MS / 1000));
}

async function currentUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.name, u.bio, u.created_at AS createdAt,
            u.username_changed_at AS usernameChangedAt, (a.user_id IS NOT NULL) AS hasAvatar
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN avatars a ON a.user_id = u.id
      WHERE s.token_hash = ? AND s.expires_at > ?`
  )
    .bind(await sha256Hex(token), Date.now())
    .first();
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    bio: row.bio,
    createdAt: row.createdAt,
    usernameChangedAt: row.usernameChangedAt || null,
    avatarUrl: row.hasAvatar ? avatarUrlFor(row.id) : null,
    staff: isStaff(row),
  };
}

function avatarUrlFor(userId) {
  return "/api/users/" + encodeURIComponent(userId) + "/avatar";
}

/* ---------- schema ---------- */

let schemaReady = false;

// Keeps an older database in step. Safe to run on every cold start.
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS avatars (
       user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
       image      TEXT NOT NULL,
       updated_at INTEGER NOT NULL
     )`
  ).run();

  const columnsFor = async (table) => {
    const rows = await env.DB.prepare(`PRAGMA table_info(${table})`).all();
    return (rows.results || []).map((row) => row.name);
  };

  const userColumns = await columnsFor("users");
  if (!userColumns.includes("username_changed_at")) {
    await env.DB.prepare("ALTER TABLE users ADD COLUMN username_changed_at INTEGER").run();
  }

  const commentColumns = await columnsFor("comments");
  if (!commentColumns.includes("parent_id")) {
    await env.DB.prepare("ALTER TABLE comments ADD COLUMN parent_id TEXT").run();
  }

  schemaReady = true;
}

/* ---------- state ---------- */

async function buildState(env, user) {
  const [users, posts, comments, likes] = await Promise.all([
    env.DB.prepare(
      `SELECT u.id, u.username, u.name, u.bio, u.created_at AS createdAt,
              u.username_changed_at AS usernameChangedAt, (a.user_id IS NOT NULL) AS hasAvatar
         FROM users u LEFT JOIN avatars a ON a.user_id = u.id
        ORDER BY u.created_at`
    ).all(),
    env.DB.prepare(
      `SELECT id, user_id AS userId, caption, created_at AS createdAt, (image IS NOT NULL) AS hasImage
         FROM posts ORDER BY created_at DESC`
    ).all(),
    env.DB.prepare(
      `SELECT id, post_id AS postId, user_id AS userId, parent_id AS parentId, text, created_at AS createdAt
         FROM comments ORDER BY created_at`
    ).all(),
    env.DB.prepare("SELECT post_id AS postId, user_id AS userId FROM post_likes").all(),
  ]);

  const likeMap = {};
  for (const row of likes.results || []) {
    (likeMap[row.postId] = likeMap[row.postId] || []).push(row.userId);
  }

  return {
    user,
    users: (users.results || []).map((u) => ({
      id: u.id,
      username: u.username,
      name: u.name,
      bio: u.bio,
      createdAt: u.createdAt,
      usernameChangedAt: u.usernameChangedAt || null,
      avatarUrl: u.hasAvatar ? avatarUrlFor(u.id) : null,
      staff: isStaff(u),
    })),
    posts: (posts.results || []).map((p) => ({
      id: p.id,
      userId: p.userId,
      caption: p.caption,
      createdAt: p.createdAt,
      imageUrl: p.hasImage ? "/api/posts/" + encodeURIComponent(p.id) + "/image" : null,
    })),
    comments: comments.results || [],
    likes: likeMap,
  };
}

/* ---------- routes ---------- */

async function signup(request, env) {
  const body = await readJson(request);
  if (!body) return fail("Send the account details.");
  const username = String(body.username || "").trim().toLowerCase();
  const name = String(body.name || "").trim().slice(0, 40);
  const password = String(body.password || "");

  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    return fail("Use 3 to 20 letters, numbers or underscores for the username.");
  }
  if (isBlocked(username)) return fail("That username is not allowed.");
  if (name && isBlocked(name)) return fail("That display name is not allowed.");
  if (password.length < 6) return fail("Use a password with at least 6 characters.");

  const exists = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(username).first();
  if (exists) return fail("That username is taken.", 409);

  const id = crypto.randomUUID();
  const createdAt = Date.now();
  try {
    await env.DB.prepare(
      "INSERT INTO users (id, username, name, bio, password_hash, created_at) VALUES (?, ?, ?, '', ?, ?)"
    )
      .bind(id, username, name || username, await hashPassword(password), createdAt)
      .run();
  } catch (err) {
    console.error("signup insert failed", err && err.message, err && err.cause);
    if (/UNIQUE/i.test(String((err && err.message) || ""))) {
      return fail("That username is taken.", 409);
    }
    return fail("Could not create the account. Try again.", 500);
  }

  const cookie = await startSession(request, env, id);
  const user = {
    id,
    username,
    name: name || username,
    bio: "",
    createdAt,
    usernameChangedAt: null,
    avatarUrl: null,
    staff: isStaff({ username, name }),
  };
  return json({ user }, 200, { "set-cookie": cookie });
}

async function signin(request, env) {
  const body = await readJson(request);
  if (!body) return fail("Send the account details.");
  const username = String(body.username || "").trim().toLowerCase();
  const password = String(body.password || "");

  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.name, u.bio, u.password_hash AS passwordHash,
            u.created_at AS createdAt, u.username_changed_at AS usernameChangedAt,
            (a.user_id IS NOT NULL) AS hasAvatar
       FROM users u LEFT JOIN avatars a ON a.user_id = u.id
      WHERE u.username = ?`
  )
    .bind(username)
    .first();

  if (!row || !(await checkPassword(password, row.passwordHash))) {
    return fail("That username and password do not match.", 401);
  }

  const cookie = await startSession(request, env, row.id);
  const user = {
    id: row.id,
    username: row.username,
    name: row.name,
    bio: row.bio,
    createdAt: row.createdAt,
    usernameChangedAt: row.usernameChangedAt || null,
    avatarUrl: row.hasAvatar ? avatarUrlFor(row.id) : null,
    staff: isStaff(row),
  };
  return json({ user }, 200, { "set-cookie": cookie });
}

async function signout(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  }
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(request, "", 0) });
}

async function updateMe(request, env, user) {
  const body = await readJson(request);
  if (!body) return fail("Send the new details.");

  const name = String(body.name ?? user.name).trim().slice(0, 40) || user.username;
  const bio = String(body.bio ?? user.bio).trim().slice(0, 160);
  if (isBlocked(name)) return fail("That display name is not allowed.");

  let username = user.username;
  let usernameChangedAt = user.usernameChangedAt || null;
  if (body.username !== undefined && String(body.username).trim().toLowerCase() !== user.username) {
    const wanted = String(body.username || "").trim().toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(wanted)) {
      return fail("Use 3 to 20 letters, numbers or underscores for the username.");
    }
    if (isBlocked(wanted)) return fail("That username is not allowed.");
    if (usernameChangedAt) {
      const wait = usernameChangedAt + USERNAME_CHANGE_MS - Date.now();
      if (wait > 0) {
        const days = Math.ceil(wait / (24 * 60 * 60 * 1000));
        return fail(`You can change your username again in ${days} day${days === 1 ? "" : "s"}.`, 403);
      }
    }
    const taken = await env.DB.prepare("SELECT id FROM users WHERE username = ? AND id <> ?")
      .bind(wanted, user.id)
      .first();
    if (taken) return fail("That username is taken.", 409);
    username = wanted;
    usernameChangedAt = Date.now();
  }

  let avatarUrl = user.avatarUrl || null;
  if (body.avatar !== undefined) {
    if (body.avatar === null || body.avatar === "") {
      await env.DB.prepare("DELETE FROM avatars WHERE user_id = ?").bind(user.id).run();
      avatarUrl = null;
    } else {
      const image = String(body.avatar);
      if (!image.startsWith("data:image/")) return fail("That image format is not supported.");
      if (image.length > MAX_AVATAR_CHARS) return fail("That photo is too large. Use a smaller one.", 413);
      await env.DB.prepare(
        `INSERT INTO avatars (user_id, image, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET image = excluded.image, updated_at = excluded.updated_at`
      )
        .bind(user.id, image, Date.now())
        .run();
      avatarUrl = avatarUrlFor(user.id);
    }
  }

  await env.DB.prepare("UPDATE users SET name = ?, bio = ?, username = ?, username_changed_at = ? WHERE id = ?")
    .bind(name, bio, username, usernameChangedAt, user.id)
    .run();

  return json({
    user: { ...user, name, bio, username, usernameChangedAt, avatarUrl, staff: isStaff({ username, name }) },
  });
}

async function createPost(request, env, user) {
  const body = await readJson(request);
  if (!body) return fail("Send the post.");
  const caption = String(body.caption || "").trim().slice(0, 800);
  const image = typeof body.image === "string" && body.image ? body.image : null;

  if (!caption && !image) return fail("Add a photo or some text.");
  if (image) {
    if (!image.startsWith("data:image/")) return fail("That image format is not supported.");
    if (image.length > MAX_IMAGE_CHARS) return fail("That image is too large. Use a smaller one.", 413);
  }

  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO posts (id, user_id, caption, image, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, user.id, caption, image, Date.now())
    .run();
  return json({ id });
}

async function deletePost(env, user, id) {
  const post = await env.DB.prepare("SELECT user_id AS userId FROM posts WHERE id = ?").bind(id).first();
  if (!post) return fail("This post is not here anymore.", 404);
  if (post.userId !== user.id) return fail("You can only delete your own post.", 403);

  await env.DB.batch([
    env.DB.prepare("DELETE FROM comments WHERE post_id = ?").bind(id),
    env.DB.prepare("DELETE FROM post_likes WHERE post_id = ?").bind(id),
    env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(id),
  ]);
  return json({ ok: true });
}

async function postImage(env, id) {
  const row = await env.DB.prepare("SELECT image FROM posts WHERE id = ?").bind(id).first();
  if (!row || !row.image) return new Response("Not found", { status: 404 });
  return dataUrlResponse(row.image);
}

async function userAvatar(env, id) {
  const row = await env.DB.prepare("SELECT image FROM avatars WHERE user_id = ?").bind(id).first();
  if (!row || !row.image) return new Response("Not found", { status: 404 });
  return dataUrlResponse(row.image);
}

function dataUrlResponse(image) {
  const row = { image };
  const comma = row.image.indexOf(",");
  if (comma < 0) return new Response("Not found", { status: 404 });
  const type = /^data:([^;,]+)/.exec(row.image.slice(0, comma));
  let base64 = row.image.slice(comma + 1).replace(/[\s]+/g, "");
  if (base64.length % 4) base64 += "=".repeat(4 - (base64.length % 4));
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    headers: {
      "content-type": type ? type[1] : "image/jpeg",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}

async function toggleLike(env, user, postId) {
  const post = await env.DB.prepare("SELECT id FROM posts WHERE id = ?").bind(postId).first();
  if (!post) return fail("This post is not here anymore.", 404);

  const liked = await env.DB.prepare("SELECT 1 AS ok FROM post_likes WHERE post_id = ? AND user_id = ?")
    .bind(postId, user.id)
    .first();

  if (liked) {
    await env.DB.prepare("DELETE FROM post_likes WHERE post_id = ? AND user_id = ?").bind(postId, user.id).run();
  } else {
    await env.DB.prepare("INSERT INTO post_likes (post_id, user_id, created_at) VALUES (?, ?, ?)")
      .bind(postId, user.id, Date.now())
      .run();
  }
  return json({ liked: !liked });
}

async function addComment(request, env, user, postId) {
  const body = await readJson(request);
  const text = String(body?.text || "").trim().slice(0, 500);
  if (!text) return fail("Write a comment first.");

  const post = await env.DB.prepare("SELECT id FROM posts WHERE id = ?").bind(postId).first();
  if (!post) return fail("This post is not here anymore.", 404);

  let parentId = null;
  if (body?.parentId) {
    const parent = await env.DB.prepare("SELECT id, parent_id AS parentId FROM comments WHERE id = ? AND post_id = ?")
      .bind(String(body.parentId), postId)
      .first();
    if (!parent) return fail("That comment is not here anymore.", 404);
    parentId = parent.parentId || parent.id;
  }

  await env.DB.prepare(
    "INSERT INTO comments (id, post_id, user_id, parent_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(crypto.randomUUID(), postId, user.id, parentId, text, Date.now())
    .run();
  return json({ ok: true });
}

/* ---------- entry ---------- */

export async function onRequest(context) {
  const { request, env } = context;
  if (!env.DB) return fail("The database is not connected.", 500);

  let path = new URL(request.url).pathname.replace(/^\/api(?=\/|$)/, "");
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (!path) path = "/";
  const method = request.method.toUpperCase();

  try {
    await ensureSchema(env);

    if (path === "/signup" && method === "POST") return await signup(request, env);
    if (path === "/signin" && method === "POST") return await signin(request, env);
    if (path === "/signout" && method === "POST") return await signout(request, env);

    const user = await currentUser(request, env);

    if (path === "/state" && method === "GET") {
      if (!user) {
        return json({ user: null, users: [], posts: [], comments: [], likes: {} });
      }
      return json(await buildState(env, user));
    }

    const imageMatch = /^\/posts\/([^/]+)\/image$/.exec(path);
    if (imageMatch && method === "GET") return await postImage(env, decodeURIComponent(imageMatch[1]));

    const avatarMatch = /^\/users\/([^/]+)\/avatar$/.exec(path);
    if (avatarMatch && method === "GET") return await userAvatar(env, decodeURIComponent(avatarMatch[1]));

    if (path === "/posts" && method === "POST") {
      if (!user) return fail("Sign in first.", 401);
      return await createPost(request, env, user);
    }

    const postMatch = /^\/posts\/([^/]+)$/.exec(path);
    if (postMatch && method === "DELETE") {
      if (!user) return fail("Sign in first.", 401);
      return await deletePost(env, user, decodeURIComponent(postMatch[1]));
    }

    const likeMatch = /^\/posts\/([^/]+)\/like$/.exec(path);
    if (likeMatch && method === "POST") {
      if (!user) return fail("Sign in first.", 401);
      return await toggleLike(env, user, decodeURIComponent(likeMatch[1]));
    }

    const commentMatch = /^\/posts\/([^/]+)\/comments$/.exec(path);
    if (commentMatch && method === "POST") {
      if (!user) return fail("Sign in first.", 401);
      return await addComment(request, env, user, decodeURIComponent(commentMatch[1]));
    }

    if (path === "/me" && method === "PATCH") {
      if (!user) return fail("Sign in first.", 401);
      return await updateMe(request, env, user);
    }

    return fail("Not found.", 404);
  } catch (err) {
    console.error("api error", err);
    return fail("The server had a problem. Try again.", 500);
  }
}
