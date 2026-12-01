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

## B. Meta app and access token (15 min, on a computer)

Where: <https://developers.facebook.com> (log in with the Facebook account that will own the app; a personal
FB account is fine).

1. **My Apps → Create app**.
   - Use case: **"Manage messaging & content on Instagram"**.
   - Business portfolio: skip ("I don't want to connect a business portfolio yet") unless the client has one.
   - App name: `TPF Poster Bot`. Contact email: yours.
2. In the app dashboard open **Instagram → API setup with Instagram login**.
3. **Step 1 "Generate access tokens" → Add account** → log in with the TPF Instagram account → allow.
   - If it says the account isn't a tester: **App roles → Roles → Add people → Instagram Tester → username**,
     then in the Instagram app: **Settings → Website permissions → Apps and websites → Tester invites → Accept**.
     Then press **Add account** again.
4. Next to the account press **Generate token** → copy it. This is a **long-lived token (60 days)**; the
   Worker refreshes it automatically every 7 days, so you only do this once.
   - Permissions it must have: `instagram_business_basic`, `instagram_business_content_publish`.
5. Check the token works (paste in your terminal, token never goes into a file):
   ```bash
   read -s IGT && curl -s "https://graph.instagram.com/v24.0/me?fields=user_id,username&access_token=$IGT"; echo
   ```
   You should see your `user_id` and `username`. Keep the `user_id` (that is `IG_USER_ID`).
6. The app can stay in **Development mode**: posting to your own (tester) account needs no App Review.
   (Going Live later only needs a privacy-policy URL and a category.)

Limits: 100 API posts per 24 h (the dashboard shows the live quota), caption ≤ 2,200 chars, ≤ 30 hashtags.
Our captions use 8–12 hashtags.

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
   wrangler secret put IG_ACCESS_TOKEN     # the token from B.4
   ```
4. `wrangler deploy` → note the URL, e.g. `https://tpf-editor.<your-subdomain>.workers.dev`.
5. Set `PUBLIC_BASE_URL` to that URL in `[vars]` (and `IG_USER_ID` from B.5), then `wrangler deploy` again.
6. Open the URL → log in → **Instagram** tab: the chip must show `@yourusername · 0/100 posts today`.

## D. Where each secret lives

| Value | Where it comes from | Where it goes |
|---|---|---|
| `IG_ACCESS_TOKEN` | Meta app → Instagram → API setup → Generate token | Worker secret only |
| `IG_USER_ID` | `me?fields=user_id` (B.5) | `wrangler.toml` `[vars]` (not secret) |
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
- `Not connected` chip: `IG_ACCESS_TOKEN` missing or expired → generate a new one (B.4) → `wrangler secret put IG_ACCESS_TOKEN`.
- `Instagram needs a public https image_url`: `PUBLIC_BASE_URL` not set (C.5).
- Graph error `Media download has failed`: open the poster's `image_url` in a private browser window; it must load without login.
- `(#10) Application does not have permission`: the token lacks `instagram_business_content_publish`; regenerate it in B.4.
