#!/usr/bin/env python3
"""T76 -- report every `T<n>`: claimed, in flight, reserved or free.

`TASKS.md` §3 is the registry, and it is only correct for **merged** cards: a row lands
there when a card merges. A card that is open lives on the Kanban board and in its own git
worktree, so it reserves nothing anybody else can read. That is the measured cost behind
this tool:

* `T69` and `T70` were re-issued after their cards closed as Done having produced **zero**
  commits, and neither number had a row, a branch or a commit to show for it;
* `T74` and `T75` each existed **twice** on the board (`c655a` vs `55970`, `5c7b1` vs
  `55765`) because two agents each read the same §3 and each took the same next number;
* `§T72` forward-references `§T70`, which had no row anywhere, so a reader could not tell
  a *reserved* number from a *claimed* one.

This tool derives the half §3 cannot see from the two places a number is written down
**before** it merges:

* **the Kanban board** -- every card created since `T69` carries one
  ``PRE-ASSIGNED NUMBER: T<n>`` line in its prompt. The CLI is shelled out to rather than
  reading a checked-in snapshot, because a snapshot is a second list and a second list is
  the drift this card exists to stop (§T32/§T44 measured it).
* **git** -- a branch name (``feat/t73-...``) and a commit subject are claims too, per
  `CONTRIBUTING.md` §10 *Before you allocate*. An unmerged branch is a reservation: the
  number is spoken for even though nothing merged.

**`--check` has a fourth finding, and it is about DELIVERY, not numbers (§T94).** A Kanban
dependency link means "wait until that card is DONE"; the board has exactly one terminal
state, so it cannot tell a card that DELIVERED from one that was ABANDONED, and closing a
failed card silently unblocks everything downstream. Twice on 2026-11-24: `723d2` (T93)
reached `review` with **zero** commits, and `d2465` (T85) reached `review` with **1,038
uncommitted lines in a detached worktree**. In both cases this file printed `ok`, because it
verifies NUMBERS, not DELIVERY. So a card the board reports as CLOSED (`done`/`trash`) is now
also judged by git: **`git merge-base --is-ancestor <ref> main`**, not a grep -- a number is
delivered when a commit on `main` carries `(T<n>)` in its subject (the §6 convention) **or** a
branch carrying `t<n>` is an ancestor of `main`. The finding is a **warning keyed by number**,
because a duplicate card closed in favour of the re-issue that did merge is a legitimate
closure, and a hard failure for it would get the whole check switched off.

Authority, when the sources disagree (this sentence is also the first line of the generated
file, because that is where it has to be read):

* **`TASKS.md` §3 is authoritative for a CLAIMED number.**
* **This report is authoritative for an IN-FLIGHT number**, because §3 cannot know about
  anything that has not merged.

Read-only. It never writes `TASKS.md` and never writes to the board; ``--write`` rewrites
``docs/number-registry.md`` and nothing else.

Usage (from the repo root, on the host -- the board is a host runtime)::

    python3 scripts/number-registry.py                  # print the table
    python3 scripts/number-registry.py --write          # regenerate docs/number-registry.md
    python3 scripts/number-registry.py --check          # exit 1 on a duplicate/collision
    python3 scripts/number-registry.py --from-json f.json --check   # a saved board snapshot
    python3 scripts/number-registry.py --closing-analysis T<n>   # does one card carry the six
                                                                 # closing headings? (T109)

Exit codes: ``0`` clean, ``1`` a number is claimed twice or collides with §3, ``2`` the
inputs could not be read (no board, no `TASKS.md`). ``2`` is deliberately not ``0``: a
check that cannot see the board must never report that a number is free.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# Status vocabulary -- the four words the generated file is read by
# ---------------------------------------------------------------------------
CLAIMED = "claimed"      # a `| T<n> |` row in TASKS.md §3
IN_FLIGHT = "in-flight"  # a live Kanban card whose prompt pre-assigns the number
RESERVED = "reserved"    # named in prose or on an unmerged branch: no row, no live card
FREE = "free"            # nothing in §3, the board, git or the documents names it

# Columns whose cards are "in flight" for this report. `review` counts: a card in review
# has not merged, and the board's `review` column is where `T69` sits today.
IN_FLIGHT_COLUMNS = ("backlog", "in_progress", "review")

# The board's only terminal columns. A card that moves here is *closed*, and closing it drops
# its dependency edges -- which is why "closed" is not the same sentence as "delivered" and
# why `delivered` below asks git instead. Both names are listed because the runtime answers
# `--column done` and `--column trash` with the same rows (measured 2026-11-25: 105 each, every
# one reporting `"column": "trash"`), so a reader that looked for `done` alone would see none.
CLOSED_COLUMNS = ("done", "trash")

# A prose mention is `reserved` by default -- the safe direction, because a number treated
# as taken costs one renumber while a number treated as free costs two cards with one id.
# These are the only mentions proved to be records of NON-use, each with its sentence, read
# in `TASKS.md` at T76's merge.
NON_CLAIM_NUMBERS = {
    50: "§T51's number note: the branch `refactor/t50-...` was renamed before any commit.",
    60: "§T62's number note: `T60` is **free and unclaimed** -- nothing in §3, no branch, no commit.",
}

_SECTION3_ROW = re.compile(r"^\|\s*T(\d+)\s*\|\s*(.*?)\s*\|", re.M)
_SECTION2_ROW = re.compile(r"^\|\s*\*\*P\d\*\*\s*\|\s*\*\*T(\d+)\*\*\s*\|\s*(.*?)\s*\|", re.M)
_SECTION4_HEADING = re.compile(r"^###\s*T(\d+)\s*[—-]\s*(.*)$", re.M)
_PREASSIGNED = re.compile(r"PRE-ASSIGNED\s+NUMBER:?\s*[`*]*\s*T(\d+)", re.I)
# A branch name is a claim (CONTRIBUTING §10), and these are the three shapes this repo
# actually uses: `feat/t73-brands-api`, `fix/t72-belt-category-keyword` and `t50-slug`. The
# `(?<![a-z0-9])` guard is what stops `refactor/t50-...` being read as `T5` -- it was, on the
# first run, because `re.findall` happily matched the `t5` inside `t50`.
_BRANCH_NUMBER = re.compile(r"(?:^|[/-])t(\d+)(?![\d])", re.I)
# A T-number as a whole token: not `T13.4`'s `T13`, and not part of `XT5`.
_NUMBER = re.compile(r"(?<![\w.])T(\d+)(?![\d.])")
# The commit-subject claim, which is `CONTRIBUTING.md` §6's mandatory form: the number in
# PARENTHESES at the end, `feat(scope): what changed (T94)`. Deliberately narrower than
# `_NUMBER`, and it has to be: `_NUMBER` reads any `T<n>` token, so a body-less subject such as
# `fix(t93): …` -- a *scope* that happens to look like a number -- would count as a delivery.
# Only the parenthesised trailer is the convention, so only that is read as a delivery proof.
# It tolerates the shapes real history already carries: `(T93 part 2)`, `(T13.2/T13.5)`,
# `(T85)` -- the first number in the parentheses is the card, the rest are neighbours it names.
_SUBJECT_DELIVERY = re.compile(r"\(T(\d+)(?:[^\d)]*)")

# ---------------------------------------------------------------------------
# The closing analysis (§T109) -- the six headings §T101 wrote down, made checkable
# ---------------------------------------------------------------------------
# The headings are the ones `.clinerules` and `CONTRIBUTING.md` §7 mandate, in that order. They
# are matched **bold at the start of a line** and not as bare words anywhere in the section,
# because the alternative is a check that a document merely *describing* the six headings --
# this module's own docstring, or §T109's §4 entry while it explains the rule -- can satisfy.
# That is the shape of a check that cannot fail.
CLOSING_HEADINGS = (
    "WHAT WAS WRONG",
    "WHAT SOLVED IT",
    "WHAT I SHOULD LEARN",
    "CAN WE CLOSE THE CARD",
    "WHAT I NEED FROM YOU",
    "DO WE NEED A FOLLOW-UP",
)

# A §4 section only *claims completion* if it says so. Without this, every card in the document
# would be judged -- including the backlog sections, which carry requirements rather than
# results, and would be asked for a report on work nobody has done. The words are the ones this
# file's own sections use for closure (`> **Status 2026-11-27 — DONE.**`), plus the reserved
# `CLOSED`/`FIXED`/`SHIPPED`, because a status line is an author's claim and authors vary.
# A §4 section only *claims completion* if it says so, and "says so" is narrower than "contains
# the word". With a bare `\bDONE\b` test, a planning note reading *"when done, ship it"* is judged,
# and a gate that fires on plans is a gate that gets switched off. `closes_itself` below tests the
# three shapes a real finished card actually uses, and the shapes are read as **lines** rather than
# one regex, because "a Status line, or a verdict alone on its line" is a sentence a reviewer can
# check and a regex for it is not.
_VERDICTS = ("DONE", "CLOSED", "FIXED", "SHIPPED", "COMPLETE")
_VERDICT = re.compile(r"\b(" + "|".join(_VERDICTS) + r")\b", re.I)
_STATUS_LINE = re.compile(r"^status\b", re.I)
# A heading is the name **at the start of a line, behind nothing but markup** -- the way
# `.clinerules` writes it (`1. **WHAT WAS WRONG** -- ...`) and the way a writer tersely numbered
# list writes it (`### 4. CAN WE CLOSE THE CARD`). The prefix is captured and then validated
# rather than encoded in one regex, because "may contain digits, #, *, > and dots, but no words"
# is a sentence a reader can check, and a single regex for it is not.
_CLOSING_HEADING = re.compile(
    r"^[ \t]*([^\n]*?)(" + "|".join(re.escape(h) for h in CLOSING_HEADINGS) + r")\b", re.M
)
# Only structural characters: whitespace, quote, heading marks, emphasis, a list marker, a
# number. A letter anywhere before the name means it is prose *about* the heading, not a heading.
_HEADING_MARKUP_ONLY = re.compile(r"^[\s>#*+_.\d)\-]*$")

# ---------------------------------------------------------------------------
# Reading TASKS.md
# ---------------------------------------------------------------------------
def _section4_bodies(text: str) -> dict:
    """`n -> that card's §4 section text`, from its `### T<n>` heading to the next one."""
    start = text.find("## 4. Task cards")
    if start < 0:
        return {}
    cards = text[start:]
    marks = [(m.start(), int(m.group(1))) for m in _SECTION4_HEADING.finditer(cards)]
    bodies = {}
    for index, (offset, number) in enumerate(marks):
        end = marks[index + 1][0] if index + 1 < len(marks) else len(cards)
        bodies[number] = cards[offset:end]
    return bodies


@dataclass
class TasksDoc:
    """The four surfaces of `TASKS.md` that can name a number, already parsed."""

    text: str = ""
    section3: dict = field(default_factory=dict)   # n -> the §3 row's title cell
    section2: dict = field(default_factory=dict)   # n -> the §2 row's Task cell
    section4: dict = field(default_factory=dict)   # n -> the §4 heading's rest
    prose: dict = field(default_factory=dict)      # n -> first line naming it

    def mentions_id(self, board_id: str) -> bool:
        """Is this card id named **inside its own §4 card**, i.e. is it a recorded card?

        The join has to be that narrow. A §4 card names its Kanban id (`Kanban a6a5a`,
        `card c4564`) because that is the only way a reader can connect the board to the
        register, so an id inside the section for number `n` is the record that card `n`
        landed. Searching the whole document instead was tried and is wrong: this card's
        own §4 evidence table cites `78faa`, `55970`, `c655a` and four other ids as
        *examples*, and a document-wide search therefore reclassified `T69`, `T70`, `T74`
        and `T75` from in-flight to reserved -- the opposite of the truth, caused by the
        evidence for it. Scope it to the section and the citation cannot do that.
        """
        if not board_id:
            return False
        for number, body in _section4_bodies(self.text).items():
            if re.search(rf"(?<![\w]){re.escape(board_id)}(?![\w])", body):
                return True
        return False

    def records_card(self, number: int, board_id: str) -> bool:
        """Is `board_id` named in the §4 section for **this** number?"""
        if not board_id:
            return False
        body = _section4_bodies(self.text).get(number, "")
        return re.search(rf"(?<![\w]){re.escape(board_id)}(?![\w])", body) is not None

    @property
    def claimed(self) -> set:
        return set(self.section3)

    @property
    def claimed_without_a_row(self) -> set:
        """Claimed by §2 **and** §4 but missing from §3 -- a §3 gap, not a free number.

        `T34` and `T35` were this case until §T77 wrote their §3 rows (2026-11-19), so on
        the current tree the set is empty. The property deliberately stays: reporting such a
        number `reserved` would be a lie (a merged card is not reserved) and reporting it
        `free` would be worse, so it is `claimed` with the gap named in the row. Requiring
        **both** §2 and §4 matters: §2 alone is a planning table and also lists numbers that
        became other cards.
        """
        return (set(self.section2) & set(self.section4)) - set(self.section3)


# ---------------------------------------------------------------------------
# The closing analysis: does this card's §4 entry say what the work MEANT? (§T109)
# ---------------------------------------------------------------------------
def closing_headings(body: str) -> list:
    """The headings from `CLOSING_HEADINGS` that appear as a **line-leading** heading in `body`.

    Returned in the canonical order, so a caller can diff the result against `CLOSING_HEADINGS`
    and get the missing ones without re-sorting. Two ways of writing the same line count, because
    both are in use: `.clinerules`' `1. **WHAT WAS WRONG** -- ...` and a section writer's
    `### 4. CAN WE CLOSE THE CARD`. What does **not** count is the name in the middle of a
    sentence: a card that says *"the six headings are WHAT WAS WRONG, WHAT SOLVED IT, …"* has
    described the report, not written one, and a matcher that accepted it would pass the very
    card this finding exists to fail.
    """
    found: list = []
    for match in _CLOSING_HEADING.finditer(body):
        # `group(1)` is everything before the name on that line. Markup only, or it is prose.
        if not _HEADING_MARKUP_ONLY.match(match.group(1)):
            continue
        heading = match.group(2)
        if heading not in found:
            found.append(heading)
    return [h for h in CLOSING_HEADINGS if h in found]


def closes_itself(section: str) -> bool:
    """Does this §4 section **claim** to be finished?

    The rule the whole finding hangs on, and it is a *claim*, not a fact -- the fact is git's and
    `not-delivered` already owns it. A section that says `DONE` is asserting the thing the closing
    report exists to back, so it is asked for one. A section that says nothing (a design note, a
    future card, a question filed for later) has not closed anything and is left alone: judging it
    would ask for a report on work nobody claims to have done, which is the noise that gets a gate
    switched off.

    "Says so" is one of two shapes, both of which a finished card in this repo really uses:

    1. **a status line** -- a line whose first word is `Status` and which also carries a verdict, so
       `> **Status 2026-11-30 — DONE.**` (the shape `CONTRIBUTING.md` §5 mandates) and
       `Status: CLOSED` both count, while a planning line that merely contains the word "done"
       does not;
    2. **a verdict alone on its line** -- `**DONE**`, `**Shipped.**`, `## CLOSED`, for the older
       cards that never wrote a status block.

    Markup is stripped from the line before the test, so blockquote marks, bold and heading hashes
    cannot hide a claim; and the verdict must be the WHOLE line, so `**Status … — DELIVERED.**` is
    not read as closure by accident.
    """
    for line in section.splitlines():
        bare = " ".join(line.strip().lstrip(">").replace("*", " ").replace("#", " ").split())
        if not bare:
            continue
        if _STATUS_LINE.match(bare) and _VERDICT.search(bare):
            return True
        if _VERDICT.fullmatch(bare.rstrip(" .,:;—-")):
            return True
    return False


def closing_analysis(doc: TasksDoc, number: int) -> list:
    """The `CLOSING_HEADINGS` that `TASKS.md` §4's entry for `number` is MISSING.

    The standalone answer to one question -- *does this card carry a closing analysis?* -- and it
    needs nothing but `TASKS.md`. That is the whole design: the durable half of a card's report is
    §4's *Evidence* entry (`CONTRIBUTING.md` §5), so the entry is the artefact a read-only tool can
    see, and `--check` and a person both get their answer from this one function.

    An empty list means the card is clean **or** that it never claimed to be finished; read
    `closes_itself()` to tell them apart, or use `missing_closing_analysis()`, which only returns
    sections that made the claim.
    """
    section = _section4_bodies(doc.text).get(number, "")
    if not section.strip():
        return list(CLOSING_HEADINGS)
    present = set(closing_headings(section))
    return [h for h in CLOSING_HEADINGS if h not in present]


def missing_closing_analysis(doc: TasksDoc, cards: list) -> dict:
    """`n -> the CLOSING_HEADINGS missing from §4`, for the numbers that CLAIM closure.

    Two inputs, and the second is the reason this is not just a loop over §4:

    * **a §4 section that says `DONE`/`CLOSED`/`FIXED`/`SHIPPED`** -- the card's own claim that it
      finished, so the report is owed;
    * **a card the board has CLOSED** (`done`/`trash`) whose number §4 does not even write up --
      the shape that would otherwise slip through, because there is no section to inspect. A
      closed card with no §4 entry has no durable record at all, and *"the entry is missing"* and
      *"the entry is empty"* are the same defect to the reader.

    Keyed by NUMBER and **not** by the board's column, exactly as §T94's delivery finding is: the
    column cannot express *"the entry explains what happened"*, and a column-keyed version would
    be silenced by the very act -- closing the card -- that the report is owed for.
    """
    judged: set = set()
    for number, section in _section4_bodies(doc.text).items():
        if closes_itself(section):
            judged.add(number)
    for card in as_cards(cards):
        if card.column in CLOSED_COLUMNS:
            judged.update(card.numbers)

    missing: dict = {}
    for number in sorted(judged):
        gaps = closing_analysis(doc, number)
        if gaps:
            missing[number] = gaps
    return missing


# The headline of the finding, quoted by the docs, the tests and the CLI, so it is spelled once.
CLOSING_FINDING = "closing analysis"


def closing_warnings(doc: TasksDoc, cards: list) -> list:
    """The `closing analysis` warnings, one per number, saying what is missing and where it goes.

    One line per number rather than one per missing heading, because the reader's action is the
    same for all six. The line names the number (it is the only key two readers always share),
    quotes the missing headings, and says **where** to write them -- an instruction, not a
    diagnosis. Without the last clause the warning tells an author their card is incomplete and
    leaves them to guess which of the two places (§4, or the chat message) the check can see.
    """
    messages = []
    for number, gaps in missing_closing_analysis(doc, cards).items():
        messages.append(
            f"{CLOSING_FINDING}: T{number} is finished but its TASKS.md §4 entry is missing "
            f"{len(gaps)} of the six closing headings -- {', '.join(gaps)}. Write them, in "
            f"order, into that §4 entry and end it with the three-sentence ELI10 summary "
            f"(CONTRIBUTING.md §5, §7). The chat message is not readable from this repo, so a "
            f"report that lives only there cannot be found -- this tool is read-only"
        )
    return messages


def _section(text: str, heading: str, following: str) -> str:
    start = text.find(heading)
    if start < 0:
        return ""
    end = text.find(following, start)
    return text[start : end if end >= 0 else len(text)]


def _one_line(cell: str, limit: int = 120) -> str:
    """Flatten markdown emphasis and whitespace, then truncate on a word boundary."""
    flat = " ".join(cell.replace("**", "").replace("`", "").replace("|", "/").split())
    if len(flat) <= limit:
        return flat
    return flat[:limit].rsplit(" ", 1)[0].rstrip(" ,;:—-") + " ..."


def parse_tasks(text: str) -> TasksDoc:
    """Parse the surfaces of `TASKS.md` that can name a number."""
    doc = TasksDoc(text=text)

    body = _section(text, "## 3. Task index", "## 4. Task cards")
    for number, rest in _SECTION3_ROW.findall(body):
        doc.section3[int(number)] = _one_line(rest)

    ladder = _section(text, "## 2. Priority ladder", "## 3. Task index")
    for number, rest in _SECTION2_ROW.findall(ladder):
        doc.section2[int(number)] = _one_line(rest)

    cards = text[text.find("## 4. Task cards") :] if "## 4. Task cards" in text else ""
    for number, rest in _SECTION4_HEADING.findall(cards):
        doc.section4[int(number)] = _one_line(rest.split("  ·  ")[0])

    # Prose = every line naming a number that is not that number's *own* §2/§3 table row. A
    # number's own row is evidence it exists; counting it as prose as well would make every
    # claimed number look reserved too. The check is a `match` on the **whole line**, not a
    # comparison against the matched fragment: the row regexes stop at the cell boundary, so
    # the fragment is never equal to the line and every row would slip through as prose.
    def _is_own_row(line: str) -> bool:
        return bool(_SECTION3_ROW.match(line) or _SECTION2_ROW.match(line))

    # Code fences are **not** skipped. `CONTRIBUTING.md` §10 is explicit that a hit anywhere
    # is a claim -- *"A hit means the number is taken -- even if the hit is not a card"* --
    # and a number named in a worked example is exactly the informal reservation this file
    # must not call free. (Fence tracking was tried and removed: these documents open a
    # fence with no closing fence in the same block, so the state inverted mid-file and
    # swallowed live prose such as the `T60` note in §T62's number block.)
    for line in text.splitlines():
        if not line.strip() or _is_own_row(line):
            continue
        flat = " ".join(line.strip().split())
        for number in _NUMBER.findall(line):
            doc.prose.setdefault(int(number), flat[:190])
    return doc


def read_tasks(path: str) -> TasksDoc:
    with open(path, encoding="utf-8") as handle:
        return parse_tasks(handle.read())

# ---------------------------------------------------------------------------
# Reading the board
# ---------------------------------------------------------------------------
@dataclass
class BoardCard:
    id: str
    column: str
    prompt: str

    @property
    def numbers(self) -> list:
        """Every distinct number this card pre-assigns, in the order written."""
        seen: list = []
        for number in _PREASSIGNED.findall(self.prompt or ""):
            if int(number) not in seen:
                seen.append(int(number))
        return seen


# Lines that are card *boilerplate* rather than a description of the work.
_BOILERPLATE = re.compile(
    r"^\s*("
    r"TASK\s+TYPE|PRE-ASSIGNED\s+NUMBER|\*\*\*|"
    r"BLOCKED\s+ON|Check\s+TASKS\.md|WORKFLOW\s*:|PRE-?FLIGHT\s*:|ACCEPTANCE|CONSTRAINTS|"
    r"OUT\s+OF\s+SCOPE|WHAT\s+TO\s+BUILD|BROWSER\s+CHECK|COMMIT\s+OR\s+IT"
    r")",
    re.I,
)
_QUOTE_START = re.compile(r"^\s*USER\s+(REPORT|REQUEST)", re.I)


def describe_prompt(prompt: str, limit: int = 120, prefer_quote: bool = True) -> str:
    """One line saying what the card *is*, taken from the card's own words.

    A card's opening line is `TASK TYPE: ...` plus, since `T69`, a `PRE-ASSIGNED NUMBER:`
    sentence -- neither says anything about the work. So the summary is taken in this
    order, and each step is a real shape found on this board:

    1. **the user's own words** -- a `USER REPORT`/`USER REQUEST` line and the lines under
       it. That is the most specific thing a card ever says (§T69's *"make sure there
       is no space between"* the two halves of a one-word alias);
    2. the first ordinary prose line that is not boilerplate (`T75`'s *"T74 was
       deliberately cut ..."*);
    3. failing both, the first non-empty line, as the card's own title.

    `prefer_quote=False` skips step 1. `classify()` uses it when two cards quote the *same*
    request -- `T73` and `T74` are two halves of one split and open with the identical
    `USER REQUEST`, and a summary that cannot tell them apart defeats the purpose of this
    column. The second card falls through to its own prose instead.

    Everything is truncated on a word boundary, so no cell wraps unpredictably.
    """
    lines = [line.rstrip() for line in (prompt or "").splitlines()]
    plain = [line for line in lines if line.strip() and not _BOILERPLATE.match(line)]
    if not prefer_quote:
        # A quote is skipped entirely, not merely tried second: two halves of one split
        # card quote the same sentence, so falling back to "the same quote" is no fallback.
        plain = [line for line in plain if not _QUOTE_START.match(line)]

    for index, line in enumerate(plain):
        if not _QUOTE_START.match(line):
            continue
        block = [line]
        for follow in plain[index + 1 : index + 4]:
            if len(block) >= 3:
                break
            # A repro line is the evidence, not the request: a command, a bullet, an
            # indented block (a pasted probe output) or a line carrying a verdict marker.
            if follow.lstrip().startswith(("$", "#", "- ", "* ")):
                continue
            if follow.startswith(("    ", "\t")) or "<--" in follow:
                continue
            block.append(follow.strip())
        return _shorten(" ".join(" ".join(block).split()), limit)

    for line in plain:
        cleaned = " ".join(line.replace("**", "").replace("`", "").split())
        if len(cleaned) >= 30:
            return _shorten(cleaned, limit)
    for line in plain:
        cleaned = " ".join(line.split())
        if len(cleaned) >= 8:
            return _shorten(cleaned, limit)
    return "(no summary line)"


def _shorten(text: str, limit: int) -> str:
    text = text.strip().strip("*`-— ").rstrip(".")
    return text if len(text) <= limit else text[:limit].rsplit(" ", 1)[0] + " ..."


def board_project_path(repo_root: str) -> str:
    """The path the board is registered under -- the **main** worktree, not this one.

    Kanban registers a project by absolute path and a `git worktree` is a different path,
    so `kanban task list` inside a worktree answers *"not added to Kanban yet"* (measured
    in this card's own worktree). The board row lives under the main working tree, which
    git exposes as the parent of `--git-common-dir`. Falling back to `repo_root` keeps a
    plain, non-worktree clone working unchanged.
    """
    try:
        common = subprocess.run(
            ["git", "-C", repo_root, "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, text=True, check=True, timeout=10,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return repo_root
    return os.path.dirname(common) or repo_root


def read_board(repo_root: str, kanban: str = "kanban", timeout: int = 20,
               columns: tuple | None = None) -> list:
    """Every live card, one CLI call per column.

    One call per column on purpose: the CLI's `--column` is not repeatable -- passing it
    twice keeps only the last value (measured: `--column in_progress --column backlog`
    returned the 4 in-progress cards and no backlog ones, while `--column backlog` alone
    returned 3).

    `columns` defaults to the in-flight three. `--check` also asks for `CLOSED_COLUMNS`,
    because the delivery finding (§T94) is *about* closed cards -- a reader that only ever
    looked at open ones could not see the thing it exists to catch. The report never asks:
    `--write` must not gain an input that changes without `TASKS.md` changing.
    """
    project = board_project_path(repo_root)
    cards: list = []
    for column in columns or IN_FLIGHT_COLUMNS:
        # **To a file, not a pipe.** The runtime loses output when its stdout is a pipe and
        # the answer is large: measured 2026-11-25, `--column done` (105 cards) wrote
        # **420,528** bytes to a file and **130,756** bytes through `subprocess(...,
        # capture_output=True)` -- truncated mid-string, so `json.loads` raised
        # `Unterminated string starting at ... line 428`. The in-flight columns are small
        # enough never to reach it, which is why T76 never saw this; the closed columns this
        # card reads are not. Writing to a temp file sidesteps the pipe entirely, so the
        # reading is the same bytes however big the board gets.
        handle = tempfile.NamedTemporaryFile("w+", suffix=".json", delete=False)
        try:
            try:
                proc = subprocess.run(
                    [kanban, "task", "list", "--project-path", project, "--column", column],
                    stdout=handle, stderr=subprocess.PIPE, text=True, timeout=timeout,
                )
            except (OSError, subprocess.SubprocessError) as exc:
                raise RuntimeError(f"could not run `{kanban}`: {exc}") from exc
            handle.flush()
            handle.seek(0)
            payload = handle.read().strip()
        finally:
            handle.close()
            try:
                os.unlink(handle.name)
            except OSError:
                pass
        if not payload:
            raise RuntimeError(
                f"no output from `{kanban} task list --column {column}` "
                f"(exit {proc.returncode}); is the Kanban runtime running?"
            )
        try:
            data = json.loads(payload)
        except json.JSONDecodeError as exc:
            raise RuntimeError(f"unreadable board JSON for column {column}: {exc}") from exc
        if not data.get("ok", True):
            raise RuntimeError(str(data.get("error") or f"board refused column {column}"))
        for task in data.get("tasks", []):
            # The task's OWN `column` wins over the one that was asked for: this runtime
            # answers `--column done` and `--column trash` with the same 105 cards, each
            # reporting `"column": "trash"` (measured 2026-11-25). Taking the payload's word
            # keeps the board's report and this module's vocabulary the same thing.
            reported = str(task.get("column") or column)
            cards.append(BoardCard(str(task.get("id", "")), reported, task.get("prompt", "")))

    # One card has one id. Asking for overlapping columns (`done` and `trash` alias each
    # other here) must not put the same card on the list twice -- that would read as a
    # duplicate number and fail a check on a board that is fine.
    seen: set = set()
    unique: list = []
    for card in cards:
        if card.id and card.id in seen:
            continue
        seen.add(card.id)
        unique.append(card)
    return unique


def read_board_json(path: str) -> list:
    """A saved board snapshot: the CLI's `{"tasks": [...]}` or a bare list of tasks.

    This is the seam the `--check` tests use, and the reason they can prove a duplicate
    without a Kanban runtime: `--check` reads *cards*, so a fixture with two cards on one
    number exercises exactly the code the real board exercises.
    """
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    tasks = data if isinstance(data, list) else data.get("tasks", [])
    return [
        BoardCard(str(t.get("id", "")), str(t.get("column", "backlog")), t.get("prompt", ""))
        for t in tasks
    ]


# ---------------------------------------------------------------------------
# Reading git
# ---------------------------------------------------------------------------
@dataclass
class History:
    branches: dict = field(default_factory=dict)   # n -> [ref names carrying t<n>]
    subjects: dict = field(default_factory=dict)   # n -> [one commit subject]
    on_main: set = field(default_factory=set)      # numbers a merged subject names


def read_history(repo_root: str) -> History:
    """Branch names and commit subjects, because §10 says both are claims."""
    history = History()

    def git(*args: str) -> str:
        try:
            return subprocess.run(
                ["git", "-C", repo_root, *args], capture_output=True, text=True, timeout=60
            ).stdout
        except (OSError, subprocess.SubprocessError):
            return ""

    refs = git("for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes")
    for ref in refs.splitlines():
        for number in _BRANCH_NUMBER.findall(ref.lower()):
            history.branches.setdefault(int(number), []).append(ref)

    for subject in git("log", "--all", "--format=%s").splitlines():
        for number in _NUMBER.findall(subject):
            history.subjects.setdefault(int(number), [subject.strip()[:160]])

    for subject in git("log", "main", "--format=%s").splitlines():
        for number in _NUMBER.findall(subject):
            history.on_main.add(int(number))
    return history


# ---------------------------------------------------------------------------
# Reading delivery -- `git merge-base --is-ancestor`, never the board's column
# ---------------------------------------------------------------------------
@dataclass
class Delivery:
    """Which numbers git can *prove* reached `main`, and by which of the two proofs.

    A Kanban dependency link means "wait until that card is DONE", and the board has exactly
    one terminal state, so it cannot tell a card that DELIVERED from one that was ABANDONED.
    Closing a failed card therefore unblocks everything downstream, silently. That happened
    twice on 2026-11-24 (§T93's 723d2 reached `review` with zero commits; §T85's d2465 reached
    `review` with 1,038 uncommitted lines in a detached worktree), and this module's number
    check printed `ok` through both, because it verifies NUMBERS, not DELIVERY.

    So delivery is a **git** question, and the card names the exact question:
    `git merge-base --is-ancestor <commit> main` -- not a grep. A card that never committed, or
    that committed on a branch nobody merged, fails it, and those are precisely the two
    incidents. Two proofs are accepted, because the repo uses both:

    * a commit **on `main`** whose subject carries `(T<n>)` -- `CONTRIBUTING.md` §6 makes that
      the mandatory trailer, so it is the repo's own record that card `n` landed;
    * a **branch carrying `t<n>`** that is an ancestor of `main` -- `merge-base --is-ancestor`
      exits 0, i.e. every commit on it is already history. This catches a merge whose subject
      lost the number, and it is the only proof for a number whose card committed but whose
      subject the merger rewrote.

    `unmerged` keeps the branches that FAILED the ancestor test, so a warning can say the work
    exists and never reached `main` instead of leaving the reader to guess which of the two
    failure shapes they are looking at.

    **`readable` is the third state, and it is deliberate.** On a tree with no git (an exported
    copy, the pytest image) nothing can be proved, and a check that cannot see its input must
    not report that a number is undelivered -- so nothing is warned. Same rule as `--check`'s
    exit 2: silence is never a verdict.
    """

    subjects: dict = field(default_factory=dict)    # n -> a subject on main carrying (T<n>)
    shas: dict = field(default_factory=dict)        # n -> the short SHA of that commit
    branches: dict = field(default_factory=dict)    # n -> [branch names that ARE ancestors]
    unmerged: dict = field(default_factory=dict)    # n -> [branch names that are NOT]
    readable: bool = False

    @classmethod
    def none(cls) -> "Delivery":
        return cls(readable=False)

    def delivered_by(self, number: int) -> str:
        """How `number` reached `main`: `"commit"`, `"branch"`, `"both"`, or `""` for no proof.

        Naming which proof fired is the point: the report quotes this, and a number whose two
        proofs disagree is worth seeing as such rather than collapsed into "delivered".
        """
        on_main = number in self.subjects
        merged = bool(self.branches.get(number))
        if on_main and merged:
            return "both"
        if on_main:
            return "commit"
        if merged:
            return "branch"
        return ""

    @property
    def numbers(self) -> set:
        return {n for n in set(self.subjects) | set(self.branches) if self.delivered_by(n)}

    def detail(self, number: int) -> str:
        """One sentence naming **both** proofs, for a warning that has to be actionable."""
        proof = [f"no commit subject on `main` carries `(T{number})`"]
        if self.unmerged.get(number):
            refs = ", ".join(f"`{b}`" for b in self.unmerged[number])
            proof.append(f"{refs} exists but is not an ancestor of `main` "
                         f"(`git merge-base --is-ancestor` exits 1)")
        elif self.branches.get(number):
            proof.append(f"`{self.branches[number][0]}` IS an ancestor of `main`")
        else:
            proof.append(f"and no branch named `t{number}` exists at all")
        return "; ".join(proof)


def read_delivery(repo_root: str, main_ref: str = "main") -> Delivery:
    """Prove delivery from git: `(T<n>)` on `main`, and branches that are ancestors of `main`.

    Read-only, and the two proofs the card names:
    ``git log main --format=%s`` (the §6 subject trailer) and
    ``git merge-base --is-ancestor <ref> main`` per branch (exit 0 = already history).

    `main_ref` is a parameter rather than a constant so a test can point this exact code at a
    throwaway repository instead of mocking git -- the check is about git's answer, so faking
    git would test the mock.
    """
    delivery = Delivery()

    def git(*args: str):
        try:
            return subprocess.run(
                ["git", "-C", repo_root, *args], capture_output=True, text=True, timeout=60
            )
        except (OSError, subprocess.SubprocessError):
            return None

    # Without `main` there is nothing to compare against, and an unreadable Delivery says so
    # rather than reporting every closed card as undelivered.
    probe = git("rev-parse", "--verify", "--quiet", f"{main_ref}^{{commit}}")
    if probe is None or probe.returncode != 0:
        return Delivery.none()
    delivery.readable = True

    # Proof 1 -- the subject trailer, `feat(scope): what changed (T<n>)`. `%s` is the subject
    # alone: a `(T<n>)` in a commit BODY is not a delivery claim, and this repo's cards quote
    # numbers in bodies constantly (every `TASKS.md` commit does).
    #
    # `%h` travels beside it so the §T107 note can quote the commit that makes a §3 row a
    # RECORD: *"the work for T100 is already on `main` (`8a18ceb`)"*. Quoting the SHA is what
    # lets a reader check the claim in one command instead of trusting the sentence.
    log = git("log", main_ref, "--format=%h%x09%s")
    for line in (log.stdout if log else "").splitlines():
        sha, _, subject = line.partition("\t")
        match = _SUBJECT_DELIVERY.search(subject)
        if match:
            number = int(match.group(1))
            delivery.subjects.setdefault(number, subject.strip()[:160])
            delivery.shas.setdefault(number, sha.strip())

    # Proof 2 -- the branch, by ancestry, which is `git merge-base --is-ancestor <ref> main` and
    # not a name match. `for-each-ref` rather than `git branch` because it also lists
    # `refs/remotes`, where a merged branch survives after `git branch -d` -- the normal state
    # of this repo's `origin/feat/t*` refs.
    refs = git("for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes")
    for ref in (refs.stdout if refs else "").splitlines():
        ref = ref.strip()
        if not ref or ref.endswith("/HEAD"):
            continue
        numbers = {int(n) for n in _BRANCH_NUMBER.findall(ref.lower())}
        if not numbers:
            continue
        ancestor = git("merge-base", "--is-ancestor", ref, main_ref)
        reached = ancestor is not None and ancestor.returncode == 0
        for number in numbers:
            bucket = delivery.branches if reached else delivery.unmerged
            names = bucket.setdefault(number, [])
            if ref not in names:
                names.append(ref)

    for bucket in (delivery.branches, delivery.unmerged):
        for names in bucket.values():
            names.sort()
    return delivery

# ---------------------------------------------------------------------------
# Classification
# ---------------------------------------------------------------------------
@dataclass
class Entry:
    number: int
    status: str
    kanban: str
    tasks_row: str
    description: str
    note: str = ""


def as_cards(cards: list) -> list:
    """Normalise a card list to `BoardCard`s.

    `read_board`/`read_board_json` already return `BoardCard`, but a `--from-json` snapshot
    is just dicts and a caller (or a test) may hand over either. Coercing here keeps the one
    shape the rest of the module depends on in exactly one place instead of at every call.
    """
    out = []
    for card in cards or []:
        if isinstance(card, BoardCard):
            out.append(card)
        else:
            out.append(BoardCard(
                str(card.get("id", "")), str(card.get("column", "backlog")), card.get("prompt", "")
            ))
    return out


def recorded_board_ids(doc: TasksDoc, cards: list) -> set:
    """Board ids that `TASKS.md` records -- see `TasksDoc.records_card`.

    A card is recorded when its id appears in the §4 section of **the number it claims**.
    That is the narrow join that cannot be spoofed by another card's prose, and it is why
    `T76`'s own row and card resolve it as claimed-and-recorded while the `T69`/`T70`/
    `T74`/`T75` ids *cited as evidence* in that same file leave those cards in flight.
    """
    recorded = set()
    for card in as_cards(cards):
        if card.id and any(doc.records_card(n, card.id) for n in card.numbers):
            recorded.add(card.id)
    return recorded


def classify(doc: TasksDoc, cards: list, history: History | None = None) -> list:
    """One `Entry` per number with any evidence, sorted by number.

    The resolution of *"claimed AND in flight"* is one fact, not a guess: a card whose id
    is written down in `TASKS.md` has been **recorded**, so its number is claimed by that
    merge. A merged card normally moves to `done` on the board, but a board agent that has
    not tidied up leaves it live; the id in the §4 text proves it is the same card. A card
    whose id is **not** in `TASKS.md` has genuinely not landed, and that is the in-flight
    set this file is authoritative for.
    """
    history = history or History()
    cards = as_cards(cards)
    cards = [c for c in cards if c.numbers]

    by_number: dict = {}
    for card in cards:
        for number in card.numbers:
            by_number.setdefault(number, []).append(card)

    numbers = (
        set(doc.section3) | set(doc.section2) | set(doc.section4) | set(doc.prose)
        | set(history.branches) | set(history.subjects) | set(by_number)
    )
    recorded = recorded_board_ids(doc, cards)
    entries = [
        _classify_one(number, doc, by_number.get(number, []), history, recorded)
        for number in sorted(numbers)
    ]
    _disambiguate(entries, by_number, recorded)
    return entries


def _disambiguate(entries: list, by_number: dict, recorded: set) -> None:
    """Give two cards that summarise identically a summary that tells them apart.

    `T73` and `T74` are two halves of one split card and both open with the *same*
    `USER REQUEST`, so the quoted-request summary is byte-identical for the two. A column
    whose whole job is to say *which card* this is cannot do that. So when a summary
    collides, each colliding card is re-described with `prefer_quote=False`, which falls
    through to that card's own prose (`T74`: *"The original T74 was list + add + delete
    ..."*). The `(card ID)` is appended as a last resort, because an id is always unique.
    """
    seen: dict = {}
    for entry in entries:
        if entry.status != IN_FLIGHT:
            continue
        seen.setdefault(entry.description, []).append(entry)

    for description, group in seen.items():
        if len(group) < 2:
            continue
        for entry in group:
            card = by_number.get(entry.number, [None])[0]
            if card is None:
                continue
            alternative = describe_prompt(card.prompt, prefer_quote=False)
            if alternative and alternative != description:
                entry.description = alternative
            else:
                # Last resort: the card id is unique by construction, so the column still
                # answers "which card is this one?". Trim the ellipsis so it does not read
                # as though the sentence were cut mid-id.
                entry.description = f"{description.rstrip(' .')} ({card.id})"


def _classify_one(number, doc, cards, history, recorded) -> Entry:
    live = [c for c in cards if c.id not in recorded]
    same = [c for c in cards if c.id in recorded]

    if number in doc.section3:
        return Entry(number, CLAIMED, "", "§3", doc.section3[number], _merged_note(live, same))
    if number in doc.claimed_without_a_row:
        return Entry(
            number, CLAIMED, "",
            "§3 row MISSING (§2 + §4 only)",
            doc.section4.get(number) or doc.section2.get(number, ""),
            "merged card with no §3 row -- a gap in that registry, not a free number",
        )
    if live:
        card = live[0]
        extra = f"; {len(live)} live cards claim it" if len(live) > 1 else ""
        return Entry(
            number, IN_FLIGHT, f"`{card.id}` · {card.column}",
            f"lands as §3 T{number}",
            describe_prompt(card.prompt),
            f"pre-assigned on the board{extra}",
        )
    if number in NON_CLAIM_NUMBERS:
        return Entry(number, FREE, "", "--", "--", NON_CLAIM_NUMBERS[number])
    if number in doc.prose:
        return Entry(
            number, RESERVED, "", "--", doc.prose[number],
            "named in TASKS.md prose (a forward-reference) with no row and no live card",
        )
    if number in history.branches:
        return Entry(
            number, RESERVED, "", "--", f"unmerged branch `{history.branches[number][0]}`",
            "a branch name is a claim (CONTRIBUTING §10) -- honour it or delete the branch",
        )
    if number in history.subjects:
        where = " on `main`, with no §3 row" if number in history.on_main else ", not on `main`"
        return Entry(
            number, RESERVED, "", "--", history.subjects[number][0],
            f"commit subject in history{where}",
        )
    return Entry(number, FREE, "", "--", "--", "")


def _merged_note(live, same) -> str:
    if same:
        return "merged: its board card id is recorded in TASKS.md"
    if live:
        ids = ", ".join(f"`{c.id}`" for c in live)
        return f"also claimed by live card {ids} -- a `--check` collision"
    return ""

# ---------------------------------------------------------------------------
# The check: the two failures this card exists to catch
# ---------------------------------------------------------------------------
def duplicates(cards: list, recorded: set) -> dict:
    """n -> the live cards claiming it, where more than one live card claims it.

    This is the `T74` / `T75` failure: two cards, one number, one of them closed by hand
    after the fact. A recorded card is excluded -- its id is in `TASKS.md`, so it merged
    and its number is legitimately claimed by the §3 row that now exists.
    """
    by_number: dict = {}
    for card in cards:
        if card.id in recorded:
            continue
        for number in card.numbers:
            by_number.setdefault(number, []).append(card)
    return {n: cs for n, cs in by_number.items() if len(cs) > 1}


def collisions(cards: list, recorded: set, doc: TasksDoc,
               delivery: Delivery | None = None) -> tuple:
    """The §3-row collision, split into what still collides and what is now only a record.

    Returns ``(collisions, accepted)``:

    * `collisions` -- ``n -> live cards``, exactly the old finding: a §3 row and a live
      card are two claims on one number, and the card must take the next free number.
    * `accepted` -- ``n -> live cards`` where the row is allowed because the work is
      **already on `main`**. That is §T107: the §3 row of a delivered card is a RECORD of
      work that landed, not a second claim on a number nobody merged.

    **Keyed on delivery, never on the column.** §T100's card could not have its §3 row
    while it was live, and could still not have it *after the board closed it* -- a
    `done` card is still read by this function, so a column-keyed exemption would be
    wrong twice over: it would permit the row for a closed card that never merged (which
    is §T94's `723d2` failure mode) and forbid it for a live card whose work is on `main`
    (which is the normal state of a card in `review`). Git answers the only question
    that matters: *is this card's work on `main`?*

    An unreadable `Delivery` (no git, the pytest image) accepts nothing, so the default
    keeps the old, stricter behaviour -- silence about delivery is never a licence.
    """
    found: dict = {}
    accepted: dict = {}
    proven = delivery is not None and delivery.readable
    for card in cards:
        if card.id in recorded:
            continue
        for number in card.numbers:
            if number not in doc.section3:
                continue
            if proven and delivery.delivered_by(number):
                accepted.setdefault(number, []).append(card)
            else:
                found.setdefault(number, []).append(card)
    return found, accepted


@dataclass
class CheckResult:
    """`failures` set the exit code; `warnings` and `notes` are reported and never do.

    The split is deliberate. A **duplicate** or a **collision** is a number claimed twice
    *right now*, and the card that caused it can fix it by taking the next free number --
    so it must stop the card. A **§3 gap** is a defect in `TASKS.md` itself: it is real
    (`T34` and `T35` have §2 rows and §4 cards and no §3 row), but repairing it means
    writing §3 rows, which is a registry edit and not a check's job. Reporting it as a
    warning keeps it visible without either hiding it or letting a read-only tool write.

    **`notes` are decisions the check MADE, and they are never silence (§T107).** When a
    §3 row is not a collision because the work is already on `main`, the check accepted it
    -- and a check that quietly stops reporting a finding teaches nobody why. So the
    decision is printed: *"§3 row accepted: the work for T100 is already on `main`
    (`8a18ceb`), so the row is a record, not a second claim."* A note never changes the
    exit code; it is the receipt for a judgement, not a verdict.

    **not-delivered is a warning, and that is a decision, not a convenience** (§T94). A
    closed card with no merged commit has two readings and git cannot tell them apart:

    * **abandoned work** -- the card died and its dependents are now wrongly unblocked
      (`723d2`, zero commits; `d2465`, 1,038 uncommitted lines in a detached worktree);
    * **a deliberate supersede** -- a duplicate closed in favour of the card that actually
      merged (`723d2` superseded by its own re-issue `85a79`: same number, same work).

    The second is legitimate, so a hard failure would cry wolf on it and get switched off --
    the failure mode that made the number check useless through both incidents. The warning
    quotes the card id, the T-number and both proofs so a reader can tell the readings apart
    in one line, and asks for the closing note to say which one it was. Because the check is
    keyed by **number**, a superseded card goes silent the moment the re-issue's work is on
    `main`: the number is delivered even though that card is not.
    """

    failures: list = field(default_factory=list)
    warnings: list = field(default_factory=list)
    notes: list = field(default_factory=list)


def closed_cards(cards: list) -> list:
    """Only the cards the board has CLOSED (`done`/`trash`) -- the ones delivery can be judged on.

    An open card has not failed yet, so it is never judged: `in_progress` and `review` are where
    a card is *allowed* to have no commits, and warning there would fire on every card from the
    moment it is created. A card with no `PRE-ASSIGNED NUMBER:` line is excluded too -- there is
    no number to judge.
    """
    return [c for c in as_cards(cards) if c.column in CLOSED_COLUMNS and c.numbers]


def not_delivered(cards: list, delivery: Delivery) -> dict:
    """n -> the closed cards claiming it, where git shows the number never reached `main`.

    Three rules, each load-bearing:

    1. **Only CLOSED cards are examined.** An open card is not a failure -- it has not failed
       yet, and judging it would report every card in the backlog forever.
    2. **The verdict is git's, never the column's.** A card in `done` whose work is not on
       `main` is reported *because* it is in `done`: the column decides what is examined, git
       decides the answer. Trusting the column was the whole defect.
    3. **Keyed by NUMBER, not by card id.** A number is delivered when *any* card carrying it
       has a merged commit, so the supersede case (`723d2` closed empty, `85a79` merged) is
       silent. Judging per card would report a legitimate closure as a defect.

    An unreadable `Delivery` returns nothing: a check that cannot see git must not invent an
    accusation, exactly as `--check` exits 2 rather than 0 when it cannot see the board.
    """
    if not delivery.readable:
        return {}
    found: dict = {}
    for card in closed_cards(cards):
        if any(delivery.delivered_by(n) for n in card.numbers):
            continue
        for number in card.numbers:
            found.setdefault(number, []).append(card)
    return found


def delivery_warnings(cards: list, delivery: Delivery) -> list:
    """The `not-delivered` warnings, one per number, naming the card id and the T-number.

    A number can have more than one closed card that never landed (a duplicate closed twice),
    so they are named together -- the reader needs every id to be able to write their closing
    notes.
    """
    messages = []
    for number, claiming in sorted(not_delivered(cards, delivery).items()):
        ids = ", ".join(f"`{c.id}` ({c.column})" for c in claiming)
        messages.append(
            f"not delivered: T{number} is CLOSED on the board -- {ids} -- but git cannot "
            f"show its work on `main`: {delivery.detail(number)}. Dependency links to this "
            f"card are already unblocked, so anything waiting on T{number} needs checking by "
            f"hand. If this card was superseded by another card for T{number}, say so in its "
            f"closing note; if it was not, the work is not on `main` and the card is not done"
        )
    return messages


def check(doc: TasksDoc, cards: list, delivery: Delivery | None = None) -> CheckResult:
    """The two failures this card exists for, plus the two warnings worth shouting about.

    1. **duplicate** -- two live cards carry one number (the `T74`/`T75` failure: one of
       the pair had to be closed by hand, days later, by a human reading the board);
    2. **collision** -- a live card carries a number §3 already has a row for (the card was
       cut from a §3 that predates that row, or the row and the card are two cards);
    3. **§3 gap** (warning) -- a merged card (§2 **and** §4) with no §3 row, which is what
       makes `max + 1` and every grep-based allocation read a registry with a hole in it;
    4. **not-delivered** (warning, §T94) -- a number the board reports as CLOSED whose work is
       not on `main`, the state in which closing a failed card silently unblocks everything
       downstream. See `not_delivered` for why it is keyed by number and why it warns.
    5. **closing analysis** (warning, §T109) -- a number whose `TASKS.md` §4 entry claims the card
       is finished (or whose card the board has CLOSED) without the six closing headings §T101
       mandated. See `missing_closing_analysis` for why §4 is where it looks, and why it is
       keyed by number and warns rather than fails.

    `delivery` defaults to an unreadable `Delivery`, so a caller that has only a board and a
    `TASKS.md` (a fixture, the `--write` path) gets the number findings and no accusation about
    delivery it cannot prove. The closing-analysis finding needs neither git nor the board, so it
    fires in every one of those paths -- which is the point: `TASKS.md` is the whole input.
    """
    cards = as_cards(cards)
    # The three number findings keep their original scope: a **live** card. A closed card is
    # not "in flight", and it always has a §3 row for the number it delivered -- so scanning
    # closed cards here would report every merged card in the repo as a collision. `--check`
    # asks the board for the closed columns only so the delivery finding can see them.
    live = [c for c in cards if c.column in IN_FLIGHT_COLUMNS]
    recorded = recorded_board_ids(doc, live)
    result = CheckResult()
    delivery = delivery or Delivery.none()

    for number, claiming in sorted(duplicates(live, recorded).items()):
        ids = ", ".join(f"`{c.id}` ({c.column})" for c in claiming)
        result.failures.append(
            f"duplicate in-flight number: T{number} is claimed by {len(claiming)} live "
            f"cards -- {ids}"
        )

    # WHICH CARDS FEED THE COLLISION CHECK, AND WHY IT IS NOT JUST "LIVE" ANY MORE (§T107).
    #
    # A live card plus a §3 row is the original finding -- unless the work is already on
    # `main`, in which case the row is a RECORD and `collisions()` hands it back as
    # `accepted`. A *closed* card is normally silent here (it merged, so its §3 row is the
    # record of that merge); but a closed card whose work **git cannot find on `main`** is
    # §T94's `723d2` failure mode, and a §3 row beside it is a second claim on a number
    # nobody delivered. Feeding those cards in is what makes the exemption genuinely
    # keyed on git: `done` alone earns nothing. Delivered closed cards stay out, so the
    # exemption cannot turn the board's ~100 merged cards into ~100 notes.
    undelivered_closed = [
        c for c in cards
        if c.column in CLOSED_COLUMNS and c.numbers
        and not any(delivery.delivered_by(n) for n in c.numbers)
    ]
    collided, accepted = collisions(
        live + undelivered_closed, recorded, doc, delivery
    )
    for number, claiming in sorted(collided.items()):
        ids = ", ".join(f"`{c.id}` ({c.column})" for c in claiming)
        result.failures.append(
            f"collision: T{number} has a row in TASKS.md §3 and is also claimed by {ids} "
            f"-- the card takes the next free number, or the row is wrong"
        )

    # The §T107 receipt. A §3 row that would have been a collision, but whose work git can
    # show on `main`, is a RECORD of that work -- so it is accepted, and the acceptance is
    # PRINTED rather than passed over in silence: the reader must be able to see that the
    # check decided something, and on what evidence.
    for number, claiming in sorted(accepted.items()):
        sha = (delivery.shas.get(number) if delivery else "") or ""
        where = f" (`{sha}`)" if sha else ""
        result.notes.append(
            f"§3 row accepted: the work for T{number} is already on `main`{where}, so the "
            f"row is a record, not a second claim"
        )

    for number in sorted(doc.claimed_without_a_row):
        result.warnings.append(
            f"§3 gap: T{number} has a §2 row and a §4 card but no §3 row -- `max + 1` and "
            f"every grep-based allocation cannot see it. Add the row when the card is closed "
            f"-- and, with §T107, once the work is on `main` (a delivered row is a record, not "
            f"a reservation). This tool is read-only: the row is yours to write, by hand"
        )

    result.warnings.extend(delivery_warnings(cards, delivery or Delivery.none()))
    # §T109's finding is LAST, after the number findings, and it takes no `Delivery`: its whole
    # input is `TASKS.md`, so it reports whether or not git is readable. A check that only spoke
    # when it could also see git would go quiet in exactly the tree (the pytest image) where the
    # document is the only thing it has.
    result.warnings.extend(closing_warnings(doc, cards))
    return result

# ---------------------------------------------------------------------------
# The report
# ---------------------------------------------------------------------------
AUTHORITY = (
    "**Authority when the two disagree: `TASKS.md` §3 is authoritative for a CLAIMED "
    "number, and this file is authoritative for an IN-FLIGHT number -- because §3 cannot "
    "know about anything that has not merged.**"
)

PREAMBLE = """
**What this file is.** `TASKS.md` §3 is the registry and stays the registry. A §3 row lands
when a card **merges**, so while a card is open it reserves nothing any other agent can read:
its row is on its own branch, its number is in its own prompt, and every other worktree is
looking at a `TASKS.md` that has never heard of it. This file is the missing half -- the
numbers that are **spoken for but not yet merged**.

**Generated, never hand-edited.** `python3 scripts/number-registry.py --write` reproduces it
byte for byte, and running it twice produces no diff. Do not edit a row by hand: the next
regeneration would silently undo it, which is the drift this file exists to prevent.

**Where each status comes from.**

| Status | Source | Meaning |
| --- | --- | --- |
| **claimed** | the `\\| T<n> \\|` rows in [`TASKS.md`](../TASKS.md) §3 | merged, on `main`, in the registry |
| **in-flight** | a live Kanban card whose prompt carries `PRE-ASSIGNED NUMBER: T<n>` | a real card is open and will land as that number |
| **reserved** | a forward-reference in `TASKS.md` prose, or an unmerged branch / commit subject | spoken for by `CONTRIBUTING.md` §10, with no card yet |
| **free** | nothing in §3, the board, git or the documents names it | available for the next card |

A card counts as in-flight while it sits in `backlog`, `in_progress` or `review` -- a card in
review has not merged either. A card whose **board id is written in `TASKS.md`** is treated as
merged rather than in-flight: the id in the §4 card is the join between the board and the
register, so its presence is the record that the card landed.

**How to use it.** Before you take a number: read this file for `free` **and** read §3, then
grep the number exactly as `CONTRIBUTING.md` §10 requires. Then regenerate this file, so your
card's pre-assigned number is written down for the next agent -- the number you see as free
is free for everyone after you until you do.

**The check.** `python3 scripts/number-registry.py --check` exits non-zero if two live cards
claim one number, or if a live card's number already has a §3 row. It is **not** part of the
Docker gate -- see *Running the check* below for why, and for where it does belong.
"""


def _cell(text: str) -> str:
    """Make a string safe inside a markdown table cell."""
    return " ".join(str(text).replace("|", "/").replace("\n", " ").split()) or "--"


def _ranges(numbers: list, limit: int = 300) -> str:
    """`T0-T33, T36-T49` -- compact for long runs of consecutive numbers."""
    if not numbers:
        return "--"
    runs: list = []
    start = prev = numbers[0]
    for number in numbers[1:]:
        if number == prev + 1:
            prev = number
            continue
        runs.append((start, prev))
        start = prev = number
    runs.append((start, prev))
    text = ", ".join(f"T{a}" if a == b else f"T{a}-T{b}" for a, b in runs)
    return text if len(text) <= limit else text[:limit] + " ..."


def _summary(entries: list) -> list:
    """The headline counts, and the one distinction a reader must not miss.

    `claimed` is split into **§3 rows** and **§2 + §4 only**, because a merged card with no
    §3 row still owns its number but is invisible to `max + 1` and to every grep-based
    allocation. Collapsing the two into one figure would hide exactly the defect `--check`
    warns about.
    """
    with_row = [e.number for e in entries if e.status == CLAIMED and e.tasks_row == "§3"]
    without_row = [e.number for e in entries if e.status == CLAIMED and e.tasks_row != "§3"]
    lines = ["| Status | Count | Numbers |", "| --- | --- | --- |"]
    lines.append(f"| **claimed** | {len(with_row) + len(without_row)} | "
                 f"{_cell(', '.join(f'T{n}' for n in with_row) or '--')} |")
    lines.append(f"| **claimed, but no §3 row** | {len(without_row)} | "
                 f"{_cell(', '.join(f'T{n}' for n in without_row) or '--')} |")
    for status in (IN_FLIGHT, RESERVED):
        numbers = [e.number for e in entries if e.status == status]
        shown = ", ".join(f"T{n}" for n in numbers) or "--"
        lines.append(f"| **{status}** | {len(numbers)} | {_cell(shown)} |")
    free = [e.number for e in entries if e.status == FREE]
    lines.append(f"| **free** | {len(free)} | {_cell(_ranges(free))} |")
    return lines


def render(doc: TasksDoc, cards: list, history: History, source_digest: str) -> str:
    """The whole `docs/number-registry.md`, from the inputs only.

    `source_digest` is `sha256(TASKS.md)[:12]`, so the output names its input without ever
    naming a clock: `--write` twice on an unchanged tree is byte-identical (acceptance (b)).
    """
    entries = classify(doc, cards, history)
    inflight = [e for e in entries if e.status == IN_FLIGHT]

    out = ["# T-number registry -- claimed, in flight, reserved, free (T76)", ""]
    out += ["> " + AUTHORITY, ">"]
    out += [
        "> Generated by [`scripts/number-registry.py`](../scripts/number-registry.py) from "
        "`TASKS.md` (claimed), the Kanban board (`PRE-ASSIGNED NUMBER:` lines, in flight) and "
        "git (branch names and commit subjects, reserved). **Read-only** -- it never writes "
        "`TASKS.md` or the board.",
        "",
        PREAMBLE.strip(),
        "",
        f"*Generated from `TASKS.md` sha256 `{source_digest}`. Regenerate with "
        "`python3 scripts/number-registry.py --write`.*",
        "",
        "## The counts",
        "",
    ]
    out += _summary(entries)
    out += [
        "",
        "## In flight right now",
        "",
        "The half `TASKS.md` §3 cannot see. Read this list **before** allocating a number:",
        "none of these numbers has a row in §3 yet.",
        "",
        "| T-number | Kanban card | Column | The card, in its own words |",
        "| --- | --- | --- | --- |",
    ]
    if inflight:
        for entry in inflight:
            card, _, column = entry.kanban.partition(" · ")
            out.append(
                f"| **T{entry.number}** | {_cell(card)} | {_cell(column)} | "
                f"{_cell(entry.description)} |"
            )
    else:
        out.append("| -- | -- | -- | no live card pre-assigns a number |")
    out += [
        "",
        "## Every number",
        "",
        "One row per number this repo has any evidence for. `--` in the Kanban column means no",
        "live card claims it. A number with no row here has no evidence at all -- nothing in §3,",
        "the board, git or these documents names it -- so it is the next card's to take. `max + 1`",
        "over §3 must still be checked by hand: this file reports, it does not allocate.",
        "",
        "| T-number | Status | Kanban card | Lands as | What it is | Note |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for entry in entries:
        out.append(
            f"| T{entry.number} | {entry.status} | {_cell(entry.kanban)} | "
            f"{_cell(entry.tasks_row)} | {_cell(entry.description)} | {_cell(entry.note)} |"
        )
    out += _appendices(doc, cards, history)
    return "\n".join(out).rstrip() + "\n"


def _appendices(doc: TasksDoc, cards: list, history: History) -> list:
    recorded = recorded_board_ids(doc, cards)
    live = [c for c in cards if c.id not in recorded]

    out = [
        "",
        "## Running the check",
        "",
        "```bash",
        "python3 scripts/number-registry.py --check   # exit 1 on a duplicate or a collision",
        "python3 scripts/number-registry.py --write   # regenerate this file",
        "#   --check also WARNS (exit 0) on a number the board closed whose work is not on `main`",
        "```",
        "",
        "**A pre-flight step, not a Docker gate -- deliberately.** Two measured reasons:",
        "",
        "1. `TASKS.md` is in `.dockerignore` (line 31), so the claimed set is not in the build",
        "   context at all; a check inside the image would have half of its input missing and",
        "   would have to be handed a copy, which is a second list by another name.",
        "2. The in-flight set comes from the **host** Kanban runtime (`127.0.0.1:3484`), which is",
        "   not in the image. Wiring it in would need the runtime inside the build -- this card's",
        "   *Out of scope* -- and would make every `docker build` depend on a socket being up.",
        "",
        "So the place for it is step 0 of a card, beside the grep `CONTRIBUTING.md` §10 already",
        "requires. `--check` exits **2**, not 0, when it cannot read the board or `TASKS.md`: a",
        "check that cannot see the board must never answer *free*.",
        "",
        "### The fourth finding: `not-delivered` (§T94)",
        "",
        "A Kanban dependency link means *wait until that card is DONE*, and the board has exactly",
        "one terminal state, so it cannot tell a card that **delivered** from one that was",
        "**abandoned**. Closing a failed card therefore unblocks everything downstream, silently.",
        "Twice on 2026-11-24: `723d2` (T93) reached `review` with **zero** commits, and `d2465`",
        "(T85) reached `review` with **1,038 uncommitted lines in a detached worktree**. This",
        "file printed `ok` through both, because it verified NUMBERS, not DELIVERY.",
        "",
        "So a card the board reports as **closed** (`done`/`trash`) is judged by git instead:",
        "",
        "- **`git merge-base --is-ancestor <ref> main`** -- not a grep. A card that never",
        "  committed, or that committed on a branch nobody merged, fails it, and those are",
        "  exactly the two incidents.",
        "- **or** a commit **on `main`** whose subject carries `(T<n>)`, the trailer",
        "  `CONTRIBUTING.md` §6 requires. Both proofs are read and the warning names which fired.",
        "",
        "**It is a warning, never a failure, and it is keyed by NUMBER.** A duplicate card closed",
        "in favour of the re-issue that did merge is a legitimate closure (`723d2` superseded by",
        "`85a79`), so a hard failure would cry wolf and get switched off. Keyed by number, a",
        "superseded card is silent the moment its number's work is on `main`; keyed by card it",
        "would be reported forever. Cards still in `backlog`/`in_progress`/`review` are never",
        "judged -- an open card has not failed yet.",
        "",
        "`--write` deliberately does **not** read delivery: a closed-card set moves every time",
        "somebody closes a card, so baking it into this file would break",
        "*\"running it twice produces no diff\"* for a reason that has nothing to do with the",
        "registry -- the same defect the history count had.",
        "",
        "### The fifth finding: `closing analysis` (§T109)",
        "",
        "A card's closing message -- the six headings `.clinerules` and `CONTRIBUTING.md` §7 require, "
        "ending with a three-sentence ELI10 summary -- is **not stored anywhere this repo can read**. "
        "`kanban task list` returns the card's prompt and its session state "
        "(`{\"state\", \"agentId\", \"pid\"}`), never the transcript, so a check that pretended to read "
        "the message could only ever pass. That is worse than no check: it reports success.",
        "",
        "So `--check` reports **`closing analysis`** -- a warning keyed by T-number, naming the "
        "headings that are missing -- for any card whose `TASKS.md` §4 entry claims it is finished "
        "(`> **Status <date> — DONE.**`, or `CLOSED`/`FIXED`/`SHIPPED`) and does not carry all six "
        "headings, each as a line-leading bold heading. The same applies to a number the board has "
        "CLOSED whose §4 entry does not exist: no durable record at all is the same defect to the "
        "reader as an empty one. Because it needs only `TASKS.md`, it fires in the pytest image, in a "
        "snapshot tree and on a laptop with no Kanban runtime.",
        "",
        "It is a **warning**, the same severity as `not-delivered`, and for the same reason: it fires "
        "on ~97 cards that predate the rule, so a hard failure would make the check red for every "
        "card until the whole backlog was rewritten by hand -- and a gate that is always red is a "
        "gate that gets switched off. One card, one question:",
        "",
        "```bash",
        "python3 scripts/number-registry.py --closing-analysis T109   # 0 clean, 1 missing, 2 no §4 entry",
        "```",
        "",
        "The finding never reaches this file, for the reason the delivery finding never does: the "
        "judged set moves whenever a card closes, and `--write` must reproduce byte for byte.",
        "",
        "## What `--check` says about this tree",
        "",
    ]
    result = check(doc, cards)
    if result.failures:
        out += ["```"] + result.failures + ["```"]
    else:
        out += [
            "No failures: no live card duplicates another, and no live card collides with a §3",
            "row. `--check` exits 0.",
        ]
    # The `closing analysis` warnings are STRIPPED here, and that is a correctness rule, not a
    # convenience. They are decided partly by the board's CLOSED columns -- the reading below
    # asks for `IN_FLIGHT_COLUMNS` only -- so on the real board every closed card would be
    # judged as "not written up" and the appendix would grow ~90 lines that are an artefact of
    # the wrong input, not of `TASKS.md`. `--write` must also reproduce byte for byte on an
    # unchanged tree, which a set that moves whenever somebody closes a card cannot satisfy
    # (§T94 measured that with the delivery finding). The finding is `--check`'s, printed to
    # stderr; `render()` never sees it.
    warnings = [w for w in result.warnings if not w.startswith(CLOSING_FINDING + ":")]
    if warnings:
        out += ["", "**Warnings** -- reported, never fatal, and not this tool's to fix:", ""]
        out += ["```"] + warnings + ["```"]

    out += ["", "## Sources read, in this order", ""]
    out += [
        f"- `TASKS.md` §3 -- **{len(doc.section3)}** `| T<n> |` rows (the claimed set).",
        f"- `TASKS.md` §2 + §4 -- **{len(set(doc.section2) & set(doc.section4))}** numbers with "
        f"both a ladder row and a card; **{len(doc.claimed_without_a_row)}** of them have no §3 row.",
        f"- the board -- **{len(live)}** unrecorded live cards (in flight) out of "
        f"**{len(cards)}** in `backlog`/`in_progress`/`review`.",
        "- git -- `refs/heads` + `refs/remotes` for branch names and `git log --all` for commit "
        "subjects, read only to classify a number **no other source names** as reserved. Its "
        "counts are deliberately not printed: every commit that mentions a number would move "
        "them, including the commit that writes this file, so the line could never settle (it "
        "drifted 64 -> 65 -> 66 across three regenerations of an otherwise unchanged tree). The "
        "rows above are stable because a number that is already claimed or in flight does not "
        "change status when one more commit names it.",
        "",
        "A card whose id appears in `TASKS.md` is treated as **merged** (see the status table",
        "above), so a board agent that leaves a merged card live cannot make this file claim a",
        "number is in flight when §3 already has its row.",
    ]
    return out

# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def repo_root(script_path: str) -> str:
    """The repository this module belongs to: `python_app/tools/` -> two levels up."""
    return os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(script_path))))


def tasks_digest(tasks_path: str) -> str:
    """`sha256` of `TASKS.md`, short -- the one field that names *which* input this is.

    Deliberately **not** a wall clock and **not** `HEAD`'s date. `--write` must be
    reproducible: a timestamp changes on every run and `HEAD`'s date changes on every
    commit (including the commit that adds this file), so either would make *"running it
    twice produces no diff"* false through no change of input. A content digest changes
    exactly when the registry's input changes, which is the only thing this line should
    report.
    """
    try:
        with open(tasks_path, "rb") as handle:
            return hashlib.sha256(handle.read()).hexdigest()[:12]
    except OSError:
        return "unreadable"


def main(argv: list | None = None, repo: str | None = None) -> int:
    """Print the table; `--write` regenerates the file; `--check` gates. Returns an exit code."""
    parser = argparse.ArgumentParser(
        prog="number-registry.py",
        description="Report every T-number: claimed (TASKS.md §3), in flight (the Kanban "
                    "board), reserved (prose, branches) or free. Read-only.",
    )
    parser.add_argument("--root", default=None, help="repository root (default: this module's repo)")
    parser.add_argument("--write", action="store_true",
                        help="regenerate docs/number-registry.md instead of printing")
    parser.add_argument("--check", action="store_true",
                        help="exit 1 on a duplicate in-flight number or a collision with a §3 "
                             "row; exit 2 if the board or TASKS.md could not be read. A §3 row is "
                             "NOT a collision when git shows the card's work is already on `main` "
                             "-- it is a record, and is printed as a NOTE (T107). Also WARNS "
                             "(never exit 1) on a number the board has CLOSED whose work is not "
                             "on `main` -- `git merge-base --is-ancestor`, not a grep (T94). Also "
                             "WARNS (never exit 1) when a card recorded as finished in TASKS.md §4 "
                             "is missing any of the six closing headings -- the report §T101 made "
                             "mandatory, checked at its durable half (T109)")
    parser.add_argument("--from-json", metavar="PATH", default=None,
                        help="read a saved board snapshot instead of shelling out to `kanban` "
                             "(a test seam, and how a tree with no runtime is checked)")
    parser.add_argument("--kanban", default=os.environ.get("KANBAN_BIN", "kanban"),
                        help="the kanban executable (default: $KANBAN_BIN or `kanban`)")
    # The standalone probe: one card, one question, no board and no git. `--check` uses the same
    # function, so a reader can reproduce any warning it prints with a single number.
    parser.add_argument("--closing-analysis", metavar="T<N>", default=None,
                        help="answer one question about one card and exit: does its TASKS.md §4 "
                             "entry carry the six closing headings? Prints the missing ones "
                             "(exit 0 = none missing, 1 = missing, 2 = no such §4 entry). Read-only")
    args = parser.parse_args(argv)

    root = repo or args.root or repo_root(__file__)
    tasks_path = os.path.join(root, "TASKS.md")
    if not os.path.exists(tasks_path):
        print(f"cannot read {tasks_path}", file=sys.stderr)
        return 2

    doc = read_tasks(tasks_path)

    # The standalone probe returns BEFORE the board is read, so it answers in a tree with no
    # Kanban runtime -- which is the point of having it (a reviewer on a laptop, a CI job, a
    # reader checking one warning out of the ~97 `--check` prints).
    if args.closing_analysis:
        target = args.closing_analysis.strip().lstrip("Tt")
        if not target.isdigit():
            print(f"not a T-number: {args.closing_analysis!r}", file=sys.stderr)
            return 2
        number = int(target)
        if number not in _section4_bodies(doc.text):
            print(f"T{number} has no §4 entry in TASKS.md", file=sys.stderr)
            return 2
        missing = closing_analysis(doc, number)
        if not missing:
            print(f"T{number}: all six closing headings present")
            return 0
        print(f"T{number}: missing {len(missing)} of six -- {', '.join(missing)}")
        return 1

    # `--check` needs the closed columns as well: the delivery finding is about cards that are
    # CLOSED, so a reader that only asked for the in-flight three could never see one. Every
    # other mode keeps the original three -- `--write` must not gain an input that moves
    # without `TASKS.md` moving (the reproducibility rule, acceptance (b)).
    columns = IN_FLIGHT_COLUMNS + CLOSED_COLUMNS if args.check else IN_FLIGHT_COLUMNS
    try:
        cards = (read_board_json(args.from_json) if args.from_json
                 else read_board(root, args.kanban, columns=columns))
    except (RuntimeError, OSError) as exc:
        if args.check:
            print(f"check could not run: {exc}", file=sys.stderr)
            return 2
        print(f"warning: no board ({exc}); in-flight numbers cannot be reported", file=sys.stderr)
        cards = []

    if args.check:
        # Delivery is read HERE and not in `render`: a closed card's set changes every time
        # somebody closes one, and `--write` has to reproduce byte for byte on an unchanged
        # tree. This is the same reason the *Sources read* section prints no history count.
        # It is read from `--root`, so a snapshot tree that is not a git checkout simply
        # reports `git unreadable` instead of accusing anything.
        delivery = read_delivery(root)
        result = check(doc, cards, delivery)
        not_delivered_found = len(not_delivered(cards, delivery))
        for note in result.notes:
            print(f"NOTE {note}", file=sys.stderr)
        for warning in result.warnings:
            print(f"WARN {warning}", file=sys.stderr)
        for failure in result.failures:
            print(f"FAIL {failure}", file=sys.stderr)
        if result.failures:
            print(f"\n{len(result.failures)} failure(s), {len(result.warnings)} warning(s). "
                  f"See docs/number-registry.md.", file=sys.stderr)
            return 1
        claimed = len(doc.section3)
        live = len([c for c in cards if c.column in IN_FLIGHT_COLUMNS and c.numbers])
        closed = len([c for c in cards if c.column in CLOSED_COLUMNS and c.numbers])
        # The closing-analysis count is printed unconditionally, unlike the delivery count: it
        # needs no git, so "0 cards missing a closing analysis" is a fact `--check` always has.
        # A finding whose absence is never stated is indistinguishable from a finding that did
        # not run, and that is the failure this card exists to remove.
        no_analysis = len(missing_closing_analysis(doc, cards))
        print(f"ok: {claimed} claimed rows in TASKS.md §3, {live} live card(s) pre-assigning a "
              f"number, no duplicate and no collision"
              + (f"; {closed} closed card(s) checked against git, "
                 f"{not_delivered_found} not delivered" if delivery.readable
                 else "; git unreadable, so delivery was NOT checked")
              + f", {no_analysis} card(s) missing a closing analysis"
              + (f", {len(result.warnings)} warning(s)" if result.warnings else "")
              + (f", {len(result.notes)} note(s)" if result.notes else ""))
        return 0

    history = History() if args.from_json else read_history(root)
    text = render(doc, cards, history, tasks_digest(tasks_path))

    if args.write:
        target = os.path.join(root, "docs", "number-registry.md")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        print(f"wrote {target} ({len(text.splitlines())} lines)")
        return 0

    print(text, end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
