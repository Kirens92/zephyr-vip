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

### Release checks

- Run `npm test` before deployment. The checks use a temporary SQLite database and a local Kick API stand-in.
- Before updating Coolify, create a database backup from **Admin → Team & security → Back up now**. Store it off-server with encryption, along with a separate copy of the uploads. Keep the existing app secrets available for restore.
- Verify a downloaded database on a separate instance with its own data directory. After deployment, check `/healthz`, complete a Kick sign-in and confirm an existing draw on its verification page.

## Kick channel integration (follows and points)

**Streamer PRO** is available at `/streamer/dashboard`. Sign in through the admin panel first. Stream team accounts can view the dashboard. The owner can configure seven Browser Sources at `/streamer/overlays`. Use the generated read-only URL in OBS and copy it while the browser session that created it is still open. Saving appearance applies on the next refresh without changing that URL. Rotating or revoking a source invalidates the previous URL. Existing `/overlay?o=…` sources keep their original layout.

Use **Admin → Campaigns** to publish offers, add codes and schedule visibility. For attribution, configure the partner’s click ID parameter in **Casinos & sync** and have its postback return the same ID. The campaign report groups by clicks in the selected period and separates postbacks without a matching click. Registration rate counts each click with a registration once. Commission totals in **Statistics** use commission postbacks and remain separate by currency.

**Admin PRO** adds the **Users**, **Reports**, **Roles & permissions**, and **Monitoring & audit** tabs. Only owners can change staff access or read the audit and monitoring panels. Existing moderators start with the standard permissions. Changes to a staff role or grant revoke that account’s admin sessions. Monitoring uses a rolling in-process API window, which starts again after a restart.

Kick's public API has **no endpoint to check whether a user follows a channel and none that exposes a viewer's channel points**. This project therefore uses Kick **webhooks**:

- `channel.followed` fills the follower list that giveaways with "must follow the channel" check against.
- `chat.message.sent`, `channel.subscription.*` and `kicks.gifted` award **site points** (editable rules in the admin panel). These points are tracked by this site and are separate from Kick's own channel points. You can import balances from a chat bot as CSV or adjust them by hand.
- Kick sends no "unfollow" event and cannot list existing followers. Paste the usernames of people who already followed (Admin → Channel & points → Followers) and the list stays current from then on.

Setup (Admin → Channel & points):

1. In the Kick developer portal enable **webhooks** for your app and set the webhook URL to `BASE_URL/webhooks/kick`.
2. Make sure `BASE_URL/auth/kick/callback` is a redirect URI of the app.
3. Click **Connect channel** and sign in with the **streamer account** (scopes: `user:read channel:read events:subscribe`). The app subscribes to the events itself.

Webhook requests are verified with Kick's public RSA key (fetched from Kick and cached), checked for freshness and deduplicated by message ID. Channel tokens are stored encrypted (AES-256-GCM, key derived from `SECRET_KEY`, or `ADMIN_TOKEN` if unset).

## Casino wager sync

Every casino affiliate API is different, so sync is configured per casino (Admin → Casinos & sync → Wager sync) instead of being hard-coded:

- **API URL** with placeholders such as `{month_start}`, `{month_end}`, `{start_ms}`, `{end_ms}`, optional **headers** (API key, stored encrypted and never shown again), and the JSON path of the list, the username field and the wager field. A multiplier handles APIs that return cents.
- **Test** fetches and parses without saving, then **Save** and enable automatic refresh (5 to 1440 minutes).
- No API? Paste a CSV (`username, wagered`) per casino or use the manual source.
- The combined leaderboard sums all casinos. The same username at several casinos counts as one player, and viewers can link their casino accounts to their Kick account (approved by an admin) for exact matching.
- Finished months are archived automatically after one last sync, and can be re-archived or exported as CSV.
- In production, sync URLs that resolve to private or local addresses are blocked (set `SYNC_ALLOW_PRIVATE=1` to allow them).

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

## Feature overview (v3)

- **Kick**: live status/embed, Discord/Telegram notifications, chat keyword giveaways, chat bot, channel-reward → points, supporters ranking, ban-sync blocklist, OBS overlays (`/overlay?o=leaderboard|giveaway|winner|hunt|live|points`).
- **Community**: points shop, bonus hunts + big wins, predictions (points only, never money), VIP tiers/badges, weighted giveaway entries, referral program.
- **Casinos**: review pages (`/casino/<id>`), weekly/monthly/custom leaderboard periods, wager sync per casino, postback conversion tracking, geo-targeting.
- **Trust/ops**: prize-claim workflow, provable re-rolls, entry review (multi-account detection), admin accounts (owner/mod) with 2FA, audit log, backups, `/healthz`, 18+ gate, reality check, responsible-gambling page.

### Setup notes
- Optional `SECRET_KEY` encrypts stored secrets (falls back to `ADMIN_TOKEN`).
- New OAuth scopes were added (`chat:write kicks:read channel:rewards:read`): reconnect the channel in Admin after upgrading.
- Kick has no follower lookup or unfollow event: follows come from the `channel.followed` webhook; import existing followers in Admin.
- Geo-targeting needs a country header from your CDN/proxy (e.g. `CF-IPCountry`).
- Features were tested against mocked Kick/casino APIs only. Have gambling-promotion rules and GDPR reviewed for your audience.

### Slot covers and the "now playing" overlay
Admin → Hunts has a Providers and Slots catalog (logo, cover, RTP, volatility, max win). Hunt entries are matched to a slot by name; without a cover an original generated one is shown. The hunt page shows the current slot, the next slots and covers in the table. Overlays: `/overlay?o=hunt` (full tracker with covers) and `/overlay?o=slot` (current slot only). The first unopened bonus counts as "now playing" unless you pick another with "Set as now playing".
