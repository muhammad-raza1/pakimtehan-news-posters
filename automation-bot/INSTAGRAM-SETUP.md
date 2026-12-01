# TPF Instagram auto-posting: setup guide

What you get: posters are rendered → stored in the `tpf-editor` Worker with a caption and hashtags →
you approve them in **TPF Studio → Instagram** → "Post to Instagram now" publishes through the official
Instagram API (no password bot, $0). Nothing is posted without an admin click.

You need 4 things: **(A)** an Instagram Professional account, **(B)** a Meta app + Instagram token,
**(C)** the Worker deployed on Cloudflare, **(D)** the secrets in the right places.

---

## A. Instagram account (5 min, on the phone)

1. Instagram app → profile → ☰ → **Settings and activity → Account type and tools → Switch to professional account**.
2. Choose **Creator** or **Business** (either works). No Facebook Page is needed.
3. Note the username (e.g. `theprimefeed`).

## B. Meta app and a never-expiring token (developer, once, ~20 min)

The client needs **only Instagram** (no Facebook account, no Facebook Page). The developer uses their own
Facebook account. Meta changed the flow in late 2026: new apps get "API setup with **Unified login**"
(the old "Instagram login" setup is no longer offered), which needs a business portfolio. Tested 1 Dec 2026.

1. developers.facebook.com → **My Apps → Create app** → filter **Content management** → tick
   **"Manage messaging & content on Instagram"** → no business portfolio yet → name (e.g. `Auto Posting`) → Create.
   Leave the app **Unpublished** (no App Review needed).
2. Customize the use case → **API setup with Unified login** → **+ Business portfolio** → create one
   (e.g. `TPF`) → **Verify Later** (verification is not needed for posting to your own account).
3. business.facebook.com/settings (portfolio TPF) → **Instagram profiles → Add** → log in with the
   Instagram account (the client types his own password once) → Done (leave "add to People" off).
4. **Users → System users → Add** → `tpf-poster-agent`, role **Admin** → **Assign assets**:
   - Apps → the app → **Manage app** (full access)
   - Instagram accounts → the account → **Content** (+ Insights)
5. System user → **Generate token** → app → expiry **Never** → permissions `instagram_basic` +
   `instagram_content_publish` → Generate. Put it straight into the Worker (C.3); never paste it in chat or files.
6. Instagram account id (not secret): with the token in a shell variable,
   `curl "https://graph.facebook.com/v24.0/<system-user-id>/assigned_instagram_accounts?access_token=$IGT"`
   (system user id = the ID shown under its name). TPF test account `@voxael_` = `17841471499725991`.
7. Check: `curl "https://graph.facebook.com/v24.0/<ig-id>/content_publishing_limit?fields=quota_usage,config&access_token=$IGT"`
   → `quota_total: 100`.

The token **never expires**. Only revoke/regenerate it if it leaks (System user → Revoke tokens) or the client
removes the account from the portfolio.

Limits: 100 API posts per 24 h (shown in the dashboard), caption ≤ 2,200 chars, ≤ 30 hashtags (we use 8–12).

## C. Cloudflare Worker `tpf-editor` (10 min, in this repo)

Instagram downloads the poster from a **public https URL**, so the Worker must be deployed (localhost
does not work for a real post; local tests use dry-run mode).

```bash
cd editor
wrangler d1 create tpf-editor                 # copy the database_id it prints
wrangler r2 bucket create tpf-editor-uploads
```
1. Paste the `database_id` into `editor/wrangler.toml` (replace the `0000…` placeholder).
2. `[vars]` already has `DEV_SKIP_DISPATCH = "1"`: until the hourly Action `tpf-hourly.yml` exists the cron
   does not call GitHub; it only refreshes the Instagram token.
3. Secrets (each command asks for the value; nothing is written to files):
   ```bash
   wrangler secret put EDITOR_PASSWORD     # TPF Studio login password (you choose)
   wrangler secret put SESSION_SECRET      # openssl rand -hex 32
   wrangler secret put TPF_API_TOKEN       # openssl rand -hex 24  (pipeline uploads posters with it)
   wrangler secret put IG_ACCESS_TOKEN     # the system-user token from B.5
   ```
4. `wrangler deploy` → note the URL, e.g. `https://tpf-editor.<your-subdomain>.workers.dev`.
5. In `[vars]` set `PUBLIC_BASE_URL` (that URL), `IG_GRAPH_BASE = "https://graph.facebook.com"` and
   `IG_USER_ID` (from B.6), then `wrangler deploy` again. With graph.facebook.com the Worker treats the token as
   a never-expiring system-user token (no refresh).
6. Open the URL → log in → **Instagram** tab: the chip must show `@yourusername · 0/100 posts today`.

## D. Where each secret lives

| Value | Where it comes from | Where it goes |
|---|---|---|
| `IG_ACCESS_TOKEN` | Business settings → System users → Generate token (Never) | Worker secret only |
| `IG_USER_ID` | `assigned_instagram_accounts` (B.6) | `wrangler.toml` `[vars]` (not secret) |
| `EDITOR_PASSWORD`, `SESSION_SECRET` | you / `openssl rand -hex 32` | Worker secrets |
| `TPF_API_TOKEN` | `openssl rand -hex 24` | Worker secret **and** `~/.config/pakimtehan-posters/tpf.env` (mode 600) **and** later GitHub secret `TPF_API_TOKEN` |
| `TPF_WORKER_URL` | the deployed Worker URL | `~/.config/pakimtehan-posters/tpf.env` and later GitHub variable |
| `GH_DISPATCH_TOKEN` | GitHub → Settings → Developer settings → fine-grained token, this repo, Actions: write | Worker secret (only when `tpf-hourly.yml` exists) |

`~/.config/pakimtehan-posters/tpf.env`:
```
TPF_WORKER_URL=https://tpf-editor.<your-subdomain>.workers.dev
TPF_API_TOKEN=<same value as the Worker secret>
```
`chmod 600 ~/.config/pakimtehan-posters/tpf.env`

## E. First real test

```bash
set -a && . ~/.config/pakimtehan-posters/tpf.env && set +a
.venv-local/bin/python tpf/make_tpf.py --limit 2 --upload      # render 2 of today's stories and queue them
```
1. TPF Studio → **Instagram → Pending**: both posters appear with caption + hashtags.
2. Open one → edit the caption/hashtags if you like → **Save** → **Post to Instagram now**.
3. After ~10–30 s it shows **Posted** with a link to the post. Check it on Instagram.
4. **Reject** the other one (or delete the test post on Instagram afterwards).

Troubleshooting
- `Not connected` chip: `IG_ACCESS_TOKEN` missing or revoked → generate a new one (B.5) → `wrangler secret put IG_ACCESS_TOKEN`.
- `Instagram needs a public https image_url`: `PUBLIC_BASE_URL` not set (C.5).
- Graph error `Media download has failed`: open the poster's `image_url` in a private browser window; it must load without login.
- `(#10) Application does not have permission`: the token lacks `instagram_content_publish`; check the system user has **Content** on the Instagram account (B.4) and regenerate (B.5).

## Tested

1 Dec 2026: real post to `@voxael_` through the full flow (render → caption/hashtags → queue → publish via
system-user token, local Worker behind a temporary cloudflared tunnel): https://www.instagram.com/p/DgZqB5ZlU_Z/
