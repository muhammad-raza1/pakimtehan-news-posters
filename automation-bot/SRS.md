# SRS: The Prime Feed (TPF) Automation Bot

Branch: `automation-bot` · Draft v0.1 · 2026-11-30 · Status: **for review, nothing built yet**

## 1. Purpose and scope

Every hour, the bot makes news posters for The Prime Feed (TPF), with the news text edited **inside Canva
templates**. It downloads each poster, sharpens and compresses it, and shows it in a TPF-only dashboard. The
admin picks posters there, and the bot posts them to Instagram with a short caption and hashtags. The goal is
to replace the client's Grok-bot subscription at the lowest possible cost and to reuse the AI subscription they
already have (ChatGPT Plus or Claude Pro).

Not in scope for v1: Facebook/X/TikTok posting, Reels/video, comment replies, analytics.

## 2. Research findings (the facts the design depends on)

### 2.1 Canva: two ways to edit a template by machine

| | A. Canva Connect API: Autofill + Export | B. Canva MCP server (official "AI Connector") |
|---|---|---|
| How | REST: `POST /v1/autofills` fills a **brand template's** named text/image fields → new design → `POST /v1/exports` (PNG/JPG) → download URL | An AI agent (Claude Code or Codex) calls `mcp.canva.com/mcp` tools: open design, edit transaction (text/images), commit, export |
| Canva plan | Autofill needs **Canva Pro / Teams / Enterprise** (no longer Enterprise-only) | Works on **Canva Free** |
| AI needed | No. Deterministic, no tokens used | Yes, every edit is an agent run that uses subscription quota |
| Speed / reliability | Seconds per poster, same result every time | Slow (minutes), the agent can misplace text, needs a human check |
| Limits | Autofill 60 req/min/user; export 75 per 5 min and **500 per 24 h per user**; 20 export calls/min | Canva AI allowance + ChatGPT/Claude usage windows |
| Can change | Text and image fields only (not colours/fonts/layout) | Anything |
| Headless auth | Our own OAuth integration; refresh token stored in the Worker | MCP OAuth from a desktop login; the token has to be carried into CI (fragile) |

Other Canva facts:
- PNG export on Free is lossless only (lossy needs Pro). Free cannot upscale a design by more than 1.125×.
- Every autofill creates a **new design** in the Canva account, so 15 posters/hour = ~360 designs/day piling up.
  (To verify: whether the Connect API can delete or trash designs. If not, someone cleans up by hand, or we use a separate Canva account for the bot.)
- An integration needs Canva's review before *other* users can use it. One that runs only on the owner's own
  account should work without review (to verify when we register it).
- Squoosh has **no API**, and its CLI is deprecated. Its codecs (MozJPEG, OxiPNG) are available as `sharp` (libvips + mozjpeg)
  and `jSquash` (WASM, runs in Cloudflare Workers, though the 128 MB / CPU-time limits are tight for 1080×1350).

**Recommendation: A (Connect API Autofill)** for the hourly run, on a Canva Pro account. Keep B only for manual
"redesign this one poster" requests from the dashboard (optional, phase 3).

> Honest note: our current HTML/Playwright renderer already makes TPF posters for free, offline, with no
> account limits. Canva adds a dependency and a 500 exports/day cap. Its real benefit is that the client's
> designers can change templates in Canva without code. I suggest keeping the HTML renderer as an automatic
> **fallback** when Canva fails.

### 2.2 AI subscriptions: what can legally run unattended

| Subscription | Price (US list) | Unattended use allowed? | Notes |
|---|---|---|---|
| **ChatGPT Plus** | $20/mo | **Yes, via Codex CLI.** OpenAI documents `codex exec` in CI with ChatGPT login (`auth.json` kept as a secret; Codex refreshes it, and we save it back after each run) | Vision included. Codex can also use the Canva MCP server. From Dec 2026, Codex and ChatGPT share **one** allowance, so heavy bot use eats the client's chat quota. Plus ≈ 15–180 local messages per 5 h, depending on model |
| **Claude Pro** | $20/mo ($17 annual) | **Only Claude Code itself** (`claude -p` headless with a `claude setup-token` token). **Not** in n8n, the Agent SDK, or any third-party tool (Anthropic terms, Feb 2026) | Shares the same 5-hour limits as the client's own chat use |
| Grok bot | n/a | n/a | Can be cancelled once this runs |
| Free APIs (already in `ai_editor.py`) | $0 | Yes | Gemini Flash → Z.ai GLM → Groq → NVIDIA NIM → OpenRouter → Cloudflare. They already handle writing, fact-checking and vision for Pak Imtehan |

Key point: **n8n cannot use a ChatGPT Plus or Claude Pro subscription.** Its OpenAI/Anthropic nodes need
paid API keys. A subscription only works through the vendors' own CLIs (Codex CLI, Claude Code).

**Recommendation:** free APIs do the hourly writing (as now). **ChatGPT Plus** (more general-purpose
value for the client than Claude Pro or Grok) is an optional "premium" step through `codex exec` in the
GitHub Action, used for caption polishing and as the last fallback writer. Keep it to a few calls per hour so the client's
own ChatGPT use is not starved.

### 2.3 Hosting: Render free and alternatives

| Platform | Free resources | Card / deposit | Hourly jobs? | Verdict |
|---|---|---|---|---|
| **Render free** | 0.1 CPU, 512 MB, sleeps after 15 min idle (~1 min wake), 750 h/mo, **no persistent disk**, free Postgres deleted after 30 days | No | Its own cron never fires while asleep; it can be woken from outside. n8n loses its SQLite data on every restart. Chromium won't fit | **Not suitable** |
| Oracle Cloud Always Free | ARM 2 OCPU / 12 GB (cut from 4/24 in Jun 2026) + 2 AMD micro VMs, real VM | Card verification (temporary hold, refunded: this is the "$1 then refund" type) | Yes, always on. Risk: an idle VM (<20% CPU/net/mem over 7 days) can be reclaimed; capacity often "out of stock" | Best **if** we want n8n |
| Google Cloud e2-micro | 0.25 vCPU, 1 GB | Card | Yes | External IPv4 now ~$3.65/mo, so not really free |
| Koyeb | 0.1 vCPU, 512 MB, scales to zero | $29 card hold | No (sleeps) | No |
| Hugging Face Spaces | Docker Spaces need PRO since Jul 2026 | — | — | No |
| Northflank Sandbox | 2 services + 1 DB, always on (testing tier) | Card check (varies) | Yes | Possible, "not for production" |
| **GitHub Actions + Cloudflare Workers (what we use now)** | Runner: 2–4 vCPU, 7–16 GB, Chromium OK. **Unlimited minutes on a public repo**; private = 2,000 min/mo. Workers: cron, D1 5 GB, free | No | Yes: Worker cron starts the Action every hour (already proven) | **Recommended** |

Hourly cost check: ~4–6 min per run × 720 runs = ~3,600–4,300 min/mo. That's free on a **public** repo but over the
2,000-minute private limit. So the TPF repo must be public (secrets stay in GitHub Secrets) or the run must stay under ~2.5 min.

**Recommendation: no n8n, no Render.** Reuse the Worker-cron → GitHub Action pattern that already works. The
dashboard and Instagram posting live in a Cloudflare Worker (free, always on, no cold start).

### 2.4 Instagram posting

- Use the **Instagram API with Instagram Login** (no Facebook Page needed). The account must be a **Professional**
  (Business/Creator) account. Permissions: `instagram_business_basic`, `instagram_business_content_publish`.
- Posting to the client's **own** account needs only **Standard Access, so no App Review**. The app needs a privacy-policy
  URL and a category, and is switched to Live (Development mode works too, if the account is added as an Instagram Tester).
- Flow: `POST /<IG_ID>/media` (`image_url`, `caption`, `alt_text`) → container id → `POST /<IG_ID>/media_publish`.
  Carousel = up to 10 child containers, then one carousel container.
- Images must be **JPEG** at a **public URL** (so the Worker serves `/{id}.jpg` publicly). Containers expire after 24 h.
- Limit: **100 API posts per rolling 24 h** (older articles say 25 or 50). Read `GET /<IG_ID>/content_publishing_limit`
  instead of hard-coding it.
- Long-lived token lasts 60 days; the Worker cron refreshes it automatically every ~50 days.
- Captions: max 2,200 characters, **max 30 hashtags** (5–10 recommended).

### 2.5 Update 2026-11-30: decisions after review

- **Production now:** keep the current HTML/Playwright renderer, GitHub Actions, Worker/D1 and the 10-hour cleanup. Add **only Instagram
  auto-posting** for TPF (official Instagram API with Instagram Login, $0, Development mode + Instagram Tester). No n8n, no Render.
- Password-login bots (what the Grok bot most likely does: a browser logged in with the client's password) break Meta's rules and
  risk an account lock, especially from GitHub's data-centre IPs. Not used.
- **Future visual editor (client edits designs himself, no code):** this branch holds a **renderer adapter** so a design tool can be
  swapped in by config without touching the rest of the pipeline:
  `render(story, template_id) -> PNG`, `renderer: html | canva | opendesign | penpot` (HTML stays the automatic fallback).

| Option | Licence / cost | Editor for a non-coder | Fill-by-API | Headless render in GitHub Actions | Risk |
|---|---|---|---|---|---|
| **OpenDesign** (clawnify) | MIT, $0. Runs on **Cloudflare Workers + D1 + R2** (our stack) | Canva-like (Fabric.js): templates, fonts, images, "shrink to fit" text | **Yes, built in:** `GET /api/designs/:id/fields`, `POST /api/designs/:id/fill` | Browser-side only, so Playwright opens the design and exports a 2× PNG (we already run Chromium) | Young project (~150 stars). We fork it into our own repo so it can't disappear. Editor login must be added |
| **Penpot** | MPL-2.0. Cloud "Professional" plan free (8 members, 10 GB) or self-host | Figma-like, mature, larger learning curve than Canva | Not built in: text must be changed through the RPC `update-file` changes (undocumented format) | Penpot's own exporter (headless Chromium). Needs a session cookie (bot account login), not an access token | Most mature tool, but the most adapter work |
| Canva Free + Canva MCP | $0, proprietary | Canva itself | Via an AI agent only | Agent run (slow, non-deterministic) | Not suited for hourly runs |
| Canva Pro + Connect Autofill | Canva Pro fee | Canva itself | Yes (brand templates) | Canva exports (500/day) | Paid |
| Polotno, Doory | Polotno is proprietary and paid. Doory has 0 stars and an attribution licence | — | — | — | Rejected |

**Recommendation for the future editor:** spike **OpenDesign first** (closest to Canva for the client, fill API already exists,
hosts free on our Cloudflare account). Penpot is the fallback if OpenDesign proves too immature.

## 3. Proposed process (end to end)

```
Cloudflare Worker cron (every hour, :07)
  └─> GitHub Action  tpf-hourly.yml  (public repo, free minutes)
        1. fetch      news from TPF sources (existing fetch_news.py, own sources.yaml)
        2. write      headline / summary / category / tone (free AI chain; optional Codex on ChatGPT Plus)
        3. verify     fact-check gate (existing factcheck.py, fails closed)
        4. photo      pick/search photo (existing images.py), upload to Canva as asset
        5. canva      choose brand template by category/tone → Autofill job → poll
        6. export     PNG (lossless, 1080×1350) → download
           ↳ on any Canva error: render the same story with the HTML template (fallback)
        7. process    sharpen (unsharp mask) → MozJPEG q≈82–86, 4:4:4 → target 180–300 KB
        8. caption    AI writes short caption (≤300 chars) + hashtags (rules §4.5)
        9. store      POST to TPF Worker: JPEG + caption + hashtags + all values  → status "pending"
TPF Worker (Cloudflare, free)
  ├─ dashboard (TPF only, login-protected): grid of pending posters, edit caption/hashtags,
  │   select one or many → "Post now" / "Schedule" / "Post as carousel" / reject
  ├─ public image URL  /img/<id>.jpg  (needed by Instagram)
  ├─ publish queue (cron every 5 min): create container → publish → save IG permalink → "posted"
  ├─ token refresh (IG every 50 days; Canva refresh token on use)
  └─ cleanup: delete unposted posters after N hours (like Pak Imtehan, D1 size)
```

## 4. Functional requirements

### 4.1 Generation
- FR-1 The Worker cron starts `tpf-hourly.yml` every hour (configurable; pause = empty cron, as now).
- FR-2 Fetch from a TPF source list (`tpf/config/sources.yaml`) and skip stories already covered (existing recent-stories memory).
- FR-3 At most `posters_per_run` posters per hour (default 5; Canva cap is 500 exports/day = ~20/hour max).
- FR-4 Every story passes the existing fact-check gate before it reaches Canva.

### 4.2 Canva
- FR-5 Templates are Canva **brand templates** made by the client/designer, each with data fields named by convention:
  `headline`, `subhead`, `category`, `date`, `source`, `photo` (image), optional `stat_value`, `stat_label`, `quote`, `speaker`.
- FR-6 A small catalog (`tpf/config/canva_templates.yaml`) maps template id → category/tone/needs-photo/max headline length,
  and is read from the dataset endpoint so missing fields are detected automatically.
- FR-7 Text that overflows a field's length budget is shortened by the AI before autofill (Canva cannot auto-fit by API).
- FR-8 Export as PNG at 1080×1350; retry with backoff on 429; fall back to the HTML renderer after 2 failures.
- FR-9 The Canva design id is kept with the poster so an admin can open "Edit in Canva" from the dashboard.

### 4.3 Image processing
- FR-10 Sharpen (light unsharp mask, tuned on samples), then MozJPEG encode (`sharp` with `mozjpeg: true`, or Pillow + `cjpeg`), sRGB, metadata stripped.
- FR-11 Output must be JPEG (Instagram), ≤ 8 MB, target ≤ 300 KB, with no visible text artifacts (checked visually on samples before go-live).

### 4.4 Dashboard (TPF only)
- FR-12 Login-protected (Cloudflare Access free tier or a password + session cookie in the Worker).
- FR-13 Grid of pending posters with caption and hashtags, all editable inline.
- FR-14 Multi-select → Post now / Schedule at time / Post as one carousel (2–10) / Reject.
- FR-15 Shows Instagram publish status, permalink, errors, and remaining daily quota (`content_publishing_limit`).
- FR-16 "Regenerate caption" button (free AI; optional ChatGPT via a queued Action).

### 4.5 Captions and hashtags
- FR-17 Caption = hook line + 1–2 sentence summary + source credit + call to action (≤ 300 characters before hashtags).
- FR-18 Hashtag system, 8–12 in total, de-duplicated, never over 30:
  - fixed brand tags (e.g. `#ThePrimeFeed`), set in config;
  - 2–3 category tags from a per-category list in config (e.g. politics → `#PakistanPolitics`);
  - 3–5 topical tags written by the AI from the story (people, places, events), checked against a banned/sensitive list.
- FR-19 The admin's edited caption is posted exactly as saved.

### 4.6 Publishing
- FR-20 The publish queue posts at most 1 post every X minutes (default 10) so the feed isn't spammed, and stays under the live quota.
- FR-21 Failed publishes are retried 3 times and then shown as an error, and the poster stays selectable.
- FR-22 After posting, the poster is kept as "posted" for 7 days (for reference) and then deleted from D1 (the Instagram copy is the archive).

## 5. Non-functional requirements
- NFR-1 Running cost $0, apart from the subscriptions the client already pays for (Canva Pro, optionally ChatGPT Plus).
- NFR-2 An hourly run finishes in under 6 min; a dashboard action responds in under 1 s.
- NFR-3 No secrets in the repo. They live in GitHub Secrets and Worker secrets (Canva client secret and refresh token, IG token, Codex `auth.json`, store token).
- NFR-4 Fail closed: if fact-check, Canva and the fallback all fail, nothing is published. Nothing is ever auto-posted without admin selection.
- NFR-5 Separate Worker, D1 and secrets for TPF, so the Pak Imtehan pipeline is never affected.

## 6. Cost summary

| Item | Cost |
|---|---|
| Cloudflare Workers + D1 + cron | $0 |
| GitHub Actions (public repo) | $0 |
| Free AI APIs | $0 |
| Canva | Canva Pro needed for Autofill (client's existing or new plan). With Canva Free we must use option B (MCP + AI agent), which is slow and less reliable |
| Instagram API | $0 |
| ChatGPT Plus | optional, client already pays $20; replaces Grok |
| Claude Pro | not needed; works only through Claude Code, and the usage is shared with the client's chat |

## 7. Risks
- R1 Canva caps (500 exports/day/user) and design clutter in the Canva account. Mitigation: ≤ 20 posters/hour, cleanup, dedicated bot account.
- R2 Canva OAuth refresh token revoked → hourly run falls back to the HTML renderer and the dashboard shows a "reconnect Canva" banner.
- R3 ChatGPT Plus/Claude Pro terms or limits change (both changed in 2026). The pipeline must never *depend* on them.
- R4 Meta token expiry or policy change. Mitigation: auto-refresh, dashboard warning 7 days before expiry.
- R5 Instagram may limit reach for very frequent automated posting. Mitigation: publish spacing, admin selection only.
- R6 A private repo would hit the 2,000 Actions min/month limit with hourly runs.

## 8. Decisions needed from you / the client
1. **Canva plan:** does the client have Canva Pro (or will they get it)? This decides option A vs B.
2. **Who makes the Canva brand templates** (the client's designer, or us from the current TPF HTML designs), and how many?
3. **Posters per hour** (default 5) and **posting cadence** (how many Instagram posts per day at most).
4. **AI subscription:** confirm ChatGPT Plus as the optional premium step (my recommendation) or none at all.
5. **Repo visibility:** can the TPF automation live in a **public** repo (free unlimited Actions)?
6. **Instagram account:** is it a Professional account, and who owns the Meta app (us or the client's business portfolio)?
7. **Dashboard:** a new standalone TPF Worker dashboard (recommended, isolated) or a tab in the existing `pi_user_dashboard`?
8. **Hashtags:** the client's fixed brand tags and any banned words/topics.

## 9. Implementation phases (after approval)
1. **Phase 1:** TPF Worker (D1 schema, storage API, public image URL), `tpf-hourly.yml` using the HTML renderer + sharpen/MozJPEG.
2. **Phase 2:** Canva integration (OAuth, brand-template catalog, autofill → export → fallback).
3. **Phase 3:** Dashboard with selection, caption/hashtag editing, Instagram publish queue, token refresh.
4. **Phase 4:** Optional ChatGPT (Codex CLI) premium captions; optional Canva MCP "redesign this poster".

## Sources
- Canva autofill plans and limits: https://www.canva.dev/docs/connect/api-reference/autofills/create-design-autofill-job/
- Canva export limits and PNG options: https://www.canva.dev/docs/connect/api-reference/exports/create-design-export-job/
- Canva AI Connector (MCP): https://www.canva.com/ai-connector/ · https://www.eesel.ai/blog/canva-claude-connector
- Anthropic subscription OAuth policy: https://www.theregister.com/software/2026/02/20/anthropic-clarifies-ban-on-third-party-tool-access-to-claude/5014546 · https://aihackers.net/posts/anthropic-claude-code-oauth-policy-feb-2026/
- Codex in CI with ChatGPT login: https://developers.openai.com/codex/auth/ci-cd-auth · Codex MCP: https://developers.openai.com/codex/mcp
- Codex limits: https://plan2api.com/codex-usage-limits · https://tracecheck.dev/codex/usage-limits/
- Render free tier: https://agentdeals.dev/vendor/render · https://actualdatabase.com/render-free-vs-starter-pricing/
- Oracle Always Free: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- Free Docker hosting 2026: https://dev.to/flisk/free-docker-hosting-in-2026-10-options-and-the-catch-for-each-1j42 · https://snapdeploy.dev/state-of-free-hosting
- GCP e2-micro: https://agentdeals.dev/gcp-free-tier-2026
- jSquash / TinyPNG: https://iloveavif.com/guides/image-conversion-cloudflare-workers · https://tinypng.com/pricing/api
- Instagram publishing and access: https://developers.facebook.com/documentation/instagram-platform/app-review · https://blog.lots.social/instagram-api-publishing-limits-and-requirements · https://keryx.phpboyscout.uk/how-to/instagram-credentials/
