# Card E — the task log is 1.3 MB, so a card reads ~300 KB of it to add one row

**STATUS:** CONSUMED BY T116 — merged 2026-12-03 as `759a862`; the splitter, the generated index, the archive and the registry's pointer resolver shipped as §T116. This file is kept in place as the brief, not moved.

**PRE-ASSIGNED NUMBER:** T116 (allocated by the Kanban agent per `CONTRIBUTING.md` §10; this file arrived unnumbered, with a 2026-12-01 estimate that `T110` would be free). The sizes in the body are left as written — a brief is a record of what was known when it was written. It says `TASKS.md` is 1.3 MB / 12 795 lines; by the merge it was 1,455,950 bytes, and §T116 measured the real figure rather than trusting this file.

**PRIORITY:** P1 (repo tooling + docs: one script, one migration, no product change)

**TASK TYPE:** TOOLING + DOCS

**FOLLOWS:** §T76 (the registry and `--check` — this card is the same shape: a read-only reporter
plus one thin entry point), §T94 (git, not a column, is the source of truth for delivery), §T100
(whose `docs/kanban-cards/` convention this file follows), and the T104 session on card `f2dce`,
which measured every number below.

---

## What is wrong, measured

`TASKS.md` is **12 795 lines / 1 303 246 bytes**. Its sections, as split on `^## `:

| Section | Lines | Bytes |
| --- | --- | --- |
| §1 current state snapshot | 16–144 | 8 462 |
| §2 priority ladder | 145–296 | 82 429 |
| §3 task index (**the registry**) | 297–460 | 147 564 |
| §4 task cards | 461–1668 | 79 902 |
| §5–§13 | 1669–3157 | 130 000 (approx.) |
| **§14 "Feed views + freshness"** | **3158–12795** | **878 338** |

§14 alone is 67% of the file and holds **80** `### T<n> — …` card sections. It is where the newest
cards are appended, so it is also where every new card lands.

A finished card (`f2dce`, T104) paid for it like this:

| Measure | Value |
| --- | --- |
| session transcripts | 950 KB → 1 191 KB, 131 → 225 messages |
| tool output in one session | **876 KB**: `run_commands` 302 KB / 65 calls, `read_files` **288 KB / 10 calls**, `editor` 259 KB / 33 edits |
| the single biggest read | 191 KB from one `read_files` |
| failed edits against the 6 000-char guard | 2 (`new_text was 10286 characters`, then `6181`), which pushed the agent onto `cat > /tmp/t104row.py` heredocs |
| model latency, same session | median **26.5 s**; 28 of 94 turns over 300 s; 8 over 600 s; max 774 s |
| model latency, the re-run the next morning | **13.2 / 10.6 / 6.5 min** per turn |
| outcome | 48 `Headers Timeout Error` failures (undici `UND_ERR_HEADERS_TIMEOUT`, 3 × 300 s) across the cards |

The 5–15 minute turns are what the timeout is made of: a ~1 MB transcript is a ~250 k-token prompt,
and prefill alone can outlive the client's 300 s header budget.

## Why the agent reads it — three reasons, and only one of them is real

1. **"is this number taken?"** — **already answered without reading.** `scripts/number-registry.py
   --check` parses §3 + the board's `PRE-ASSIGNED NUMBER:` + git and prints one line. The `f2dce`
   agent ran exactly that as its first command:

       $ python3 scripts/number-registry.py --check
       ok: 99 claimed rows in TASKS.md §3, 4 live card(s) pre-assigning a number, no duplicate
       and no collision; 7 closed card(s) checked against git, 0 not delivered, 90 card(s)
       missing a closing analysis, 91 warning(s)

   `docs/number-registry.md` is the generated one-row-per-number table for humans. **No agent needs
   `TASKS.md` to allocate or check a number.**
2. **"what shape is a row / a card?"** — that is `CONTRIBUTING.md` §5/§6/§7/§10, **37 KB**, not
   1.3 MB.
3. **"where do I insert, and what does the neighbour look like?"** — this is the real cost, and it
   is why the agent lands in `sed -n 12415,12500p TASKS.md` (≈200–300 KB of §14) or `sed -n
   455,462p` for a §3 row. The file is append-only, so the answer is always "the tail", and the tail
   is the most expensive place in the file.

So the log is not *necessary* to check anything. It is necessary to **write** into, and it is the
writing that is expensive: a 6 KB §3 row plus a 20 KB card, against a 6 000-char editor limit, in a
12 795-line file.

## What to build

Split **by card, not by category**. The top-level sections already *are* categories (§7–§14) and that
is exactly why the file grew to 1.3 MB: every category is an append-only pile. One file per card
plus one generated index keeps every write O(1) and every read the size of the card.

1. **`python_app/tools/task_log.py` + `scripts/task-log.py`** — same split as §T76 and for the same
   reason: the Docker `test` stage copies `python_app/`, so the logic must live there to be covered;
   the `scripts/` file is a thin entry point. Subcommands:
   - `--index` — one line per card (`T104 | closed 2026-11-30 | A brand pull's outcome died with the
     process that recorded it`, truncated to a fixed width) and nothing else. **This is what an agent
     runs instead of grepping the file.**
   - `--show T104` — print `docs/tasks/T104.md` and nothing else.
   - `--check` — delegate to the existing `number_registry.check()`; no second implementation.
   - `--add-card <file> --number T<n>` — write `docs/tasks/T<n>.md` **and** append the one-line index
     row, with the card's own formatting rules; refuse a number that `--check` says is taken; refuse
     a duplicate; idempotent.
   - `--split` — the one-shot migration (below). Runs once, refuses to run twice.
2. **`TASKS.md` becomes the index:** header + §1 + §2 ladder + §3 registry table + one line per card
   linking `docs/tasks/T<n>.md`. Target **≤ 250 KB**, and the size is pinned by a test so nobody can
   re-inline a card without a red suite.
3. **`docs/tasks/T<n>.md`** — one file per card, `140+` of them, written by `--split`.
4. **`docs/archive/TASKS-2026-12-01.md`** — today's file, verbatim, untouched, for posterity. Nothing
   reads it. This is the "keep the old log" half of the request.
5. **One rule in `.clinerules` and `CONTRIBUTING.md` §10:** *never read or hand-edit `TASKS.md`; use
   `scripts/task-log.py --index / --show / --add-card`.* Name the 6 000-char editor guard as the
   reason a card is added by command rather than by `editor`.

### The migration must be lossless, and that is the testable invariant

`--split` must be **byte-exact**: for every card section, `docs/tasks/T<n>.md` plus the index row it
produces must concatenate back to the original 1 303 246 bytes. Write the check first
(`--split --verify` compares the reassembly against `docs/archive/…` and exits non-zero on one byte
of drift); a migration that loses a card is worse than a slow file.

## Out of scope

- **Any change to the number rules** — that is card `d` (`docs/kanban-cards/d-…`). This card moves
  text; it does not judge it.
- The `90 card(s) missing a closing analysis` warnings. Those cards need their six headings written;
  the restructure only stops that debt from costing 300 KB to discover.
- §1/§2's prose. It stays in `TASKS.md`, verbatim.
- Any product, API or `src/` change.

## Tests — write these FIRST, watch each one fail

| Test | Proves |
| --- | --- |
| `test_split_is_byte_lossless` | reassembling the split reproduces the archive exactly (the whole card rests on this) |
| `test_index_lists_every_card_exactly_once` | no card is orphaned and none is listed twice |
| `test_show_prints_only_that_card` | `--show T104` never leaks a neighbour's text |
| `test_add_card_refuses_a_number_check_says_is_taken` | the writer cannot invent a second claim |
| `test_add_card_is_idempotent` | running it twice leaves one file and one index row |
| `test_the_index_stays_under_its_byte_budget` | a re-inlined card fails loudly instead of quietly undoing the card |

## Acceptance — the evidence table to fill in

| # | Criterion | Evidence |
| --- | --- | --- |
| (a) | `--split --verify` reports 0 bytes of drift against the archive | |
| (b) | `TASKS.md` ≤ 250 KB and every card is a link to `docs/tasks/T<n>.md` | |
| (c) | `--index` answers "does T104 exist and is it closed" without touching `TASKS.md` | |
| (d) | `--show T104` returns the card and nothing else | |
| (e) | `--add-card` refuses a taken number, refuses a duplicate, and is idempotent | |
| (f) | a new card can be added end-to-end **without any `editor` call on `TASKS.md`** | |
| (g) | the rule is in `.clinerules` and `CONTRIBUTING.md` §10 | |
| (h) | gates green; pytest rises by the six cases; `check` flat (no suite changed) | |

## Constraints

- `--index`, `--show`, `--check` are **read-only** (§T76's rule); only `--split` and `--add-card`
  write, and `--split` writes once.
- One parser, one place: `python_app/tools/`, so the Docker `test` stage sees it.
- `docker`, never `sudo docker`.
- `TASKS.md`: §2 row and a §4 card **in the old format**, while the old format still exists; this
  card's own §3 row is written at closure, like every other.
