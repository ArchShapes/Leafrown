// Leafrown — a small social app.
// Accounts and posts live in this browser for now (localStorage).
// Every read/write goes through the helpers below, so a real API can replace them later.

const STORAGE_KEY = "leafrown.v1";

let data = loadData();
let authMode = "in";
let authError = "";
let editingProfile = false;
let draft = { image: null, caption: "" };
const openedComments = new Set();

/* ---------- storage ---------- */

function loadData() {
  let raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch (err) {
    raw = null;
  }
  const next = raw && typeof raw === "object" ? raw : {};
  return {
    users: Array.isArray(next.users) ? next.users : [],
    posts: Array.isArray(next.posts) ? next.posts : [],
    comments: Array.isArray(next.comments) ? next.comments : [],
    likes: next.likes && typeof next.likes === "object" ? next.likes : {},
    sessionId: next.sessionId || null,
  };
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch (err) {
    toast("Browser storage is full. Use a smaller image, or delete a post.");
    return false;
  }
}

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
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

const ICON_PATHS = {
  home: '<path d="M4 10.6 12 4l8 6.6V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M4.8 20.5a7.2 7.2 0 0 1 14.4 0"/>',
  heart:
    '<path d="M20.3 7.9c0 4.8-5.2 8.4-8.3 10.6C8.9 16.3 3.7 12.7 3.7 7.9a4.4 4.4 0 0 1 8.3-2 4.4 4.4 0 0 1 8.3 2z"/>',
  comment: '<path d="M20.5 11.7a7.8 7.8 0 0 1-8.2 7.5 9 9 0 0 1-2.4-.3L4.5 20.5l1.3-4.4A7.6 7.6 0 0 1 4 11.7a8 8 0 0 1 8.2-7.4 8 8 0 0 1 8.3 7.4z"/>',
};

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  svg.innerHTML = ICON_PATHS[name] || "";
  return svg;
}

const AVATAR_COLORS = ["#8a6f4d", "#6b7f6e", "#8a5f5a", "#607a86", "#7a6a8a", "#8a7d4e", "#5f6f63"];

function colorFor(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function avatar(user, extraClass = "") {
  const initial = (user.name || user.username || "?").trim().charAt(0).toUpperCase();
  const node = el("span", { class: "avatar " + extraClass, "aria-hidden": "true" }, initial);
  node.style.background = colorFor(user.username || "leafrown");
  return node;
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

function me() {
  return data.users.find((u) => u.id === data.sessionId) || null;
}

function userById(id) {
  return data.users.find((u) => u.id === id) || null;
}

function postById(id) {
  return data.posts.find((p) => p.id === id) || null;
}

let toastTimer = 0;
function toast(message) {
  document.querySelector(".toast")?.remove();
  const node = el("div", { class: "toast", role: "status", text: message });
  document.body.append(node);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 3400);
}

async function hashPassword(password) {
  if (!window.crypto?.subtle) return "plain:" + password;
  const bytes = new TextEncoder().encode("leafrown::" + password);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function go(href) {
  if (location.hash === href) render();
  else location.hash = href;
}

/* ---------- routing ---------- */

function route() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [name, rest] = raw.split("/");
  if (name === "create") return { name: "create" };
  if (name === "post" && rest) return { name: "post", id: decodeURIComponent(rest) };
  if (name === "u" && rest) return { name: "profile", username: decodeURIComponent(rest) };
  return { name: "home" };
}

/* ---------- auth ---------- */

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
        {},
        el("label", { class: "label", for: "auth-name", text: "Display name" }),
        el("input", {
          class: "field",
          id: "auth-name",
          name: "name",
          autocomplete: "name",
          placeholder: "Your name (optional)",
          maxlength: "40",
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

  if (authError) form.append(el("p", { class: "err", role: "alert", text: authError }));

  form.append(el("button", { class: "btn primary block", type: "submit", text: isIn ? "Sign in" : "Create account" }));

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
            render();
          },
        })
      )
    )
  );
}

async function submitAuth(form, isIn) {
  const username = form.elements.username.value.trim().toLowerCase();
  const password = form.elements.password.value;
  const name = isIn ? "" : form.elements.name.value.trim();
  const fail = (message) => {
    authError = message;
    render();
  };

  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    return fail("Use 3 to 20 letters, numbers or underscores for the username.");
  }
  if (password.length < 6) return fail("Use a password with at least 6 characters.");

  if (isIn) {
    const hash = await hashPassword(password);
    const user = data.users.find((u) => u.username === username && u.passwordHash === hash);
    if (!user) return fail("That username and password do not match.");
    data.sessionId = user.id;
    save();
    authError = "";
    go("#/home");
    return;
  }

  if (data.users.some((u) => u.username === username)) return fail("That username is taken.");
  const user = {
    id: uid(),
    username,
    name: name || username,
    bio: "",
    passwordHash: await hashPassword(password),
    createdAt: Date.now(),
  };
  data.users.push(user);
  data.sessionId = user.id;
  if (!save()) {
    data.users = data.users.filter((u) => u.id !== user.id);
    data.sessionId = null;
    return fail("Could not save the account in this browser.");
  }
  authError = "";
  draft = { image: null, caption: "" };
  go("#/home");
}

function signOut() {
  data.sessionId = null;
  save();
  authMode = "in";
  authError = "";
  editingProfile = false;
  openedComments.clear();
  go("#/home");
  render();
}

/* ---------- posts ---------- */

function toggleLike(postId) {
  const user = me();
  if (!user) return;
  const likes = data.likes[postId] || [];
  const index = likes.indexOf(user.id);
  if (index >= 0) likes.splice(index, 1);
  else likes.push(user.id);
  if (likes.length) data.likes[postId] = likes;
  else delete data.likes[postId];
  save();
  render();
}

function addComment(postId, text) {
  const user = me();
  const body = text.trim();
  if (!user || !body) return;
  data.comments.push({ id: uid(), postId, userId: user.id, text: body.slice(0, 500), createdAt: Date.now() });
  openedComments.add(postId);
  save();
  render();
}

function deletePost(postId) {
  const post = postById(postId);
  const user = me();
  if (!post || !user || post.userId !== user.id) return;
  if (!confirm("Delete this post? This cannot be undone.")) return;
  data.posts = data.posts.filter((p) => p.id !== postId);
  data.comments = data.comments.filter((c) => c.postId !== postId);
  delete data.likes[postId];
  openedComments.delete(postId);
  save();
  toast("Post deleted.");
  go("#/home");
  render();
}

function toggleComments(postId) {
  if (openedComments.has(postId)) openedComments.delete(postId);
  else openedComments.add(postId);
  render();
}

function postCard(post, viewer, alwaysOpen = false) {
  const author = userById(post.userId);
  if (!author) return el("div");
  const likes = data.likes[post.id] || [];
  const liked = likes.includes(viewer.id);
  const comments = data.comments
    .filter((c) => c.postId === post.id)
    .sort((a, b) => a.createdAt - b.createdAt);
  const showComments = alwaysOpen || openedComments.has(post.id);

  const card = el("article", { class: "post" });

  card.append(
    el(
      "div",
      { class: "post-head" },
      el("a", { href: "#/u/" + encodeURIComponent(author.username), "aria-label": author.username }, avatar(author)),
      el(
        "div",
        { class: "post-head-text" },
        el("a", { class: "who", href: "#/u/" + encodeURIComponent(author.username), text: author.username }),
        el(
          "div",
          { class: "sub", title: fullDate(post.createdAt) },
          author.name !== author.username ? author.name + " · " + timeAgo(post.createdAt) : timeAgo(post.createdAt)
        )
      )
    )
  );

  if (post.caption) {
    card.append(el("div", { class: "post-body" }, el("p", { class: "post-text", text: post.caption })));
  }

  if (post.image) {
    card.append(
      el(
        "a",
        { class: "post-img-link", href: "#/post/" + encodeURIComponent(post.id) },
        el("img", { class: "post-img", src: post.image, alt: post.caption || "Post image", loading: "lazy" })
      )
    );
  }

  const actions = el(
    "div",
    { class: "post-actions" },
    el(
      "button",
      {
        class: "act" + (liked ? " liked" : ""),
        type: "button",
        "aria-pressed": liked ? "true" : "false",
        onclick: () => toggleLike(post.id),
      },
      icon("heart"),
      el("span", { text: likes.length ? String(likes.length) : "Like" })
    ),
    el(
      "button",
      { class: "act", type: "button", onclick: () => toggleComments(post.id) },
      icon("comment"),
      el("span", { text: comments.length ? String(comments.length) : "Comment" })
    )
  );

  if (post.userId === viewer.id) {
    actions.append(
      el("button", {
        class: "act spacer",
        type: "button",
        text: "Delete",
        onclick: () => deletePost(post.id),
      })
    );
  }

  card.append(actions);

  if (showComments) {
    const box = el("div", { class: "comments" });
    if (comments.length) {
      for (const comment of comments) {
        const commenter = userById(comment.userId);
        if (!commenter) continue;
        box.append(
          el(
            "div",
            { class: "comment" },
            el("a", { class: "who", href: "#/u/" + encodeURIComponent(commenter.username), text: commenter.username }),
            el("span", { text: comment.text })
          )
        );
      }
    } else {
      box.append(el("div", { class: "comment muted", text: "No comments yet." }));
    }

    const input = el("input", {
      class: "field",
      placeholder: "Add a comment…",
      maxlength: "500",
      "aria-label": "Write a comment",
    });
    box.append(
      el(
        "form",
        {
          class: "comment-form",
          onsubmit: (event) => {
            event.preventDefault();
            addComment(post.id, input.value);
            input.value = "";
          },
        },
        input,
        el("button", { class: "btn", type: "submit", text: "Send" })
      )
    );
    card.append(box);
  }

  return card;
}

/* ---------- views ---------- */

function homeView(user) {
  const wrap = el("div");
  wrap.append(el("div", { class: "page-head" }, el("h1", { text: "Home" })));
  wrap.append(
    el(
      "a",
      { class: "card composer", href: "#/create" },
      avatar(user),
      el("span", { class: "composer-hint", text: "Share something…" })
    )
  );

  const posts = [...data.posts].sort((a, b) => b.createdAt - a.createdAt);
  if (!posts.length) {
    const empty = el(
      "div",
      { class: "empty" },
      el("p", { text: "No posts yet." }),
      el("a", { class: "btn primary", href: "#/create", text: "Create the first post" })
    );
    wrap.append(empty);
  } else {
    for (const post of posts) wrap.append(postCard(post, user));
  }
  return wrap;
}

function postView(user, id) {
  const post = postById(id);
  if (!post) return notFound("This post is not here anymore.");
  return el(
    "div",
    {},
    el("a", { class: "back", href: "#/home", text: "← Back to home" }),
    postCard(post, user, true)
  );
}

function profileView(viewer, username) {
  const user = data.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (!user) return notFound("No account with that name.");

  const own = user.id === viewer.id;
  const posts = data.posts.filter((p) => p.userId === user.id).sort((a, b) => b.createdAt - a.createdAt);
  const joined = new Date(user.createdAt).toLocaleDateString(undefined, { month: "long", year: "numeric" });

  const wrap = el("div");
  wrap.append(
    el(
      "div",
      { class: "profile-head" },
      avatar(user, "lg"),
      el(
        "div",
        { class: "profile-meta" },
        el("div", { class: "profile-name", text: user.name }),
        el("div", { class: "profile-user", text: "@" + user.username }),
        user.bio ? el("p", { class: "profile-bio", text: user.bio }) : null,
        el("div", {
          class: "profile-stats",
          text: posts.length + (posts.length === 1 ? " post" : " posts") + " · joined " + joined,
        }),
        own
          ? el(
              "div",
              { class: "profile-actions" },
              el("button", {
                class: "btn",
                type: "button",
                text: editingProfile ? "Close editor" : "Edit profile",
                onclick: () => {
                  editingProfile = !editingProfile;
                  render();
                },
              }),
              el("button", { class: "btn", type: "button", text: "Sign out", onclick: signOut })
            )
          : null
      )
    )
  );

  if (own && editingProfile) wrap.append(editProfileForm(user));

  if (!posts.length) {
    wrap.append(
      el(
        "div",
        { class: "empty" },
        el("p", { text: own ? "You have not posted yet." : "No posts yet." }),
        own ? el("a", { class: "btn primary", href: "#/create", text: "Create a post" }) : null
      )
    );
    return wrap;
  }

  wrap.append(el("h2", { class: "section-title", text: "Posts" }));
  const grid = el("div", { class: "grid" });
  for (const post of posts) {
    const tile = el("a", { class: "tile" + (post.image ? "" : " text"), href: "#/post/" + encodeURIComponent(post.id) });
    if (post.image) tile.append(el("img", { src: post.image, alt: post.caption || "Post image", loading: "lazy" }));
    else tile.append(el("span", { text: post.caption }));
    grid.append(tile);
  }
  wrap.append(grid);
  return wrap;
}

function editProfileForm(user) {
  const form = el("form", { class: "card edit-form" });
  form.append(
    el(
      "div",
      {},
      el("label", { class: "label", for: "edit-name", text: "Display name" }),
      el("input", { class: "field", id: "edit-name", name: "name", maxlength: "40", value: user.name })
    ),
    el(
      "div",
      {},
      el("label", { class: "label", for: "edit-bio", text: "Bio" }),
      el("textarea", { class: "field", id: "edit-bio", name: "bio", maxlength: "160", placeholder: "A short bio" }, user.bio || "")
    ),
    el(
      "div",
      { class: "create-foot" },
      el("span", { class: "notice", text: "Change the name and bio on your profile." }),
      el("button", { class: "btn primary", type: "submit", text: "Save" })
    )
  );

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    user.name = name || user.username;
    user.bio = form.elements.bio.value.trim();
    save();
    editingProfile = false;
    toast("Profile saved.");
    render();
  });

  return form;
}

function createView(user) {
  const wrap = el("div");
  wrap.append(el("div", { class: "page-head" }, el("h1", { text: "New post" })));

  const card = el("div", { class: "card create-card" });
  const fileInput = el("input", {
    type: "file",
    accept: "image/*",
    class: "hidden-input",
    "aria-label": "Choose an image",
    onchange: async (event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (!file) return;
      try {
        draft.image = await imageToDataUrl(file);
        render();
      } catch (err) {
        toast(err.message || "That image could not be opened.");
      }
    },
  });

  if (draft.image) {
    card.append(
      el(
        "div",
        { class: "preview-wrap" },
        el("img", { src: draft.image, alt: "Post image preview" }),
        el("button", {
          class: "preview-x",
          type: "button",
          "aria-label": "Remove image",
          text: "×",
          onclick: () => {
            draft.image = null;
            render();
          },
        })
      )
    );
  } else {
    card.append(
      el("button", {
        class: "drop",
        type: "button",
        text: "Choose a photo",
        onclick: () => fileInput.click(),
      })
    );
  }

  card.append(
    el(
      "div",
      {},
      el("label", { class: "label", for: "caption", text: "Caption" }),
      el(
        "textarea",
        {
          class: "field",
          id: "caption",
          maxlength: "800",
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

  card.append(fileInput);

  const submit = el("button", { class: "btn primary", type: "submit", text: "Post" });
  const syncButton = () => {
    submit.disabled = !draft.image && !draft.caption.trim();
  };
  syncButton();

  const form = el(
    "form",
    { class: "create-form" },
    card,
    el(
      "div",
      { class: "create-foot" },
      el("a", { class: "link-btn", href: "#/home", text: "Cancel" }),
      submit
    )
  );

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const caption = draft.caption.trim();
    if (!draft.image && !caption) return;
    const post = {
      id: uid(),
      userId: user.id,
      caption,
      image: draft.image,
      createdAt: Date.now(),
    };
    data.posts.push(post);
    if (!save()) {
      data.posts = data.posts.filter((p) => p.id !== post.id);
      return;
    }
    draft = { image: null, caption: "" };
    toast("Posted.");
    go("#/home");
    render();
  });

  wrap.append(form);
  return wrap;
}

function notFound(message) {
  return el(
    "div",
    {},
    el("a", { class: "back", href: "#/home", text: "← Back to home" }),
    el("div", { class: "empty" }, el("p", { text: message }))
  );
}

/* ---------- sidebar ---------- */

function sidebar(user) {
  const current = route();
  const items = [
    { href: "#/home", label: "Home", name: "home", active: current.name === "home" },
    { href: "#/create", label: "Create", name: "plus", active: current.name === "create" },
    {
      href: "#/u/" + encodeURIComponent(user.username),
      label: "Profile",
      name: "user",
      active:
        current.name === "profile" &&
        String(current.username).toLowerCase() === user.username.toLowerCase(),
    },
  ];

  const nav = el("nav", { class: "nav", "aria-label": "Main" });
  for (const item of items) {
    nav.append(
      el(
        "a",
        {
          href: item.href,
          class: "navlink" + (item.active ? " active" : ""),
          "aria-current": item.active ? "page" : null,
        },
        icon(item.name),
        el("span", { text: item.label })
      )
    );
  }

  return el(
    "aside",
    { class: "side" },
    el("a", { class: "brand", href: "#/home", text: "Leafrown" }),
    nav,
    el(
      "div",
      { class: "side-foot" },
      el(
        "a",
        { class: "me-row", href: "#/u/" + encodeURIComponent(user.username) },
        avatar(user, "sm"),
        el("span", { class: "me-name" }, user.name, el("small", { text: "@" + user.username }))
      ),
      el("button", { class: "navlink", type: "button", text: "Sign out", onclick: signOut })
    )
  );
}

/* ---------- images ---------- */

function imageToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith("image/")) {
      reject(new Error("Choose an image file."));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const maxSide = 1400;
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const width = Math.max(1, Math.round(img.width * scale));
      const height = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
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

function viewFor(user) {
  const current = route();
  if (current.name === "create") return createView(user);
  if (current.name === "post") return postView(user, current.id);
  if (current.name === "profile") return profileView(user, current.username);
  return homeView(user);
}

function render() {
  data = loadData();
  app.replaceChildren();
  const user = me();
  if (!user) {
    app.append(authView());
    return;
  }
  const current = route();
  if (current.name !== "profile") editingProfile = false;
  app.append(el("div", { class: "shell" }, sidebar(user), el("main", { class: "main" }, viewFor(user))));
}

window.addEventListener("hashchange", () => {
  if (me()) editingProfile = false;
  render();
  window.scrollTo({ top: 0 });
});

render();
