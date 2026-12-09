# Card D — the registry forbids a §3 row on a live card, so §T100's brief asked for something impossible

**STATUS:** CONSUMED BY T107 — merged 2026-11-27 as `73bc525`; `collisions()` now accepts a §3 row when git proves the work is on `main`. This file is kept in place as the brief, not moved.

**PRE-ASSIGNED NUMBER:** T107 (allocated by the Kanban agent per `CONTRIBUTING.md` §10; this file arrived unnumbered and now records the number it became)

**PRIORITY:** P3 (repo tooling: **no product change**, no `src/`, no API)

**TASK TYPE:** TOOLING + DOCS

**FOLLOWS:** §T76 (the registry and `--check`), §T94 (the fourth finding, `not-delivered`), §T100
(which hit this live and had to leave the row out).

---

## What happened, measured

§T100's brief asked for all three of `TASKS.md` §2 row, §3 row and §4 card. Writing the §3 row made
the gate fail:

    $ python3 scripts/number-registry.py --check
    FAIL collision: T100 has a row in TASKS.md §3 and is also claimed by `fdc1e` (in_progress)
         -- the card takes the next free number, or the row is wrong

So the card shipped with §2 and §4 and **no §3 row**, and the gate then printed:

    WARN §3 gap: T100 has a §2 row and a §4 card but no §3 row -- `max + 1` and every
    grep-based allocation cannot see it (pre-existing; this tool is read-only and does not add
    the row)

**Both messages are right, and together they are a contradiction.** `collisions()` treats *any* §3
row whose number a **live** card also claims as a defect, and `claimed_without_a_row` treats a merged
card (§2 **and** §4) with no §3 row as a defect. A card is live *while it is being worked on* — which
is exactly when its §3 row would be written — so the two rules make the correct workflow impossible.
`check()`'s own comment claims the resolution (``a closed card … always has a §3 row``) but nothing
enforces the **order**, so the failure is a race the author cannot win:

1. write the §3 row while the card is live → `collision` (FAIL);
2. write it after the merge → the §3-gap warning is live for however long that takes, and nothing
   tells you the merge is what makes it safe.

**Measured twice on 2026-11-26** (§T100 did 1, then 2, then reverted to ship green), and then
**reproduced a third time the same day, after the board had already CLOSED the card** — the
strongest form of the contradiction, because by then "the card is live" was no longer even true:

    $ python3 scripts/number-registry.py --check      # board: T100 in `done`
    WARN §3 gap: T100 has a §2 row and a §4 card but no §3 row -- ...
    ok: 94 claimed rows ... 7 closed card(s) checked against git, 0 not delivered, 1 warning

    # add the §3 row, as §T100's brief asked:
    $ python3 scripts/number-registry.py --check
    FAIL collision: T100 has a row in TASKS.md §3 and is also claimed by `fdc1e` (in_progress)
         -- the card takes the next free number, or the row is wrong
    1 failure(s), 0 warning(s)

    # remove it again:
    $ python3 scripts/number-registry.py --check
    ok: ... 0 not delivered, 1 warning

So the row is **impossible to add** even for a card the board has closed, because the tool judges
liveness by the **column** the card happens to sit in, and `done` still exposes the card to
`collisions()` through its *live* reading of the same id. That is why the fix must be keyed on
**delivery** (git) rather than on the column — the column cannot express "this card's work is on
`main`", which is the only fact that makes the row a record rather than a second claim.

## What to build — the smallest rule that makes the workflow possible

The §3 row must be allowed once the card's **work is on `main`**, which is a fact git can answer and
the board's column cannot (that is §T94's whole lesson). So:

1. **`collisions()` gains one exemption, keyed on delivery, not on a column.** A §3 row is NOT a
   collision when the live card claiming it is **already delivered** — i.e. `Delivery`'s
   `delivered_by(number)` says a commit subject carries `(T<n>)` on `main`. Reuse §T94's helper (it
   already parses only a parenthesised `(T<n>)`, so a conventional-commit scope is still not a
   claim). The message must say what it decided, e.g. *"§3 row accepted: the work for T100 is
   already on `main` (`8a18ceb`), so the row is a record, not a second claim"* — reported as a
   **note**, never as silence.
2. **The §3-gap warning becomes actionable.** Today it ends with "pre-existing; this tool is
   read-only and does not add the row", which does not tell an author *when* they may add it. It
   should say: *"add the row when the card is closed (and, with card D, once the work is on
   `main`)"* — and say so whether or not the card is live.
3. **`--write` / `render()` take no new input** — the report stays byte-reproducible (§T76's rule,
   pinned by an existing test). **Prefer keeping the note out of the file**: the report is a snapshot
   of numbers, not of findings.
4. **`CONTRIBUTING.md` §10 gains two sentences**: when the §3 row is written (at closure), and that
   the row is a **record, not a reservation** — a reservation is the board's `PRE-ASSIGNED NUMBER:`
   line, the only thing that can express a number nobody has merged yet.

## Out of scope

- Changing what `--check` exits on for the three existing findings (`duplicate`, `collision`,
  `not-delivered`). This card adds one exemption and rewrites one warning.
- Writing a §3 row automatically. The tool is **read-only** (§T76) and must stay so.
- Retro-fitting §3 rows for T34/T35 (§T77 closed that deliberately) or T100 (say in the card whether
  T100's row is added by hand afterwards, and if so note that it is a **record** of a closed card).
- `docs/number-registry.md`: regenerated only if the rule change alters the report, which it should
  not.

## Tests — write these FIRST, watch each one fail

| Test | Proves |
| --- | --- |
| `test_a_section_three_row_is_not_a_collision_when_the_work_is_on_main` | the exemption: a fixture board with a **live** card for `T<n>`, a §3 row for `T<n>`, and a `Delivery` whose subjects carry `(T<n>)` → `check()` has **no failure** |
| `test_a_section_three_row_is_still_a_collision_when_nothing_is_delivered` | the control, so the exemption cannot swallow the real case |
| `test_the_collision_exemption_is_keyed_on_git_not_on_the_column` | a card in `done` with **no** commit carrying `(T<n>)` and a §3 row → still reported (this is §T94's failure mode, and the exemption must not launder it) |
| `test_the_section_three_gap_warning_says_when_the_row_may_be_written` | the warning's wording: it names closure **and** `main`, and no longer says "pre-existing … does not add the row" |
| `test_the_report_stays_byte_reproducible` | `--write` twice produces no diff, with the exemption in place (the existing §T76 pin, re-run) |

All five must be **red on the parent**; the first three are synthetic-fixture tests on real throwaway
`git init -b main` repositories, the shape `python_app/tests/test_number_registry.py` already uses.

## Acceptance — the evidence table to fill in

| # | Criterion | Evidence |
| --- | --- | --- |
| (a) | a delivered live card may have its §3 row, and `--check` reports that as a note, not a failure | |
| (b) | an undelivered live card with a §3 row is still a `collision` | |
| (c) | a `done`/`trash` card with no merged commit is still `not-delivered` (no laundering) | |
| (d) | the §3-gap warning says when the row may be written | |
| (e) | `CONTRIBUTING.md` §10 states "at closure" and "a record, not a reservation" | |
| (f) | `--write` twice → no diff; `docs/number-registry.md` unchanged unless the rule changed the report (say which) | |
| (g) | gates green; pytest rises by the five cases; `check` flat unless a suite changed | |

## Constraints

- **Read-only.** `--check` must never write `TASKS.md` or the board — this card changes a judgement,
  not a permission.
- One parser, one place: the logic stays in `python_app/tools/number_registry.py` so the Docker
  `test` stage covers it; `scripts/number-registry.py` stays the thin entry point.
- `docker`, never `sudo docker`.
- `TASKS.md`: §2 row and §4 card. **This card's own §3 row is the thing it makes possible** — write
  it at closure, like every other card, and quote `--check` passing in both states.