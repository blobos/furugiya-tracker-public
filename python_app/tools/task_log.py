#!/usr/bin/env python3
"""T116 -- split the 1.4 MB task log into one file per card, plus a generated index.

**What was wrong, measured.** `TASKS.md` was **13,779 lines / 1,455,950 bytes** on
2026-12-03, and section 4 onward -- the card bodies -- was **1,180,121 bytes** of it. Every
card's brief prints the file, so a card that needed to read ONE row read a megabyte of it.
The cost is recorded, not estimated: `f2dce` (T104) spent **288 KB in 10 `read_files` calls**,
its single biggest read was 191 KB, and 28 of its 94 turns ran past 300 s against the CLI's
fixed `3 x 300 s` header timeout. Long cards were dying of context, not of difficulty.

**What this does.** Section 4 is partitioned at every card heading AND every top-level
`## <n>.` heading, and each chunk becomes a part file under `docs/tasks/`. `TASKS.md` keeps
one heading plus a one-line pointer per card. The partition is *byte-lossless*: the parts
concatenate back to the original region exactly, and `--verify` exits non-zero on one byte of
drift.

**Why the region and not "the cards".** Eight of the eleven top-level dividers (`## 5.` ...
`## 14.`) fall *inside* an earlier card's slice, because §4 was never a contiguous block --
`### T<n>` sections and `## <n>.` sections are interleaved. A splitter that ended a card at
the next `## ` heading would move eight section headings and their tables out of the archive,
and the file would still look fine. Treating the region as an ordered list of chunks, of which
some are cards and some are dividers, is what makes that impossible.

**The trap, and where it is handled.** The number registry parses `TASKS.md` for its closing
analysis and for the board ids that prove a card merged. After the move those bodies are
files, so a registry that kept reading only `TASKS.md` would see an empty body for all 105
cards -- 105 false "missing closing analysis" warnings -- and would stop recognising every
board id. So the pointer is expanded by `number_registry.expand_pointers()`, *before* parsing,
and the expansion is byte-identical to the pre-migration text. `TASKS.md` keeps working
because it is, in effect, still read as the document it used to be.

**Byte-reproducible, like `docs/number-registry.md` (§T76).** The index is derived from the
part files only: no clock, no `HEAD`, no SHA. Running `--index` twice produces no diff, and
that is pinned by a test, because an unstable generator reorders the archive on every run and
makes `git blame` useless.

Usage (from the repo root)::

    python3 scripts/task-log.py --list                  # one line per card (read this, not 1.4 MB)
    python3 scripts/task-log.py --show T104             # that card's body, and nothing else
    python3 scripts/task-log.py --index                 # regenerate docs/tasks/INDEX.md
    python3 scripts/task-log.py --check                 # delegate to number-registry --check
    python3 scripts/task-log.py --split                 # the ONE-SHOT migration (refuses twice)
    python3 scripts/task-log.py --verify                # 0 = the parts reassemble losslessly

Exit codes: ``0`` clean, ``1`` refused or drifted, ``2`` an input could not be read. ``2`` is
deliberately not ``0``: a check that cannot see the parts must never report that a card has no
closing analysis, exactly as `--check` exits 2 when it cannot see the board.
"""

from __future__ import annotations

import argparse
import datetime
import os
import re
import sys

# The logic lives beside `number_registry.py` on purpose: the Docker `test` stage copies
# `python_app/`, so this is the only place the suite can see it. `scripts/task-log.py` is the
# thin entry point, the same split §T76 uses and for the same reason.
import number_registry as nr

# ---------------------------------------------------------------------------
# Where the parts live, and the one budget
# ---------------------------------------------------------------------------
PARTS_DIR = os.path.join("docs", "tasks")
ARCHIVE_DIR = os.path.join("docs", "archive")
PREAMBLE_NAME = "_preamble.md"
INDEX_NAME = "INDEX.md"
# An index is a LOOKUP, not a copy of the archive. The ceiling is the thing that stops somebody
# "helpfully" inlining the bodies back into the one file every card reads.
INDEX_BYTE_BUDGET = 200_000
# Fixed width of the summary column, so a long title cannot make one row wrap.
SUMMARY_WIDTH = 110


def section_name(number: str) -> str:
    """The part file for a top-level `## <n>.` divider (§T116)."""
    return f"_section-{number}.md"


def card_name(number) -> str:
    """The part file for a card (§T116). The name IS the join: `T<n>.md`."""
    return f"T{int(str(number).lstrip('Tt'))}.md"


# ---------------------------------------------------------------------------
# The partition
# ---------------------------------------------------------------------------
def region_chunks(text: str) -> list:
    """`[(kind, key, chunk)]` -- the §4 region as an ordered, exhaustive partition.

    Ordered because the archive *is* order; exhaustive because a gap anywhere is a lost byte.
    `number_registry.region_chunks` owns the definition so the writer and the reader cannot
    disagree about where a card ends -- the `## ` divider case above is exactly the sort of
    boundary two independent parsers get different answers for, and two answers is how a
    migration loses eight sections while reporting success.
    """
    return nr.region_chunks(text)


def split_text(text: str) -> dict:
    """`filename -> exact chunk text` for every part the migration writes.

    Raises `UnreadableInput` for a duplicate card number rather than picking one: one file per
    card is the whole point, so a duplicate has no correct destination, and choosing would lose
    evidence in a way indistinguishable from a card that never existed.
    """
    parts: dict = {}
    seen: set = set()
    for kind, key, chunk in region_chunks(text):
        if kind == nr.CHUNK_PREAMBLE:
            parts[PREAMBLE_NAME] = chunk
        elif kind == nr.CHUNK_SECTION:
            parts[section_name(key)] = chunk
        else:
            number = int(key)
            if number in seen:
                raise nr.UnreadableInput(
                    f"T{number} has TWO `### T{number} —` headings in section 4. One file per "
                    f"card means a duplicate has no correct destination -- concatenating them "
                    f"or picking the first would each lose or reorder evidence, and the result "
                    f"would be indistinguishable from a card that never existed. Give the "
                    f"re-issue the next free number and re-run; nothing has been written"
                )
            seen.add(number)
            parts[card_name(number)] = chunk
    return parts


def pointerised(tasks_text: str, parts: dict) -> str:
    """`TASKS.md` after the move: each card's body replaced by its pointer, dividers kept.

    Every part that is a card is swapped for `number_registry.pointer_block()`, and **every
    other chunk is kept verbatim** -- which is why the `## 5.` … `## 14.` dividers stay in
    `TASKS.md` and the document is still navigable after the move. The heading line is kept
    byte for byte, because that is the field the registry publishes as each card's one-line
    description: re-typing it is how a hundred summaries would silently change.
    """
    start = tasks_text.find(nr.SECTION4_TITLE)
    if start < 0:
        return tasks_text
    out = [tasks_text[:start]]
    for kind, key, chunk in region_chunks(tasks_text):
        if kind == nr.CHUNK_CARD:
            heading = chunk.split("\n", 1)[0]
            # One blank line after the pointer, so the next heading is not glued to it -- the
            # document has to stay readable for a human as well as cheap for an agent.
            out.append(f"{heading}\n\n{nr.pointer_block(int(key))}\n")
        else:
            out.append(chunk)
    return "".join(out)


def reassemble(original: str, parts_dir: os.PathLike | str) -> str:
    """The §4 region rebuilt from the part files, in the order `original` says it was written.

    `original` supplies **order**; every byte of content is read from a part. That matters: if
    this echoed `original`, a drifted part would still reassemble to the original and `--verify`
    would pass on a broken archive.

    Raises `UnreadableInput` naming the missing part, because a reassembly that quietly skips a
    file it cannot open reports success on an archive with a hole in it.
    """
    parts_dir = str(parts_dir)
    out = []
    for kind, key, chunk in region_chunks(original):
        if kind == nr.CHUNK_PREAMBLE:
            name = PREAMBLE_NAME
        elif kind == nr.CHUNK_SECTION:
            name = section_name(key)
        else:
            name = card_name(key)
        path = os.path.join(parts_dir, name)
        try:
            with open(path, encoding="utf-8", newline="") as handle:
                out.append(handle.read())
        except OSError as exc:
            raise nr.UnreadableInput(
                f"`{PARTS_DIR}/{name}` cannot be read ({exc}). The split is not lossless while "
                f"a part is missing -- restore it from git, or rebuild it from the archive in "
                f"`{ARCHIVE_DIR}/`, which still holds the original bytes"
            ) from exc
    return "".join(out)


def card_numbers(parts_dir: os.PathLike | str) -> list:
    """The card numbers present on disk, sorted. The count `--split`/`--verify` compare."""
    numbers = []
    for name in os.listdir(str(parts_dir)):
        match = re.fullmatch(r"T(\d+)\.md", name)
        if match:
            numbers.append(int(match.group(1)))
    return sorted(numbers)


# ---------------------------------------------------------------------------
# The generated index -- the one file an agent reads instead of 1.4 MB
# ---------------------------------------------------------------------------
_STATUS_LINE = re.compile(r"^>?\s*\*\*Status\s+(\d{4}-\d{2}-\d{2})", re.M)
_VERDICT = re.compile(r"\b(DONE|CLOSED|FIXED|SHIPPED|COMPLETE)\b", re.I)
# `### T104 — A brand pull's outcome died …` -> the title, and nothing else.
_TITLE = re.compile(r"^###\s*T\d+\s*[—-]\s*(.*)$", re.M)


def describe(part_text: str) -> tuple:
    """`(status, summary)` for one card file: `closed 2026-11-30`, and its own title.

    The status comes from the card's own `Status <date>` line -- the shape `CONTRIBUTING.md`
    §5 mandates -- and defaults to `open`, because a card that never wrote a status has not
    claimed to be finished (`number_registry.closes_itself` makes the same judgement for the
    same reason). The summary is the heading's title cell with the `·  P1  ·` furniture cut
    off, so the index says *which card* in one line.

    **No clock and no git.** A generated date would change on every run and break *"running it
    twice produces no diff"* for a reason unrelated to the archive -- the defect §T76 measured
    when a git-derived count drifted 64 -> 65 -> 66 on an unchanged tree.
    """
    title = _TITLE.search(part_text)
    raw = title.group(1) if title else "(no heading)"
    # The furniture is cut BEFORE whitespace is collapsed: the separator is two spaces either
    # side of the `·`, and collapsing first turns `·  P1  ·` into `· P1 ·` -- so the split would
    # silently stop matching and every index row would carry the whole heading.
    summary = " ".join(raw.split("  ·  ")[0].split())
    if len(summary) > SUMMARY_WIDTH:
        summary = summary[:SUMMARY_WIDTH].rsplit(" ", 1)[0].rstrip(" ,;:—-") + " ..."

    status = "open"
    found = _STATUS_LINE.search(part_text)
    if found:
        line = part_text[found.start():part_text.find("\n", found.start())]
        if _VERDICT.search(line):
            status = f"closed {found.group(1)}"
    return status, summary


def render_index(parts_dir: os.PathLike | str) -> str:
    """The whole `docs/tasks/INDEX.md`, from the part files only.

    Sorted **numerically**, not by directory order and not by a set: an unstable order is the
    whole failure mode acceptance (c) exists to rule out, and `os.listdir` order is not
    promised to be stable across filesystems.
    """
    numbers = card_numbers(parts_dir)
    out = [
        "# Task card index (T116)",
        "",
        "> **Generated, never hand-edited.** `python3 scripts/task-log.py --index` reproduces this",
        "> file byte for byte, and running it twice produces no diff. Do not edit a row by hand:",
        "> the next regeneration would silently undo it.",
        "",
        "**Read this instead of `TASKS.md`.** One line per card. The body is",
        "`docs/tasks/T<n>.md` -- get it with `python3 scripts/task-log.py --show T<n>`, which",
        "prints that card and nothing else. Do not read `TASKS.md` to find a card: it holds one",
        "pointer per card and no bodies.",
        "",
        f"**{len(numbers)} card(s).**",
        "",
        "| Card | Status | What it is |",
        "| --- | --- | --- |",
    ]
    for number in numbers:
        path = os.path.join(str(parts_dir), card_name(number))
        with open(path, encoding="utf-8", newline="") as handle:
            status, summary = describe(handle.read())
        out.append(f"| T{number} | {status} | {summary} |")
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------------------
# Writing
# ---------------------------------------------------------------------------
def _write(path: str, text: str) -> None:
    """Write UTF-8 with LF endings, exactly as read -- no platform translation.

    `newline="\\n"` on the way out and `newline=""` on the way in is what makes "byte-lossless"
    a fact rather than a claim: a checkout that translated line endings would fail `--verify`
    on every run, and the tempting fix would be to weaken the check.
    """
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def archive_name(original: str) -> str:
    """`docs/archive/TASKS-<date>.md` -- dated from the card's own `Status` lines.

    Taken from the document, never from the clock: `date.today()` here would make two runs
    write different filenames, and the archive is the one artefact the reproducibility rule has
    to cover. The latest status date in the file is the honest "as of" marker; the date this
    card was cut is the fallback for a document that carries no status line at all.
    """
    dates = re.findall(r"\*\*Status\s+(\d{4}-\d{2}-\d{2})", original)
    return f"TASKS-{max(dates) if dates else '2026-12-03'}.md"


def do_split(root: str) -> int:
    """The one-shot migration: write the parts, the archive, and the pointerised `TASKS.md`."""
    tasks_path = os.path.join(root, "TASKS.md")
    parts_dir = os.path.join(root, PARTS_DIR)
    if not os.path.exists(tasks_path):
        print(f"cannot read {tasks_path}", file=sys.stderr)
        return 2
    if os.path.isdir(parts_dir) and any(
        re.fullmatch(r"T\d+\.md", name) for name in os.listdir(parts_dir)
    ):
        print(
            f"refused: `{PARTS_DIR}/` already holds card parts. `--split` is a ONE-SHOT "
            f"migration -- re-cutting it would regenerate the archive over files somebody has "
            f"since edited, which turns a migration into an unreviewable diff. Use `--add-card` "
            f"for one card, or `--verify` to check the existing split",
            file=sys.stderr,
        )
        return 1

    with open(tasks_path, encoding="utf-8", newline="") as handle:
        original = handle.read()
    try:
        parts = split_text(original)
    except nr.UnreadableInput as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 1
    if not any(re.fullmatch(r"T\d+\.md", name) for name in parts):
        print(f"refused: no `### T<n> —` card headings found under {nr.SECTION4_TITLE}; "
              f"nothing to split and nothing has been written", file=sys.stderr)
        return 1

    # Everything is computed before anything is written, so a refusal leaves no half-split.
    after = pointerised(original, parts)
    archive_path = os.path.join(root, ARCHIVE_DIR, archive_name(original))
    _write(archive_path, original)
    for name, chunk in parts.items():
        _write(os.path.join(parts_dir, name), chunk)
    _write(tasks_path, after)
    _write(os.path.join(parts_dir, INDEX_NAME), render_index(parts_dir))

    numbers = card_numbers(parts_dir)
    print(f"split {len(numbers)} card(s) into {PARTS_DIR}/ "
          f"({len(parts)} part file(s) including the preamble and section dividers)")
    print(f"kept the original verbatim at {os.path.relpath(archive_path, root)} "
          f"({len(original.encode('utf-8'))} bytes)")
    print(f"TASKS.md is now {len(after.encode('utf-8'))} bytes "
          f"(was {len(original.encode('utf-8'))})")
    return 0


def do_verify(root: str) -> int:
    """Compare the reassembled archive against the parts, and exit 1 on one byte of drift.

    The archive is the input, not `TASKS.md`: after the move `TASKS.md` holds pointers, so a
    comparison against it could only ever say "no drift" by construction. The archive is the
    pre-migration file, which is the thing the parts are supposed to reproduce -- and it is also
    why the archive is kept rather than deleted: it is the only remaining copy of the bytes the
    losslessness claim is judged against.
    """
    parts_dir = os.path.join(root, PARTS_DIR)
    archive_dir = os.path.join(root, ARCHIVE_DIR)
    archives = sorted(
        name for name in (os.listdir(archive_dir) if os.path.isdir(archive_dir) else [])
        if re.fullmatch(r"TASKS-\d{4}-\d{2}-\d{2}\.md", name)
    )
    if not archives:
        print(f"cannot verify: no archive in `{ARCHIVE_DIR}/` to compare against. `--verify` "
              f"needs the pre-migration file -- without it there is nothing to be lossless "
              f"against, and answering `ok` would be a check that cannot fail", file=sys.stderr)
        return 2
    with open(os.path.join(archive_dir, archives[-1]), encoding="utf-8", newline="") as handle:
        original = handle.read()

    try:
        rebuilt = reassemble(original, parts_dir)
    except nr.UnreadableInput as exc:
        print(f"cannot verify: {exc}", file=sys.stderr)
        return 2

    expected = original[original.find(nr.SECTION4_TITLE):]
    if rebuilt == expected:
        print(f"ok: {len(card_numbers(parts_dir))} card(s) in {PARTS_DIR}/ reassemble to "
              f"`{ARCHIVE_DIR}/{archives[-1]}` byte for byte "
              f"({len(expected.encode('utf-8'))} bytes of §4 region, 0 bytes of drift)")
        return 0
    for index in range(min(len(expected), len(rebuilt))):
        if expected[index] != rebuilt[index]:
            print(f"DRIFT at character {index} of the §4 region: the archive has "
                  f"{expected[index]!r}, the parts reassemble to {rebuilt[index]!r}",
                  file=sys.stderr)
            break
    else:
        print(f"DRIFT: the parts reassemble to {len(rebuilt.encode('utf-8'))} bytes, the "
              f"archive's §4 region is {len(expected.encode('utf-8'))} bytes", file=sys.stderr)
    return 1


def do_index(root: str) -> int:
    """Regenerate `docs/tasks/INDEX.md` from the parts, and nothing else."""
    parts_dir = os.path.join(root, PARTS_DIR)
    if not os.path.isdir(parts_dir):
        print(f"cannot read `{PARTS_DIR}/` -- run `--split` first", file=sys.stderr)
        return 2
    text = render_index(parts_dir)
    _write(os.path.join(parts_dir, INDEX_NAME), text)
    print(f"wrote {PARTS_DIR}/{INDEX_NAME} ({len(card_numbers(parts_dir))} card(s), "
          f"{len(text.encode('utf-8'))} bytes)")
    return 0


def do_list(root: str) -> int:
    """One line per card, on stdout -- the read that replaces `TASKS.md`.

    Deliberately does **not** print the index's markdown furniture: an agent that wanted to
    skim a table would read the file, and the point of this mode is to be cheap to paste into a
    terminal and cheap to read back.
    """
    parts_dir = os.path.join(root, PARTS_DIR)
    if not os.path.isdir(parts_dir):
        print(f"cannot read `{PARTS_DIR}/` -- run `--split` first", file=sys.stderr)
        return 2
    for number in card_numbers(parts_dir):
        with open(os.path.join(parts_dir, card_name(number)), encoding="utf-8", newline="") as h:
            status, summary = describe(h.read())
        try:
            print(f"T{number}\t{status}\t{summary}")
        except BrokenPipeError:
            # `--list | head` is the intended use -- one line per card, skimmed in a terminal.
            # A traceback there would make the cheap read look broken on the first thing anyone
            # does with it. Closing stdout quietly is the documented way to end a piped writer.
            os.close(sys.stdout.fileno())
            return 0
    return 0


def do_show(root: str, number_text: str) -> int:
    """Print one card's part file and nothing else -- never a neighbour's text."""
    parts_dir = os.path.join(root, PARTS_DIR)
    target = str(number_text).strip().lstrip("Tt")
    if not target.isdigit():
        print(f"not a T-number: {number_text!r}", file=sys.stderr)
        return 2
    path = os.path.join(parts_dir, card_name(target))
    try:
        with open(path, encoding="utf-8", newline="") as handle:
            print(handle.read(), end="")
    except OSError:
        print(f"no card T{target}: `{PARTS_DIR}/{card_name(target)}` does not exist. "
              f"`--list` prints every card that does", file=sys.stderr)
        return 2
    return 0


def do_add_card(root: str, draft_path: str, number_text: str) -> int:
    """Write `docs/tasks/T<n>.md` and add its heading + pointer to `TASKS.md` §4.

    **Idempotent.** A second run with the same draft leaves one file and one heading, because a
    re-run after fixing a typo is the normal case and a tool that half-writes is how §4 gets two
    headings for one card.

    **It asks the registry, it does not keep a second list.** The refusal on a claimed number is
    read from the same `read_tasks` every other mode uses, so if `--list` and `--check` ever
    disagree they disagree in one place. A second list of claimed numbers is the drift
    §T32/§T44 measured.
    """
    parts_dir = os.path.join(root, PARTS_DIR)
    if not os.path.isdir(parts_dir):
        print(f"cannot read `{PARTS_DIR}/` -- run `--split` first, so a new card lands in the "
              f"same format as the ones that moved", file=sys.stderr)
        return 2
    target = str(number_text).strip().lstrip("Tt")
    if not target.isdigit():
        print(f"not a T-number: {number_text!r}", file=sys.stderr)
        return 2
    number = int(target)
    try:
        with open(draft_path, encoding="utf-8", newline="") as handle:
            draft = handle.read()
    except OSError as exc:
        print(f"cannot read the draft `{draft_path}` ({exc})", file=sys.stderr)
        return 2

    heading = draft.split("\n", 1)[0]
    if not re.match(rf"^###\s*T{number}\s*[—-]\s*\S", heading):
        print(f"the draft's first line must be `### T{number} — <title>`, and it is "
              f"{heading!r}", file=sys.stderr)
        return 1
    if number in card_numbers(parts_dir):
        # Already added. Idempotent means "same input, same tree", so the draft is COMPARED
        # rather than blindly overwritten: a second run must not clobber an edited card with a
        # stale draft, and must not fail merely because it ran twice.
        with open(os.path.join(parts_dir, card_name(number)),
                  encoding="utf-8", newline="") as handle:
            current = handle.read()
        if current == draft:
            print(f"unchanged: T{number} already exists and the draft is identical")
            return 0
        print(f"refused: T{number} already exists with different text. `--add-card` will not "
              f"overwrite a card somebody has edited -- write the change into "
              f"`{PARTS_DIR}/{card_name(number)}` and re-run `--index`", file=sys.stderr)
        return 1

    tasks_path = os.path.join(root, "TASKS.md")
    with open(tasks_path, encoding="utf-8", newline="") as handle:
        tasks_text = handle.read()
    try:
        doc = nr.parse_tasks(nr.expand_pointers(tasks_text, parts_dir))
    except nr.UnreadableInput as exc:
        print(f"cannot read TASKS.md: {exc}", file=sys.stderr)
        return 2
    if number in doc.section3 or number in doc.section4:
        print(f"refused: T{number} is already claimed -- §3 has a row for it or §4 has a card. "
              f"Take the next free number (`python3 scripts/number-registry.py --check`)",
              file=sys.stderr)
        return 1
    if tasks_text.find(nr.SECTION4_TITLE) < 0:
        print(f"refused: `TASKS.md` has no `{nr.SECTION4_TITLE}` heading to append under",
              file=sys.stderr)
        return 1

    # The part file, then the §4 entry -- both built from the same two functions `--split` used,
    # so the two writers cannot drift into two formats.
    body = draft if draft.endswith("\n") else draft + "\n"
    _write(os.path.join(parts_dir, card_name(number)), body)
    entry = f"### {heading[len('### '):]}\n\n{nr.pointer_block(number)}"
    _write(tasks_path, tasks_text.rstrip("\n") + "\n\n" + entry)
    _write(os.path.join(parts_dir, INDEX_NAME), render_index(parts_dir))
    print(f"added T{number}: `{PARTS_DIR}/{card_name(number)}` plus one §4 entry, and the index "
          f"regenerated")
    return 0


def repo_root(script_path: str) -> str:
    """The repository this module belongs to: `python_app/tools/` -> two levels up."""
    return nr.repo_root(script_path)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="task-log.py",
        description="One file per card under docs/tasks/, plus a generated index (§T116). "
                    "Read-only except --split (once), --add-card and --index.",
    )
    parser.add_argument("--root", default=None,
                        help="repository root (default: this module's repo)")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--list", action="store_true",
                       help="one line per card (T<n>, status, summary) -- the cheap read")
    group.add_argument("--index", action="store_true", help="regenerate docs/tasks/INDEX.md")
    group.add_argument("--show", metavar="T<N>", default=None,
                       help="print docs/tasks/T<n>.md and nothing else")
    group.add_argument("--split", action="store_true",
                       help="the ONE-SHOT migration of TASKS.md §4 into docs/tasks/; refuses a "
                            "second run")
    group.add_argument("--verify", action="store_true",
                       help="0 when the parts reassemble to the archive byte for byte")
    group.add_argument("--add-card", metavar="FILE", default=None,
                       help="write a new card's part file and its §4 pointer")
    group.add_argument("--check", action="store_true",
                       help="the number check, over the pointer-expanded document; one "
                            "implementation, in number_registry")
    parser.add_argument("--number", default=None, help="the T-number for --add-card")
    return parser


def main(argv: list | None = None, repo: str | None = None) -> int:
    args = build_parser().parse_args(argv)
    root = repo or args.root or repo_root(__file__)

    if args.list:
        return do_list(root)
    if args.show is not None:
        return do_show(root, args.show)
    if args.index:
        return do_index(root)
    if args.split:
        return do_split(root)
    if args.verify:
        return do_verify(root)
    if args.add_card is not None:
        if not args.number:
            print("--add-card needs --number T<n>", file=sys.stderr)
            return 2
        return do_add_card(root, args.add_card, args.number)
    if args.check:
        # The NUMBER findings keep their one implementation (§T76); all this adds is the
        # pointer-expanded document `--check` already reads, so it sees exactly the tree it saw
        # before the move -- which is what makes the pasted output identical (acceptance #1).
        try:
            doc = nr.read_tasks(os.path.join(root, "TASKS.md"))
        except (OSError, nr.UnreadableInput) as exc:
            print(f"cannot read TASKS.md: {exc}", file=sys.stderr)
            return 2
        columns = nr.IN_FLIGHT_COLUMNS + nr.CLOSED_COLUMNS
        try:
            cards = nr.read_board(root, columns=columns)
        except (RuntimeError, OSError) as exc:
            print(f"check could not run: {exc}", file=sys.stderr)
            return 2
        return print_check(root, doc, cards)

    build_parser().print_help(sys.stderr)
    return 2


def print_check(root: str, doc, cards) -> int:
    """`number_registry`'s `--check` report, printed unchanged (§T116).

    Copied rather than re-implemented because the finding is `number_registry.check()`'s; what
    is *not* copied is any judgement -- the counts, the warnings and the exit code all come out
    of one call, so `task-log.py --check` and `number-registry.py --check` cannot disagree.
    """
    delivery = nr.read_delivery(root)
    result = nr.check(doc, cards, delivery)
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
    live = len([c for c in cards if c.column in nr.IN_FLIGHT_COLUMNS and c.numbers])
    closed = len([c for c in cards if c.column in nr.CLOSED_COLUMNS and c.numbers])
    no_analysis = len(nr.missing_closing_analysis(doc, cards))
    print(f"ok: {claimed} claimed rows in TASKS.md §3, {live} live card(s) pre-assigning a "
          f"number, no duplicate and no collision"
          + (f"; {closed} closed card(s) checked against git, "
             f"{len(nr.not_delivered(cards, delivery))} not delivered" if delivery.readable
             else "; git unreadable, so delivery was NOT checked")
          + f", {no_analysis} card(s) missing a closing analysis"
          + (f", {len(result.warnings)} warning(s)" if result.warnings else "")
          + (f", {len(result.notes)} note(s)" if result.notes else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())