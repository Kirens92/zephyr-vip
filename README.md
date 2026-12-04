# ZEPHYR.VIP

Streamer site with a monthly leaderboard, giveaways with Kick sign-in, a "one win per month" rule and provably fair draws.

## Structure

- `server.js`: HTTP server, API, SQLite, Kick OAuth and page templates.
- `views/`: pages (`home`, `leaderboard`, `giveaways`, `partners`, `winners`, `fair-play`, `faq`, `verify`, `terms`, `privacy`, `admin`). Shared layout lives in `views/partials/` (`head`, `header`, `footer`, `elig`) and is inserted with `<!--#include name-->`. The brand name is `{{BRAND}}`.
- `public/`: `styles.css` (site theme), `admin.css` (admin panel), `app.js`, `verify.js`, `admin.js`, icons (`icons.svg`), graphics (`img/`) and fonts (`fonts/`, Inter and Space Grotesk, OFL license).

## Run locally

```bash
node --no-warnings server.js     # requires Node >= 22.5, no npm dependencies
```

- Site: http://localhost:3000
- Admin panel: http://localhost:3000/admin (dev token: `admin`)
- Without Kick keys a test sign-in and demo data are available (only outside `NODE_ENV=production`).

## Production

1. Copy `.env.example` to `.env` and fill it in.
2. Create an app at https://dev.kick.com, set the Redirect URI to `BASE_URL/auth/kick/callback` and the scope to `user:read`.
3. Set `KICK_CLIENT_ID`, `KICK_CLIENT_SECRET`, a strong `ADMIN_TOKEN`, `BASE_URL` (https) and `NODE_ENV=production`.
4. Run behind a reverse proxy with HTTPS (Caddy/Nginx). The SQLite database lives in `data/` (back it up).

## Deploy on Coolify

1. **Project → New Resource → Public/Private Repository** (for a private repo add a GitHub App or Deploy Key), pick `Kirens92/zephyr-vip`, branch `main`.
2. **Build Pack: Dockerfile**. **Ports Exposes: `3000`**.
3. **Domains:** enter `https://your-domain.vip` (Coolify issues a Let's Encrypt certificate).
4. **Environment Variables** (Runtime):
   `NODE_ENV=production`, `BASE_URL=https://your-domain.vip`, `KICK_CLIENT_ID`, `KICK_CLIENT_SECRET`, `ADMIN_TOKEN` (e.g. `openssl rand -hex 32`), optionally `BRAND_NAME`, `KICK_CHANNEL`, `SITE_TIMEZONE`.
5. **Persistent Storage:** add a Volume Mount with destination path `/app/data` (SQLite database and uploaded logos). Without it the data disappears on every deploy.
6. **Deploy.** After it starts, open `/admin` and sign in with the token.
7. In the Kick developer portal (dev.kick.com) set the Redirect URI to `https://your-domain.vip/auth/kick/callback`.

Run the app as a **single replica** (SQLite, in-memory rate limits).

## Rules

- Entry: signed-in Kick users only, once per giveaway.
- Limit: anyone who won in a given month (in the site time zone, default Europe/Warsaw) cannot enter or win again. Checked on entry and again at draw time.
- Draw (automatic after `ends_at` or manual from the admin panel):
  1. `SHA256(seed)` is published when the giveaway is created.
  2. Eligible entrants are sorted by Kick ID, `entries_hash = SHA256(id1,id2,...)`.
  3. `HMAC_SHA256(seed, "<giveaway id>:<entries_hash>")`, index = value mod N.
  4. After the draw the seed is public. The page `/verify/<id>` recomputes everything in the browser.

## Leaderboard

Kick does not provide casino wagering data. Enter it in the admin panel (or connect a casino partner API through `PUT /api/admin/leaderboard`).
