# Pre-release stabilization audit (T37)

> **Status:** audit complete, no application code changed. Written 2026-11-09 against
> `main` @ `f3fa930` (the merge of §T35). This is a **forward-looking release plan**, not a
> defect register — `TASKS.md` remains the register. Everything below is either measured on
> this tree / the live DB or explicitly labelled *not verified*.

**Why this document exists.** The repo is nearly feature-complete: 20 pytest modules,
3 frontend suites, two container gates, a live 45,711-row database and a running
two-container stack. But "nearly complete" is a claim about *features*, and a release is a
claim about *risk*. Nothing in the repo currently says which working features are protected
by a test, which environment variables are required versus defaulted, or what breaks
silently. This audit answers those three questions from evidence, so the release is planned
from measurement rather than from memory.

**What changed vs. the card's brief.** The card said "23 test modules". Measured:
**20** `test_*.py` under `python_app/tests/` plus `conftest.py` and `fixtures/`
(`ls python_app/tests/test_*.py | wc -l` → `20`). `test_consignment_targets.py` is one the
brief did not list. The gates are green at **327 passed in 33.64 s**, and
`docker build --target check .` is green. No module named in the brief is missing.

---

## 0. How this was measured

| Probe | Command | Result |
| --- | --- | --- |
| pytest gate | `docker build --target test -t furugiya-test . && docker run --rm furugiya-test` | **327 passed in 33.64 s** |
| frontend gate | `docker build --target check .` | green (`tsc --noEmit` + 3 tsx suites) |
| test modules | `ls python_app/tests/test_*.py \| wc -l` | **20** |
| frontend suites | `package.json` → `test:utils` | 3 files: `interleave`, `scanStatus`, `notifier` |
| env vars | `grep -o 'os.getenv("[A-Z_]*"' python_app/config.py \| sort -u \| wc -l` | **25** |
| live DB rows | read-only copy of the `furugiya_tracker_data` volume | `listings` **45,711** · `targets` **523** · `scan_runs` **56** · `price_history` **5,000** · `viewed_items` **5** · `notifier_log` **106** · `brands` **50** · `app_settings` **2** |
| live API | `curl :8080/api/{stats,listings/count,scan/status}` | `total_listings` 45,711 · 6 live platforms · 2 parked |
| notify outcomes | `SELECT status,count(*) FROM notifier_log GROUP BY status` | `sent=81`, **`failed=25`**, all `discord HTTP 429` |

Every DB read was taken from a **copy** of the volume (`cp /d/tracker.db*` then
`PRAGMA journal_mode=DELETE` before querying), never against the live file.

---

## 1. The ten critical user-facing workflows

Ranked by user/business impact. "Risk" here is **release risk**: how likely the workflow is
to break in the first weeks of a release *given the code as it stands today* — not how
severe the damage would be if it did.

### W1 — Start a scan and watch it reach a terminal state
- **Components:** `src/App.tsx` (`triggerScan`; the 2.5 s poll at `src/App.tsx:879-906`),
  `src/components/ScanBanner.tsx`, `src/utils/scanStatus.ts` (`mapScanStatus`),
  `python_app/app.py` (`POST /api/scan`, `GET /api/scan/status`), `python_app/worker.py`
  (`run_scan`, the `IS_SCAN_RUNNING` latch, `CURRENT_SCAN_PROGRESS`),
  `python_app/database.py` (`record_scan_start` / `record_scan_end` / `reap_stale_scans`).
- **User impact if broken:** the user cannot start the product's only action. This is the
  exact shape of §T24 (`POST /api/scan` answered `started` while the scan died in under a
  second) and of the stuck lock that made every later scan answer `409 busy`.
- **Risk:** **Medium.** The lock, the crash path and the reaper are tested
  (`test_scan_lifecycle`), and the banner mapping has a suite. The residual risk is the
  *wire* between them: the API and the worker are two processes in the container and only
  the Python half is covered.

### W2 — The feed loads and pages through the whole retained window
- **Components:** `python_app/app.py` (`/api/listings`, `MAX_FEED_LIMIT = 2000`,
  `_parse_days`), `python_app/database.py` (`get_recent_listings` — the
  `ROW_NUMBER() OVER (PARTITION BY platform)` fair union ordered by `_platform_rank,
  first_seen_at DESC, id DESC`; `count_feed_window`), `src/App.tsx` (pager),
  `src/utils/interleave.ts`.
- **User impact if broken:** the user sees a plausible-looking but incomplete feed. The
  worst version is not an error — it is 583 rows presented as the whole inventory, which is
  a real report this project has received. Silent, so it costs trust rather than time.
- **Risk:** **Low.** The strongest coverage in the repo: `test_feed_api` (10) +
  `test_feed_fairness` (17) pin offset paging, page disjointness, the fair union, the
  parked-platform exclusion and count/list agreement, plus 60 `interleave` checks.

### W3 — Platform pill counts are correct
- **Components:** `python_app/app.py` (`/api/listings/count`),
  `python_app/database.py` (`count_feed_window` — `by_platform` and `all_total` computed
  **without** the platform clause, `total` scoped to it), `src/App.tsx` (pills read server
  totals, never loaded rows), `src/utils/scanStatus.ts`.
- **User impact if broken:** the pills are how a user decides which store is worth a scan.
  §T28 records the exact failure — the counts were the loaded page and collapsed to 0 when a
  platform was selected, which reads as "this store is empty".
- **Risk:** **Low.** `test_count_matches_the_rows_the_feed_serves`,
  `test_platform_filter_scopes_only_the_pager_total` and
  `test_platform_counts_expose_every_platform` pin both numbers against the same grouped
  query, and the live API agrees: `by_platform` sums to `all_total` = 45,711.

### W4 — A brand filter returns only that brand
- **Components:** `python_app/database.py` (`get_recent_listings` / `count_feed_window`,
  `brand_name LIKE '%<brand>%'`), `python_app/app.py` (`brand=` param), `src/App.tsx`
  (brand selector), `src/data/catalog.ts` (canonical spellings), and the write-time gates in
  `python_app/scrapers/base.py` (`matches_brand_aliases`, `gate_consignment_rows`,
  `resolve_card_brand`).
- **User impact if broken:** this is the product's core query. A leak means "I filtered for
  Mihara Yasuhiro and got a Balenciaga shirt" — the same class of complaint as §T13.3 and §T16, which cost a
  purge run and a 148-row data repair.
- **Risk:** **Medium-High.** The relevance gate at *write* time is well covered
  (`test_consignment_relevance`, `test_rakuten_relevance`, `test_kindal_relevance`), but the
  **read-time** filter is not. Measured on the live DB: **116 distinct `brand_name` values
  across 90 case-folded brands** — `Mihara Yasuhiro` and `mihara yasuhiro` are separate
  rows, as are `Gloverall`/`gloverall`, `Stepney Workers Club`/`stepney workers club`,
  `Wacko Maria`/`wacko maria` (largest collision 3,047
  rows). `LIKE` is ASCII case-insensitive in SQLite so the filter still matches both, but
  anything that groups or counts by `brand_name` sees two brands. **No test passes `brand=`
  to the API at all** (`grep -n 'brand=' python_app/tests/test_feed_api.py` → only
  `brand_name=`).

### W5 — The notifier fires once per matching item, not once per scan
- **Components:** `python_app/alerts/rules.py` (pure matcher),
  `python_app/alerts/dispatch.py` (`dispatch_event`; the `dedupe_key` claim *before* send),
  `python_app/database.py` (`log_notifier_dispatch`; `notifier_log.dedupe_key TEXT UNIQUE`),
  `python_app/worker.py` (rules loaded once per sweep, `dispatch_listing_event` per new row),
  `python_app/alerts/notifier.py` (3 transports), `src/components/NotifierPanel.tsx`.
- **User impact if broken:** either spam (one push per item per scan — the pre-§T18
  behaviour) or silence. Both destroy the feature's only reason to exist.
- **Risk:** **Low for the dedupe property, High for delivery.** Dedupe is the best-tested
  behaviour in the repo (40 tests, including
  `test_the_same_listing_never_notifies_twice` and
  `test_dedupe_key_lives_in_the_log_not_in_memory`) and is proven on live data. But
  **delivery under load is unfixed and observable now**: `notifier_log` holds `sent=81,
  failed=25`, every failure `discord 429 "The resource is being rate limited."`, and **0 of
  the 25 failed keys were ever retried**. The dedupe key is claimed before the transport
  call, so a 429 permanently consumes the notification. That is §T36's scope — **and §T36
  has since landed** (2026-11-09): Discord sends are batched to `ceil(N/10)` POSTs, a 429 is
  retried honouring `Retry-After`, and a send that still fails **releases** its dedupe key so
  the next sweep can deliver it. The measurement below is the pre-fix baseline, kept as the
  record of how the defect was found.

### W6 — The CAPTCHA solve flow works in the container
- **Components:** `python_app/scrapers/base.py` (`resolve_scan_mode`,
  `wait_for_captcha_ack`, the `set/get/clear_pending_captcha` JSON bridge,
  `REASON_NO_DISPLAY`), `python_app/app.py` (`/api/scan/ack`, `/api/captcha/policy`,
  `/api/captcha/cancel`, `display_available`), `python_app/entrypoint.sh` + `vnc.sh`
  (Xvfb `:99`, x11vnc, noVNC on 6080), `src/components/CaptchaPanel.tsx`.
- **User impact if broken:** a WAF challenge stalls the sweep for
  `CAPTCHA_WAIT_TIMEOUT_SEC` (600 s) and then drops the target. With the panel inert the
  user cannot tell "waiting for you" from "hung".
- **Risk:** **Medium.** 20 tests in `test_captcha` + 15 in `test_headed_fallback` cover
  classification, the cross-process bridge, the timeout and the headless downgrade. The
  container half is verified by live probe only (`display_available: true`,
  `display: ":99"`). No test asserts that `entrypoint.sh` brings the display up, and none
  asserts the noVNC endpoint answers.

### W7 — Retention prunes without deleting live data
- **Components:** `python_app/retention.py` (`run_retention_cleanup`,
  `prune_triage_dumps`), `python_app/database.py` (`apply_retention`, `_purge_notifier_log`,
  `compact_database`), `python_app/config.py` (`LISTING_RETENTION_DAYS` 180,
  `SCAN_RUN_RETENTION_DAYS` 90, `TRIAGE_RETENTION_DAYS` 14,
  `NOTIFIER_LOG_RETENTION_DAYS` 90, `RETENTION_VACUUM`), call sites `app.py:91` (API boot)
  and `worker.py:704,741` (daemon start + after every scan).
- **User impact if broken:** catastrophic and irreversible — a mis-set window empties the
  feed. History: the window was once a hardcoded 30 days and would have deleted 1,047 of
  15,913 stored rows at the next restart.
- **Risk:** **Low-Medium.** 22 tests cover the defaults, the env overrides, the clamping that
  stops a typo emptying a table, cascade/orphan handling and "compacts only when it removed
  something". The residual is R5's lock contention: retention runs at boot and after every
  daemon scan, and `compact_database()` VACUUMs.

### W8 — The DB survives a restart mid-sweep
- **Components:** `python_app/database.py` (`journal_mode=WAL`, `synchronous=NORMAL`,
  `foreign_keys=ON`, `reap_stale_scans`), `python_app/worker.py` (`record_scan_end` on the
  crash path, `append_scan_error` and `mark_targets_scanned` per target),
  `python_app/app.py` lifespan (`reap_stale_scans()` then `run_retention_cleanup()`),
  `docker-compose.yml` (`tracker_data` volume), `python_app/entrypoint.sh` (seed only when
  the DB is absent).
- **User impact if broken:** a restart loses the scan's record and/or its rows, and the UI
  shows a phantom scan that can never finish — W1's failure seen from the DB side.
- **Risk:** **Medium.** `test_scan_lifecycle` covers the reaper and the crash-close path.
  `entrypoint.sh`'s "skip the seed when the DB exists" is what protects data across a restart
  and has **no test**. On this run it did fire (`[entrypoint] tracker.db found in /app/data
  -- skipping seed`), but that is a live observation, not a regression test.

### W9 — Multi-platform sweeps actually reach every platform
- **Components:** `python_app/worker.py` (`scannable_targets`, `select_targets_for_scan`,
  `interleave_platforms`, `PlatformBudget`, `close_platform_runs`), `python_app/config.py`
  (`DISABLED_PLATFORMS`, `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM`,
  `MAX_SECONDS_PER_PLATFORM`), `python_app/database.py` (`get_platform_scan_states`),
  `src/utils/scanStatus.ts`.
- **User impact if broken:** a store silently stops being scanned and its listings age out of
  the window — "only Mercari has listings", the §T29 report, twice.
- **Risk:** **Medium, and measured as real.** Order and budget are well covered
  (`test_target_budget` 10, `test_scan_budget` 11, `test_disabled_platforms` 11, including
  `test_a_sweep_cut_short_has_still_touched_every_platform` and
  `test_a_cut_target_is_never_stamped_as_scanned`). But the live DB shows the budget **does**
  cut, every sweep: `[budget] rakuten: time slice spent after 1915s of 1800s (14 target(s)
  scanned, 127 left for the next sweep)` and the same for `vector_park` (14 scanned, 11
  left). Rakuten's newest row is `2026-11-05 09:17:34` while Mercari's is
  `2026-11-09 03:49:45` — Rakuten is **4 days behind** on a daily schedule because it clears
  only 14 of 141 targets per sweep inside its slice. Nothing is lost (the target is
  deferred, never dropped, and `last_scanned_at` is not stamped) but the feed presents a
  stale marketplace as current.

### W10 — The UI reflects scan state
- **Components:** `src/utils/scanStatus.ts` (`classifyPlatformScanState`,
  `describePlatformScanState`, `mapScanStatus`, `resolvePlatformScanStates`),
  `src/components/ScanBanner.tsx` (coverage strip, per-pill state tag),
  `python_app/app.py` (`platforms[]` on `/api/scan/status`),
  `python_app/database.py` (`get_platform_scan_states`).
- **User impact if broken:** "0" is the most expensive lie the UI can tell here — §T33
  exists because "no inventory", "never scanned" and "silently failed" rendered identically.
- **Risk:** **Low.** 46 assertions in `scanStatus.test.ts` cover every class including the
  fallback when the backend omits `platforms`, and the live API serves the typed array
  (8 platforms; `targets_never_scanned: 49` on each parked one).

**Considered and dropped.** *"Secret handling in the UI"* is not a workflow a user performs.
*"Change a notifier setting"* overlaps W5 and already has its own 17-test module, so it earns
no separate slot. *"Sort by listed date"* fails visibly to the user who selected it, so it
does not silently mislead and ranks below all ten.

---

## 2. Coverage map — what is tested and what is not

The honest summary: **the pure logic is exceptionally well covered; every boundary that
needs two processes, a browser, a network or a clock is covered by live probe only, or not at
all.** That is the shape a nearly-complete repo usually has, and it is where a release
surprises you.

### 2.1 Module → workflow

| Module | Tests | Covers | Grade |
| --- | --- | --- | --- |
| `test_feed_api` | 10 | W2, W3 | **Good** |
| `test_feed_fairness` | 17 | W2, W3 | **Good** |
| `test_pagination` | 30 | W2, W4 (write side), W9 | **Good** |
| `test_sweep_depth` | 11 | W4, W9 | **Good** |
| `test_target_budget` | 10 | W9 | **Good** |
| `test_scan_budget` | 11 | W9, W10 | **Good** |
| `test_scan_lifecycle` | 9 | W1, W8 | **Partial** — lock/close only; no restart, no cross-process |
| `test_retention` | 22 | W7 | **Good** |
| `test_captcha` | 20 | W6 | **Partial** — logic only; no display, no browser |
| `test_headed_fallback` | 15 | W6 | **Partial** — mode selection, not the container |
| `test_notifier_rules` | 40 | W5 | **Good** (dedupe) — no 429/retry coverage |
| `test_notifier_transports` | 17 | W5 | **Partial** — masking + error text; no rate limit |
| `test_mercari_extraction` | 13 | W2 (source), W4 | **Good** — runs production JS on saved markup |
| `test_kindal_relevance` | 16 | W4 | **Good** |
| `test_consignment_relevance` | 12 | W4 | **Good** |
| `test_rakuten_relevance` | 6 | W4 | **Adequate** — read-time filter untested |
| `test_bazzstore_json_fallback` | 18 | W9, W4 | **Good** |
| `test_consignment_targets` | 10 | W9 | **Good** |
| `test_disabled_platforms` | 11 | W9 | **Good** |
| `test_posted_at` | 9 | W2 (sort) | **Good** |
| `interleave.test.ts` | 60 checks | W2, W3 | **Good** |
| `scanStatus.test.ts` | 52 checks | W1, W10 | **Good** |
| `notifier.test.ts` | 99 checks | W5 (matrix/log) | **Good** |

Counting note — **verified, not estimated.** The per-module figures above are `grep -c 'def
test_'`, which counts *functions*, and they sum to **281**. `pytest --collect-only` reports
**327 collected**. The 46-test difference is not drift or miscounting: it is
`@pytest.mark.parametrize`, which expands one function into several tests and which a grep
cannot see. Exactly four decorators account for it —
`test_consignment_targets.py` (2), `test_feed_api.py` (1), `test_posted_at.py` (1). So
`281 functions + 46 parametrized expansions = 327`:

```
docker run --rm --entrypoint python furugiya-test -m pytest tests -q --collect-only
→ 327 tests collected in 0.66s
```

327 is the authoritative figure everywhere in this document; the per-module column is a
*test-function* count and is only used to compare modules against each other.

### 2.2 Workflows with a genuine gap

| Workflow | Gap | What should be tested (specific test names) | Priority |
| --- | --- | --- | --- |
| **W4** brand filter | No test passes `brand=` to `/api/listings`. The case-folding problem (116 spellings vs 90 brands) is unmeasured by any gate. | `test_a_brand_filter_returns_only_rows_whose_brand_matches`, `test_brand_filter_matches_case_insensitively`, `test_brand_filter_count_uses_the_same_predicate_as_the_feed`, `test_brand_filter_with_a_trailing_space_does_not_match_everything`, `test_two_case_spellings_of_one_brand_count_as_one` | **High** |
| **W5** notifier delivery | Zero coverage of 429 / retry / backoff / give-up. Confirmed live: 25 lost notifications. | `test_a_429_is_retried_rather_than_consuming_the_dedupe_key`, `test_a_retry_that_succeeds_flips_the_log_row_to_sent`, `test_retries_stop_after_the_configured_attempts`, `test_a_non_retryable_4xx_is_not_retried`, `test_a_failed_dispatch_does_not_silence_the_item_forever` | **High** (§T36) |
| **W8** restart mid-sweep | No test restarts anything. `entrypoint.sh`'s seed guard is untested. | `test_a_killed_sweep_still_advances_every_platform`, `test_a_second_boot_does_not_reseed_an_existing_database`, `test_a_restart_does_not_duplicate_listings`, `test_wal_survives_an_unclean_close_of_the_writer`, `test_a_running_row_from_a_dead_process_is_reaped_on_boot` | **High** |
| **W1** scan state | Only the Python half. No test that API and worker agree when the worker is a *separate process*. | `test_scan_status_reports_running_for_a_scan_started_in_another_process`, `test_a_crashed_scan_never_leaves_is_scan_running_true`, `test_a_brand_scoped_scan_records_the_brand_in_the_run_row` | **Medium** |
| **W9** budget cuts | The cut is tested as logic; the *consequence* (a platform days behind) is not. | `test_a_platform_cut_every_sweep_eventually_scans_every_target`, `test_the_cut_note_names_how_many_targets_are_left`, `test_a_cut_platform_is_not_reported_as_up_to_date` | **Medium** |
| **W6** CAPTCHA in container | Display stack and noVNC endpoint are live-probe only. | `test_entrypoint_brings_up_the_display_stack_when_xvfb_is_available`, `test_a_failed_display_stack_does_not_abort_the_boot`, `test_the_solve_panel_is_hidden_when_display_available_is_false` | **Medium** |
| **W7** retention under load | Behaviour beside a concurrent reader is uncovered (see R5). | `test_retention_and_a_feed_read_can_run_concurrently`, `test_vacuum_is_skipped_when_another_connection_holds_a_read_lock` | **Medium** |
| **W3** counts under a brand filter | `by_platform` is pinned without a brand, not with one. | `test_platform_counts_ignore_the_brand_filter_the_way_the_feed_does`, `test_platform_counts_with_a_brand_filter_still_list_every_platform` | **Low** |
| **W10** UI components | Good utils coverage; no DOM test for any `src/components/*`. | `test_the_coverage_strip_renders_one_tag_per_platform` (needs a DOM runner — a deliberate non-goal today) | **Low** |

### 2.3 Workflows with no gap worth a card

**W2** and **W3** are genuinely well protected — 27 pytest cases across two modules plus 60
`interleave` checks, and the live API confirms the counts. **W7** is adequately protected.
I am not claiming a gap in any of these three.

---

## 3. Production risks

Each risk is stated as failure mode → how you would *detect* it, because a risk with no
detection story is a risk that ships.

### R1 — Environment variables: 25 knobs, none validated

> **Follow-up landed: §T38 → [`environment.md`](./environment.md).** This risk enumerated the gap;
> that document closes it with the required-vs-optional verdict for each of the 25 keys, what
> happens when one is absent *and* when it is malformed, one verification command per group, and
> the misconfigurations with their measured symptoms. The table below is kept as the audit's own
> evidence and is not duplicated there.

`python_app/config.py` reads 25 variables. Every one has a **default**, so **no variable is
required** and a missing one never raises. That is good for boot and bad for diagnosis: a
typo silently takes the default.

| Variable | Default | Absent → behaviour | Class |
| --- | --- | --- | --- |
| `DISABLED_PLATFORMS` | `2ndstreet,ragtag` | those two parked | default is the intent |
| `LISTING_RETENTION_DAYS` | `180` (clamped ≥1) | 180-day window | **safety-critical default** |
| `SCAN_RUN_RETENTION_DAYS` | `90` (clamped ≥1) | 90-day history | safe |
| `TRIAGE_RETENTION_DAYS` | `14` (clamped ≥1) | 14-day dumps | safe |
| `NOTIFIER_LOG_RETENTION_DAYS` | `90` (`0` = forever) | dedupe re-arms at 90 d | safe |
| `RETENTION_VACUUM` | `1` | VACUUM after a prune | safe |
| `MAX_PAGES_PER_TARGET` | `5` | shallow walk | **silent under-collection** |
| `MAX_PAGES_RAKUTEN` / `_MERCARI` | `20` / `10` (ceiling 60) | marketplace depth | **silent under-collection** |
| `MAX_SECONDS_PER_PLATFORM` | `1800` (`0` = unlimited) | 30-min slice per platform | **owns W9's staleness** |
| `MAX_CONSIGNMENT_TARGETS_PER_PLATFORM` | `25` (`0` = all) | 25 per store per sweep | rotation, safe |
| `MAX_KEPT_PER_TARGET` | `0` (unlimited) | no kept-row cap | safe |
| `PADDING_TAIL_RATIO` / `_MIN_PAGES` | `0.2` / `2` | padding stop on | safe |
| `FULL_RESWEEP` | off | incremental; daemon still forces one/day | safe |
| `MERCARI_FETCH_DETAILS` / `_DETAIL_LIMIT` | `1` / `5` | less detail, faster | safe |
| `DISCORD_WEBHOOK_URL`, `NTFY_TOPIC`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | empty | channel never fires | **silent dead channel** |
| `PROXY_URL` | empty | direct connection; the two Akamai stores stay blocked | intended while parked |
| `ALLOW_INTERACTIVE_CAPTCHA` | off | challenge = blocked, no hand-off | safe |
| `CAPTCHA_WAIT_TIMEOUT_SEC` | `600` | a stalled sweep waits 10 min per challenge | safe |
| `CAPTCHA_DISPLAY` | `:99` | display target | safe |
| `VNC_URL` | `localhost:6080/...` | iframe src for the solve panel | **wrong for a remote host** |
| `BAZZSTORE_FORCE_JSON` | off | widget stays primary | diagnostic only — **must never be set in a deployment** |

- **Failure mode:** the dangerous knobs are the *quiet* ones. A typo in `MAX_PAGES_PER_TARGET`
  or `MAX_SECONDS_PER_PLATFORM` does not error, it makes the inventory gradually wrong — and
  the only signal is W9's staleness, which needs an operator to notice a date.
- **Detection:** `/api/stats` echoes `disabled_platforms` only; no endpoint reports effective
  configuration. Boot prints the parked list (`[config] parked platforms …`) and the budget
  (`[BUDGET] 1800s per platform this sweep`), but nothing prints a coherent effective-config
  block.
- **Note:** `.env.example` documents all 25 and `docker-compose.yml` passes all 25 with
  `${VAR:-default}` fallbacks, so compose cannot produce an *unset* variable — only an empty
  or wrong one.

### R2 — Invalid Discord webhook / expired Telegram token: is it surfaced?

- **Failure mode:** the channel stops delivering and the scan still reports `completed`.
- **What exists:** `POST /api/notifier/test` returns the provider's **own** error text and
  HTTP status (`Invalid Webhook Token`, Telegram's `description`), settings are masked, and
  `notifier_log` stores `status`/`ok`/`error`/`http_status`/`latency_ms` per attempt with
  `GET /api/notifier/log` serving them. Verified live: the 25 failed rows carry
  `http_status=429` and the provider's sentence.
- **Verdict:** **surfaced, but only on request.** There is no badge, no alert and no
  scan-level "the notifier has been failing for N dispatches" signal. A user who never opens
  the Notifier tab will not learn their webhook is dead. Secrets are correctly masked in
  transit (`test_get_settings_masks_the_stored_webhook`).
- **Detection:** open the Notifier tab → dispatch log. Nothing pushes that fact.

### R3 — Notification delivery under load (429) — **fixed by §T36 (2026-11-09)**

- **Measured (pre-fix baseline):** `notifier_log` = `sent 81 / failed 25`; every failure
  `discord 429 "The resource is being rate limited."`; **no failed key ever retried**
  (25 distinct keys, 0 with a later `sent`).
- **Why:** `alerts/dispatch.py` claimed the UNIQUE `dedupe_key` with `INSERT OR IGNORE`
  **before** calling the transport. That ordering is deliberate and correct for
  at-most-once, and it made "the provider was busy" indistinguishable from "we told the
  user". A Mercari sweep writing ~100 new rows bursts past Discord's webhook rate limit, so
  a full sweep loses a predictable fraction of notifications.
- **Fixed:** **§T36 (2026-11-09).** Two changes, and both were needed — batching alone
  would still drop a notification on a 429, and retrying alone would still burst:
  1. **Batching.** One `DiscordBatcher` per sweep (`alerts/dispatch.py`), flushed per target,
     so N matching items become `ceil(N / NOTIFIER_EMBEDS_PER_POST)` POSTs (10 by default,
     Discord's own ceiling). The request burst that caused the 429 is 10× smaller.
  2. **Retry, then release.** `alerts/notifier.py` retries `429`/`5xx`, honouring
     `Retry-After` (capped by `NOTIFIER_MAX_RETRY_WAIT_SEC`), and
     `database.release_notifier_dispatch()` hands the claimed key back when a send still
     fails for a retryable reason — so the next sweep delivers it. `status` stays honest as
     `failed`; the row is kept. A successful send keeps its key, and a suppressed row keeps
     its key.
- **Regressions this must keep passing:** `test_the_same_listing_never_notifies_twice`
  (at-most-once for a successful send), `test_a_suppressed_item_does_not_fire_later`
  (suppress, do not queue), and the 22 cases in `tests/test_notifier_delivery.py`.
- **Detection:** `SELECT status, count(*) FROM notifier_log GROUP BY status` — a rising
  `failed` share is the signal. Still nothing *alerts* on it (see backlog row 6).

### R3b — Nothing notifies on scan failure

- **Failure mode:** a sweep dies and the user's only signal is a banner they may not be
  watching. §T35 made the *triggers* honest and flagged `scan_health` / `daily_digest` as
  non-dispatchable in `src/utils/notifier.ts`, but the run-level evaluator does not exist.
- **Detection:** `scan_runs.status` + `error_log`, read by hand.

### R4 — Scraper breakage from upstream HTML changes: selectors and canaries

- **Failure mode:** a store changes its markup; the walk yields 0 rows; the run reports
  `completed` with an **empty** `error_log`. §T0's core finding is exactly this: *"a target
  that yields 0 items still completes"*.
- **Selectors that would break, by platform** (read from source):

  | Platform | Card selector | Other fragile points |
  | --- | --- | --- |
  | mercari | `[data-testid="item-cell"]`, `[data-testid="search-item"]` | search XHR / `__NEXT_DATA__` path, `[data-testid=item-detail-container]`, `DOM_WAIT_MS=15000`, `DETAIL_WAIT_MS=15000`, `IMAGES_SETTLE_MS=6000` |
  | rakuten | `.searchresultitem`, `.content.title`, `div[data-track-item-id]`, fallback `div.item, div._item` | the 503 overload page is classified as a block |
  | kindal | `product-card, .product-card, [data-handle]` | `searchResult` JSON payload (Prestige/Shopify); the DOM reader is the fallback |
  | bazzstore | `li.snize-product, [class*="snize-product"]` | Searchanise widget (45 s poll) → JSON feed fallback |
  | trefac | `li.p-itemlist_item` | — |
  | vector_park | `div.item` | **generic class — highest drift risk** |
  | 2ndstreet | `li.itemCard` | Akamai; parked |
  | ragtag | `div.search-result__item` | Akamai; parked |

- **Canary: there is none.** The nearest things are (a) `count_cards()` /
  `advertised_count()` telemetry, which separates "never rendered" from "grid empty", and
  (b) `tools/triage.py`, which is **manual** — nothing schedules it. Detection today is a
  human noticing a platform's date in `/api/scan/status`, i.e. W9/W10 territory.
- **Partial mitigation:** three platforms have *saved-markup* tests
  (`test_mercari_extraction` runs the exact production JS against fixtures,
  `test_kindal_relevance` uses the two captured Kindal pages, `test_bazzstore_json_fallback`
  covers the JSON shape). Those catch a *code* regression, not an *upstream* change — the
  fixture is a snapshot, so it keeps passing while the live site moves.

### R5 — DB failure / lock contention under a concurrent sweep + API read

- **Measured:** `get_connection()` sets `journal_mode=WAL`, `synchronous=NORMAL`,
  `foreign_keys=ON` and **does not set `busy_timeout`** — so every connection gets the
  sqlite3 default, which I verified is **5,000 ms**. WAL is the right choice and gives
  readers concurrent with one writer, so the common case (API reads while the worker writes)
  is fine.
- **Failure mode:** the sharp edge is `compact_database()`
  (`PRAGMA wal_checkpoint(TRUNCATE)` + `VACUUM`), which takes an **exclusive** lock for its
  duration and runs *after every daemon scan* and at API boot whenever a prune removed
  anything. Against 45,711 rows / 27 MB that is quick; it scales with the file. The worst
  case is a `database is locked` after 5 s on the writer, or an API read stalling for the
  VACUUM.
- **Second edge: two writers.** `POST /api/scan` runs `worker.run_scan` **inside the API
  process**, so if an operator also has `worker.py --daemon` running there are two writers.
  `worker.IS_SCAN_RUNNING` is a **module global**, so the API's busy guard cannot see a scan
  started by the daemon process.
- **Detection:** no DB-error counter, no slow-query log, and no `/health` DB probe beyond the
  compose healthcheck hitting the API.
- **Not verified:** I did not reproduce a lock timeout. Concurrency has **zero** test
  coverage (`grep -rn 'busy_timeout\|concurrent\|OperationalError' python_app/tests/` → only
  `test_sweep_depth`'s missing-table case and `test_scan_lifecycle`'s in-process busy guard).

### R6 — Rate limiting per platform

- **What exists:** `polite_sleep()` between targets (`MIN_REQUEST_DELAY_SEC=1.5`,
  `MAX_REQUEST_DELAY_SEC=3.0`), the 503/overload page classified as a block, the
  `MAX_SECONDS_PER_PLATFORM` slice (a *time* budget, not a rate limit), and
  `MERCARI_DETAIL_LIMIT=5` capping item-page fetches.
- **Failure mode:** throttling inside one target's page walk — `paginate()` walks up to
  `MAX_PAGES_RAKUTEN=20` pages back-to-back; `polite_sleep` sits between *targets*, not
  between pages. A deep Rakuten target is ~20 fast page loads.
- **Detection:** `get_waf_blocks()` surfaced as `blocked` / `blocked_targets` on
  `/api/scan/status` and `blocked` per platform in `platforms[]`. Live value today:
  `blocked: 0` on all six active platforms — the plumbing exists and currently reports
  nothing, so the risk is untested rather than unobservable.
- **Not verified:** whether any platform actually rate-limits intra-target paging.

### R7 — Timeout handling

| Timeout | Value | Where | Failure mode if it fires |
| --- | --- | --- | --- |
| page nav | `40000` ms | `scrapers/base.py:933`, `consignment.py:17`, `base.py:1322`; mercari item page `mercari.py:727` | target raises → `append_scan_error` → `completed_with_warnings` |
| ragtag / 2ndstreet nav | `60000` ms | `ragtag.py:42`, `secondstreet.py:51` | same; both parked |
| grid wait | `40.0` s default; `35.0` the two Akamai stores; `45.0` bazzstore | `paginate(wait_timeout=…)` | walk returns fewer rows, no error |
| mercari DOM | `DOM_WAIT_MS=15000` | `mercari.py:393` | falls back to the search-XHR path |
| mercari detail | `DETAIL_WAIT_MS=15000` | `mercari.py:637` | detail skipped, card row kept |
| thumbnails | `IMAGES_SETTLE_MS=6000` | `mercari.py:400` | bounded by design |
| CAPTCHA wait | `CAPTCHA_WAIT_TIMEOUT_SEC=600` | `base.wait_for_captcha_ack` | target dropped after 10 min |
| per-platform slice | `MAX_SECONDS_PER_PLATFORM=1800` | `worker.PlatformBudget` | platform cut, recorded in `error_log` |
| notifier HTTP | `TIMEOUT_SEC=10` | `alerts/notifier.py` | `SendResult(ok=False, status=None)` |
| FX lookup | `timeout=4` | `database.py:940` | falls back to the stored rate |

- **Observation:** `DEFAULT_PAGE_TIMEOUT_MS = 30000` in `config.py` is imported by
  `scrapers/base.py` and the two `tools/` scripts, but the scrapers' actual `goto` calls pass
  literal `40000`/`60000`. The constant and the behaviour have drifted — nothing breaks, but
  the "page timeout" is not actually configurable from `config.py`.
- **Detection:** a timeout surfaces as a per-target line in `scan_runs.error_log`, visible
  only via the API/DB. The 600 s CAPTCHA wait is the one that *feels* like a hang: during it
  `CURRENT_SCAN_PROGRESS` is stale and only `awaiting_captcha` moves.

### R8 — Secret handling in logs

- **Verified good:** `alerts/settings.py` masks secrets (`mask()` → `••••4ab1`; values of 8
  chars or fewer masked entirely) and `public_settings()` is the only outward shape.
  `test_notifier_transports` pins that an echoed mask cannot overwrite a stored secret.
- **Verified bad:** `python_app/scrapers/base.py:1550` prints the **full proxy URL**:

  ```python
  print(f"[PROXY] Routing browser through proxy: {self.proxy_url}")
  ```

  A `PROXY_URL` of the form `socks5://user:password@host:port` — which `config.py` explicitly
  supports — writes the credentials to `docker logs` in clear text on **every browser
  launch**. That is once per sweep, and it persists in the container log.
- **Also:** `notifier_log` stores the rendered payload and `item_url` but no credential;
  `app_settings` stores the webhook in plain text in SQLite (acceptable for a single-user
  local deployment, but worth stating in release notes since the volume *is* the secret
  store).
- **Detection:** `docker compose logs worker | grep -i proxy`. Nobody greps their own logs for
  leaked credentials, which is exactly why this is a release item.

---

## 4. Recommended next tasks

Ordered. Each is one card. **B** = release blocker, **P** = post-release. Existing backlog
cards are cross-referenced so nothing is duplicated.

| # | Card | Class | Rationale (one line) | Cross-ref |
| --- | --- | --- | --- | --- |
| 1 | **§T37** — this audit | **B** (this commit) | The plan has to exist before it can be followed. | this card |
| 2 | ~~**Retry a rate-limited notification instead of burning its dedupe key**~~ | **DONE** | 25 of 106 live dispatches were lost to 429 and none were retried. **Landed as §T36 (2026-11-09):** batching to `ceil(N/10)` POSTs, retry honouring `Retry-After`, and the dedupe key released on a retryable failure. 22 new tests; gate 327 → **349**. | **§T36** (this row was its release-blocker label; the card is now closed) |
| 3 | **Do not print `PROXY_URL` in the browser-launch log** | **B** | It writes proxy credentials in clear text to `docker logs` on every sweep (`base.py:1550`); one-line fix, real exposure. | new |
| 4 | **Test the read-time brand filter, and decide whether brand names are case-normalised** | **B** | 116 stored spellings for 90 brands and **zero** tests pass `brand=` to the API; W4 is the core query. | new — extends §T13.3/§T23's relevance work to the read path |
| 5 | **Regression test: a killed sweep still advances every platform, and a restart never reseeds** | **B** | W8 is the only workflow whose protection is a live observation; `entrypoint.sh`'s seed guard has no test. | new |
| 6 | **Surface notifier health: a failing-channel badge on the Notifier tab** | P | The provider's error is stored and served but nothing tells a user who isn't looking. | follows §T19/§T12 |
| 7 | **Report effective configuration at boot** | P | 25 defaulted knobs, several of which silently under-collect; one boot block makes R1 diagnosable. | new |
| 8 | **A scheduled canary for scraper drift** | P | R4: no canary exists; `tools/triage.py` is manual and saved-markup fixtures cannot see upstream change. | relates to §T0's harness |
| 9 | **Make the intra-target page walk respect rate limits** | P | `polite_sleep` sits between *targets*, not between the up-to-20 page loads of one Rakuten target. | relates to §T3/§T13.2 |
| 10 | **Test retention + VACUUM against a concurrent reader, and set `busy_timeout` explicitly** | P | R5: `compact_database()` takes an exclusive lock after every daemon scan; the 5 s default is implicit. | relates to §T15 |
| 11 | **Run-level evaluator for `scan_health` / `daily_digest`** | P | §T35 left both toggles honest-but-dead; nothing notifies on scan failure. | **already recorded as §T35's residual** |
| 12 | **Align `DEFAULT_PAGE_TIMEOUT_MS` with the scrapers' literal `40000`/`60000`** | P | The constant is imported and never used for navigation, so the documented knob does nothing. | new |
| 13 | **`platforms[]` counts under a brand filter** | P | `by_platform` is pinned without a brand; a low-risk completeness test. | extends §T28 |

**Blockers (1–5) are the release gate.** Items 6–13 are improvements: each fixes a real gap,
none of them can make a working feature stop working on release day.

**Deliberately not proposed.** A DOM test runner for `src/components/` (the repo has
consciously chosen dependency-free `tsx` assertions), a redesign of the dedupe model (§T18 is
correct at-most-once; §T36 is a delivery-retry card, not a redesign), and anything cosmetic —
this audit is risk and coverage only.

---

## 5. What this audit did not do

- **No application code was touched.** Nothing under `python_app/` or `src/`. The gate
  counts quoted here are the counts that already stood.
- **No lock contention was reproduced** (R5) — reported as a reading of the code plus the
  verified 5,000 ms default, not as an experiment.
- **No upstream site was probed for selector drift** (R4) — the selector table is read from
  source; whether each still matches the live page today was not re-verified in this card.
- **No client-side rendering was exercised** — W10's verdict comes from `scanStatus.test.ts`
  and the live API payload, not from a browser session.
- **`NIGHT_RUN.md` and `PLAN.md` were consulted only in passing**; this document does not
  claim to have audited them.
- **Per-module test counts are function counts**, not `--collect-only` output; the difference
  is reconciled exactly in §2.1 (281 functions + 46 parametrized expansions = the 327 the gate
  collects).
