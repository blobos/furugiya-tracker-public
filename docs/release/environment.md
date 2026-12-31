# Environment reference — every variable, what it defaults to, and what breaks

> **Status:** written 2026-11-09 against `main` @ `7ec12b9` (the merge of §T37). Closes the
> env-var gap §T37 R1 enumerated. **No application code changed** — every value here is what
> `python_app/config.py` already does. Where a variable has no sane default, this document
> names the value an operator must set; it does not invent a default.

**What this file answers, and what it does not.** `RUNNING.md` owns *how to run* the stack;
`.env.example` lists *the keys*; `README.md` § *Configuration* lists *the defaults*. None of
them says **required vs optional**, **what happens when a value is absent**, or **how to prove
a value was picked up**. That is this file. It does not repeat the run commands.

| Question | Document |
| --- | --- |
| How do I start the stack? | [`RUNNING.md`](../../RUNNING.md) § *Docker* |
| Which keys exist, with prose about each? | [`.env.example`](../../.env.example) |
| Defaults, in one table | [`README.md`](../../README.md) § *Configuration* |
| **Required vs optional, absent behaviour, verification** | **this file** |
| Why this file exists (risk R1) | [`stabilization-audit.md`](./stabilization-audit.md) § *R1* |

---

## 0. How to re-verify the count

`config.py` reads **25** distinct variables through `os.getenv` (**26** call sites — the 26th
is `max_pages_for()`'s dynamic `MAX_PAGES_<PLATFORM>` lookup, which is one call for any
platform name, so it cannot appear in a static list). Both figures are reproducible:

```bash
# 25 — the number this document enumerates, one per entry below
grep -o 'os.getenv("[A-Z0-9_]*"' python_app/config.py | sort -u | wc -l

# 26 — call sites, because max_pages_for() computes its key at run time
grep -c 'os.getenv' python_app/config.py
```

```console
$ grep -o 'os.getenv("[A-Z0-9_]*"' python_app/config.py | sort -u | wc -l
25
$ grep -c 'os.getenv' python_app/config.py
26
```

**25 is the number to re-check.** If a later card adds a knob and this document is not updated,
the first command returns 26 and this reference is out of date. Every one of the 25 is enumerated
below, grouped, and each entry states *what happens when it is absent* — not only what it does.

### Required vs optional — the short answer

**No variable is required to boot.** All 25 default, so a container with an empty environment
starts and scans. That is deliberate (a missing webhook must never stop a scan) and it is also
the hazard: **a typo takes the default silently**, and several defaults make the inventory
quietly wrong rather than loudly broken.

One feature is **dead without a value** — it does nothing at all, with no error — and one key is
**accepted but does nothing either way**:

| Feature | Variable(s) it needs |
| --- | --- |
| notifications | `DISCORD_WEBHOOK_URL`, or `NTFY_TOPIC`, or **both** `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` |
| reaching the Akamai-parked platforms | **no variable reaches them any more.** `PROXY_URL` is still read but no browser context consumes it (§5, §T45); it used to need `PROXY_URL` **and** an empty `DISABLED_PLATFORMS`, and even then it never un-parked anything (§8) |

`TELEGRAM_BOT_TOKEN` without `TELEGRAM_CHAT_ID` is a channel that resolves a transport but cannot
address a chat, so it never sends — **required as a pair**.

Four more are **dangerous when set wrong** rather than when absent: `LISTING_RETENTION_DAYS`,
`MAX_PAGES_PER_TARGET`, `MAX_SECONDS_PER_PLATFORM`, `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM`. The
*values* in §8 are what empties a table or stops a store being scanned.

| Class | Count | Meaning |
| --- | --- | --- |
| **Required for a feature** | 4 keys / 2 features | absent → that feature silently never works |
| **Optional, safe default** | 15 | absent → documented default, nothing breaks |
| **Optional, dangerous when set wrong** | 4 | absent is fine; a bad *value* is the risk |
| **Diagnostic, never set in a deployment** | 1 | setting it disables the verified primary path |
| **Accepted, not wired** | 1 | read by `config.py`, consumed by nothing — setting it changes nothing (§T45) |
| | **25** | matches §0 |

`PROXY_URL` moved from the first row to the last on 2026-11-11 (§T45): it used to be the
"required for a feature" key for reaching the parked platforms, and no longer routes a browser.

One more count worth knowing up front: `docker-compose.yml` forwards **22 of the 25**. The three it
does not — `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM`, `VNC_URL`, `BAZZSTORE_FORCE_JSON` — **cannot be
set from `.env` at all** and always take the `config.py` default in the containers (§5).

### The 25 keys, one row each — the coverage checklist

Re-verify acceptance (a) mechanically: every key below appears in the section named, and the list is
the output of the §0 command. Three rows share a heading with a partner (`PADDING_TAIL_*`,
`MERCARI_*`, the Telegram pair), which is why `grep '^### `' | wc -l` returns **22** headings for
**25** keys.

| # | Key | § | Class |
| --- | --- | --- | --- |
| 1 | `MAX_PAGES_PER_TARGET` | 1 | optional · silent under-collection |
| 2 | `MAX_KEPT_PER_TARGET` | 1 | optional, safe |
| 3 | `PADDING_TAIL_RATIO` | 1 | optional, safe |
| 4 | `PADDING_TAIL_MIN_PAGES` | 1 | optional, safe |
| 5 | `FULL_RESWEEP` | 1 | optional, safe |
| 6 | `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` | 1 | **dangerous when wrong** · not forwarded by compose |
| 7 | `MAX_SECONDS_PER_PLATFORM` | 1 | **dangerous when wrong** · owns W9 staleness |
| 8 | `MERCARI_FETCH_DETAILS` | 1 | optional, safe |
| 9 | `MERCARI_DETAIL_LIMIT` | 1 | optional, safe |
| 10 | `DISABLED_PLATFORMS` | 1 | optional · exact-match names only |
| 11 | `DISCORD_WEBHOOK_URL` | 2 | **required for Discord** |
| 12 | `NTFY_TOPIC` | 2 | **required for ntfy** |
| 13 | `TELEGRAM_BOT_TOKEN` | 2 | **required for Telegram** (with 14) |
| 14 | `TELEGRAM_CHAT_ID` | 2 | **required for Telegram** (with 13) |
| 15 | `LISTING_RETENTION_DAYS` | 3 | **dangerous when wrong** · can empty the feed |
| 16 | `SCAN_RUN_RETENTION_DAYS` | 3 | optional, safe |
| 17 | `TRIAGE_RETENTION_DAYS` | 3 | optional, safe |
| 18 | `NOTIFIER_LOG_RETENTION_DAYS` | 3 | optional · `0` = forever, by design |
| 19 | `RETENTION_VACUUM` | 3 | optional, safe |
| 20 | `ALLOW_INTERACTIVE_CAPTCHA` | 4 | optional, safe |
| 21 | `CAPTCHA_WAIT_TIMEOUT_SEC` | 4 | optional, safe |
| 22 | `VNC_URL` | 4 | optional · not forwarded by compose |
| 23 | `CAPTCHA_DISPLAY` | 4 | optional, safe |
| 24 | `BAZZSTORE_FORCE_JSON` | 4 | **diagnostic — never set in a deployment** · not forwarded |
| 25 | `PROXY_URL` | 5 | **accepted, not wired** — no browser context reads it until §T1 |

---

## 1. Scanning — how deep a sweep walks

These decide how much stock one sweep reads. Every one is **optional**; none errors when
absent. Four of them are the difference between "the feed is right" and "the feed looks fine
but is 27% of the inventory" (§T13.2).

### `MAX_PAGES_PER_TARGET` — optional, default `5`

- **What it does:** page cap for every target on a store without its own budget. `max_pages_for()`
  resolves `MAX_PAGES_<PLATFORM>` → per-platform default → this.
- **Absent:** `5` pages per target. Rakuten and Mercari still walk deeper (below); every other
  store reads 5 pages. **This is the silent under-collection knob:** 5 pages of a ~45-card
  Rakuten page is ~27% of one brand (§T13.2).
- **Malformed:** non-numeric (`five`) or **empty** (`MAX_PAGES_PER_TARGET=`) raises `ValueError`
  at **import** — `config.py` cannot be imported, so the API and the worker both fail to start.
  `0` or negative does not raise; `max_pages_for()` clamps the effective walk to **1** page.
- **Verify:** `docker compose exec worker python -c "import config; print(config.MAX_PAGES_PER_TARGET)"`

### `MAX_PAGES_<PLATFORM>` — optional, no default (dynamic key)

- **What it does:** per-store override, e.g. `MAX_PAGES_KINDAL=42` for a one-off full crawl. The
  key is built from the platform name: upper-cased, every non-alphanumeric run replaced by `_` —
  `vector_park` → `MAX_PAGES_VECTOR_PARK`, `2ndstreet` → `MAX_PAGES_2NDSTREET`. It wins over the
  per-platform default and is clamped to `MAX_PAGES_CEILING` = **60**.
- **Not one of the 25** because the name is computed at run time (§0).
- **Absent:** the per-platform default (`rakuten` `20`, `mercari` `10`), then
  `MAX_PAGES_PER_TARGET` (`5`).
- **Malformed:** non-numeric or `0` is **ignored**, not an error — resolution falls through to the
  default. A value above 60 is silently clamped to 60 (that is the point of the ceiling:
  `MAX_PAGES_RAKUTEN=2000` must not become an hours-long walk).
- **Verify:** `docker compose exec worker python -c "import config; print(config.max_pages_for('rakuten'))"`
  (and the same for `'mercari'`, `'kindal'`, `'vector_park'`).
- **⚠ Only `MAX_PAGES_RAKUTEN` and `MAX_PAGES_MERCARI` are forwarded by compose** (§5), so
  `MAX_PAGES_KINDAL=42` in `.env` does **nothing** to the containers.

### `MAX_KEPT_PER_TARGET` — optional, default `0` (unlimited)

- **What it does:** ceiling on how many rows one target may contribute to one sweep, so a store
  that answers a thin brand with its whole catalogue cannot eat the sweep.
- **Absent / `0` / negative:** no cap (`max(0, …)`, so a negative is clamped to 0 = unlimited).
- **Malformed:** non-numeric or empty raises `ValueError` at import.
- **Verify:** `docker compose exec worker python -c "import config; print(config.MAX_KEPT_PER_TARGET)"`

### `PADDING_TAIL_RATIO` / `PADDING_TAIL_MIN_PAGES` — optional, defaults `0.2` / `2`

- **What they do:** stop a target when a page keeps less than this **share** of the cards it
  rendered (a keyword-padded store's tail — Rakuten fills thin results with other brands), but
  never before `PADDING_TAIL_MIN_PAGES` pages, because one thin page is normal.
- **Absent:** `0.2` / `2`. `PADDING_TAIL_RATIO=0` (or negative) **disables the stop**
  (`base.should_stop_for_padding()` returns `False`), so every target walks its full page cap.
- **Malformed:** `PADDING_TAIL_RATIO` is parsed as `float`, so `0,2` (a comma) or `20%` raises
  `ValueError` at import. `PADDING_TAIL_MIN_PAGES` is an `int`, same failure.
- **Verify:** `docker compose exec worker python -c "import config; print(config.PADDING_TAIL_RATIO, config.PADDING_TAIL_MIN_PAGES)"`

### `FULL_RESWEEP` — optional, default off

- **What it does:** re-reads every page of every target instead of stopping at the first page whose
  cards are all already stored. Needed to pick up price drops and sold flags.
- **Absent:** incremental sweep. **Safe**, because the daemon forces a full resweep every
  `FULL_RESWEEP_EVERY_DAYS` (default 7, §T78) regardless (`worker.should_full_resweep()`), so an
  incremental sweep is never the only sweep.
- **Malformed:** never raises. Only `1` / `true` / `yes` (case-insensitive) enable it, so
  `FULL_RESWEEP=on` is **silently off** — the one place a plausible-looking value is wrong.
- **Verify:** `docker compose exec worker python -c "import config; print(config.FULL_RESWEEP)"` → `True`/`False`.

### `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` — optional, default `25`

- **What it does:** at most N targets per budgeted store per sweep (`trefac`, `vector_park`,
  `bazzstore`, `kindal`), oldest `last_scanned_at` first, so 50 brands rotate instead of every
  sweep reading every brand. Mercari and Rakuten are never capped. `0` = no cap (~doubles sweep
  time).
- **Absent:** `25` per store per sweep — all 50 brands covered every 2 sweeps.
- **`0` / negative:** **no cap — scan every target every sweep** (`select_targets_for_scan()`
  returns `list(targets)` when `cap <= 0`), which roughly doubles sweep time. Measured with
  `-5`: 523 of 523 targets selected. So a negative value is *not* a narrower budget, it is no
  budget at all — the opposite of what the sign suggests.
- **Malformed:** non-numeric or empty raises `ValueError` at import.
- **Verify:** `docker compose exec worker python -c "import config; print(config.MAX_CONSIGNMENT_TARGETS_PER_PLATFORM)"`
- **⚠ Not forwarded by `docker-compose.yml`.** It is in `.env.example` and in `config.py`, but the
  `x-app-env` block does not pass it, so a value in `.env` has **no effect on the containers** —
  the code default `25` always wins. See §5.

### `MAX_SECONDS_PER_PLATFORM` — optional, default `1800` (30 min), `0` = unlimited

- **What it does:** wall-clock slice one platform may spend inside one sweep. Once it is spent the
  sweep stops *starting* that platform's targets, writes a `[budget] …` line into the run's
  `error_log`, and the next sweep resumes from the oldest-scanned target. A cut target is
  deferred, never dropped.
- **Absent:** `1800` s. **This knob owns §T37 W9's staleness:** measured live, Rakuten clears only
  14 of 141 targets per sweep inside its slice and its newest row was 4 days older than Mercari's.
- **`0`:** **no slice — unlimited.** The sweep spends as long as it takes on one platform, which is
  the pre-§T30 behaviour: a slow store starves every store queued behind it. Negative clamps to 0,
  so it means unlimited too.
- **Malformed:** non-numeric or empty raises `ValueError` at import.
- **Verify:** `docker compose exec worker python -c "import config; print(config.MAX_SECONDS_PER_PLATFORM)"`

### `MERCARI_FETCH_DETAILS` / `MERCARI_DETAIL_LIMIT` — optional, defaults on / `5`

- **What they do:** open each (new) Mercari item page to read the true condition, size, seller,
  listed date and original price; `MERCARI_DETAIL_LIMIT` caps item pages per target.
- **Absent:** enrichment on, 5 detail fetches per target. Cost context: 88 active Mercari targets
  × 5 ≈ 440 extra page loads per sweep; 15/target would add ~1,300 (~1 hour).
- **`MERCARI_DETAIL_LIMIT=0`:** enrichment still runs but slices `to_enrich[:0]` — **zero** item
  pages are opened, so every row silently loses condition/size/seller. `MERCARI_FETCH_DETAILS=0`
  is the honest way to switch it off.
- **Malformed:** `MERCARI_FETCH_DETAILS` never raises (`on` is silently off; only `1`/`true`/`yes`
  enable it). `MERCARI_DETAIL_LIMIT=five` or empty raises `ValueError` at import.
- **Verify:** `docker compose exec worker python -c "import config; print(config.MERCARI_FETCH_DETAILS, config.MERCARI_DETAIL_LIMIT)"`

### `DISABLED_PLATFORMS` — optional, default `2ndstreet,ragtag`

- **What it does:** platforms that are **never scanned** and are hidden from the feed and the pill
  counts. `2ndstreet` and `ragtag` sit behind an Akamai edge that answers this host with HTTP 403
  (§T1/§T10), so a sweep on them pays a browser launch, a WAF counter tick and rate-limit sleeps
  per target and stores zero rows.
- **Absent:** those two parked — the safe default, and the set compose supplies.
- **`""`:** **nothing parked** — every platform is scanned. That is the documented one-off probe for
  checking whether a block has lifted.
- **Malformed:** values are lower-cased and stripped, so `" RaGtag , 2ndstreet "` works. But an
  **exact-match** name is required: `DISABLED_PLATFORMS="2nd street,ragtag"` (with a space) leaves
  `2ndstreet` **scannable** — the entry silently does not match and the sweep pays for 49 targets
  of guaranteed 403. Measured: 523 targets → **474** scannable instead of **425**.
- **Verify:** `docker compose exec worker python -c "import config; print(sorted(config.DISABLED_PLATFORMS))"`
  and, for the effect on a real sweep, `curl -s localhost:8080/api/stats | jq .disabled_platforms`.

---

## 2. Notifier — the four keys that make a channel exist

All four are **optional** (empty = that channel is skipped entirely: `notify_new_listing()` gates
on the credential resolving) and all four are **required for their feature** — without them the
channel never fires and **the scan still reports `completed`**. The failure is invisible unless you
open the Notifier tab or read `notifier_log`.

Two precedence rules matter before the entries (§T12): **a value saved through
`POST /api/notifier/settings` wins over the environment variable**, and clearing it with `""` hands
the field back to env. So a dead channel can be *saved* — check `GET /api/notifier/settings`'s
`source`, not just the environment (§7).

### `DISCORD_WEBHOOK_URL` — required for Discord, default `""`

- **What it does:** Discord incoming-webhook URL, `https://discord.com/api/webhooks/<id>/<token>`.
- **Absent / `""`:** the Discord transport is never called. No error, no log line beyond the
  per-item print — the channel is simply not in the fan-out.
- **Malformed:** a syntactically valid but wrong URL **does not fail at scan time**: the transport
  returns `SendResult(ok=False)` and `notify_new_listing()` prints
  `[WARN] discord rejected the request (HTTP 401): Invalid Webhook Token`. The scan still ends
  `completed`. 401 = wrong token, 404 = webhook deleted (§8).
- **Verify:** `GET /api/notifier/settings` → `channels.discord.fields.webhook_url.set` must be
  `true` and `source` must be `env` or `settings`. Then send a real message with
  `POST /api/notifier/test` (§6, §7).

### `NTFY_TOPIC` — required for ntfy, default `""`

- **What it does:** ntfy topic name (`my_designer_finds` → `https://ntfy.sh/my_designer_finds`)
  **or** a full `https://…` URL, which is what lets a self-hosted ntfy be used without a code
  change.
- **Absent / `""`:** the ntfy transport is never called.
- **Malformed:** a bad topic usually still gets HTTP 200 from ntfy.sh — it accepts unknown topics
  and simply holds the message — so **a wrong topic is silent**: the message goes to a topic nobody
  subscribed to. Only structurally invalid names 404: measured, a target of
  `a-topic-that-is-not-allowed-###` → `HTTP 404 page not found`.
- **Verify:** `GET /api/notifier/settings` → `channels.ntfy.fields.topic.set`; the value returns
  masked (`••••name`, or `••••` alone when the topic is ≤ 8 characters — §7).

### `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` — required as a **pair**, both default `""`

- **What they do:** the bot token from @BotFather, and the chat to post into.
- **Absent — either one:** the channel never fires. `notify_new_listing()` requires *both* to
  resolve before it calls the transport, so a token with no chat id is a silent no-op, not a
  half-working channel.
- **Malformed:** a revoked token → `HTTP 401 Unauthorized`; a valid token with the **wrong chat id**
  → `HTTP 400 "Bad Request: chat not found"` (both measured, §8). Neither stops a scan. The bot
  must also have been started by / added to that chat — Telegram can only message a chat the bot
  can see.
- **Verify:** `GET /api/notifier/settings` → `channels.telegram.configured` must be `true` (it is
  `true` only when *every* field has a value). `chat_id` is **not** masked (`"secret": false`) — it
  names a chat, is useless without the token, and the UI has to show it to make it editable.

---

## 3. Retention — five knobs, one of them can empty the feed

All five are **optional** and all five are defaulted or clamped so an absence is safe. The danger is
never a missing value; it is a *small* one, because retention runs on **API boot**, at **daemon
start** and **after every daemon scan** — so a bad window prunes immediately and irreversibly.

**These five are no longer only `.env` (§T66).** They are also editable on the dashboard's
**Options → Retention** card, which writes `app_settings` keys under `retention.*`. The precedence
is: **a stored value overrides the `.env` value here, and the effective value is resolved at call
time** (`settings.effective_windows()`), so a saved window takes effect at the next prune with no
restart and cannot be undone by one. The `.env` values below are therefore the *default a field
falls back to when it is cleared*, and clearing a field (`POST /api/settings {"listings_days": null}`)
is how to hand it back to this file.

```bash
# what is in force, and where each value came from
curl -s localhost:8080/api/settings | jq '.fields | map_values({value, env_default, overridden, live})'
```

### `LISTING_RETENTION_DAYS` — optional, default `180`, clamped `≥ 1`

- **What it does:** deletes `listings` (and the `price_history` / `viewed_items` rows hanging off
  them) whose `first_seen_at` is older than this. It is also the **hard ceiling on what a deep
  backfill can ever keep** (§T13.7).
- **Absent:** `180` days. Measured on the live 45,711-row DB: 180 and 30 would delete **0** rows
  (the oldest row is `2026-10-30 09:00:50`), 7 would delete **23,291**, and 1 would delete
  **45,605**. The window is far more dangerous than it looks precisely because the whole DB is young.
- **`0` / negative:** clamped to **1 day** (`max(1, …)`) — a typo cannot empty the table, but `1` is
  still a near-wipe of a young DB.
- **Malformed / empty:** `LISTING_RETENTION_DAYS=` (present but empty) or `abc` raises `ValueError`
  at import → the API and worker both fail to start. An **unset** variable is fine; an **empty** one
  is fatal. That asymmetry is worth remembering.
- **Verify:** `docker compose exec worker python -c "import config; print(config.LISTING_RETENTION_DAYS)"`

### `SCAN_RUN_RETENTION_DAYS` — optional, default `90`, clamped `≥ 1`

- **What it does:** ages out `scan_runs` (one row per platform per sweep, so a few rows a day
  forever). Only the newest run is ever shown in the UI.
- **Absent:** `90` days (~3 months).
- **`0` / negative:** clamped to **1 day** — safe, the history the UI shows just shrinks to today.
- **Malformed:** non-numeric or empty (`SCAN_RUN_RETENTION_DAYS=`) → `ValueError` at import, nothing starts.
- **Verify:** `docker compose exec worker python -c "import config; print(config.SCAN_RUN_RETENTION_DAYS)"`

### `TRIAGE_RETENTION_DAYS` — optional, default `14`, clamped `≥ 1`

- **What it does:** deletes `data/triage/` probe dumps (`tools/triage.py` scratch space — HTML
  snippets + report JSON), gitignored and read by nothing in the app.
- **Absent:** `14` days.
- **`0` / negative:** clamped to **1 day** — safe, this is scratch space only.
- **Malformed:** non-numeric or empty → `ValueError` at import, nothing starts.
- **Verify:** `docker compose exec worker python -c "import config; print(config.TRIAGE_RETENTION_DAYS)"`

### `NOTIFIER_LOG_RETENTION_DAYS` — optional, default `90`, **not** clamped below 0

- **What it does:** ages out `notifier_log`. That row is **also the dedupe key**, so the window must
  outlast a re-scan of the same stock — pruning it re-arms dedupe for those items.
- **Absent:** `90` days.
- **`0`:** **keeps every record forever, and dedupe never re-arms.** That is a valid choice, not a
  bug — the one retention knob where `0` is meaningful rather than a typo. Negative clamps to 0.
- **Malformed / empty:** `ValueError` at import.
- **Verify:** `docker compose exec worker python -c "import config; print(config.NOTIFIER_LOG_RETENTION_DAYS)"`

### `RETENTION_VACUUM` — optional, default **on**

- **What it does:** after a prune that actually removed rows, `database.compact_database()`
  checkpoints the WAL and `VACUUM`s, because a `DELETE` only frees pages for reuse — the file never
  shrinks otherwise.
- **Absent:** on (`"1"`).
- **`0`:** off. A VACUUM holds a write lock for its duration, which is the reason to switch it off on
  a very large DB (§T37 R5).
- **Malformed:** never raises — only `1`/`true`/`yes` enable it, so `RETENTION_VACUUM=on` is silently
  **off**. It is the one retention knob that cannot break a boot with a bad value.
- **Verify:** `docker compose exec worker python -c "import config; print(config.RETENTION_VACUUM)"` → `True`/`False`.
  A manual prune prints what it reclaimed: `docker compose run --rm worker python worker.py --prune`.

---

## 4. Display / CAPTCHA — the human-in-the-loop surface

### `ALLOW_INTERACTIVE_CAPTCHA` — optional, default **off**

- **What it does:** lets a scan *block* on an interactive anti-bot challenge and wait for a human
  (headed browser, or challenge URL + `POST /api/scan/ack?token=…`). Off by default so the
  unattended 09:00 daemon never silently hangs.
- **Absent:** off — a challenge is classified and the target is dropped as `blocked`.
- **Malformed:** never raises. Only `1`/`true`/`yes` enable it, so `true` works but **`on` does not**.
- **Runtime override:** the **CAPTCHA help** switch in either dashboard sets the same policy in the
  API process's memory only, and it **resets to this variable on restart**.
- **Verify:** `curl -s localhost:8080/api/captcha/policy | jq .allow_captcha` (that is the *runtime*
  value — compare it with the container's env for the boot value).

### `CAPTCHA_WAIT_TIMEOUT_SEC` — optional, default `600`

- **What it does:** how long a scan waits for a human to finish a challenge before giving up and
  treating the target as blocked.
- **Absent:** 600 s (10 min) **per challenge**. This is the number that makes a stalled sweep feel
  like a hang: `CURRENT_SCAN_PROGRESS` is stale for its whole duration and only `awaiting_captcha`
  moves (§T37 R7).
- **Malformed:** non-numeric or empty raises `ValueError` at import. `0`/negative is **not** clamped
  — the ack deadline is already past, so every challenge is an instant drop.
- **Verify:** `curl -s localhost:8080/api/captcha/policy | jq .wait_timeout_sec`, or
  `docker compose exec worker python -c "import config; print(config.CAPTCHA_WAIT_TIMEOUT_SEC)"`.

### `VNC_URL` — optional, default `http://localhost:6080/vnc.html?autoconnect=1&resize=scale`

- **What it does:** the URL the **browser** opens for the virtual display; the frontend embeds it in
  an iframe. Repoint it for forwarded / remote setups.
- **Absent:** the loopback default. **Wrong for a remote host** — the iframe then points at *your*
  localhost, not the server's, and the panel stays blank with no error (the URL is served, not
  fetched, by the backend).
- **Malformed:** anything is accepted — it is echoed verbatim into `GET /api/scan/status.vnc_url`.
  Nothing validates it, so a typo surfaces only as a blank iframe.
- **Verify:** `curl -s localhost:8080/api/scan/status | jq .vnc_url` — the exact string the UI embeds.
- **⚠ Not forwarded by `docker-compose.yml`** (§5), so in the container it is always the code
  default. To reach it over SSH, forward `6080` and set the URL on the run line.

### `CAPTCHA_DISPLAY` — optional, default `:99`

- **What it does:** the X display the *headed* solve browser launches on — `:99` = the Xvfb display
  `python_app/vnc.sh` / `entrypoint.sh` starts, `:1` = this machine's real desktop (no VNC needed).
- **Absent:** `:99`.
- **Malformed:** never raises. A display that does not exist is handled, not fatal: `POST
  /api/scan?headed=true` falls back to headless and reports the reason (§T24), and
  `GET /api/scan/status.display_available` turns `false`.
- **Verify:** `curl -s localhost:8080/api/scan/status | jq '{display, display_available}'` — expect
  `":99"` and `true` in the container.

### `BAZZSTORE_FORCE_JSON` — optional, default **off** — **diagnostic only, never set in a deployment**

- **What it does:** skips bazzstore's Searchanise widget and reads the JSON feed the widget itself
  calls. It exists so the fallback can be *proven* without waiting out the widget's 45 s poll on
  every probe.
- **Absent:** off — the widget path stays primary, which is the verified one.
- **Set (`1`/`true`/`yes`): the verified primary path is disabled.** This is the one variable whose
  *presence* is the misconfiguration.
- **Malformed:** never raises. `on` does nothing, so `BAZZSTORE_FORCE_JSON=on` leaves the widget
  primary — which is the safe direction for a mistake to fall.
- **Verify:** `docker compose exec worker python -c "import config; print(config.BAZZSTORE_FORCE_JSON)"`
  must print `False` on any deployment.
- **⚠ Not forwarded by `docker-compose.yml`** (§5). That is a safety accident worth keeping:
  compose cannot set it.

---

## 5. Platforms / proxy — and the compose forwarding gap

### `PROXY_URL` — accepted, not wired — default `""`

> **Since §T45 (2026-11-11) this variable is *accepted and unused*.** `config.py` still reads
> it, so the 25-key contract above stays true, but `BrowserManager` no longer falls back to
> it: **setting `PROXY_URL` routes no browser anywhere.** It used to be a *global* egress
> switch — `scrapers/base.py` fell back to `config.PROXY_URL` whenever a caller did not pass
> `proxy_url`, and no caller ever did — so one value sent all seven platforms through the proxy,
> including the six that need direct egress. Egress is now opt-in per browser context
> (`BrowserManager(proxy_url=…)`), and the `[PROXY]` launch line is redacted
> (`socks5://***:***@host:port`) instead of printing the credential.
>
> **Why it is not a config tweak.** `worker.run_scan()` opens **one** browser context for the
> whole sweep (`async with BrowserManager(headless=…, display=…)`, `worker.py:489`). A proxy
> that applies only to `2ndstreet`/`ragtag` therefore needs a **second context with its own
> cookie profile**, which is §T1's real blocker — a different shape of change from "set a
> variable", and the reason this knob is documented as accepted-but-unsupported rather than
> required. Until §T1 resumes, expect *no* egress change from setting it.

- **What it does:** nothing, at present. It is read into `config.PROXY_URL` and no browser
  context consumes it. Before §T45 it routed the Playwright browser context (and its
  `context.request` fallbacks) through the proxy; it still accepts `http://`, `https://` and
  `socks5://` URLs with credentials in the URL, and a caller may pass such a URL explicitly to
  `BrowserManager(proxy_url=…)`.
- **Absent / `""`:** direct connection — which is now the only behaviour, and the correct one
  for the six live platforms. For `2ndstreet` and `ragtag` the Akamai edge still answers this
  host with HTTP 403, and setting this variable does **not** change that (§T1, §T45).
- **`PROXY_URL` set but the platforms still parked:** **nothing un-parks them**, and since §T45
  nothing is even routed. `PROXY_URL` was the *egress*; `DISABLED_PLATFORMS` is the *policy*, and
  they are independent — a set value, with or without `DISABLED_PLATFORMS=""`, scans the two stores
  zero times and uses the proxy nowhere. See §8 for the measured output and why no setting fixes it.
- **Malformed:** an unreachable or rejected proxy is **not validated at boot**, and with no
  context reading the value there is nothing to fail either. The launch log is now safe to
  grep: `[PROXY] Routing browser through proxy: socks5://***:***@host:port` appears only when a
  caller passed an explicit `proxy_url`, and never contains userinfo (§T45 closed §T37 R8).
- **Verify:** `docker compose exec worker printenv PROXY_URL` (empty prints nothing), and to see
  whether any context is proxied, `docker compose logs worker | grep '\[PROXY\]'` — **no output
  is the expected answer** on a deployment, because nothing passes a `proxy_url` yet.

### The compose forwarding gap — read this before trusting `.env`

`docker-compose.yml`'s shared `x-app-env` block lists **27** keys: **22** of the 25 `config.py`
variables, plus two per-platform page overrides it forwards by name (`MAX_PAGES_RAKUTEN`,
`MAX_PAGES_MERCARI`), plus three container-only knobs `vnc.sh` reads (`VNC_STATE_DIR`,
`NOVNC_BIND`, `START_WM`). The two sets do not line up:

```bash
# 27 keys in the compose env block
grep -oE '^  [A-Z0-9_]+:' docker-compose.yml | sed 's/^  //;s/:$//' | sort -u | wc -l
# the 25 config keys, for the diff
grep -o 'os.getenv("[A-Z0-9_]*"' python_app/config.py | sed 's/os.getenv("//;s/"//' | sort -u
```

The difference is silent: **a variable in `.env` that compose does not forward never reaches the
container**, so `config.py`'s default wins with no warning at all.

| In `.env.example` and `config.py`, **not** forwarded by compose | Effect |
| --- | --- |
| `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` | always `25` in the container; a `.env` value is ignored |
| `VNC_URL` | always the loopback default; remote/forwarded setups cannot repoint it from `.env` |
| `BAZZSTORE_FORCE_JSON` | cannot be set from `.env` (a safety accident — keep it that way) |

And per-platform page overrides are forwarded by name, not by rule: only `MAX_PAGES_RAKUTEN` and
`MAX_PAGES_MERCARI` are in the block, so **`MAX_PAGES_KINDAL=42` in `.env` does nothing** even
though `config.py` would honour it. Any other `MAX_PAGES_<PLATFORM>` needs an `-e` flag.

```console
$ docker compose config --format json | jq -r '.services.worker.environment | has("MAX_CONSIGNMENT_TARGETS_PER_PLATFORM")'
false
$ grep -c 'MAX_CONSIGNMENT_TARGETS_PER_PLATFORM' docker-compose.yml
0
```

Measured on this tree: overriding `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM`, `VNC_URL`,
`BAZZSTORE_FORCE_JSON` and `MAX_PAGES_KINDAL` in a throwaway env file left the resolved compose
config unchanged, while `LISTING_RETENTION_DAYS` (which *is* forwarded) changed as expected.

**This is documented, not fixed** — a compose change is a separate card (this one is docs-only, and
`docker-compose.yml` is runtime wiring). The workaround for any of them is an explicit `-e` on the
`docker compose run` line (§8 shows the shape), and the check is:

```bash
docker compose exec worker printenv | grep MAX_CONSIGNMENT || echo "not forwarded — code default wins"
```

---

## 6. Startup checklists

### A. Minimum set for a **working scan + feed** — the empty environment

**Nothing is required.** An empty environment boots, scans and serves the feed on the defaults:

| Knob | Value it will use | Why that is correct |
| --- | --- | --- |
| *(unset)* | — | all 25 default |
| `DISABLED_PLATFORMS` | `2ndstreet,ragtag` | the Akamai stores stay parked (§T1/§T10) |
| `LISTING_RETENTION_DAYS` | `180` | wide enough for the paged window; deletes nothing today |
| `MAX_SECONDS_PER_PLATFORM` | `1800` | fair time per platform, sweep stays bounded |
| `MAX_PAGES_PER_TARGET` + per-platform defaults | `5` / rakuten `20` / mercari `10` | deeper on the two marketplaces |

So the scan+feed checklist is a **verification**, not a configuration:

```bash
docker compose up -d --build
curl -s localhost:8080/api/stats | jq '{total_listings, total_targets, parked_targets, disabled_platforms}'
curl -s localhost:8080/api/scan/status | jq '{display, display_available, is_running}'
docker compose logs dashboard | grep '\[config\] parked platforms'
```

```console
{"total_listings":45711,"total_targets":425,"parked_targets":98,
 "disabled_platforms":["2ndstreet","ragtag"]}
{"display":":99","display_available":true,"is_running":false}
fashion-dashboard  | [config] parked platforms (never scanned): 2ndstreet, ragtag
```

**Set these only if you are deviating from the defaults** — each is optional, none is required:
`DISABLED_PLATFORMS=""` (probe the parked stores), `MAX_SECONDS_PER_PLATFORM=0` (no slice).
**Do not expect `PROXY_URL=…` to do anything** — since §T45 no browser context reads it, so it
neither routes traffic nor un-parks a store; per-platform egress is §T1's second-context work.

### B. Minimum set for **working notifications**

One channel, fully addressed. **Discord is the shortest** (one value); Telegram is the only channel
that needs two.

| Channel | Minimum set | Verify it resolves |
| --- | --- | --- |
| Discord | `DISCORD_WEBHOOK_URL` | `channels.discord.configured == true` |
| ntfy | `NTFY_TOPIC` | `channels.ntfy.configured == true` |
| Telegram | `TELEGRAM_BOT_TOKEN` **and** `TELEGRAM_CHAT_ID` | `channels.telegram.configured == true` |

```bash
# 1. the container sees the value at all (0 bytes = not forwarded, not set)
docker compose exec worker printenv DISCORD_WEBHOOK_URL | wc -c

# 2. the app resolved it, and from where
curl -s localhost:8080/api/notifier/settings | jq '.channels.discord'

# 3. the provider accepts it — the only check that proves delivery
curl -s -X POST localhost:8080/api/notifier/test \
  -H 'Content-Type: application/json' -d '{"channel":"discord"}' | jq .
```

```console
$ curl -s localhost:8080/api/notifier/settings | jq '.channels.discord'
{
  "label": "Discord webhook",
  "enabled": true,
  "configured": true,
  "fields": {
    "webhook_url": {
      "label": "Webhook URL",
      "value": "••••y21S",
      "set": true,
      "secret": true,
      "source": "env"
    }
  }
}
```

`configured: true` plus `"ok": true` from `/api/notifier/test` is a working channel. `configured:
true` alone only means the string is non-empty — step 3 is what catches a revoked webhook.

**Then** decide whether any channel should be *off*: a channel is on whenever its credential
resolves, so a leftover webhook in `.env` keeps firing. `POST /api/notifier/settings` with
`{"discord": {"enabled": false}}` switches it off without deleting the value.

---

## 7. Verification commands, per group

Every command below was **run on this tree** (2026-11-09, the live two-container stack) — the
`console` blocks are its real output, trimmed. Run them from the repo root.

### The one-liner that prints every effective value

`config.py` never prints an effective-config block (§T37 R1's *Detection* gap), so this is the
substitute. It is read-only and safe to run at any time, and it never prints a secret — only
`set` / `(empty)`:

```bash
docker compose exec -T worker python - <<'PY'
import config as c
rows = [
  ("MAX_PAGES_PER_TARGET", c.MAX_PAGES_PER_TARGET),
  ("MAX_PAGES_RAKUTEN (effective)", c.max_pages_for("rakuten")),
  ("MAX_PAGES_MERCARI (effective)", c.max_pages_for("mercari")),
  ("MAX_PAGES_KINDAL (effective)", c.max_pages_for("kindal")),
  ("MAX_KEPT_PER_TARGET", c.MAX_KEPT_PER_TARGET),
  ("PADDING_TAIL_RATIO", c.PADDING_TAIL_RATIO),
  ("PADDING_TAIL_MIN_PAGES", c.PADDING_TAIL_MIN_PAGES),
  ("FULL_RESWEEP", c.FULL_RESWEEP),
  ("MERCARI_FETCH_DETAILS", c.MERCARI_FETCH_DETAILS),
  ("MERCARI_DETAIL_LIMIT", c.MERCARI_DETAIL_LIMIT),
  ("DISABLED_PLATFORMS", ",".join(sorted(c.DISABLED_PLATFORMS)) or "(none)"),
  ("MAX_CONSIGNMENT_TARGETS_PER_PLATFORM", c.MAX_CONSIGNMENT_TARGETS_PER_PLATFORM),
  ("MAX_SECONDS_PER_PLATFORM", c.MAX_SECONDS_PER_PLATFORM),
  ("DISCORD_WEBHOOK_URL", "set" if c.DISCORD_WEBHOOK_URL else "(empty)"),
  ("NTFY_TOPIC", "set" if c.NTFY_TOPIC else "(empty)"),
  ("TELEGRAM_BOT_TOKEN", "set" if c.TELEGRAM_BOT_TOKEN else "(empty)"),
  ("TELEGRAM_CHAT_ID", c.TELEGRAM_CHAT_ID or "(empty)"),
  ("LISTING_RETENTION_DAYS", c.LISTING_RETENTION_DAYS),
  ("SCAN_RUN_RETENTION_DAYS", c.SCAN_RUN_RETENTION_DAYS),
  ("TRIAGE_RETENTION_DAYS", c.TRIAGE_RETENTION_DAYS),
  ("NOTIFIER_LOG_RETENTION_DAYS", c.NOTIFIER_LOG_RETENTION_DAYS),
  ("RETENTION_VACUUM", c.RETENTION_VACUUM),
  ("ALLOW_INTERACTIVE_CAPTCHA", c.ALLOW_INTERACTIVE_CAPTCHA),
  ("CAPTCHA_WAIT_TIMEOUT_SEC", c.CAPTCHA_WAIT_TIMEOUT_SEC),
  ("CAPTCHA_DISPLAY", c.CAPTCHA_DISPLAY),
  ("VNC_URL", c.VNC_URL),
  ("BAZZSTORE_FORCE_JSON", c.BAZZSTORE_FORCE_JSON),
]
print(f"{'KEY':<38} EFFECTIVE VALUE")
for k, v in rows:
    print(f"{k:<38} {v}")
print(f"\n{len(rows)} rows: every one of the 25 os.getenv keys, with MAX_PAGES_<PLATFORM> expanded")
PY
```

```console
KEY                                    EFFECTIVE VALUE
MAX_PAGES_PER_TARGET                   5
MAX_PAGES_RAKUTEN (effective)          20
MAX_PAGES_MERCARI (effective)          10
MAX_PAGES_KINDAL (effective)           5
MAX_KEPT_PER_TARGET                    0
PADDING_TAIL_RATIO                     0.2
PADDING_TAIL_MIN_PAGES                 2
FULL_RESWEEP                           False
MERCARI_FETCH_DETAILS                  True
MERCARI_DETAIL_LIMIT                   5
DISABLED_PLATFORMS                     2ndstreet,ragtag
MAX_CONSIGNMENT_TARGETS_PER_PLATFORM   25
MAX_SECONDS_PER_PLATFORM               1800
DISCORD_WEBHOOK_URL                    set
NTFY_TOPIC                             (empty)
TELEGRAM_BOT_TOKEN                     (empty)
TELEGRAM_CHAT_ID                       (empty)
LISTING_RETENTION_DAYS                 180
SCAN_RUN_RETENTION_DAYS                90
TRIAGE_RETENTION_DAYS                  14
NOTIFIER_LOG_RETENTION_DAYS            90
RETENTION_VACUUM                       True
ALLOW_INTERACTIVE_CAPTCHA              False
CAPTCHA_WAIT_TIMEOUT_SEC               600
CAPTCHA_DISPLAY                        :99
VNC_URL                                http://localhost:6080/vnc.html?autoconnect=1&resize=scale
BAZZSTORE_FORCE_JSON                   False
```

**`worker` or `dashboard`?** Both run the same image and the same `config.py`, and `x-app-env` is
shared, so they cannot disagree. Use `worker` for scan/retention questions
(`docker compose exec worker …`) and `dashboard` for anything the UI would ask the API.

### Per-group probes

| Group | Command | What it proves |
| --- | --- | --- |
| Scanning | `docker compose exec worker python -c "import config as c; print(c.MAX_PAGES_PER_TARGET, c.max_pages_for('rakuten'), c.max_pages_for('kindal'))"` | `5 20 5` — global cap, marketplace override, consignment default |
| Scanning | `docker compose exec worker python -c "import config as c; print(c.MAX_SECONDS_PER_PLATFORM, c.MAX_CONSIGNMENT_TARGETS_PER_PLATFORM)"` | the two sweep budgets (`0` = unlimited) |
| Notifier | `curl -s localhost:8080/api/notifier/settings \| jq '.channels \| map_values({configured, enabled})'` | which channels would actually send |
| Notifier | `curl -s -X POST localhost:8080/api/notifier/test -H 'Content-Type: application/json' -d '{"channel":"discord"}' \| jq .` | the provider's own verdict on the stored credential |
| Retention | `docker compose exec worker python -c "import config as c; print(c.LISTING_RETENTION_DAYS, c.SCAN_RUN_RETENTION_DAYS, c.TRIAGE_RETENTION_DAYS, c.NOTIFIER_LOG_RETENTION_DAYS, c.RETENTION_VACUUM)"` | the five windows in one line |
| Retention | `docker compose run --rm worker python worker.py --prune` | runs the real pass and prints the counts it reclaimed |
| Display | `curl -s localhost:8080/api/scan/status \| jq '{display, display_available, vnc_url}'` | what a CAPTCHA solve would launch and embed |
| Display | `curl -s localhost:8080/api/captcha/policy \| jq .` | `allow_captcha` (**runtime** value), `wait_timeout_sec`, `display` |
| Platforms | `curl -s localhost:8080/api/stats \| jq '{total_targets, parked_targets, disabled_platforms}'` | the park list as the *feed* sees it |
| Proxy | `docker compose exec worker printenv PROXY_URL \| wc -c` | `0` = not set — and setting it changes nothing, because no context reads it since §T45 (§5) |
| Proxy | `docker compose logs worker \| grep '\[PROXY\]'` | the transport decision per browser launch — **silence is expected today**, and when a line does appear it is redacted (`socks5://***:***@host:port`) |

```console
$ curl -s localhost:8080/api/notifier/settings | jq '.channels | map_values({configured, enabled})'
{"discord":{"configured":true,"enabled":true},
 "ntfy":{"configured":false,"enabled":true},
 "telegram":{"configured":false,"enabled":true}}
$ curl -s localhost:8080/api/captcha/policy | jq .
{"allow_captcha":false,"vnc_url":"http://localhost:6080/vnc.html?autoconnect=1&resize=scale",
 "display":":99","wait_timeout_sec":600}
```

### Masked secret vs empty value — `GET /api/notifier/settings`

This is the *only* way to tell "configured" from "blank" without reading a secret, and `value`
alone cannot do it: an empty field returns `""`, while a short secret returns a mask that is also
just punctuation. Read **`set`**, then `source`:

| Field | Meaning |
| --- | --- |
| `set` | `true` = a value exists (from the saved setting **or** the env var); `false` = nothing to send with. |
| `source` | `"settings"` = saved through the API (wins), `"env"` = the environment variable, `null` = no value. |
| `value` | **masked** for a secret: `••••` when the secret is ≤ 8 characters (a 6-char ntfy topic *is* the topic), `••••1234` (last 4) otherwise. Never the secret. |
| `configured` (per channel) | `true` only when **every** field of that channel is `set` — i.e. the transport would send. |
| `enabled` (per channel) | the saved on/off flag; `true` when nothing was ever saved (pre-§T12 behaviour). |

```bash
curl -s localhost:8080/api/notifier/settings | jq -r '
  .channels | to_entries[] | .key as $c | .value.fields | to_entries[] |
  "\($c)/\(.key)  set=\(.value.set)  source=\(if .value.source then .value.source else "null" end)  value=\(if .value.value == "" then "<empty>" else .value.value end)"'
```

```console
discord/webhook_url  set=true  source=env  value=••••y21S
ntfy/topic  set=false  source=null  value=<empty>
telegram/bot_token  set=false  source=null  value=<empty>
telegram/chat_id  set=false  source=null  value=<empty>
```

**Reading it:** `set=false` + `value=<empty>` is a blank field — the channel will not fire.
`set=true` + `value=••••y21S` is a real secret, masked to the last 4 characters, deliberately not
enough to use. `set=true` + `source=settings` means someone saved it through the UI and the
environment variable is **no longer in use** — the case `printenv` cannot show you. `chat_id` is the
one field returned in clear (`"secret": false`), so it is the quickest way to confirm which chat a
Telegram bot would post into. A value of exactly `••••` is a secret of ≤ 8 characters: **set, but
unreadable even to you** — not an empty field.

---

## 8. Common misconfigurations and their exact symptoms

Each row is a real value and the message or number it produces — all measured on this tree, mostly
by overriding a single variable in a throwaway container
(`docker compose run --rm --no-deps -T -e VAR=value --entrypoint python worker -c '…'`), which
leaves the running stack untouched.

### A Discord webhook that 401s or 404s

`POST /api/notifier/test` returns **HTTP 200 with `ok: false`** — a rejected credential is the
provider's answer, not a server error (§T12), so a script that only checks the status code sees
success.

| Wrong | Provider says | Diagnosis |
| --- | --- | --- |
| token corrupted / regenerated | `HTTP 401` · `{"message":"Invalid Webhook Token","code":50027}` | the webhook **id** is right, the **token** is not. Re-copy the whole URL from Discord's *Integrations → Webhooks*. |
| webhook deleted / wrong id | `HTTP 404` · `{"message":"Unknown Webhook","code":10015}` | the id does not exist any more. A 404 is not a permissions problem. |
| too fast | `HTTP 429` · `"The resource is being rate limited."` | **not a config error.** Measured on the live DB: `sent=81 / failed=25`, every failure a Discord 429, **0 retried** — the dedupe key is claimed before the send, so the notification is permanently consumed (§T37 R3; **§T36 owns the fix**). |
| correct | `HTTP 204` · `"discord: delivered (HTTP 204, 431 ms)"` | — |

```console
$ curl -s -X POST localhost:8080/api/notifier/test -H 'Content-Type: application/json' \
    -d '{"channel":"discord","target":"https://discord.com/api/webhooks/123456789012345678/not-a-real-token"}'
{"ok":false,"channel":"discord","status":404,"latency_ms":446,
 "error":"Unknown Webhook","detail":"{\"message\": \"Unknown Webhook\", \"code\": 10015}"}

$ # same shape, but with the real webhook id and a wrong token -> 401
{"ok":false,"channel":"discord","status":401,"latency_ms":455,
 "error":"Invalid Webhook Token","detail":"{\"message\": \"Invalid Webhook Token\", \"code\": 50027}"}
```

`target` overrides the stored value **for that call only**, which is how you test a candidate URL
without saving it. Omit `target` to test the one that is actually configured.

### A Telegram token with the wrong chat id

| Wrong | Provider says | Diagnosis |
| --- | --- | --- |
| chat id typo / bot never added to that chat | `HTTP 400` · `"Bad Request: chat not found"` | the **token is valid** (Telegram authenticated you); the chat is wrong. A group id is negative (`-100…`), a user id is not. The bot must have been started or added first. |
| token revoked / wrong | `HTTP 401` · `"Unauthorized"` | the chat id was never examined — fix the token first. |
| token present, `TELEGRAM_CHAT_ID` empty | **nothing happens at all** | `notify_new_listing()` gates on both fields; `GET /api/notifier/settings` shows `configured: false`. The silent case, and the most common one. |

```console
$ curl -s -X POST localhost:8080/api/notifier/test -H 'Content-Type: application/json' \
    -d '{"channel":"telegram","target":"123456:invalid-token","chat_id":"1"}'
{"ok":false,"channel":"telegram","status":401,"latency_ms":1220,
 "error":"Unauthorized","detail":"{\"ok\":false,\"error_code\":401,\"description\":\"Unauthorized\"}"}
```

Note `"target"` here means the **bot token**, not a chat: `chat_id` is its own field.

### `PROXY_URL` set and nothing changed

- **Symptom:** `PROXY_URL` is non-empty, `docker compose logs worker | grep '\[PROXY\]'` shows
  **nothing at all**, and `2ndstreet`/`ragtag` are still never scanned.
- **Why:** two separate reasons, and since §T45 the first one fires even if the second is fixed.
  1. **Nothing reads the variable.** `BrowserManager` no longer falls back to `config.PROXY_URL`
     (§T45), so a value in `.env` routes no browser. The only way a proxy is applied is an
     explicit `BrowserManager(proxy_url=…)`, and no caller in the tree passes one.
  2. **They are two different settings doing two different jobs.** `PROXY_URL` was the *egress*;
     `DISABLED_PLATFORMS` is the *policy*. Changing the first never changed the second, so even
     while the fallback existed a configured proxy did no work for the stores it was bought for.

```console
$ docker compose exec -e PROXY_URL=socks5://user:pass@127.0.0.1:1080 worker python -c '…'
PROXY_URL configured -> True
parked -> ['2ndstreet', 'ragtag']
targets 523 -> scannable 425
2ndstreet still scannable -> False          # still parked: the proxy did not un-park it
```

- **Fix:** none at the configuration layer. Per-platform egress needs a **second browser context
  with its own cookie profile**, because `worker.run_scan()` opens one context for the whole sweep
  (`worker.py:489`) — that is §T1's real blocker, not this file. Until §T1 resumes, treat any
  `PROXY_URL` you set as inert.
- **A probe, not a permanent change:** `DISABLED_PLATFORMS=""` for one run is still the documented
  way to check whether the block has lifted. Drop the two entries permanently only once §T1's
  egress work lands.
- **Do not** leave `DISABLED_PLATFORMS=""` in a deployment while the egress is unwired: the sweep
  then pays a browser launch + WAF counter + rate-limit sleeps for 98 targets that return 403.
- **The credential leak is closed:** the launch line now redacts to
  `[PROXY] Routing browser through proxy: socks5://***:***@host:port`, so a proxy can be identified
  in `docker logs` without its password (§T45 closed §T37 R8).

### A retention value of `0`

| Variable | `0` means | Safe? |
| --- | --- | --- |
| `LISTING_RETENTION_DAYS` | clamped to **1** day | **no** — measured against this DB, a 1-day window would delete **45,605 of 45,711** rows at the next boot, and the prune runs on boot, at daemon start and after every daemon scan |
| `SCAN_RUN_RETENTION_DAYS` | clamped to **1** day | yes — the history the UI shows shrinks to today |
| `TRIAGE_RETENTION_DAYS` | clamped to **1** day | yes — `data/triage/` scratch only |
| `NOTIFIER_LOG_RETENTION_DAYS` | **keep every record forever** — dedupe never re-arms | yes, by design — the one retention `0` that is meaningful rather than a typo |
| `RETENTION_VACUUM` | off (not clamped — it is a boolean) | yes — the file stops shrinking but nothing is deleted |

The trap is that **`0` reads as "off" in four of the five and as "1 day" in the rest**. For the
listing window there is no "off": to keep everything, set a large number (e.g. `3650`), not `0`. And
the failure is *silent and irreversible* — the API boot line reports `[retention] skipped: …` only
when the pass **raises**; a successful prune of 45,605 rows prints its counts and nothing else.

```console
LISTING_RETENTION_DAYS=180  -> would delete      0 of 45711 rows
LISTING_RETENTION_DAYS=30   -> would delete      0 of 45711 rows
LISTING_RETENTION_DAYS=7    -> would delete  23291 of 45711 rows
LISTING_RETENTION_DAYS=1    -> would delete  45605 of 45711 rows
$ docker compose exec -e LISTING_RETENTION_DAYS=0 worker python -c 'import config as c; print(c.LISTING_RETENTION_DAYS)'
1
$ docker compose exec -e NOTIFIER_LOG_RETENTION_DAYS=0 worker python -c 'import config as c; print(c.NOTIFIER_LOG_RETENTION_DAYS)'
0
```

### `MAX_SECONDS_PER_PLATFORM=0` means **unlimited**, not "off"

- **Symptom:** you set the budget to `0` to "remove the cap on work" and the sweep never finishes
  reaching the later platforms — the exact pre-§T30 behaviour that made *"only Mercari has
  listings"* the most-reported defect (§T29).
- **Why:** `0` disables the **slice**, so one slow store spends the whole sweep clock on itself.
  Measured: `docker compose exec -e MAX_SECONDS_PER_PLATFORM=0 worker python -c 'import config as c; print(c.MAX_SECONDS_PER_PLATFORM)'`
  → `0`, and `worker.PlatformBudget` then never cuts anything.
- **The tell:** the sweep's `error_log` has **no** `[budget] rakuten: time slice spent …` line. On
  the default (`1800`) it does whenever Rakuten is cut, and that line names how many targets were
  left for the next sweep. Absence at `1800` means the platform finished inside its slice; absence
  at `0` is expected.
- **Also `0`-means-unlimited:** `MAX_KEPT_PER_TARGET`, `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` (scan
  every target every sweep — roughly doubles sweep time) and `PADDING_TAIL_RATIO` (disables the
  padding stop entirely). `MAX_KEPT_PER_TARGET` and `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` also
  treat a negative as unlimited.

### Six more that bite in production

| Misconfiguration | Exact symptom | Fix |
| --- | --- | --- |
| `MAX_PAGES_PER_TARGET=0` (or negative) | not an error — `max_pages_for()` clamps the effective walk to **1** page per target, so the feed fills at 1/5 the rate and looks like the stores went quiet | set `5` (or delete the key) |
| `DISABLED_PLATFORMS="2nd street,ragtag"` (space in the name) | `2ndstreet` stays **scannable**: 474 of 523 targets instead of 425, and 49 guaranteed-403 targets per sweep | use the exact platform key — `2ndstreet` |
| `FULL_RESWEEP=on` / `RETENTION_VACUUM=on` / `MERCARI_FETCH_DETAILS=on` | **silently off** — only `1` / `true` / `yes` are accepted | use `1` or `true` |
| `LISTING_RETENTION_DAYS=` (set but empty) | `ValueError: invalid literal for int() with base 10: ''` at import → **API and worker both fail to start** | delete the line, or give it a number — unset is fine, empty is fatal |
| `MAX_PAGES_PER_TARGET=five` | the same import-time `ValueError` → nothing starts | any `int`-parseable value |
| `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` in `.env` | **no effect** — compose does not forward it (§5), so `25` always wins | pass it on the `docker compose run` line, or fix compose in its own card |

```console
$ docker compose exec -e MAX_PAGES_PER_TARGET=0 worker python -c 'import config as c; print(c.max_pages_for("kindal"))'
1
$ docker compose exec -e MAX_PAGES_PER_TARGET=five worker python -c 'import config'
ValueError: invalid literal for int() with base 10: 'five'
$ docker compose exec -e 'DISABLED_PLATFORMS=2nd street,ragtag' worker python -c '…scannable_targets…'
parked -> ['2nd street', 'ragtag']
2ndstreet still scannable -> True
scannable 474 of 523
```

**The general shape of every one of these:** a missing variable is safe, a **non-numeric** value is
loud (import-time `ValueError`, nothing starts), and a **plausible-but-wrong** value is the silent
one. When a store "just stopped" or a channel "stopped firing", read the effective values (§7)
before reading any code.

---

## 9. What this document does not do

- **No application code changed by §T38.** The document was written against `main` @ `7ec12b9`
  with no default adjusted, no validation added and no log line quietened; the later deltas are
  recorded where they land, not here.
- **One delta has since landed, and only one.** §T45 (2026-11-11) removed `BrowserManager`'s
  fallback to `PROXY_URL` and redacted the `[PROXY]` launch line, which is why §5 documents the
  knob as *accepted, not wired* rather than *required* and §8's entry is titled *set and nothing
  changed*. Validating a proxy value at boot, and an effective-config block at startup, are still
  separate cards (§T37 §4 rows 7 and 6).
- **No compose change.** The forwarding gap in §5 is documented with a workaround, not fixed —
  `docker-compose.yml` is runtime wiring, not documentation.
- **No new verification endpoint.** §7's dump is a `docker compose exec` one-liner precisely because
  adding `GET /api/config` would be a code change.
- **Secrets are never printed by the commands here.** The dump shows `set` / `(empty)`; the settings
  endpoint masks. `docker compose logs worker | grep '\[PROXY\]'` used to be the single exception
  (§T37 R8); since §T45 that line is redacted, so no command in this file can echo a credential.

---
