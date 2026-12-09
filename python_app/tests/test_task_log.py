"""The task log, split into one file per card + a generated index (§T116).

`TASKS.md` was **13,779 lines / 1,455,950 bytes** when this card was cut, and §4 onward
alone was 1,180,121 bytes of card bodies. Every card's brief prints the file, so a card that
needs to read ONE row read a megabyte of it -- and the measured cost of that is in
`docs/kanban-cards/README.md`: `f2dce` (T104) spent **288 KB in 10 `read_files` calls**, its
biggest single read was 191 KB, and 28 of its 94 turns ran past 300 s against the CLI's fixed
`3 x 300 s` header timeout. Long cards were dying of context, not of difficulty.

What this module pins, in five groups:

1. **The migration is lossless.** `--split` partitions the §4 region into chunks and the
   reassembly of those chunks is **byte-identical** to the archived file. The count of
   T-numbers before and after is asserted equal; a duplicate heading is *refused*, never
   dropped, because a migration that loses a card is worse than a slow file.
2. **The generator is byte-reproducible.** `--write` twice produces no diff (the §T76 rule:
   an unstable generator reorders the archive on every run and makes `git blame` useless).
3. **`TASKS.md` keeps working.** §4 keeps one `### T<n> — <title>` heading and one pointer
   line per card, so the number registry still finds every card -- and it *follows* the
   pointer to read the body, which is the trap: a pointer that the registry reads as an
   empty body would report every finished card as "missing a closing analysis".
4. **`--check` says exactly the same thing before and after the move.** This is acceptance
   #1 and the test in group 3's red half: same failures, same warnings, same counts.
5. **Nothing is silently lost when it cannot be done.** A missing pointer target makes
   `--check` exit 2 rather than answer -- the same rule the registry already applies to an
   unreadable board, because silence is never a verdict.

Every test here builds its own tree in `tmp_path`: `TASKS.md` and `docs/` are both in
`.dockerignore`, so the pytest image has neither and a test that read them could only skip.
The real-tree probes live in the card's *Evidence* table instead, where a human runs them.
"""
import re
import sys
from pathlib import Path

import pytest

# `python_app/tests/` is not a package, so import the tools by path, as
# `test_number_registry.py` and `test_belt_search_retired.py` do.
TOOLS_DIR = Path(__file__).resolve().parents[1] / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import number_registry as nr  # noqa: E402
import task_log as tl  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[2]

_CLOSING = (
    "**1. WHAT WAS WRONG** -- a sentence.\n"
    "**2. WHAT SOLVED IT** -- a sentence.\n"
    "**3. WHAT I SHOULD LEARN** -- a sentence.\n"
    "**4. CAN WE CLOSE THE CARD** -- yes.\n"
    "**5. WHAT I NEED FROM YOU TO CLOSE IT** -- nothing.\n"
    "**6. DO WE NEED A FOLLOW-UP CARD** -- no.\n"
)


# ---------------------------------------------------------------------------
# Fixtures -- a synthetic TASKS.md, shaped like the real one
# ---------------------------------------------------------------------------
def _log(cards, sections=(), ladder=(), index=()) -> str:
    """A `TASKS.md` with the real file's shape, and only the surfaces that matter.

    The §4 region is built so that *nothing* in it is inventable: the preamble, the section
    headings and the card bodies are all explicit, which is what lets
    `test_split_is_byte_lossless` compare the reassembly to the original instead of to itself.

    `sections` is `(after_card, section_number, title)`, and it is **interleaved on purpose**:
    on the real tree eight of the eleven `## 5.` … `## 14.` dividers sit *inside* an earlier
    card's slice, so a fixture that put every divider before every card would exercise the one
    arrangement the real file never has, and would pass while the migration ate eight sections.
    """
    sections = {after: (number, title) for after, number, title in sections}
    ladder_rows = "\n".join(f"| **P1** | **T{n}** | Ladder {n} | Grp | -- | -- |" for n in ladder)
    index_rows = "\n".join(f"| T{n} | Task {n} | low | ships as {n} |" for n in index)
    out = [
        "# TASKS\n\n",
        "## 1. Current state snapshot\n\nNothing in this section names a card.\n\n",
        "## 2. Priority ladder\n\n"
        "| Priority | ID | Task | Group | Depends on | Reports fixed |\n"
        "| --- | --- | --- | --- | --- | --- |\n",
        f"{ladder_rows}\n\n",
        "## 3. Task index\n\n"
        "| ID | Title | Severity | Ships as |\n"
        "| --- | --- | --- | --- |\n",
        f"{index_rows}\n\n",
        "## 4. Task cards\n\n"
        "Each card is intentionally self-contained so it can seed a fresh chat.\n\n"
        "**Card template**\n\n"
        "```\n"
        "### T<n> — <title>\n"
        "**Reported symptom:**   <verbatim user report>\n"
        "```\n\n",
    ]
    for number, body in cards:
        out.append(f"### T{number} — Card {number}  ·  P1  ·  Done\n\n")
        out.append(body if body.endswith("\n") else body + "\n")
        out.append("\n")
        if number in sections:
            section_number, title = sections[number]
            out.append(
                f"## {section_number}. {title}\n\n"
                f"Section prose that belongs with §{section_number}.\n\n"
            )
    return "".join(out)


def _write_tree(root: Path, text: str) -> Path:
    (root / "docs").mkdir(parents=True, exist_ok=True)
    tasks = root / "TASKS.md"
    tasks.write_text(text, encoding="utf-8")
    return tasks


@pytest.fixture()
def tree(tmp_path):
    """A throwaway repo with a §4 region holding three cards and one section divider."""
    cards = [
        (0, "The first card.\n\nIt names a neighbour, §T7, in its prose.\n"),
        (7, "The second card.\n\n> **Status 2026-12-01 — DONE.**\n\nIt shipped.\n"),
        (9, f"The third card.\n\n> **Status 2026-12-01 — DONE.**\n\n{_CLOSING}"),
    ]
    text = _log(
        cards,
        sections=[(0, 5, "Cross-cutting workstreams")],
        ladder=(0, 7, 9),
        index=(0, 7, 9),
    )
    _write_tree(tmp_path, text)
    return tmp_path, text


def _split(tree_paths):
    """Run the migration the way the CLI does, and hand back the exit code."""
    root, _ = tree_paths
    return tl.main(["--root", str(root), "--split"])


def _parts(root: Path) -> dict:
    """`relative path -> bytes`, for every file the splitter wrote."""
    return {
        str(path.relative_to(root)): path.read_bytes()
        for path in sorted((root / "docs" / "tasks").rglob("*"))
        if path.is_file()
    }


# ---------------------------------------------------------------------------
# 1. The migration is lossless -- the whole card rests on this
# ---------------------------------------------------------------------------
def test_split_is_byte_lossless(tree):
    """Acceptance (a) / (d): the parts reassemble to the original §4 region, byte for byte.

    Two halves, and the second is the one that matters. Comparing the reassembly to the
    original text proves nothing on its own if the splitter *also* wrote the archive (both
    sides would be wrong together), so the expected bytes are taken from `tree`, the text
    this fixture built by hand.
    """
    root, original = tree
    region_start = original.find("## 4. Task cards")
    expected = original[region_start:].encode("utf-8")

    assert _split(tree) == 0
    reassembled = tl.reassemble(original, root / "docs" / "tasks")

    assert reassembled.encode("utf-8") == expected, (
        "the split is not byte-lossless -- a migration that loses a byte is worse than a "
        "slow file"
    )
    assert len(expected) > 500, "the fixture must have a real region to test"


def test_split_writes_an_archive_of_the_original_file(tree):
    """The old log is kept verbatim for posterity, and nothing reads it.

    `docs/archive/TASKS-<date>.md` is the "keep the old log" half of the request: the
    migration MOVES evidence, it does not compress it, so the pre-migration bytes must exist
    somewhere a reader can still open.
    """
    root, original = tree
    assert _split(tree) == 0

    archives = sorted((root / "docs" / "archive").glob("TASKS-*.md"))
    assert len(archives) == 1, archives
    assert archives[0].read_text(encoding="utf-8") == original, (
        "the archive must be the pre-migration file, byte for byte"
    )


def test_every_card_number_present_before_is_present_after(tree):
    """<|place_holder_mm_span_0442|>(d): a COUNT of T-numbers, compared -- not "it looks fine".

    This is the criterion the brief calls out as the one that can fail silently: a malformed
    row or a nested table could be swallowed by a body that ends early, and the loss would be
    invisible in the file size. So the numbers are read twice -- once from the document, once
    from the parts on disk -- and the two sets are compared by value.
    """
    root, original = tree
    before = sorted(nr._section4_bodies(original))
    assert before == [0, 7, 9]

    assert _split(tree) == 0
    after = sorted(tl.card_numbers(root / "docs" / "tasks"))

    assert len(before) == len(after), (before, after)
    assert before == after, (before, after)


def test_split_refuses_a_duplicate_card_heading_rather_than_dropping_one(tree):
    """A refusal, not a merge: two `### T7` sections cannot become one file (§T116).

    One file per card is the whole point, so a duplicate number has no correct destination.
    Picking the first, or concatenating the two, would each silently lose or reorder evidence
    -- and the failure would be indistinguishable from a card that never existed. The tool
    refuses, names the number, and writes nothing.
    """
    root, _ = tree
    duplicate = _log(
        [(0, "First.\n"), (7, "Second.\n"), (7, "Second, again, with different words.\n")],
        sections=[(0, 5, "Cross-cutting workstreams")],
    )
    _write_tree(root, duplicate)

    assert tl.main(["--root", str(root), "--split"]) == 1
    assert not (root / "docs" / "tasks").exists(), "a refused split must write nothing"


def test_split_refuses_to_run_twice(tree):
    """The migration runs ONCE. A second run is a refusal, not a silent re-cut.

    Re-cutting would let a later `TASKS.md` edit (a hand-edited pointer, a stray heading)
    regenerate the archive over files somebody has since edited, which is how a migration
    turns into an unreviewable diff. Refusing keeps the one-shot property checkable.
    """
    root, _ = tree
    assert _split(tree) == 0
    first = _parts(root)
    assert tl.main(["--root", str(root), "--split"]) == 1
    assert _parts(root) == first, "a refused second run must not touch a single byte"


def test_verify_reports_zero_bytes_of_drift(tree):
    root, _ = tree
    assert _split(tree) == 0
    assert tl.main(["--root", str(root), "--verify"]) == 0


def test_verify_fails_loudly_on_one_byte_of_drift(tree):
    """`--verify` is the gate the migration is judged by, so it must be able to fail."""
    root, _ = tree
    assert _split(tree) == 0
    victim = root / "docs" / "tasks" / "T7.md"
    victim.write_bytes(victim.read_bytes().replace(b"The second card.", b"The seconD card."))

    assert tl.main(["--root", str(root), "--verify"]) == 1


# ---------------------------------------------------------------------------
# 2. The generator is byte-reproducible (§T76's rule, acceptance (c))
# ---------------------------------------------------------------------------
def test_index_twice_produces_no_diff(tree):
    """Two runs, one file, identical bytes -- an unstable generator reorders the archive.

    This is the pin the brief calls acceptance (c). It is not a formality: the index is
    derived from the card files, and the obvious implementation (iterate a `set`, or stamp
    the run time) produces a different order or a different byte string on every run. That
    makes `git blame` useless on the archive and turns every regeneration into a diff nobody
    can review.
    """
    root, _ = tree
    assert _split(tree) == 0

    assert tl.main(["--root", str(root), "--index"]) == 0
    first = (root / "docs" / "tasks" / "INDEX.md").read_bytes()
    assert tl.main(["--root", str(root), "--index"]) == 0
    assert (root / "docs" / "tasks" / "INDEX.md").read_bytes() == first


def test_the_index_names_every_card_exactly_once(tree):
    """No card orphaned, none listed twice -- the index is what a card greps.

    The failure this catches is the one that makes an index worse than the monolith: a card
    that is missing from it is invisible, and a card listed twice sends a reader to two
    conflicting lines.
    """
    root, _ = tree
    assert _split(tree) == 0
    assert tl.main(["--root", str(root), "--index"]) == 0

    text = (root / "docs" / "tasks" / "INDEX.md").read_text(encoding="utf-8")
    rows = [line for line in text.splitlines() if line.startswith("| T")]
    numbers = [line.split("|")[1].strip() for line in rows]

    assert numbers == ["T0", "T7", "T9"], numbers
    assert len(numbers) == len(set(numbers))


def test_the_index_carries_no_clock_and_no_git_sha(tree):
    """Reproducibility has a cause, and this is it: no input that moves by itself.

    A timestamp, a `HEAD` date or a commit SHA would each make *"running it twice produces no
    diff"* false through no change of input -- the exact defect §T76 measured when its
    *Sources read* section printed a git-derived count that drifted 64 -> 65 -> 66 across
    three regenerations of an unchanged tree.
    """
    root, _ = tree
    assert _split(tree) == 0
    assert tl.main(["--root", str(root), "--index"]) == 0

    text = (root / "docs" / "tasks" / "INDEX.md").read_text(encoding="utf-8")
    for forbidden in ("Generated on", "git sha", "HEAD", "UTC"):
        assert forbidden not in text, forbidden
    assert "generated" in text.lower(), "the header must still say it is generated"


# ---------------------------------------------------------------------------
# 3. TASKS.md keeps working -- the registry must FOLLOW the pointer (the trap)
# ---------------------------------------------------------------------------
def test_tasks_md_keeps_one_pointer_per_card_and_no_bodies(tree):
    """Acceptance (a): §4 is one heading + one pointer line per card, and the body is gone.

    The heading text is preserved **verbatim**, because that is the field the registry
    publishes as every card's one-line description; re-typing it is how a hundred summaries
    would silently change.
    """
    root, _ = tree
    assert _split(tree) == 0

    after = (root / "TASKS.md").read_text(encoding="utf-8")
    # Counted with the card-heading regex, not `after.count("### T")`: the §4 preamble keeps
    # its documented template, which literally contains `### T<n> — <title>`. That string is
    # not a card (the number is not a number), and `region_chunks` correctly does not treat it
    # as one -- which is why the count of real headings is the honest figure.
    assert len(re.findall(r"^###\s*T\d+\s*[—-]", after, re.M)) == 3
    assert "> **Moved by §T116.**" in after
    assert "It names a neighbour, §T7, in its prose." not in after, (
        "the card body must have MOVED, not been copied -- the whole point is the read cost"
    )
    for heading in ("### T0 — Card 0  ·  P1  ·  Done", "### T7 — Card 7  ·  P1  ·  Done"):
        assert heading in after, heading
    # The section divider between cards survives, in place, so the document still reads.
    assert "## 5. Cross-cutting workstreams" in after
    assert after.index("### T0") < after.index("## 5.") < after.index("### T7")


def test_the_registry_reads_the_moved_body_through_the_pointer(tree):
    """THE TRAP. A pointer the registry reads as an empty body blinds it in silence.

    After the move `TASKS.md` §4 holds a pointer where the body used to be. If the registry
    kept reading only `TASKS.md`, every finished card would report *all six closing headings
    missing* -- 105 new warnings, none of them true -- and `--check` would go from a useful
    yellow to noise. So the resolver must open the part file, and this test reads the SAME
    body both ways to prove the pointer is followed rather than obeyed.
    """
    root, _ = tree
    assert _split(tree) == 0

    doc = nr.read_tasks(str(root / "TASKS.md"))
    # T9's body carries all six headings; T7's carries none and claims DONE.
    assert nr.closing_analysis(doc, 9) == []
    assert len(nr.closing_analysis(doc, 7)) == 6, "the moved body must still be judged"
    # And the body really did move: the part file is where the words live now.
    assert "The third card." in (root / "docs" / "tasks" / "T9.md").read_text(encoding="utf-8")


def test_check_says_the_same_thing_before_and_after_the_move(tree):
    """ACCEPTANCE #1, as a test: identical failures, identical warnings, identical summary.

    Run on an empty board, so the finding is decided by `TASKS.md` alone -- which is the input
    at stake here. Before: two cards claim DONE, one of them has no closing analysis, so there
    is exactly one warning. After: the same one, with the same number. Anything else means the
    migration changed the registry's verdict, which the brief calls "worse than the size
    problem".
    """
    root, _ = tree
    before = nr.check(nr.read_tasks(str(root / "TASKS.md")), [])

    assert _split(tree) == 0
    after = nr.check(nr.read_tasks(str(root / "TASKS.md")), [])

    assert after.failures == before.failures == []
    assert after.notes == before.notes == []
    assert len(after.warnings) == len(before.warnings), (before.warnings, after.warnings)
    assert "T7" in after.warnings[0], after.warnings
    assert "T7" in before.warnings[0], before.warnings


def test_a_pointer_with_no_target_makes_check_exit_two(tree, capsys):
    """Silence is never a verdict: a dangling pointer must not answer "all clean".

    `TASKS.md` and `docs/` are both `.dockerignore`d, so an exported tree can hold one and not
    the other. A check that read the missing body as "no headings" would accuse every card; a
    check that read it as "nothing to judge" would answer `ok`. Both are lies, so the input is
    reported unreadable and the exit code is 2 -- exactly the rule `--check` already applies to
    an unreachable board.
    """
    root, _ = tree
    assert _split(tree) == 0
    (root / "docs" / "tasks" / "T7.md").unlink()

    assert tl.main(["--root", str(root), "--check"]) == 2
    captured = capsys.readouterr()
    assert "T7" in captured.err, captured.err


def test_the_prose_a_card_body_carried_is_still_read_after_the_move(tree):
    """Moving a body must not un-reserve a number that body was the only evidence for.

    `T0`'s body names `§T7` in prose, and that mention is a reservation (`CONTRIBUTING.md`
    §10: a hit anywhere is a claim). The registry scans prose to classify a number no other
    source names, so if the scan stopped at `TASKS.md` the number would quietly become free
    and the next card could take it. The scan therefore covers the moved bodies too.
    """
    root, _ = tree
    before = nr.read_tasks(str(root / "TASKS.md"))
    assert 7 in before.prose

    assert _split(tree) == 0
    after = nr.read_tasks(str(root / "TASKS.md"))
    assert 7 in after.prose, "the pointer must not hide the prose the body carried"
    assert after.prose[7] == before.prose[7], "and it must be the SAME line, not a re-typed one"


# ---------------------------------------------------------------------------
# 4. The CLI an agent uses instead of reading the file
# ---------------------------------------------------------------------------
def test_index_answers_whether_a_card_exists_without_reading_tasks_md(tree, capsys):
    """Acceptance (c): one line per card, from the index -- the read that replaces 1.4 MB.

    The whole card exists so an agent can run ONE command and learn *what cards exist and
    what each one is*. If answering that needed `TASKS.md`, nothing would have been gained.
    """
    root, _ = tree
    assert _split(tree) == 0
    capsys.readouterr()

    assert tl.main(["--root", str(root), "--list"]) == 0
    out = capsys.readouterr().out
    assert "T0" in out and "T7" in out and "T9" in out
    assert "### T0" not in out, "the list must be one line per card, not the bodies"


def test_show_prints_only_that_card(tree, capsys):
    """Acceptance (d): `--show T7` never leaks a neighbour's text.

    A card reading one neighbour is how the 300 KB happened; a `--show` that printed past the
    card's own end would rebuild the problem inside the tool that exists to remove it.
    """
    root, _ = tree
    assert _split(tree) == 0
    capsys.readouterr()

    assert tl.main(["--root", str(root), "--show", "T7"]) == 0
    out = capsys.readouterr().out
    assert "The second card." in out
    assert "The third card." not in out, "a neighbour's body must not be printed"
    assert "### T0" not in out


def test_show_says_so_for_an_unknown_number(tree, capsys):
    root, _ = tree
    assert _split(tree) == 0
    capsys.readouterr()

    assert tl.main(["--root", str(root), "--show", "T999"]) == 2
    assert "T999" in capsys.readouterr().err


def test_add_card_writes_one_file_and_one_pointer(tree):
    """Acceptance (e): a new card lands as a file + a heading + a pointer, and nothing else.

    This is the O(1) write the split is for. The §4 entry it produces must be *exactly* the
    shape `--split` produces, because the registry reads both through the same resolver -- a
    hand-written variant would be a second format, and a second format is the drift.
    """
    root, _ = tree
    assert _split(tree) == 0
    draft = root / "draft.md"
    draft.write_text(
        "### T12 — A new card  ·  P2  ·  open\n\nThe body of the new card.\n", encoding="utf-8"
    )

    assert tl.main(["--root", str(root), "--add-card", str(draft), "--number", "T12"]) == 0

    part = (root / "docs" / "tasks" / "T12.md").read_text(encoding="utf-8")
    assert "### T12 — A new card  ·  P2  ·  open" in part
    assert "The body of the new card." in part

    after = (root / "TASKS.md").read_text(encoding="utf-8")
    assert "### T12 — A new card  ·  P2  ·  open" in after
    assert "> **Moved by §T116.**" in after


def test_add_card_refuses_a_number_the_check_says_is_taken(tree, capsys):
    """Acceptance (e): the writer cannot invent a second claim on a number.

    The registry is the authority on what is claimed, so the writer asks it rather than
    keeping a second list -- a second list is the drift §T32/§T44 measured.
    """
    root, _ = tree
    assert _split(tree) == 0
    draft = root / "draft.md"
    draft.write_text("### T7 — A duplicate\n\nNope.\n", encoding="utf-8")
    before = (root / "docs" / "tasks" / "T7.md").read_text(encoding="utf-8")
    capsys.readouterr()

    assert tl.main(["--root", str(root), "--add-card", str(draft), "--number", "T7"]) == 1
    assert "T7" in capsys.readouterr().err
    assert (root / "docs" / "tasks" / "T7.md").read_text(encoding="utf-8") == before


def test_add_card_is_idempotent(tree):
    """Acceptance (e): running it twice leaves one file and one pointer.

    Idempotent, not "refuses the second time": a re-run after a fix to the draft is the normal
    case, and a tool that half-writes is how a §4 region gets two headings for one card.
    """
    root, _ = tree
    assert _split(tree) == 0
    draft = root / "draft.md"
    draft.write_text("### T12 — A new card\n\nBody.\n", encoding="utf-8")

    assert tl.main(["--root", str(root), "--add-card", str(draft), "--number", "T12"]) == 0
    once = (root / "TASKS.md").read_text(encoding="utf-8")
    part_once = (root / "docs" / "tasks" / "T12.md").read_text(encoding="utf-8")

    assert tl.main(["--root", str(root), "--add-card", str(draft), "--number", "T12"]) == 0
    assert (root / "TASKS.md").read_text(encoding="utf-8") == once
    assert (root / "docs" / "tasks" / "T12.md").read_text(encoding="utf-8") == part_once
    assert once.count("### T12") == 1


def test_the_index_stays_under_its_byte_budget(tree):
    """The one budget worth pinning: the index is a LOOKUP, not a copy of the archive.

    A ceiling on the index is what stops somebody "helpfully" inlining the bodies back into
    it. If a card ever needs more room, it is a `--show`, which is the whole design.
    """
    root, _ = tree
    assert _split(tree) == 0
    assert tl.main(["--root", str(root), "--index"]) == 0

    size = (root / "docs" / "tasks" / "INDEX.md").stat().st_size
    assert size < tl.INDEX_BYTE_BUDGET, f"{size} >= {tl.INDEX_BYTE_BUDGET}"
    assert tl.INDEX_BYTE_BUDGET <= 250_000, "the budget itself must keep the file small"


# ---------------------------------------------------------------------------
# 5. `reassemble` is the inverse, and it must not be able to lie
# ---------------------------------------------------------------------------
def test_reassemble_is_the_inverse_of_split(tree):
    """`reassemble` is what `--verify` compares, so it must rebuild from the PARTS alone.

    If it echoed the original document, a drifted part would still reassemble to the original
    and `--verify` would pass on a broken archive. So the original is used for *ordering* only
    -- and the second half of the test proves the parts really are the input: change one word
    in one part file and the reconstruction must change with it.
    """
    root, original = tree
    assert _split(tree) == 0

    rebuilt = tl.reassemble(original, root / "docs" / "tasks")
    assert rebuilt == original[original.find("## 4. Task cards"):]

    part = root / "docs" / "tasks" / "T0.md"
    part.write_text(part.read_text(encoding="utf-8").replace("The first card.", "XXXX."),
                    encoding="utf-8")
    assert tl.reassemble(original, root / "docs" / "tasks") != rebuilt


def test_the_section_dividers_are_written_as_their_own_part(tree):
    """The `## 5.` divider between T0 and T7 lives *inside* T0's slice, and it must survive.

    This is the loss the brief asks to be named. `_section4_bodies` slices from a `### T<n>`
    heading to the next one -- so a top-level `## 6.` heading that falls between two cards is
    part of the earlier card's body, and a naive splitter that ended a card at the next `^## `
    would move eight section headings and their tables out of the archive. Keeping the region
    as an ordered list of chunks, of which some are cards and some are dividers, is what makes
    that impossible.
    """
    root, _ = tree
    assert _split(tree) == 0

    sections = (root / "docs" / "tasks" / "_section-5.md").read_text(encoding="utf-8")
    assert "## 5. Cross-cutting workstreams" in sections
    assert "### T" not in sections, "a divider part must hold no card text"


def test_the_card_preamble_and_template_are_written_as_their_own_part(tree):
    """The §4 intro (and its card template) is not a card, so it cannot live in a card's file.

    Losing it would break the one thing §4 says about itself -- *"each card is intentionally
    self-contained so it can seed a fresh chat"* -- and the template it documents is the shape
    `--add-card` writes.
    """
    root, _ = tree
    assert _split(tree) == 0

    preamble = (root / "docs" / "tasks" / "_preamble.md").read_text(encoding="utf-8")
    assert preamble.startswith("## 4. Task cards")
    assert "Each card is intentionally self-contained" in preamble
    assert "### T<n> — <title>" in preamble, "the documented template must survive"
    assert "### T0 —" not in preamble