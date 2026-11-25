# Japanese Designer Fashion Tracker

> **Furugiya Cross-Site Aggregator** — a unified tracker for Japanese designer fashion brands across Mercari Japan, Rakuten, and major consignment stores. It monitors secondhand market arrivals for new listings and price drops, then surfaces them in a single dashboard with optional push notifications.
<img width="1119" height="799" alt="image" src="https://github.com/user-attachments/assets/9e9d58e6-429f-4c61-81fe-8b9e4512394b" />

## Overview

This project watches a curated set of Japanese secondhand-fashion marketplaces for new
arrivals and price reductions, so you can stop manually refreshing a dozen search pages. It
combines:

- A **React + TypeScript frontend** (Vite + Tailwind CSS) — five tabs for browsing,
  filtering, building searches and watching a scan run.
- A **Python backend** (FastAPI + Playwright) that runs scheduled and on-demand scans and
  persists results to SQLite in the `tracker_data` volume.

Both halves ship in **one container image** and run as two containers (**Docker only** since
2026-10-30 — see § *Getting Started* below).

**Tracked marketplaces** (eight platforms, matching `src/types.ts` / `src/data/platforms.ts`):

| Platform | Notes |
| --- | --- |
| Mercari Japan (`jp.mercari.com`) | Newest-arrivals search; rows come from the search page's own `entities:search` XHR, DOM read as fallback; item-detail enrichment for condition / size / seller / listed date; `?keyword=` targets are brand-gated on the title, `brand_id=` targets are not (§T49) |
| Rakuten Used (`search.rakuten.co.jp`) | Category `551177` (used/secondhand brand apparel); deepest page budget of any platform |
| 2nd Street | Consignment chain — **parked** (`config.DISABLED_PLATFORMS`), see § *Parked platforms* |
| RAGTAG | Consignment chain — **parked** (`config.DISABLED_PLATFORMS`) |
| Trefac Style | Consignment chain |
| Kindal | Consignment chain; reads the search payload, not the newest-16 grid |
| Vector Park (`vector-park.jp`) | Consignment chain; dedicated scraper |
| Bazz Store (`ec.bazzstore.com`) | Shopify store; Searchanise search widget |

---

## Architecture

```
[ User Bookmarks & Catalog ]
   ├── bookmarks.html (Netscape format)
   ├── seeded brand catalog (Mercari brand IDs, keywords, exclusions)
   └── query generator (Mercari / Rakuten / consignment search URLs)
                    │
                    ▼
         [ bookmarks_parser.py ]  ──►  SQLite (tracker_data volume, WAL mode)
                    │                        brands / targets / listings /
                    ▼                         price_history / scan_runs / viewed_items
     ┌─────────────────────────────┐    ┌──────────────────────────────────┐
     │  fashion-dashboard (:8080)  │    │         fashion-worker           │
     ├─────────────────────────────┤    ├──────────────────────────────────┤
     │ · React UI + `/api/*`       │    │ · Daily 09:00 daemon scan        │
     │ · On-demand scan trigger    │    │ · Round-robin sweep, one target  │
     │ · noVNC CAPTCHA panel       │    │   per platform at a time (§T29)  │
     │ · Live JPY→HKD rate         │    │ · Per-platform time slice (§T30) │
     │ · Viewed-item tracking      │    │ · Mercari / Rakuten / stores     │
     │ · Per-platform scan state   │    │ · Incremental `known_keys` stop  │
     └─────────────────────────────┘    │ · New-arrival / price-drop diff  │
                    ▲                   │ · Discord / NTFY / Telegram      │
                    │                   └──────────────────────────────────┘
                    └──── one image · one tracker_data volume · one browser profile ────┘
```

---

## Project Structure

```text
.
├── Dockerfile               # one image: Node build stage, `check` target, `test` target, runtime
├── docker-compose.yml       # fashion-dashboard (:8080, + loopback noVNC :6080) and fashion-worker
├── pyproject.toml / uv.lock # Python deps (requires-python >= 3.11); baked into the image
├── index.html, vite.config.ts, tsconfig.json, package.json   # the Vite app at the repo root
├── README.md                # this file: what the product is, and how to start it
├── CONTRIBUTING.md          # the card workflow: branch, gate, TASKS.md rule, definition of done
├── RUNNING.md               # how to run: commands, CAPTCHA/VNC surface, troubleshooting
├── TASKS.md                 # the backlog: priority ladder, T-number registry, task cards
├── PLAN.md                  # product spec + the CAPTCHA design note (§9, shipped)
├── .mailmap                 # canonical author identities (display only; see docs/showcase.md §4)
├── showcase/                # the sanitised overlay for the public mirror (inert data)
├── scripts/                 # sync-showcase.sh + the catalogue check it runs
├── docs/showcase.md         # the public mirror: why orphan, the pre-push gate, first publish
├── src/                     # React + TypeScript frontend (Vite + Tailwind)
│   ├── App.tsx              # app shell, five tabs, feed query / paging / sorting
│   ├── types.ts             # shared types incl. the feed-sort contract (§T20/§T23)
│   ├── data/                # catalog.ts, platforms.ts, platformPolicy.ts, seedListings.ts
│   ├── components/          # FilterBar, ScanBanner, CaptchaPanel, Listing*, …
│   └── utils/               # interleave.ts (feed order), scanStatus.ts (scan state, §T33), …
└── python_app/              # Python scraping & automation suite — the image's /app
    ├── config.py            # every setting: pacing, page budgets, retention, parked platforms
    ├── database.py          # SQLite schema (WAL), data access, scan telemetry
    ├── bookmarks_parser.py  # seed brands + targets from bookmarks.html and the catalog
    ├── app.py               # FastAPI: REST API, React UI at `/`, legacy UI at `/legacy`
    ├── worker.py            # sweep engine + CLI (--now, --platform, --daemon, --prune)
    ├── retention.py         # ages out listings, orphan rows, scan runs, triage dumps
    ├── categories.py        # Rakuten / consignment category fallbacks
    ├── entrypoint.sh        # container start: seed on first boot, start Xvfb + noVNC, exec CMD
    ├── vnc.sh               # Xvfb + x11vnc + websockify  (start | status | stop)
    ├── scrapers/
    │   ├── base.py          # persistent context, pacing, paginate(), challenge detection
    │   ├── mercari.py  rakuten.py
    │   ├── secondstreet.py  ragtag.py  trefac.py  kindal.py  vector_park.py  bazzstore.py
    │   └── consignment.py   # generic fallback for the consignment chains
    ├── alerts/              # notifier.py = transports, settings.py = credentials,
    │                        # rules.py = pure matcher, dispatch.py = log + send (§T12/§T18)
    ├── tools/               # triage.py (parity harness) + purge_* / repair_images.py
    ├── tests/               # the pytest suite the image's `test` stage runs
    ├── templates/ static/   # the legacy server-rendered dashboard
    ├── bookmarks.html       # Netscape-format source bookmarks
    ├── requirements.txt     # LEGACY, host-only pip fallback — never used by the image
    └── run.sh / run.bat     # LEGACY, host-only launchers that build their own venv
```

> **Changing the code?** Read [`CONTRIBUTING.md`](./CONTRIBUTING.md): one branch per
> `TASKS.md` card, the docker-only gate, and the `TASKS.md` update that has to land in the
> same branch. Running the project is [`RUNNING.md`](./RUNNING.md)'s job — neither file is
> copied here.

---

## Features

### Frontend — five tabs

| Tab | What it does |
| --- | --- |
| **Unified Feed** | The aggregation view. Search; platform / brand / category / condition / size filters; price-drop, new-(24h), watchlist and "hide seen" toggles; grid / list / compact modes with typed column density; `¥` / `HK$` toggle on a live rate; a paged window (600 / 1,200 / 2,000 rows per page, 30-day or all-time) with real page navigation; the scan banner with the CAPTCHA panel. |
| **Brand Catalog** | ~50 curated designer brands with Mercari brand IDs, categories, keywords and exclude lists; one-click *Mercari Newest* / *Rakuten (Used)* deep links. |
| **Query Generator** | Builds correctly-encoded Mercari / Rakuten search URLs from brand IDs, categories, keywords, exclusions and sort mode. |
| **Targets Overview** | The backend's scrape targets with platform, sort mode and last-scan time. |
| **Python Setup** | A walkthrough of starting the backend suite. Its commands are the **legacy host** ones; in the container the dashboard is already running — see [`RUNNING.md`](./RUNNING.md). |

### Sort modes (§T20, §T23)

There are two honest "newest" answers and the UI keeps them apart on purpose:

| Mode | Orders by | Lives in |
| --- | --- | --- |
| **Listed: Newest first** (`listed-desc`, §T20) | The marketplace's own listing date (`postedAt`, Mercari's `created` / 出品日). Rows with no published date **fall back to when the scanner first found them** — never presented as the oldest or the newest thing in the feed. | `compareListedDesc()` in `src/utils/interleave.ts` |
| **Newest found** (`date-desc`, relabelled in §T20) | When the scanner discovered the row (`first_seen_at`). Answers "what did the scan turn up last", not "what was listed last". | `src/App.tsx` |

- **Blank-row caveat.** Rakuten and the consignment stores publish no date on their cards,
  and Mercari rows captured before 2026-10-28 have none either, so most rows take the
  `firstSeenAt` fallback. The control shows an **`N/M dated`** counter beside it, measured on
  the rows you are actually looking at, so the order never silently claims a recency it does
  not have. Reading a date from each consignment item page was considered and rejected — it
  is one paced page load per row (the contract is written in `src/types.ts`).
- **Brand Mix (Newest Per Brand)** (`brand-roundrobin`, §T23) — the newest row of every brand,
  then the next of every brand, so one scan batch cannot own the page.
- Also: **Price: Low → High / High → Low**, **Biggest Price Drops**, **Unseen First**. The
  option list is one array (`src/utils/sortOptions.ts`) shared by the menu and the
  `localStorage` allow-list, so a key saved by an older build can never render unselected.

### Per-platform scan state (§T33)

The feed used to render "no inventory", "never scanned" and "silently failed" all as `0`.
One function — `classifyPlatformScanState()` in `src/utils/scanStatus.ts` — now classifies
every platform, and the result is shown as **words**:

| State | Shown as | Means |
| --- | --- | --- |
| `yielding` | `scanned` | At least one target finished a sweep and the platform holds rows. |
| `empty` | `scanned · 0 rows` | Targets finished; nothing was persisted. A real zero, not a missing scan. |
| `never_scanned` | `never scanned` | No target on the platform has ever completed a sweep. |
| `parked` | `parked` | In `config.DISABLED_PLATFORMS` — zero rows is a decision, not a failure. |
| `unknown` | `state unknown` | The backend did not say enough to classify. Never guessed. |

- A **coverage strip** in `ScanBanner` summarises the sweep, and each **platform pill**
  carries its own word-only state tag. The pill *number* is untouched — those come from the
  server counts below.
- Precedence is deliberate: rows on disk outrank a missing `last_scanned_at` (changing a
  target's URL inserts a new, unstamped row while the old rows stay inside the retention
  window), and a present server answer — even an empty array — beats the client-side
  fallback (§T22).
- Source: `platforms[]` on `GET /api/scan/status`, served by
  `database.get_platform_scan_states()`.

### Platform pills and the paged window (§T23, §T28)

- **Server-side pill counts (§T28).** The numbers beside each platform pill come from
  `GET /api/listings/count`: `by_platform` and `all_total` describe the whole brand + days
  window and ignore `?platform=`, so selecting one platform no longer collapses every other
  pill to `0`. The pager's `total` is the platform-scoped denominator (`page X of N`).
- **Platform view (§T23).** Selecting a platform refetches with `platform=`, and the page is
  composed by **brand rank** — before the fix Mercari's first page was 2 brands with 100 rows
  of one; measured on this box 2026-11-05, page 1 is **600 rows across 49 brands, top brand
  13**:

  ```bash
  curl -s 'localhost:8080/api/listings?platform=mercari&days=all&per_platform_limit=0&limit=600'
  ```
- **Paging (§T17).** `offset` + `per_platform_limit=0` + `days=all` make the whole retained
  window reachable. Page sizes are *page* sizes, not caps on reachable listings.

### Feed freshness (§T22)

- A **present API answer is authoritative — including an empty one**, so purged rows stop
  rendering instead of being replaced by the browser's cached copy.
- The cache key is **versioned** (`jdf_only_detailed_v2`): a preference saved by an older
  build cannot hide rows in a new one.
- **"Only Detailed"** no longer hides ~87% of Mercari — marketplace rows are exempt from the
  condition-aware filter.

### Notifier: rules, quiet hours and the dispatch log (§T12, §T18, §T19)

The notifier has its own **Notifier** tab: one card per channel with a **Test** button (shows
the provider's own error text and latency), the rule matrix, a message preview and the log.

**A scan no longer pushes everything.** Before §T18 `worker.py` called the sender once per new
listing and once per price drop, for every platform and brand, with no memory. Now the worker
passes a listing event and the rules decide. Seven triggers fire **per listing**
(`new_brand_item`, `price_drop`, `price_ceiling`, `title_keywords`, `watchlist_price_drop`,
`attribute_match`, `new_seller_item`); `scan_health` and `daily_digest` are accepted and stored
but **not dispatched** — they describe a sweep, and the matrix labels them *"not sent yet"*
rather than shipping a toggle that can never fire.

Three guarantees worth knowing, because each is a way notifications usually go wrong:

- **Per rule, per item, per channel dedupe.** `notifier_log.dedupe_key` is `UNIQUE` and is
  claimed *before* the transport runs, so a re-scan of the same stock notifies nobody again —
  and the key is in SQLite, so it survives a restart.
- **Quiet hours suppress, they never queue.** A suppressed dispatch is logged with
  `status: "suppressed"` and consumes the key, so the item is not owed a push at 08:00.
- **"Sent" means the provider accepted it.** Each log row carries the channel's HTTP status and
  its own error text; a Discord 401 shows as `failed` with `Invalid Webhook Token`.

Rules and credentials are **not** in `.env` if you save them through the API — they live in
`app_settings` in `tracker.db`, take effect with no restart, and secrets read back masked
(`••••4f2a`). A saved value wins over the environment variable; clearing it with `""` hands the
field back to `.env`.

```bash
curl -s localhost:8080/api/notifier/settings      # channels, masked; POST the same shape to save
curl -s -X POST localhost:8080/api/notifier/test \
  -H 'Content-Type: application/json' -d '{"channel":"discord"}'   # provider status + latency
curl -s localhost:8080/api/notifier/rules         # the matrix + the trigger vocabulary
curl -s -X POST localhost:8080/api/notifier/rules \
  -H 'Content-Type: application/json' \
  -d '{"rules":[{"trigger":"new_brand_item","enabled":true,"knobs":{"brands":"yohji yamamoto"}}]}'
curl -s -X DELETE 'localhost:8080/api/notifier/rules?id=1'
curl -s 'localhost:8080/api/notifier/log?limit=20&status=suppressed'
```

Before the transport is configured at all, a matching listing is still **logged** — with
`failed: no ntfy topic configured …` rather than silence, which is how you find out the
credential is missing instead of assuming the scan found nothing.

`notifier_log` obeys retention like everything else (`NOTIFIER_LOG_RETENTION_DAYS`, 90 by
default; `0` keeps every record and dedupe never re-arms).

#### Delivery under load: batching and 429 retry (§T36)

A sweep can match a hundred listings in a couple of minutes, and Discord rate-limits by
**request**, not by embed. Sending one POST per item therefore loses notifications: the
pre-§T36 `notifier_log` held `sent=81 / failed=25`, every failure `discord HTTP 429`, and
**0** of them were ever retried, because the dedupe key had been claimed before the send.

- **Batching.** `worker.py` holds one `DiscordBatcher` per sweep and flushes it **per
  target**, so N matching items become `ceil(N / NOTIFIER_EMBEDS_PER_POST)` POSTs (10 by
  default = Discord's ceiling). Each embed keeps its own `image.url`. ntfy and Telegram are
  one message per request and are not batched.
- **Retry on `429`/`5xx`, honouring `Retry-After`.** `NOTIFIER_MAX_ATTEMPTS` (3) bounds
  it, and a `Retry-After` longer than `NOTIFIER_MAX_RETRY_WAIT_SEC` ends the attempts
  instead of stalling the sweep. A `401`/`404` is *not* retried — that is a credential
  problem, not load.
- **A failure is not a delivery.** If a message still fails after its retries, its
  `dedupe_key` is **released** (`status` stays `failed`, the row stays in the log) so the
  next sweep tries again. A successful send keeps its key, so "never notify twice" still
  holds; a suppressed row also keeps its key, so quiet hours never fire late.

Diagnose a channel with the log — `http_status` is the difference between the three:

```bash
docker compose exec -T dashboard python - <<'PY'
import sqlite3
db = sqlite3.connect("file:/app/data/tracker.db?mode=ro", uri=True)
for row in db.execute("""
    SELECT channel, status, http_status, count(*) FROM notifier_log
     GROUP BY channel, status, http_status ORDER BY 4 DESC
"""):
    print(row)
PY
```

### CAPTCHA: headless fallback and the noVNC panel (§T24, §T27)

- **A scan never dies for want of a display (§T24).** A `headed=true` request on a box with
  no X display used to fail in under a second — that was what *"it doesn't scan"* actually
  was. The scan now probes the display socket and **falls back to headless**, returns the
  `reason` in the `POST /api/scan` reply, and reports `display_available` on
  `GET /api/scan/status`.
- **The container has a display (§T27).** `entrypoint.sh` starts Xvfb `:99` + `x11vnc` +
  noVNC in both services and the dashboard publishes `127.0.0.1:6080`, so the in-app panel
  works without a bare-metal setup; a failed display start degrades to headless rather than
  aborting the boot.
- Switch **CAPTCHA help** on and a challenge *pauses* the scan instead of marking the target
  blocked: solve it in the embedded browser, then **✓ I'm Done — Resume**; **✕ Give up**
  cancels it. The switch is runtime-only (API process memory) and resets to
  `ALLOW_INTERACTIVE_CAPTCHA` on restart.
- An `access_denied` ban is **not solvable by a human** — it needs different egress, and
  `PROXY_URL` is not that yet: no browser context reads it (§T45), so the fix is §T1's work.
- The full solve flow, port forwarding and troubleshooting live in
  [`RUNNING.md`](./RUNNING.md) → *CAPTCHA solve surface*.

### Backend

- **Stealth & resilience** — a persistent Playwright profile reuses cookies/session state so
  Akamai and Cloudflare treat a daily scan as a returning visitor; randomized pacing
  (1.5–3.0 s) and a `webdriver`-hiding init script.
- **Reliable extraction** — Mercari reads its own `entities:search` XHR, with a DOM fallback
  that records `stop=api_unavailable` rather than pretending page 1 is everything; Rakuten
  and the consignment stores use their own DOM parsers.
- **Every platform is gated on the card's own evidence (§T6, §T13.3, §T49)** — a card is kept
  only when its title (or its own brand field) names the searched brand, through one shared
  matcher. Mercari's `?keyword=` targets are gated because the site pads a thin keyword result
  set with other brands; its `brand_id=` facet targets are not gated at all, because the store's
  own filter cannot return a different brand. `tools/probe_mercari_gate.py` measures, read-only,
  how many stored Mercari rows such a gate would drop, and `tools/purge_mercari_padding.py`
  removes the rows whose damage the title alone proves (trading cards), after printing what it
  would do — dry run by default, `--apply` for that one phase (§T57).
- **Fair sweep order and a time slice (§T29, §T30)** — the sweep round-robins across
  platforms (one target per platform at a time, stalest first), so a killed run cannot starve
  the stores behind Mercari and Rakuten; each platform may spend at most
  `MAX_SECONDS_PER_PLATFORM` per sweep. Every platform writes its own `scan_runs` row, grouped
  by `sweep_id`.
- **Deep, bounded sweeps (§T13.2/§T13.5)** — see § *Sweep depth* below.
- **Identity & diffing** — listings are normalized by `item_key`; new arrivals and price drops
  are detected across scans and recorded in `price_history`.
- **Live currency** — the JPY→HKD rate refreshes on each scan and is exposed via the API.
- **Notifications (§T12/§T18)** — a rules engine decides *whether* to push, to Discord (embed
  cards), ntfy (phone push) and/or Telegram: brand filters, price thresholds, keyword and
  attribute matches, per-rule quiet hours (JST) and a dispatch log that doubles as the dedupe
  key. See § *Notifier* above.
- **Scheduling** — a configurable once-daily scan (default 09:00) via `--daemon`, or an
  instant `--now` run, also triggerable from the dashboard.
- **Retention** — aged listings, orphan rows, old scan runs and triage dumps are pruned on
  API boot, at daemon start and after every daemon scan (§ *Data retention* below).


---

## Getting Started

**Docker is the only supported runtime (since 2026-10-30).** There is no host `.venv`, no
`node_modules/` and no `python_app/data/`: every command below runs in the image. Copy-paste
run notes, port forwarding and troubleshooting are in [`RUNNING.md`](./RUNNING.md); this
section is the short path from a clean checkout to a working dashboard.

### 1. Start the stack

```bash
cp .env.example .env      # optional: notifications / proxy / scan overrides
docker compose up -d --build
docker compose logs -f fashion-worker
```

One image serves both roles; `docker-compose.yml` runs two containers sharing the named
`tracker_data` volume (`tracker.db`, the persistent Playwright profile, triage dumps):

| Service | Container | Port | Command |
| --- | --- | --- | --- |
| `dashboard` | `fashion-dashboard` | `8080:8080`, `127.0.0.1:6080` (noVNC) | `uvicorn app:app` |
| `worker` | `fashion-worker` | — | `python worker.py --daemon` |

<http://localhost:8080> serves the React dashboard built in the image's Node stage; the old
server-rendered page stays at <http://localhost:8080/legacy>. API calls are relative, so the
dashboard keeps working through a port forward or from another machine.

The database is seeded from `bookmarks.html` + the brand catalog **on first boot** (only when
the volume has no `tracker.db`), never baked into the image. `/app/data/tracker.db` in the
`tracker_data` volume is **the only live database** — there is no host copy to get out of
sync with it. `docker compose down` keeps the volume; `docker compose down -v` deletes the
database *and* the persistent browser profile.

> **`sudo`:** this box has the user in the `docker` group, so the commands above work as
> written. On a machine where the socket is root-only, prefix them with `sudo`.

### 2. Verify it works

```bash
curl -s localhost:8080/api/stats     # brands / targets / listings / last run
curl -s localhost:8080/api/scan/status
```

Then open <http://localhost:8080>: the feed loads, the scan banner reports each platform's
state (§T33), and "Scan / Pull Fresh Listings" triggers a sweep.

### 3. Run a scan by hand

```bash
# one-off scan in a throwaway container -- NOT exec'd into the daemon, which would fight it
# for the single persistent browser profile
docker compose run --rm worker python worker.py --now --platform mercari
```

A `docker compose run` container joins the `tracker_data` volume, so the rows land in the live
database and the dashboard shows them.

### 4. Gate a change (docker only)

```bash
# backend / scraper cards: the whole pytest suite in a freshly built throwaway image
docker build --target test -t furugiya-test . && docker run --rm furugiya-test

# frontend cards: type-check + the utils suite
docker build --target check .
```

The gate is part of the card workflow — see [`CONTRIBUTING.md`](./CONTRIBUTING.md) §4.

### 5. Legacy host runtime — **do not use on this box**

Before 2026-10-30 the app ran from a host `.venv` and `node_modules/`. Both are gone and a
host run would need to be rebuilt from the seeds in git. If you deliberately recreate them,
these are the historical commands and their image equivalents:

| Legacy (host, needs a rebuilt `.venv`) | Image (supported) |
| --- | --- |
| `cd python_app && uv run python worker.py --now --platform mercari` | `docker compose run --rm worker python worker.py --now --platform mercari` |
| `cd python_app && uv run python worker.py --prune` | `docker compose run --rm worker python worker.py --prune` |
| `cd python_app && uv run python tools/triage.py …` | `docker compose run --rm --entrypoint python worker tools/triage.py …` |
| `cd python_app && uv run python tools/purge_offbrand_gate.py` | `docker compose run --rm --entrypoint python worker tools/purge_offbrand_gate.py` |
| `cd python_app && uv run python tools/purge_mercari_padding.py` | `docker compose run --rm --entrypoint python worker tools/purge_mercari_padding.py` |
| `uv run pytest python_app/tests -q` | `docker build --target test -t furugiya-test . && docker run --rm furugiya-test` |
| `npm run dev` (port 3000) | `docker compose up -d --build dashboard` → <http://localhost:8080> |
| `npm run check` (= `npm run lint && npm run test:utils`) | `docker build --target check .` |

The old `python3 -m venv` + `pip install -r requirements.txt` + `./run.sh` sequence is
**legacy and unsupported** — dependencies come from `pyproject.toml` + `uv.lock` and arrive
with the next image build. `python_app/requirements.txt` and `run.sh` / `run.bat` are kept only
so that history can be revived, not used.

---

## Configuration

### Environment (`.env.example`)

`cp .env.example .env` is optional; every value has a safe default. The file is grouped, and
each group maps to a setting in `python_app/config.py`:

> **Required vs optional, what breaks when absent, and how to verify a value:** see
> [`docs/release/environment.md`](docs/release/environment.md). The tables below are the
> reference for *defaults*; that document is the reference for *failure modes* (which channel
> silently never fires, which knob can empty the feed, which variables compose does not
> forward) and carries one verification command per group.

| Group | Variables |
| --- | --- |
| App / frontend origin | `APP_URL` (self-referential links), `VITE_API_BASE` (empty = same origin in the image's build; a change needs a rebuild) |
| Notifications | `DISCORD_WEBHOOK_URL`, `NTFY_TOPIC`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` — an empty value switches that channel off |
| Scan scope / pacing | `DISABLED_PLATFORMS` (default `2ndstreet,ragtag`), `MERCARI_FETCH_DETAILS`, `MERCARI_DETAIL_LIMIT`, page budgets and stops, `MAX_SECONDS_PER_PLATFORM`, `FULL_RESWEEP` |
| Retention | `LISTING_RETENTION_DAYS`, `SCAN_RUN_RETENTION_DAYS`, `TRIAGE_RETENTION_DAYS`, `NOTIFIER_LOG_RETENTION_DAYS`, `RETENTION_VACUUM` |
| Anti-bot / CAPTCHA | `PROXY_URL`, `ALLOW_INTERACTIVE_CAPTCHA`, `CAPTCHA_WAIT_TIMEOUT_SEC`, `CAPTCHA_DISPLAY` |

`docker-compose.yml` forwards each of them to both containers and supplies the values that must
not be user-tweakable (`VNC_STATE_DIR=/tmp/vnc`, `NOVNC_BIND=0.0.0.0`, `START_WM=0`).

### Backend settings (`python_app/config.py`)

| Setting / env var | Default | Purpose |
| --- | --- | --- |
| `DAILY_SCAN_HOUR` / `DAILY_SCAN_MINUTE` | `9` / `0` | When the daily daemon scan runs. |
| `MIN/MAX_REQUEST_DELAY_SEC` | `1.5` / `3.0` | Randomized pacing between target requests. |
| `DISCORD_WEBHOOK_URL` | `""` | Discord webhook for alerts. |
| `NTFY_TOPIC` | `""` | NTFY topic (e.g. `my_designer_finds` → `https://ntfy.sh/...`). |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | `""` | Telegram bot dispatch. |
| `RAKUTEN_USED_CATEGORY_ID` | `551177` | Used/secondhand apparel category on Rakuten. |
| `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` | `25` | Cap on consignment targets scanned per store per sweep (`0` = scan all). |
| `MAX_PAGES_PER_TARGET` | `5` | Page cap per target for every store without its own budget. |
| `MAX_PAGES_<PLATFORM>` | rakuten `20`, mercari `10`, others `5` | Per-platform page budget (env wins, clamped to `MAX_PAGES_CEILING` = 60). |
| `PADDING_TAIL_RATIO` / `PADDING_TAIL_MIN_PAGES` | `0.2` / `2` | Stop a target once a page keeps less than 20% of the cards it rendered, after ≥2 pages (`padding_tail`). `0` disables it. |
| `MAX_KEPT_PER_TARGET` | `0` | Ceiling on rows one target may contribute to a sweep (`0` = unlimited); stopping records `max_kept`. |
| `MAX_SECONDS_PER_PLATFORM` | `1800` | Wall clock one platform may spend per sweep (`0` = unlimited). When the slice is spent the sweep stops starting that platform's targets, logs `[budget] …` in the run's `error_log`, and the next sweep resumes from its oldest-scanned target. |
| `FULL_RESWEEP` | off | Re-read every page instead of stopping at the first page whose cards are all already stored (`known_keys`). The daemon does one full resweep a day regardless. |
| `LISTING_RETENTION_DAYS` | `180` | Age at which a listing (and its price history) is deleted; caps what a deep backfill can keep. |
| `SCAN_RUN_RETENTION_DAYS` | `90` | Age at which a `scan_runs` row is deleted. |
| `TRIAGE_RETENTION_DAYS` | `14` | Age at which a `data/triage/` probe dump is deleted. |
| `NOTIFIER_LOG_RETENTION_DAYS` | `90` | Age at which a `notifier_log` dispatch record (which is also the dedupe key) is deleted; `0` keeps every record and dedupe never re-arms. |
| `RETENTION_VACUUM` | `1` | Checkpoint + `VACUUM` the DB after a prune that removed rows, so the file shrinks (`0` = skip). |
| `NOTIFIER_EMBEDS_PER_POST` | `10` | Discord embeds per webhook POST, clamped to `1`–`10` (Discord's ceiling). N matching items become `ceil(N/10)` requests. `1` restores one item per request. |
| `NOTIFIER_MAX_ATTEMPTS` | `3` | Attempts per message before giving up (first try + 2 retries). Only `429` and `5xx` are retried. |
| `NOTIFIER_MAX_RETRY_WAIT_SEC` | `60` | Ceiling on an honoured `Retry-After`. Past the cap the attempt is abandoned and the item's dedupe key is released for the next sweep. |

### Data retention

`retention.run_retention_cleanup()` ages out everything the tracker accumulates but no
longer reads. It runs on **API boot**, at **daemon start** and **after every daemon scan**,
so a long-running `worker.py --daemon` prunes daily instead of only when the container is
replaced. Manual run — it prints the counts it reclaimed:

```bash
docker compose run --rm worker python worker.py --prune
```

| What | Window | Notes |
| --- | --- | --- |
| `listings` + their `price_history` | `LISTING_RETENTION_DAYS` = 180 | Deletes by `first_seen_at`, sold or not. An item still on sale past the window is re-stored as "new" — and alerts once more — on the next scan. |
| orphan `price_history` / `viewed_items` | every pass | Rows whose listing is already gone. `viewed_items` has no FK, so a pruned listing used to leave a phantom viewed flag the UI still counted. |
| `scan_runs` | `SCAN_RUN_RETENTION_DAYS` = 90 | A few rows per sweep forever; only the newest run is ever shown. |
| `notifier_log` | `NOTIFIER_LOG_RETENTION_DAYS` = 90 | One row per rule x channel per notified listing; pruning it also re-arms dedupe for those items, which is what a dedupe window means. |
| `data/triage/` dumps | `TRIAGE_RETENTION_DAYS` = 14 | Scratch space written by `tools/triage.py` (probe HTML + report JSON), gitignored. |
| SQLite file size | `RETENTION_VACUUM` = on | `wal_checkpoint(TRUNCATE)` + `VACUUM` after a prune that removed rows — a `DELETE` alone only frees pages for reuse, it never shrinks the file. |

**Never pruned:** `brands`, `targets` and `app_settings` (configuration), plus
`data/browser_profile/` (Playwright's cookie/cache store — the only thing that makes the
anti-bot edges treat a scan as a returning visitor; 1.8 GB on this box, but deleting it logs
the scanners out) and `data/captcha_state/` (transient hand-off files, removed when a
challenge resolves).

### Sweep depth and advertised-vs-read parity (TASKS.md §T13.2/§T13.5)

Every store paginates and every store advertises more than one page of stock, so the
walk is judged on what it actually read, not on "it stopped":

- **Depth.** `base.paginate()` walks `config.max_pages_for(platform)` pages: 20 for
  Rakuten (≈45 cards/page, one live target advertised 841 hits), 10 for Mercari, 5 for
  the consignment stores. `MAX_PAGES_<PLATFORM>` overrides it; `MAX_PAGES_CEILING`
  stops a typo from turning one target into an hours-long walk.
- **Two stops that mean "more stock exists but it is not ours".** `padding_tail` ends
  a target whose page keeps less than `PADDING_TAIL_RATIO` of the cards it rendered
  (Rakuten pads a thin result set with other brands), and `max_kept` ends a target
  that reached `MAX_KEPT_PER_TARGET` rows. Both are reported, never silent.
- **Incremental stop.** `known_keys` (from `database.get_known_item_keys()`) stops a
  target at the first page whose cards are all already stored — every store sorts
  newest-first, so everything deeper is older. That is what makes a repeat sweep cost
  fewer page loads than the first; `FULL_RESWEEP=1` (or the daemon's once-a-day run)
  re-reads everything so price drops and sold flags stay fresh.
- **Parity.** The `[PAGE]` line reports `pages= items= stop=` plus, when measured,
  `adv=` (the count the page advertises), `cards=` (grid matches) and `examined=`
  (cards the parser looked at). The read-only harness prints the same numbers:

  ```bash
  docker compose run --rm --entrypoint python worker \
    tools/triage.py --platform bazzstore --limit 1
  ```

  It prints an **ADVERTISED-vs-READ PARITY** table (`DEPTH` = read/advertised, `MATCH` =
  examined/cards, `GATE` = read/examined, `PAGE1` = read/cards on page 1) and a
  roll-up per platform. `-` means "not measured", never zero. It writes nothing to the
  DB and runs no scan.

### Consignment targets

`bookmarks_parser.py` seeds **one search target per active catalog brand per consignment
store**, so a store is no longer limited to the handful of hand-curated bookmarks
(`five hand-curated brand searches`). The seed is gap-filling: a brand that
already has a target on a store is left alone, so a re-seed adds zero rows and never
overwrites a curated URL (e.g. a hand-picked Vector Park brand-facet link).

| Store | Generated search URL |
| --- | --- |
| Trefac | `https://www.trefac.jp/store/tcpsb/?srchword=<term>&order=new` |
| Vector Park | `https://vector-park.jp/list/?kw=<term>&od=4&lm=180` |
| Kindal | `https://shop.kind.co.jp/search?q=<term>&sort=number-extra-sort1-descending` |
| Bazzstore | `https://ec.bazzstore.com/pages/search-results-page?q=<term>` |
| 2nd Street *(parked)* | `https://www.2ndstreet.jp/search?keyword=<term>&sortBy=arrival` |
| RAGTAG *(parked)* | `https://www.ragtag.jp/search?ff=1&limit=200&fr=<term>&so=NEW&aid=floor__menu-search` |

`<term>` is the brand's curated override if one exists (`CONSIGNMENT_SEARCH_OVERRIDES`,
e.g. `Yohji Yamamoto POUR HOMME` → `Yohji Yamamoto`), else its catalog `keyword`, else its
name. Terms are percent-encoded with `%20` for spaces, matching the links the stores emit.

With 50 catalog brands and 4 scanned stores that is 49 targets per store. To keep a sweep
bounded, the worker scans at most `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` (default 25)
targets **per store per sweep**, oldest `last_scanned_at` first, so each store's brands are
covered every two sweeps instead of every sweep. A capped sweep takes ~1 h 35 m rather than
~2 h 15 m; set the variable to `0` to scan everything every time.

The sweep is **round-robined across platforms** (`worker.interleave_platforms()`), one target
per platform at a time, each platform starting from its stalest target (§T29). A sweep is a
multi-hour job that a `docker compose up --build` can cut short at any point, and the previous
`platform ASC` order meant a kill inside the first ~70 minutes left the consignment stores
untouched for days — Mercari owned the first hour, Rakuten the next, and the stores never ran.

### Parked platforms

**2nd Street** and **RAGTAG** sit behind an Akamai edge that answers this host with HTTP 403,
so scanning them only burns sweep time. They are listed in `DISABLED_PLATFORMS` (default
`2ndstreet,ragtag`) and are skipped by `run_scan()` — no target is attempted, no `scan_runs`
row is written, and the UI labels them `parked` rather than `never scanned` (§T33). Their
generated target URLs are still seeded, so reopening them is an env change
(`DISABLED_PLATFORMS=""`) once §T1 provides working egress — that is card **§T1**. `PROXY_URL`
alone is not it: since §T45 no browser context reads that value, and per-platform egress needs a
second browser context with its own cookie profile (one sweep opens one context,
`worker.py:489`).

---

## Worker CLI Reference

Run it with `docker compose run --rm worker python worker.py <flags>`. The daemon
(`fashion-worker`) already runs `--daemon`; a `run --rm` container is for one-off work.

| Flag | Description |
| --- | --- |
| `--now` | Run a full scan immediately. |
| `--brand <name>` | Only scan targets matching this brand name. |
| `--platform <name>` | Only scan one platform (`mercari`, `rakuten`, `2ndstreet`, …). |
| `--headed` | Run with a visible browser (useful for debugging). |
| `--daemon` | Run continuously, triggering the once-daily scheduled scan. |
| `--prune` | Run the retention pass once and print what it reclaimed, then exit. |
| `--allow-captcha` | Pause on an anti-bot challenge and wait for a human (§T24/§T27). |
| `--display <:n>` | X display for the headed solve browser (default `CAPTCHA_DISPLAY`). |

---

## Backend API

The FastAPI server (`python_app/app.py`) exposes a REST API on port 8080:

| Endpoint | Method | Description |
| --- | --- | --- |
| `/` | GET | Dashboard HTML page (built React UI when `python_app/web/` exists in an image, otherwise the legacy page). |
| `/legacy` | GET | Legacy server-rendered dashboard (always available). |
| `/api/stats` | GET | System stats (brands, targets, listings, price drops, last run). |
| `/api/brands` | GET | Brand catalog. |
| `/api/targets` | GET | Scrape target URLs (filter by `platform`). |
| `/api/listings` | GET | Feed window, paged: `brand`/`platform`, `limit` (≤2000), `offset`, `days` (`30`, a number or `all`), `per_platform_limit` (`0` = uncapped). Pages are disjoint and platform-fair. |
| `/api/listings/count` | GET | `{ total, by_platform, all_total }` for the same filters. `total` is the **platform-scoped** pager denominator (`page X of N`); `by_platform` / `all_total` ignore `platform=` and describe the whole brand+days window — the platform pills read those. |
| `/api/price-drops` | GET | Recent price-drop records. |
| `/api/items/viewed` | GET | Item keys the user marked as seen. |
| `/api/items/{item_key}/view` | POST | Mark an item as seen. |
| `/api/items/{item_key}/toggle-view` | POST | Toggle an item's seen status. |
| `/api/exchange-rate` | GET | The **stored** JPY rate for `target` (default `HKD`, §T57): `rate`/`rates`, `updated_at`, `age_seconds`, `source` (`open.er-api` or `fallback`), `rate_known`, `stale`, `error`. Answers from the database only; `force_refresh=true` runs the same refresh the worker's sweep runs. The rate itself is refreshed by `worker.run_scan()` at the top of **every pull**, stored in `app_settings`, so all clients read one number and none of them needs to be open for it to move. |
| `/api/scan` | POST | Trigger an on-demand scan (`brand`, `platform`, `headed`, `allow_captcha`). When no display exists it runs headless and says why in `reason` (§T24). |
| `/api/scan/status` | GET | Scan progress / status: `awaiting_captcha`, `blocked_targets`, `display_available`, `vnc_url`, and `platforms[]` — the per-platform scan state the pills and coverage strip read (§T30/§T33). |
| `/api/scan/ack` | POST | Acknowledge an interactive CAPTCHA was solved (`token` param) and resume the scan. |
| `/api/captcha/policy` | GET | Current "CAPTCHA help" switch state (+ `vnc_url`, `display`, `wait_timeout_sec`). |
| `/api/captcha/policy` | POST | Runtime-toggle the switch (`allow=true\|false`); memory-only, not persisted. |
| `/api/captcha/cancel` | POST | Give up on the pending challenge (`{"status":"no_pending"\|"cancelled"}`). |
| `/api/builder` | POST | Generate compliant Mercari / Rakuten search URLs. |

---

## Database

**`/app/data/tracker.db` in the `tracker_data` volume** is the live SQLite database, opened
in **WAL mode** for concurrent reads (dashboard) and writes (worker). Core tables:

- `brands` — curated brands, Mercari brand IDs, categories, keywords, exclusions.
- `targets` — search URLs to scan, with platform, sort mode and `last_scanned_at` (NULL means
  never scanned — the evidence behind the §T33 "never scanned" state).
- `listings` — normalized item records (`item_key` is unique), including `posted_at` (the
  marketplace's own listing date; blank for Rakuten / consignment / pre-2026-10-28 rows).
- `price_history` — historic price updates (price drops).
- `scan_runs` — scan telemetry and error logs; one row per platform per sweep, grouped by
  `sweep_id` (§T30), with cut-off reasons in `error_log`.
- `viewed_items` — which items the user has already seen.
- `app_settings` — runtime settings that survive a restart.

The schema lives in `python_app/database.py`; `PLAN.md` §3 carries the original spec (it
predates `posted_at`, `sweep_id` and `app_settings`).

---

## Development & Tooling Notes

- **No host toolchain.** Python deps live in `pyproject.toml` + `uv.lock` and are baked into
  the image; frontend deps are `package-lock.json` and are installed in the image's Node
  stage. Nothing is installed on the host, and `pip install` / `uv add` on the host are not
  part of any workflow (`.clinerules`). A dependency change lands in the lockfile and arrives
  with the next `docker compose up -d --build`.
- **Gates run in the image** — `docker build --target test …` and `docker build --target
  check .`. The card workflow that uses them (branch, `TASKS.md` update, definition of done)
  is [`CONTRIBUTING.md`](./CONTRIBUTING.md); it is not repeated here.
- **The backend runs from `/app`** in the image, which is `python_app/`. Its modules use
  cwd-relative imports (`from config import …`, `import worker`), so any manual invocation
  must keep `worker`'s workdir — `docker compose run --rm --entrypoint python worker …` does.
- **Node ≥ 20 is required to build the UI.** Tailwind CSS v4 (`@tailwindcss/oxide`) only ships
  native binaries for Node ≥ 20; the image uses `node:22`, so a host Node version is
  irrelevant to a build.
- **`DISABLE_HMR`** — Vite HMR / file-watching can be turned off with this env var to reduce
  flicker and CPU during agent edits.

---

## Roadmap

> **The active, prioritised backlog lives in [`TASKS.md`](./TASKS.md)** — grounded in the
> live database, one card per chat, with an evidence table per closed card. The T-number
> registry is `TASKS.md` §3. Nothing below is a backlog: shipped items are recorded once, and
> the open items are architectural direction, each pointing at the card that owns it.

**Shipped (the shape of the system today)**

- **Docker-only runtime** (§T11, §T25) — one image, two containers (`fashion-dashboard` on
  `:8080`, `fashion-worker` daemon) sharing the `tracker_data` volume; the pytest suite runs
  from the image's `test` stage and the frontend check from its `check` stage.
- **Sweeps that finish and can be trusted** (§T29, §T30) — a round-robin platform order so no
  store starves, per-sweep time slices, one `scan_runs` row per platform, and per-target
  failures persisted as they happen.
- **Visible scan state** (§T33) — every platform is labelled `scanned` / `scanned · 0 rows` /
  `never scanned` / `parked` / `state unknown`, in words.
- **CAPTCHA handling that works in a container** (§T24, §T27) — headless fallback when no
  display exists, and Xvfb + x11vnc + noVNC in both services so the in-app panel has a
  surface. Design note: `PLAN.md` §9.
- **Deep, cheap-again sweeps** (§T13.1–§T13.7) — Mercari's `nextPageToken` walk, Rakuten's
  20-page budget, `padding_tail` / `max_kept` / `known_keys` stops, and live parity
  measurement through `tools/triage.py`.
- **A feed you can actually navigate** (§T17, §T20, §T22, §T23, §T28) — paging over the whole
  retained window, listed-date sorting with a visible fallback, authoritative empty answers,
  a platform view composed by brand rank, and server-side pill counts.
- **Consignment coverage and honesty** (§T2, §T16, §T10) — one target per catalog brand per
  store, Kindal reading its search payload instead of the newest-16 grid, and 2nd Street +
  RAGTAG parked rather than scanned into a 403.
- **Retention** (§T15) — listings, orphans, scan runs and triage dumps are aged out on boot,
  at daemon start and after every daemon scan.

**Open, by owner**

- **Reopen 2nd Street + RAGTAG** (§T1, parked since §T10) — they sit behind Akamai, so the
  fix is working egress, not a parser. Not a setting: `PROXY_URL` is unwired since §T45 and a
  per-platform proxy needs a second browser context (§ *Parked platforms* above).
- **Kindal + Bazzstore depth** (§T5) — the Shopify-class stores still have the thinnest
  coverage of the four scanned consignment chains.
- **Notifier: the two run-level triggers** (§T18 residual) — `scan_health` (WAF block, challenge,
  zero-yield, crash) and `daily_digest` are stored and round-trip but never dispatch: the engine
  evaluates one listing at a time, and these describe a sweep. The Notifier tab labels them
  "not sent yet" rather than shipping a silent toggle. A run-level evaluator is the missing
  piece and has no card yet.
- **A single API contract** — the React app and FastAPI agree today by convention
  (`src/types.ts` mirrors the payloads). A generated contract would remove the last place they
  can drift; no card owns it yet.

> Rakuten still derives `category` from the target's `category_id` plus a title-keyword
> fallback (`python_app/categories.py`) rather than reading it per listing. That was §T6, which
> closed as superseded by §T13.3/§T20 — it is **not** on this roadmap and has no card; revisit
> only if a real gap shows in the feed.
