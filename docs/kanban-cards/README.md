# Kanban cards — ready to be picked up

These files are **prompts**, not backlog rows. Each one is written so it can be pasted into a
Kanban card as-is, the way the closed cards in `TASKS.md` §4 were written (measured state,
what to build, out of scope, the tests to write **first**, and the evidence table to fill in).

They were written by the §T100 work (2026-11-26), which rebuilt the Brand page. **They do not
stay unnumbered for ever** — see *This directory is an INBOX* below. Every file carries a
`**STATUS:**` line directly under its title, and the [Ordering](#ordering) table repeats it, so
a reader can tell a live idea from a delivered one without opening the file or the board.

`e` and `f` were added on **2026-12-01** by the T104 investigation into card `f2dce`, which measured
why long cards keep dying: `TASKS.md` is 12 795 lines / 1.3 MB and §14 alone is 878 KB, so a card
that needs one row reads ~300 KB of it and turns take 6–13 minutes against the CLI's fixed
3 × 300 s header timeout; and the three agent logs (3.8 GB) are unwatched, so Volcengine's quota
death on 2026-11-23 went unnoticed for seven days. **`e` and `f` were both consumed on 2026-12-03**
(T116 and T117) — their briefs stayed true, and the measurement they were written from had already
moved on by the time they merged.

`h` was added on **2026-12-03**, written unnumbered at the owner's instruction (*"for new card,
don't give number, just write card"*). It is the eighth file, not the seventh: the original inventory
in this README was seven, and `h` joined it when §T119's own follow-up split the "always says stale"
question out of the toggle card. Anything below that says "seven" is describing the 2026-11-26 set.

## The number is the Kanban agent's to allocate

**A file arrives with `PRE-ASSIGNED NUMBER: (unassigned)` on purpose**, and it keeps that line
only while the number really is nobody's: the Kanban agent picks the number, not the author of a
brief. **Once the file has been consumed the line records the number it became** — `T104`, `T105`,
`T116` — because an inbox whose entries still all read "unassigned" cannot be sorted into done and
not-done. That convention is the same one; only the dishonest version of it (claiming every file
is unnumbered when four are merged) is gone.

The Kanban agent picks the number by the book — `CONTRIBUTING.md` §10, *Allocating a T-number*:

1. run `python3 scripts/number-registry.py --check` **before** cutting the branch;
2. take `max + 1` over `TASKS.md` §3 (that table is the registry — the file header says so);
3. grep the candidate across `TASKS.md`, `CONTRIBUTING.md`, `README.md`, `RUNNING.md` and
   `git log --all` **before** the branch is cut. One hit anywhere means the number is taken,
   including a forward-reference.

Two traps that bit §T100 and will bite these cards:

- **A `§3` row plus a live card is a `collision` failure, not a duplicate.** While a card is
  `in_progress`, §3 must have **no** row for it; the §3 row is written when the card is closed.
  §T100 tried to add both and `--check` failed with
  `collision: T100 has a row in TASKS.md §3 and is also claimed by fdc1e (in_progress)`.
- **…and for §T100 it was still a collision after the board had closed the card**, so the row is
  impossible to add at all today. That is card `d`'s subject, and the reason §T100's §3 row is
  missing: `grep -c '^| T100 |' TASKS.md` → **0**. Until `d` lands, a card that cannot have its §3
  row must say so in its §4 card (as §T100 does), rather than leave a reader wondering.
- **`§3` is not where you look for the next number.** It is the registry of *claimed* numbers;
  the **board** is the only place that knows about a card that has not merged yet. A number can
  be free in §3 and still be in flight.

## Ordering

| File | Status | Card | Depends on |
| --- | --- | --- | --- |
| `a-pull-history-survives-reload.md` | **CONSUMED BY T104** (`68692d7`) | the pull outcome outlives the process that recorded it | §T100 (merged) |
| `b-per-platform-last-pulled.md` | **CONSUMED BY T105** (`afcf839`) | the Brand page says *when* each platform was last pulled | §T100 (merged) |
| `c-brand-page-name.md` | **CONSUMED BY T106** (`72a402c`) | the page gets a name that matches what it does | §T100 (merged); the label text was the user's call — they chose `Brand Links & Pulls` |
| `d-allow-a-section-3-row-for-a-closed-card.md` | **CONSUMED BY T107** (`73bc525`) | **tooling**: the registry must allow a §3 row for a closed card | the observation in `TASKS.md` §T100's evidence |
| `e-task-log-index.md` | **CONSUMED BY T116** (`759a862`) | **tooling + docs**: split the 1.3 MB task log into one file per card + a generated index, so a card stops reading 300 KB to write one row | the T104 investigation (2026-12-01); independent of `a`–`d` |
| `f-agent-log-hygiene.md` | **CONSUMED BY T117** (`ed8db5a`) | **tooling**: alert on the four failure patterns and cap the 3.8 GB of agent logs | the same investigation; independent of `e`, and its alert is what would have reported the 2026-11-23 quota death |
| `g-brand-page-navigation.md` | **CONSUMED BY T115** | **frontend**: a sticky scroll-to-brand pill row + one scroll-back-to-top control on Brand Links & Pulls, so a 300-row page has navigation | §T106 (merged — it found this) and §T100 (merged); **the pill-vs-collapsible choice was made by the user** |
| `i-never-fetched-currency-fallback.md` | **INBOX** (open, no number) | **frontend + backend**: six of the seven convertible currencies have never been fetched, so the feed prices JPY items in a hardcoded constant — ¥28,000 rendered **$185** against a live **$175** — and says nothing about it on the page the prices are on | §T123 (merged `6fa895f` — this is its *Out of scope* line), §T57 (a fallback must be labelled), §T95 (the feed-banner precedent). **NEEDS THREE ANSWERS FROM THE OWNER: (a) where the warning appears, (b) one fetch or seven, (c) what a never-fetched price shows** |
| `h-fx-rate-freshness-rule.md` | **CONSUMED BY T123** (2026-12-08) | **decision + frontend**: the rate badge and the server disagree about what "stale" means (15 min vs 6 h), and nothing the user can click refreshes the rate — so the UI says "stale" and no action changes it. **Shipped:** three constants at 10 h with a cross-language invariant test, plus a refresh control beside the menu's age line | §T119 and the toolbar-pill deletion (merged — they moved the age into the menu and deleted the toolbar duplicate); **BOTH halves answered by the owner (2026-12-03: *"b1, a) set both to 10 then"*) — 10 h was the number, and there were THREE constants to move, not two** |

`a` and `b` are independent of each other and of `c`. `d` is a repo-tooling card with no
product change, and it is the one that would have let §T100 keep the §3 row its brief asked for.
`e` and `f` are independent of all four and of each other: `e` removes the *cause* of the slow
turns (context size), `f` makes the *symptom* (a broken model chain) impossible to miss for a week.
`g` is the only card here with a **user-chosen design** already recorded: on 2026-11-30 the user
asked for *"either collapsible brands or pills that scroll to brand and a button to scroll back
to top"* and picked the second — so `g` is not a decision, it is the implementation of one.

## This directory is an INBOX

Agreed 2026-11-30, when the measurement was that **four of the seven files were already merged and
all seven still said `(unassigned)`**. A directory that never empties stops being an inbox and
becomes a pile of planning notes nobody can sort — so the rules below are the whole hygiene, and
they are bookkeeping, **not relocation**.

**1. A file becomes `CONSUMED` in the SAME COMMIT that merges its card.** You edit its own header —
you do not move it, and you do not wait for a tidy-up card. The state lives in the file, so it is
read wherever the file is read. A merge that leaves its brief saying `(unassigned)` is the defect
this rule exists to prevent.

**2. Do NOT move a consumed file to an archive while `TASKS.md` still references its path.**
Those references are the **audit trail**. Measured 2026-12-03 on `main` @ `ccbde2b`:
`grep -o 'docs/kanban-cards/[a-z0-9.-]*\.md' TASKS.md | wc -l` → **14**, across five files —
`c-brand-page-name.md` ×2, `d-allow-a-section-3-row-for-a-closed-card.md` ×2, `f-agent-log-hygiene.md`
×3, `g-brand-page-navigation.md` ×3, `h-fx-rate-freshness-rule.md` ×4. It is **still 14** after
§T118's own §2 row, which took care not to add one — a card that tells you not to move a referenced
file should not create a reference to make its own point.

Moving a file turns every one of them into a dangling link, and a card whose evidence no longer
resolves cannot be checked. **`git log` is the archive** — every version of every file is already
in it.

**3. A file may be DELETED once nothing references its path AND its card is merged.** Deletion is
preferred to a growing `/archive/` of dead planning notes, because **`docs/` ships to the public
mirror** (see the next section): an archive of consumed notes grows for ever, is published, and is
read by nobody. If the owner ever wants an archive anyway, **it must be `.gitignore`d** — say so
here so nobody re-invents it as a tracked directory.

**4. A `REJECTED` idea keeps its file, with the one-clause reason.** A deleted rejection is a
proposal someone re-makes in six weeks; a rejected file with its reason is an answer that survives.
`REJECTED (<one clause why>)` is the status line's fourth allowed value.

**The four allowed values of the status line**, directly under the title, are exactly:

    **STATUS:** INBOX | CLAIMED BY T<n> | CONSUMED BY T<n> | REJECTED (<one clause why>)

## `docs/` is published: anything added here is public prose

`scripts/sync-showcase.sh` builds the public mirror from this repo's tree. Its removal list drops
`TASKS.md`, `PLAN.md`, `RUNNING.md`, `docs/number-registry.md`, `docs/tasks/` and `docs/archive/` —
and it does **NOT** drop `docs/kanban-cards/`. Every file in this directory is published, verbatim,
as public prose.

**So: any future file added here must be clean of private brand names.** The script greps the built
tree for the catalogue-derived forbidden terms and **refuses to commit** if one appears — a private
brand name here does not produce a warning, it stops the next publish.

**This had already happened, and §T118 fixed it.** `g-brand-page-navigation.md` named a real catalogue
brand in an example of duplicate pill labels, so `--no-push --dry-run` refused the whole mirror on
that one line. The refusal was **pre-existing** — §T112 and §T113 both recorded it, and it reproduced
on `main` @ `ed8db5a` — which is exactly why it survived: every card that hit it recorded the refusal
as somebody else's problem. §T118 did what the card's own rule says and **removed the brand, not the
gate**: the example now reads *"two rows under the same displayed name"*, and the measure is
`97 private brand term(s) grepped, none present`, `--no-push --dry-run` **exit 0**, a **241-file**
tree. Every file in this directory is now clean.

Two things that cost time and are worth not repeating. **Do not quote a line number** for a leak:
this README's own edit moved that sentence from **164** to **166** with no change to its text, because
a line number is not a fact about a file — name the file and the sentence. And **do not copy a
"pre-existing" refusal forward** as though it were somebody else's: five cards recorded this one and
none removed it, so it outlived the card that introduced it. A refusal you are allowed to paste is a
refusal nobody is fixing.

This is the **third** time the same lesson has been learned: **§T90** found private brand words
sitting in the public tree "by luck" and gave every private file a delimited region the overlay
can replace; **§T108** found one docstring line naming a real brand in a file that was never
overlaid, which refused every resync and with it every other card's acceptance criterion. Both
fixes were **overlays** — a sanitised copy in `showcase/` — and both were needed because prose in a
published file is public whether or not anyone meant it to be. An overlay is the fix for a file
that must ship; for a planning note that need not ship, **not naming the brand** is cheaper — which
is what §T118 did here.