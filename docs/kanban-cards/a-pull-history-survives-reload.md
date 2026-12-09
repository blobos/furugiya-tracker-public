# Card A — a pull's outcome dies with the process that recorded it

**STATUS:** CONSUMED BY T104 — merged 2026-11-30 as `68692d7` (the `brand_pulls` table, the one write-through, the boot reaper). This file is kept in place as the brief, not moved.

**PRE-ASSIGNED NUMBER:** T104 (allocated by the Kanban agent per `CONTRIBUTING.md` §10; this file arrived unnumbered and now records the number it became)

**PRIORITY:** P2 (brand catalogue: one small table + one route field + no page change)

**TASK TYPE:** BACKEND (one table, one route field) + FRONTEND (no code change; one assertion)

**FOLLOWS:** §T85 (the per-brand pull and its four states), §T100 (the per-platform pull and the
Brand page that shows the states), §T30 (the `scan_runs` reap-on-boot pattern this reuses).

---

## What is wrong, measured

The pull state lives in a **module global dict** in the API process and nowhere else.
`python_app/worker.py:280`:

    _BRAND_PULLS: Dict[int, Dict[str, Any]] = {}

`record_brand_pull_state()` writes into it and `brand_pull_state()` reads out of it. So the
sentence under the PULL button — *"Pulled 1 target(s): 12 found, 3 new."* — survives exactly as
long as the uvicorn process does.

What a user sees, therefore:

- press **Pull** on Mercari for a brand → `Pulling 1 target…` → **`Pulled` + the counts**;
- reload the page → the button is back to **`Pull now`** with no sentence at all;
- `docker compose restart fashion-dashboard` → every brand on the page forgets its last pull.

The row's **`Last pulled`** column does survive, because it is `targets.last_scanned_at` — a
column. `brand_scan_summary()` (`python_app/database.py`, `MAX(last_scanned_at)`) computes it in
one SQL statement and `GET /api/brands` serves it per row. The *counts* — found, new, price drops
— are recorded nowhere that outlives the process.

**This is a §T85 design decision, not a regression.** §T85 chose process-local state and said so
in its own comment: *"Process-local on purpose, and that is a stated limitation rather than an
oversight."* This card removes the limitation. It does not reopen any other §T85 decision.

**Also measured, and it changes the shape of the fix:** `scan_runs` has **no `brand_id` column**
(`database.py:214-225` — `id`, `started_at`, `completed_at`, `platform`, `total_found`,
`new_items`, `price_drops`, `status`, `error_log`, `sweep_id`). So a per-brand pull's outcome
**cannot** be recovered from the run log today; there is nothing to read. A table is the fix.

## What to build

**One table, one row per (brand, platform) pull.** Not an event log — "the newest pull of this
brand on this platform" is the only question the page asks, and §T85 already established that one
entry per key is the right shape (`_BRAND_PULLS` is keyed by brand for the same reason).

    brand_pulls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
        platform TEXT,                -- the §T100 scope; the "whole brand" pull needs a decision
        state TEXT NOT NULL,          -- 'running' | 'done' | 'failed' — the same three §T85 has
        message TEXT NOT NULL DEFAULT '',
        total_targets INTEGER DEFAULT 0,
        new_items INTEGER DEFAULT 0,
        price_drops INTEGER DEFAULT 0,
        total_found INTEGER DEFAULT 0,
        started_at DATETIME,
        finished_at DATETIME,
        UNIQUE (brand_id, platform)
    );

Rules, and why each one:

1. **`UNIQUE (brand_id, platform)` with an upsert.** The page wants the newest pull, not a
   history; an upsert is what keeps the table the size of the catalogue. **The trap: `NULL` does
   not collide in a SQLite UNIQUE index**, so a brand-wide pull keyed `platform = NULL` would
   insert a new row on every press. Store `''` for "whole brand" (and serve it as `null`), or add
   a partial unique index. **Decide it explicitly and pin it with a test** — this is the one
   silent defect available in this card.
2. **`state` is the same three values `BRAND_PULL_STATES` already declares.** Do not invent a
   fourth. `record_brand_pull_state()` raises on an unknown state today; keep that.
3. **`running` must not be sticky.** A process killed mid-pull leaves a `running` row and, on the
   next boot, a button that spins for ever. `reap_stale_scans()` already solves exactly this shape
   for `scan_runs` on boot — reuse the same pattern (a `running` row older than the longest
   plausible scan is closed as `failed`, with a sentence saying so), and write down the threshold
   and the reason in the card.
4. **Writes stay in `worker.py`.** `record_brand_pull_state()` keeps its signature and becomes a
   write-through to the DB (it is called from `run_scan()`'s recording path and from the route);
   `brand_pull_state()` reads the DB. No caller changes, and there is still **one** writer.
5. **`GET /api/brands` keeps serving `pull_state` / `pull_message`** — same keys, same meanings —
   so the Brands page and the Brand page need no change to their reading code. One addition:
   `pull_platform`, so a row can say *which* platform the last pull was scoped to.
6. **The page's poll already re-reads `GET /api/brands`**, so a `done` that lands while the tab is
   idle is picked up by the next poll or reload with no new endpoint.

**Retention.** Do **not** add a knob. `brand_pulls` is bounded by the catalogue (one row per brand
per platform) and deleted by `ON DELETE CASCADE` when a brand is tombstoned. Say this out loud in
the card so nobody adds a window for a table that cannot grow.

## Out of scope

- Pull **history** (a list of past pulls per brand). This card stores the newest one only.
- `scan_runs.brand_id`. Adding it would let sweeps be attributed to brands — a bigger question, and
  §T85 deliberately did not conflate "a sweep" with "a brand pull". Card B is the one that needs
  per-platform stamps, and it gets them from `targets`, not from `scan_runs`.
- Any change to `run_scan()`, to the one-scan-at-a-time rule, or to what a pull *does*.
- Reopening §T85's *"process-local on purpose"* note in any other respect.

## Tests — write these FIRST, watch each one fail

| Test | Proves |
| --- | --- |
| `test_a_pull_outcome_survives_a_new_process` | write a `done` pull through `record_brand_pull_state()`, **clear the in-memory dict** (the process "restarted"), and `brand_pull_state()` still answers `done` with its counts and sentence |
| `test_a_brand_wide_pull_and_a_platform_pull_keep_separate_rows` | point 1's trap: a brand-wide pull and a `mercari` pull each keep their own row, and pressing either twice does not add a row |
| `test_a_second_pull_of_the_same_key_replaces_the_first` | the upsert: one row, the newer counts, not two |
| `test_get_brands_still_carries_pull_state_after_a_restart` | the route's keys are unchanged and now survive |
| `test_a_running_pull_from_a_dead_process_is_closed_on_boot` | point 3's reaper: a stale `running` row becomes `failed` with a sentence, not a permanent spinner |
| `test_deleting_a_brand_deletes_its_pull_rows` | the cascade, and that a tombstoned brand cannot leave an orphan |

Every one of these must be **red on the parent**, and **for the stated reason**. The parent has no
`brand_pulls` table, so the first five fail on a missing table — quote that error in the card. If a
test cannot fail on the parent (e.g. it passes on an empty dict), say so rather than shipping it.

## Acceptance — the evidence table to fill in

| # | Criterion | Evidence |
| --- | --- | --- |
| (a) | a `done` pull is still shown after the API process is replaced | |
| (b) | a brand-wide pull and a per-platform pull are separate rows, and neither erases the other | |
| (c) | a stale `running` row is closed as `failed` on boot, with a sentence | |
| (d) | `GET /api/brands`' `pull_state` / `pull_message` keys are unchanged, and one new key says which platform the last pull was scoped to | |
| (e) | both gates green and **both counts rise** (pytest: the six new cases; `check`: only if a suite changes — say which) | |

## Constraints

- One writer: `worker.record_brand_pull_state()`. The route must not write the table directly.
- No new knob, no new dependency, no second HTTP client.
- `docker`, never `sudo docker`.
- `TASKS.md`: §2 row and §4 card with this evidence table filled in. **The §3 row is written when
  the board says the card is closed** — see `docs/kanban-cards/README.md` and, if it has landed,
  card `d`.