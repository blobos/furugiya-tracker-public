# Card B — the Brand page cannot say *when* each platform was last pulled

**STATUS:** CONSUMED BY T105 — merged 2026-12-03 as `afcf839` (`last_scanned_by_platform`, one line per row). This file is kept in place as the brief, not moved.

**PRE-ASSIGNED NUMBER:** T105 (allocated by the Kanban agent per `CONTRIBUTING.md` §10; this file arrived unnumbered and now records the number it became)

**PRIORITY:** P3 (brand catalogue: one aggregate that is **already computed**, plus one line per row)

**TASK TYPE:** BACKEND (one field, no new query) + FRONTEND (one line per platform row)

**FOLLOWS:** §T100 (the per-platform rows), §T85 (the `Last pulled` column this extends), §T30
(`targets.last_scanned_at`), §T68 (an age printed from a server stamp, never a browser clock).

---

## What is wrong, measured

§T100 gave every brand six rows, each with its own PULL button. A row can now be pulled **on its
own** — but nothing says when that row was last pulled. The only age on the page is the brand-wide
`last_scanned_at` (`BrandsPage.tsx`'s `Last pulled` column, `describeLastPulled()`).

So after pulling Mercari alone, the user cannot tell from the page:

- whether that Mercari pull *happened* (the state sentence is in memory only — see card A);
- whether Kindal, which they did **not** pull, is a week stale;
- which of six rows is worth pressing.

**The number already exists and is thrown away.** `database.brand_scan_summary()` is one grouped
statement (`database.py:944-952`):

    SELECT platform, COUNT(*) AS active,
           SUM(CASE WHEN last_scanned_at IS NOT NULL THEN 1 ELSE 0 END) AS stamped,
           MAX(last_scanned_at) AS last_scanned_at
    FROM targets WHERE brand_id = ? AND is_active = 1
    GROUP BY platform

It keeps the `MAX(last_scanned_at)` **per platform** — and then `database.py:961` collapses the
whole thing to one brand-level `max(...)`. `GET /api/brands` serves that single value as
`last_scanned_at`. The per-platform answer is computed on every request and discarded.

So this card is **not** a new query, a new column or a migration. It is one dict that stops being
thrown away, one route field, and one line per row.

## What to build

**Backend — keep what is already read.**

`brand_scan_summary()` gains `last_scanned_by_platform: {platform: stamp}` from the rows it already
has (`r["last_scanned_at"]`, keyed by `r["platform"]`), for **active** targets only — the same rows
the existing counts come from, so the answers cannot disagree. The existing keys
(`last_scanned_at`, `scanned_target_count`, `scannable_target_count`, `scannable_platforms`) keep
their exact meanings; this is additive.

`GET /api/brands` gains the field on every row (it already calls the summary per brand on one
connection, `get_brands_with_counts()` → `_brand_scan_summary_with()`), so **no new statement** and
no N+1.

**Frontend — say it per row.**

Each platform row renders the age from that row's stamp, using the **existing**
`describeLastPulled()` (`src/utils/brandsPage.ts` — "Never pulled" / "Pulled 3 h ago"), so the page
and the Brands table use one wording and one parser. Give the age its own id
(`catalog-last-pulled-<brand>-<platform>`) so it can be asserted.

Two states that must stay distinct, and must be said in words:

- **a platform with no active target** → the row already renders `no_target` and a sentence; its age
  is *not* printed, because "Never pulled" for a platform the brand does not scan would read as a
  defect rather than a fact;
- **a platform that has a target but has never been visited** → `Never pulled` (the §T85 wording),
  which is a fact.

**No client clock.** The stamp is the server's naive-UTC text and `describeLastPulled()` already
parses it as UTC (§T68's rule). Do not compute an age from `Date.now()` deltas in the page.

## Out of scope

- Changing what `last_scanned_at` **means** (`mark_targets_scanned()` still runs after each target in
  `run_scan()`, §T30 unchanged).
- The brand-wide `Last pulled` column on the Brands page — it stays exactly as it is.
- A per-platform age on the **Targets** view. That page is a different surface; if the user wants
  it, it is its own card.
- Any new retention, any purge, any backfill. An existing `NULL` stamp stays `NULL` (never pulled) —
  that is the truth, not a gap to fill.

## Tests — write these FIRST, watch each one fail

| Test | Proves |
| --- | --- |
| `test_the_brand_list_carries_a_last_scanned_stamp_per_platform` | stamp **two different platforms** of one brand with different times; `GET /api/brands` returns both under the right keys, and the brand-wide `last_scanned_at` is still the newest of them |
| `test_a_platform_never_scanned_is_absent_from_the_map_rather_than_zero` | an un-stamped platform is **missing**, not `"0"` or `""` — the page must render `Never pulled`, not a fake date |
| `test_an_inactive_target_does_not_stamp_its_platform` | the active-only rule: a deactivated target's stamp does not appear — the same row set the counts use |
| `test_the_per_platform_map_agrees_with_the_count_it_ships_beside` | the map's key set is exactly `scannable_platforms`' — two answers from one query cannot drift |

The first is the whole card; the other three are the rules that keep it honest. All four must be
**red on the parent** (`last_scanned_by_platform` does not exist — quote the failure). The frontend
half only calls the existing `describeLastPulled()`, so it gets **no new `tsx` suite**: say that in
the card rather than adding a suite that asserts nothing.

## Acceptance — the evidence table to fill in

| # | Criterion | Evidence |
| --- | --- | --- |
| (a) | every platform row shows when it was last pulled, or `Never pulled` | |
| (b) | a `no_target` row does not print an age (it prints the refusal it already had) | |
| (c) | the brand-wide `Last pulled` column and the `describeLastPulled()` wording are unchanged | |
| (d) | no new SQL statement per brand (one connection, the same grouped read) — say how you checked | |
| (e) | both gates green; pytest rises by the new cases, `check` rises only if a suite changed | |

## Constraints

- Reuse `describeLastPulled()`. A second age formatter on this page would be a third copy of the
  same sentence — §T100's constraint, applied again.
- No new endpoint. `GET /api/brands` is the one read, and it already has the number.
- `docker`, never `sudo docker`.
- `TASKS.md`: §2 row and §4 card. **The §3 row is written when the board says the card is closed** —
  see `docs/kanban-cards/README.md`.