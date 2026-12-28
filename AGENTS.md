# AGENTS.md — Leafrown

Leafrown is a small social app. It is a static front end on Cloudflare Pages with
Pages Functions and a D1 database. Do not commit this file.

## Stack

- `index.html`, `200.html`, `landing.html`, `404.html` — page shells.
- `app.js` — the whole client app (vanilla JS, hash routes). No build step.
- `styles.css` — all styles. Theme tokens live at the top in `:root` and
  `html[data-theme="dark"]`.
- `functions/api/[[route]].js` — the JSON API (auth, posts, comments, likes,
  follows, friends, DMs, notifications, reports, admin, uploads).
- `functions/post/[[id]].js` — link preview page for Discord/Open Graph.
- `sw.js` — service worker shell cache.
- `schema.sql`, `migrations/` — D1 schema.
- `fonts/`, `sample-posts/` — local assets.

## Versioning (required on every visible change)

Bump the version in all of these places:

- `index.html`, `200.html`, `landing.html`, `404.html`: every `?v=NNNN` link.
- `manifest.webmanifest`: icon `?v=NNNN`.
- `sw.js`: `CACHE = "leafrown-shell-vNNNN"` and `?v=NNNN` in `SHELL`.
- `app.js`: `APP_VERSION = "NN.NN"` (for example `1467` -> `"14.67"`).
- `index.html`/`landing.html` inline boot colors use the same light/dark
  background tokens as the theme.

The service worker is network-first, then cache. Old caches are deleted on
activate. Never cache `/api/` or `/post/` responses.

## Security rules (keep these)

- IP addresses and last-IP data are shown only to `@archshapes`. Staff without
  that name must not get IP data from any endpoint.
- Server-side checks are the source of truth: auth, ownership, bans, reports,
  captcha (Turnstile), rate limits, upload limits and MIME checks live in
  `functions/api/[[route]].js`. Never trust client input.
- HTML comes from `el()` + `textContent`. Do not put user text in `innerHTML`.
- Link previews censor blocked words the same way as the app
  (`functions/post/[[id]].js`).
- Verified names: `bjeoui`, `leafrown`, `absolutenews`.
- Staff names: `archshapes`, `zolgomoth`, `nobubble`.
- Staff get the double-hammer badge only. There is no general verified badge on staff.
- The `@leafrown` brand account can post as the brand.

## UI conventions

- Flat and quiet: posts and cards sit on the page with hairlines, not boxes.
  Only floating panels (modals, menus, previews) get shadows.
- One accent color (warm orange). Use the theme tokens (`--bg`, `--surface`,
  `--text`, `--accent`, `--accent-ink`, `--halo`, `--border`, ...). Do not add
  hardcoded colors. `--accent-ink` is white in light mode and dark in dark mode,
  so white-on-accent rules must use `var(--accent-ink)`.
- Type: Cormorant Garamond for brand, page titles and text-only post text;
  Plus Jakarta Sans (default), Geist/Lexend (user font choice) for UI; Brass Mono for small labels and
  numbers.
- Motion: short, soft and calm. Use `--ease`. Every animation must be turned off
  under `prefers-reduced-motion: reduce`.
- Loading: no grey skeleton placeholders. Use the leaf spinner (`.boot-spinner`)
  for first boot and landing, button spinners for form submits, and the thin top
  progress bar (`html.is-loading`) for background refreshes.
- Buttons always show pointer cursor, hover lift and press scale.
- The landing page is the first screen for new logged-out visitors; it is always
  open at `/landing`. Signed-in staff can view it too.

## Editing rules

- Read the existing file first. The CSS has many appended override layers from
  older fixes. Prefer editing the token values or the latest layer over
  duplicating selectors.
- Keep functions small and named. Comments say why, in plain English.
- Do not add frameworks, build tools or npm packages. The site ships as static
  files plus Pages Functions.
- API replies are JSON with `{ error }` on failure. Use `fail(...)`.
- Do not leave debug logs, dead functions or temporary scripts in the repo.

## Checks

- `node --check app.js`
- `node --check sw.js`
- `node --check 'functions/api/[[route]].js'`
- `node --check 'functions/post/[[id]].js'`
- For UI changes, open the live or preview site, check both light and dark
  themes, mobile width (<= 640px) and desktop width, and read the console.

## Deploy

- Cloudflare Pages builds from `main`. Pushing to `main` deploys after about
  1–2 minutes. Verify with:
  `curl -sS -m 20 https://leafrown.pages.dev/ | grep -o 'v=[0-9]*' | sort -u`
- Do not commit or push `AGENTS.md`, `.env*`, `.wrangler/`, `shot-*.png`,
  `scripts/` scratch files or `node_modules/`.
