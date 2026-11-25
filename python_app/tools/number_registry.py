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


def read_board(repo_root: str, kanban: str = "kanban", timeout: int = 20) -> list:
    """Every live card, one CLI call per column.

    One call per column on purpose: the CLI's `--column` is not repeatable -- passing it
    twice keeps only the last value (measured: `--column in_progress --column backlog`
    returned the 4 in-progress cards and no backlog ones, while `--column backlog` alone
    returned 3).
    """
    project = board_project_path(repo_root)
    cards: list = []
    for column in IN_FLIGHT_COLUMNS:
        try:
            proc = subprocess.run(
                [kanban, "task", "list", "--project-path", project, "--column", column],
                capture_output=True, text=True, timeout=timeout,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise RuntimeError(f"could not run `{kanban}`: {exc}") from exc
        payload = (proc.stdout or "").strip()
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
            cards.append(BoardCard(str(task.get("id", "")), column, task.get("prompt", "")))
    return cards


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


def collisions(cards: list, recorded: set, doc: TasksDoc) -> dict:
    """n -> the live cards claiming a number `TASKS.md` §3 already has a row for."""
    found: dict = {}
    for card in cards:
        if card.id in recorded:
            continue
        for number in card.numbers:
            if number in doc.section3:
                found.setdefault(number, []).append(card)
    return found


@dataclass
class CheckResult:
    """`failures` set the exit code; `warnings` are reported and never do.

    The split is deliberate. A **duplicate** or a **collision** is a number claimed twice
    *right now*, and the card that caused it can fix it by taking the next free number --
    so it must stop the card. A **§3 gap** is a defect in `TASKS.md` itself: it is real
    (`T34` and `T35` have §2 rows and §4 cards and no §3 row), but repairing it means
    writing §3 rows, which is a registry edit and not a check's job. Reporting it as a
    warning keeps it visible without either hiding it or letting a read-only tool write.
    """

    failures: list = field(default_factory=list)
    warnings: list = field(default_factory=list)


def check(doc: TasksDoc, cards: list) -> CheckResult:
    """The two failures this card exists for, plus the §3 gaps worth shouting about.

    1. **duplicate** -- two live cards carry one number (the `T74`/`T75` failure: one of
       the pair had to be closed by hand, days later, by a human reading the board);
    2. **collision** -- a live card carries a number §3 already has a row for (the card was
       cut from a §3 that predates that row, or the row and the card are two cards);
    3. **§3 gap** (warning) -- a merged card (§2 **and** §4) with no §3 row, which is what
       makes `max + 1` and every grep-based allocation read a registry with a hole in it.
    """
    cards = as_cards(cards)
    recorded = recorded_board_ids(doc, cards)
    result = CheckResult()

    for number, claiming in sorted(duplicates(cards, recorded).items()):
        ids = ", ".join(f"`{c.id}` ({c.column})" for c in claiming)
        result.failures.append(
            f"duplicate in-flight number: T{number} is claimed by {len(claiming)} live "
            f"cards -- {ids}"
        )

    for number, claiming in sorted(collisions(cards, recorded, doc).items()):
        ids = ", ".join(f"`{c.id}` ({c.column})" for c in claiming)
        result.failures.append(
            f"collision: T{number} has a row in TASKS.md §3 and is also claimed by {ids} "
            f"-- the card takes the next free number, or the row is wrong"
        )

    for number in sorted(doc.claimed_without_a_row):
        result.warnings.append(
            f"§3 gap: T{number} has a §2 row and a §4 card but no §3 row -- `max + 1` and "
            f"every grep-based allocation cannot see it (pre-existing; this tool is "
            f"read-only and does not add the row)"
        )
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
        "python3 scripts/number-registry.py --write    # regenerate this file",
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
    if result.warnings:
        out += ["", "**Warnings** -- reported, never fatal, and not this tool's to fix:", ""]
        out += ["```"] + result.warnings + ["```"]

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
                             "row; exit 2 if the board or TASKS.md could not be read")
    parser.add_argument("--from-json", metavar="PATH", default=None,
                        help="read a saved board snapshot instead of shelling out to `kanban` "
                             "(a test seam, and how a tree with no runtime is checked)")
    parser.add_argument("--kanban", default=os.environ.get("KANBAN_BIN", "kanban"),
                        help="the kanban executable (default: $KANBAN_BIN or `kanban`)")
    args = parser.parse_args(argv)

    root = repo or args.root or repo_root(__file__)
    tasks_path = os.path.join(root, "TASKS.md")
    if not os.path.exists(tasks_path):
        print(f"cannot read {tasks_path}", file=sys.stderr)
        return 2

    doc = read_tasks(tasks_path)

    try:
        cards = read_board_json(args.from_json) if args.from_json else read_board(root, args.kanban)
    except (RuntimeError, OSError) as exc:
        if args.check:
            print(f"check could not run: {exc}", file=sys.stderr)
            return 2
        print(f"warning: no board ({exc}); in-flight numbers cannot be reported", file=sys.stderr)
        cards = []

    if args.check:
        result = check(doc, cards)
        for warning in result.warnings:
            print(f"WARN {warning}", file=sys.stderr)
        for failure in result.failures:
            print(f"FAIL {failure}", file=sys.stderr)
        if result.failures:
            print(f"\n{len(result.failures)} failure(s), {len(result.warnings)} warning(s). "
                  f"See docs/number-registry.md.", file=sys.stderr)
            return 1
        claimed = len(doc.section3)
        live = len([c for c in cards if c.numbers])
        print(f"ok: {claimed} claimed rows in TASKS.md §3, {live} live card(s) pre-assigning a "
              f"number, no duplicate and no collision"
              + (f", {len(result.warnings)} warning(s)" if result.warnings else ""))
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
