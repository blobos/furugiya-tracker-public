"""The T-number registry: claimed vs in flight, and the collisions it must catch (§T76).

`TASKS.md` §3 is the registry and is only correct for **merged** cards. Everything a card
writes before it merges -- its §3 row, its §2 row, its §4 card, and the pre-assigned number
in its Kanban prompt -- lives on that card's branch and on the board, invisible to every
other worktree. That cost three things, measured on the board:

* `T74` and `T75` each existed **twice** (`c655a` vs `55970`, `5c7b1` vs `55765`), because
  two agents read the same §3 and each took the same next number;
* `T69` and `T70` were re-issued after their cards closed as Done with **zero** commits, and
  neither had a row, a branch or a commit -- so nothing recorded that the number was still
  the same work;
* `§T72` forward-references `§T70`, which had no row at all, so a reader could not tell a
  *reserved* number from a *claimed* one.

What this module pins, in four groups:

1. **The parser reads the four surfaces of `TASKS.md`** -- §3 rows (claimed), §2 + §4 (a
   merged card whose §3 row is missing is *not* free), and prose (a forward-reference).
2. **A card's number comes from its prompt**, and only from the `PRE-ASSIGNED NUMBER:` line;
   two cards on one number is a **duplicate**, and a card on a §3 number is a **collision**.
3. **A card whose id is written in `TASKS.md` is merged, not in flight** -- otherwise a board
   agent that has not tidied up would make this file claim a merged number is still open.
4. **The CLI's exit codes and reproducibility**, proved through `main()` because an exit
   code is the acceptance criterion, plus the report's shape (authority rule first).

No network, no board: every test that needs cards supplies them as fixtures, which is the
`--from-json` seam the CLI exposes for exactly this reason. The tests that read the real tree
read `TASKS.md` and `git` only, and write nothing.
"""
import json
import sys
from pathlib import Path

import pytest

# `python_app/tests/` is not a package, so import the tool by path, as
# `test_belt_search_retired.py` does.
TOOLS_DIR = Path(__file__).resolve().parents[1] / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import number_registry as nr  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[2]


# ---------------------------------------------------------------------------
# Fixtures -- a synthetic TASKS.md and a synthetic board
# ---------------------------------------------------------------------------
def _tasks_text(section3=(), section2=(), section4=(), prose="", card_notes=None) -> str:
    """Build a `TASKS.md` with only the surfaces the parser reads.

    Deliberately minimal and shaped like the real file: the same `## 2`/`## 3`/`## 4`
    headings and the same `| T<n> |` / `| **P1** | **T<n>** |` / `### T<n> —` forms, so the
    regexes are exercised against the shape they actually meet.
    """
    rows3 = "\n".join(f"| T{n} | Task {n} | low | ships as {n} |" for n in section3)
    rows2 = "\n".join(f"| **P1** | **T{n}** | Ladder {n} | Grp | -- | -- |" for n in section2)
    card_notes = card_notes or {}
    cards4 = "\n".join(
        f"### T{n} — Card {n}  ·  P1  ·  Done  ·  follows §T0\n"
        + (f"\nShipped under Kanban `{card_notes[n]}`.\n" if n in card_notes else "")
        for n in section4
    )
    return (
        "# TASKS\n\n"
        "## 2. Priority ladder\n\n"
        "| Priority | ID | Task | Group | Depends on | Reports fixed |\n"
        "| --- | --- | --- | --- | --- | --- |\n"
        f"{rows2}\n\n"
        "## 3. Task index\n\n"
        "| ID | Title | Severity | Ships as |\n"
        "| --- | --- | --- | --- |\n"
        f"{rows3}\n\n"
        f"{prose}\n\n"
        "## 4. Task cards\n\n"
        f"{cards4}"
    )


def _card(card_id: str, number=None, column="in_progress", prompt=None) -> nr.BoardCard:
    if prompt is None:
        prompt = f"TASK TYPE: BACKEND (python_app/x.py). PRE-ASSIGNED NUMBER: T{number}.\n\nDo the thing."
    return nr.BoardCard(card_id, column, prompt)


def _board(cards) -> str:
    """Serialise cards the way `kanban task list --column X` does, for `--from-json`."""
    return json.dumps({"ok": True, "tasks": [
        {"id": c.id, "column": c.column, "prompt": c.prompt} for c in cards
    ]})


def _parse(text: str) -> nr.TasksDoc:
    return nr.parse_tasks(text)


# ---------------------------------------------------------------------------
# 1. The parser: claimed comes from §3, and a §2+§4 card with no §3 row is NOT free
# ---------------------------------------------------------------------------
def test_section_three_rows_are_the_claimed_set():
    doc = _parse(_tasks_text(section3=(5, 6, 9)))
    assert doc.section3.keys() == {5, 6, 9}
    assert doc.claimed == {5, 6, 9}


def test_a_merged_card_with_no_section_three_row_is_claimed_not_free():
    # T34/T35's real shape: a §2 row and a §4 card, and §3 never got a row. Calling this
    # free is how a duplicate is born, so it must be claimed *and* flagged.
    doc = _parse(_tasks_text(section3=(1,), section2=(34, 35), section4=(34, 35)))
    assert doc.claimed == {1}
    assert doc.claimed_without_a_row == {34, 35}
    entry = {e.number: e for e in nr.classify(doc, [])}[34]
    assert entry.status == nr.CLAIMED
    assert "MISSING" in entry.tasks_row


def test_a_section_two_row_alone_is_not_a_merge():
    # §2 is a planning table and also names numbers that became other cards, so §2 alone
    # must not promote a number to claimed -- only §2 **and** §4 together do.
    doc = _parse(_tasks_text(section3=(1,), section2=(77,), section4=()))
    assert doc.claimed_without_a_row == set()
    assert 77 not in doc.claimed


def test_prose_names_a_reserved_number():
    doc = _parse(_tasks_text(section3=(1,), prose="> All three are worthwhile (§T88 candidates)."))
    assert 88 in doc.prose
    entry = {e.number: e for e in nr.classify(doc, [])}[88]
    assert entry.status == nr.RESERVED


def test_a_number_inside_a_code_fence_is_still_a_reservation():
    # CONTRIBUTING §10: "a hit means the number is taken -- even if the hit is not a card".
    # Fence tracking was removed because these documents open a fence without closing it in
    # the same block, which inverted the state and swallowed live prose such as the `T60`
    # note inside §T62's number block.
    text = _tasks_text(section3=(1,), prose="```bash\n# the next card is T99, do not take it\n```")
    doc = _parse(text)
    assert 99 in doc.prose


def test_a_dotted_sub_number_does_not_claim_its_parent():
    # `T13.4` is a split-out item, not a claim on T13 and not a claim on T4.
    doc = _parse(_tasks_text(section3=(1,), prose="> 13.4 was folded into §T17 and never issued."))
    assert 13 not in doc.prose


def test_a_number_no_source_names_is_free():
    doc = _parse(_tasks_text(section3=(1, 2)))
    entries = {e.number: e for e in nr.classify(doc, [])}
    assert entries[2].status == nr.CLAIMED
    assert 3 not in entries  # no evidence at all, so no row is invented for it


# ---------------------------------------------------------------------------
# 2. The board: pre-assigned numbers, duplicates and collisions
# ---------------------------------------------------------------------------
def test_a_cards_number_comes_from_its_preassigned_line():
    card = nr.BoardCard("abc12", "in_progress",
                        "TASK TYPE: DOCS. PRE-ASSIGNED NUMBER: T76 (if taken, take the next free).")
    assert card.numbers == [76]


def test_a_prompt_without_the_line_pre_assigns_nothing():
    # The cards older than T69 carry no PRE-ASSIGNED line; they must not be guessed at.
    card = nr.BoardCard("old01", "backlog", "TASK TYPE: FRONTEND. Do the old thing.")
    assert card.numbers == []


def test_one_card_naming_one_number_twice_yields_one_number():
    card = nr.BoardCard("dup01", "backlog",
                        "PRE-ASSIGNED NUMBER: T73.\n...\nPRE-ASSIGNED NUMBER: T73. Check §3.")
    assert card.numbers == [73]


def test_two_cards_on_one_number_are_a_duplicate():
    # The T74/T75 failure, exactly: two cards, one number, one closed by hand afterwards.
    cards = [_card("c655a", 74), _card("55970", 74, column="backlog")]
    doc = _parse(_tasks_text(section3=(1,)))
    result = nr.check(doc, cards)
    assert any("duplicate in-flight number: T74" in f and "c655a" in f and "55970" in f
               for f in result.failures), result


def test_a_card_on_a_section_three_number_is_a_collision():
    cards = [_card("new01", 9)]
    doc = _parse(_tasks_text(section3=(9,)))
    result = nr.check(doc, cards)
    assert any("collision: T9" in f and "new01" in f for f in result.failures), result


def test_a_card_whose_id_is_recorded_is_merged_not_in_flight():
    # A board agent that never tidied up leaves a merged card live. The id inside the §4 card
    # for number 9 is the record that card 9 landed, so it is neither in flight nor a collision.
    text = _tasks_text(section3=(9,), section4=(9,), card_notes={9: "merged1"})
    doc = _parse(text)
    cards = [_card("merged1", 9)]
    assert nr.recorded_board_ids(doc, cards) == {"merged1"}
    assert nr.check(doc, cards).failures == []
    entry = {e.number: e for e in nr.classify(doc, cards)}[9]
    assert entry.status == nr.CLAIMED and "recorded" in entry.note


def test_an_unrecorded_live_card_is_in_flight_with_its_column():
    cards = [_card("live1", 70, column="backlog")]
    doc = _parse(_tasks_text(section3=(1,)))
    entry = {e.number: e for e in nr.classify(doc, cards)}[70]
    assert entry.status == nr.IN_FLIGHT
    assert "live1" in entry.kanban and "backlog" in entry.kanban
    assert entry.tasks_row == "lands as §3 T70"


def test_a_section_three_gap_is_a_warning_not_a_failure():
    # T34/T35 are real and pre-existing. They must be visible, and they must not stop a card
    # whose own numbers are clean -- this tool is read-only and does not add §3 rows.
    doc = _parse(_tasks_text(section3=(1,), section2=(34,), section4=(34,)))
    result = nr.check(doc, [])
    assert result.failures == []
    assert any("§3 gap: T34" in w for w in result.warnings)


def test_a_non_claim_note_makes_a_documented_number_free():
    # T50/T60 are the only prose mentions proved to record NON-use, and each carries the
    # sentence that proves it; every other prose mention stays reserved.
    doc = _parse(_tasks_text(section3=(1,), prose="> **`T60`** is free."))
    entries = {e.number: e for e in nr.classify(doc, [])}
    assert entries[60].status == nr.FREE
    assert "free and unclaimed" in entries[60].note


# ---------------------------------------------------------------------------
# 3. The CLI: exit codes, the --from-json seam, and reproducibility
# ---------------------------------------------------------------------------
@pytest.fixture()
def tree(tmp_path):
    """A throwaway repo root holding a `TASKS.md` and a board snapshot."""
    (tmp_path / "docs").mkdir()
    tasks = tmp_path / "TASKS.md"
    tasks.write_text(_tasks_text(section3=(9,)), encoding="utf-8")
    board = tmp_path / "board.json"
    board.write_text(_board([_card("live1", 70)]), encoding="utf-8")
    return tmp_path, tasks, board


def _run(tree_paths, *args) -> int:
    root, _, board = tree_paths
    return nr.main(["--root", str(root), "--from-json", str(board), *args])


def test_cli_check_exits_zero_on_a_clean_tree(tree):
    assert _run(tree, "--check") == 0


def test_cli_check_exits_one_on_a_duplicate(tree):
    root, _, board = tree
    board.write_text(_board([_card("a1", 74), _card("b2", 74)]), encoding="utf-8")
    assert _run(tree, "--check") == 1


def test_cli_check_exits_one_on_a_collision(tree):
    root, _, board = tree
    board.write_text(_board([_card("c3", 9)]), encoding="utf-8")
    assert _run(tree, "--check") == 1


def test_cli_check_exits_two_when_it_cannot_read_the_board(tree):
    # A check that cannot see the board must never answer "free", so this is 2, not 0.
    root, _, board = tree
    board.unlink()
    assert _run(tree, "--check") == 2


def test_cli_check_exits_two_without_tasks_md(tree):
    root, _, board = tree
    (root / "TASKS.md").unlink()
    assert _run(tree, "--check") == 2


def test_write_twice_produces_no_diff(tree):
    # Acceptance (b). The provenance line is a content digest, so an unchanged input cannot
    # change the output -- a clock or HEAD's date would break this through no real change.
    root, _, _ = tree
    assert _run(tree, "--write") == 0
    first = (root / "docs" / "number-registry.md").read_bytes()
    assert _run(tree, "--write") == 0
    assert (root / "docs" / "number-registry.md").read_bytes() == first


def test_the_report_states_the_authority_rule_first(tree):
    # Acceptance (a): the rule has to be at the top, not buried under the tables.
    root, _, _ = tree
    _run(tree, "--write")
    lines = (root / "docs" / "number-registry.md").read_text(encoding="utf-8").splitlines()
    assert lines[0].startswith("# T-number registry")
    assert "authoritative for a CLAIMED number" in lines[2]
    assert "authoritative for an IN-FLIGHT number" in lines[2]


def test_the_report_lists_all_four_statuses(tree):
    root, _, _ = tree
    _run(tree, "--write")
    text = (root / "docs" / "number-registry.md").read_text(encoding="utf-8")
    for status in (nr.CLAIMED, nr.IN_FLIGHT, nr.RESERVED, nr.FREE):
        assert f"**{status}**" in text, status


def test_a_header_only_board_snapshot_is_accepted(tree):
    # `kanban task list` returns {"ok", "workspacePath", "column", "tasks", ...}; the reader
    # must not require any key beyond `tasks`.
    root, _, board = tree
    board.write_text(json.dumps({"ok": True}), encoding="utf-8")
    assert _run(tree, "--check") == 0


def test_two_cards_quoting_the_same_request_get_different_summaries(tree):
    # T73 and T74 are halves of one split and quote the same USER REQUEST, so a summary that
    # cannot tell them apart is useless in the column whose job is to say *which* card it is.
    root, _, board = tree
    same = "TASK TYPE: BACKEND. PRE-ASSIGNED NUMBER: T%d.\n\nUSER REQUEST (2026-11-17)\n\n" \
           "i need an interface to add/remove brands"
    board.write_text(_board([
        _card("api01", prompt=same % 73),
        _card("ui002", prompt=same % 74 + "\n\nThe original T74 was list + add + edit + delete."),
    ]), encoding="utf-8")
    _run(tree, "--write")
    text = (root / "docs" / "number-registry.md").read_text(encoding="utf-8")
    rows = [line for line in text.splitlines() if line.startswith("| **T7")]
    assert len(rows) == 2, rows
    assert rows[0].split("|")[4].strip() != rows[1].split("|")[4].strip(), rows


# ---------------------------------------------------------------------------
# 4. Against the real repository -- read-only, and this card's own number is T76
# ---------------------------------------------------------------------------
def _real_tasks_path() -> Path:
    """`TASKS.md` in this tree, or skip.

    `TASKS.md` is **in `.dockerignore`** (line 31), so it is absent from the pytest image and
    present in a checkout. The tests below are about the real document, so on the image they
    skip with that reason rather than fail -- and the fixture-based tests above carry the
    behaviour, which is why the suite is not weaker inside the gate.
    """
    path = REPO_ROOT / "TASKS.md"
    if not path.exists():
        pytest.skip("TASKS.md is not in this tree (.dockerignore excludes it from the image)")
    return path


@pytest.fixture(scope="module")
def real_doc():
    return nr.read_tasks(str(_real_tasks_path()))


def test_the_real_tasks_md_parses_and_has_claimed_rows(real_doc):
    assert len(real_doc.section3) >= 50, "the real §3 should carry the merged catalogue"
    assert 0 in real_doc.section3 and 72 in real_doc.section3


def test_this_card_took_t76_and_tasks_md_carries_its_row(real_doc):
    """`T76` was free when the branch was cut and is **claimed** once the card is closed.

    This is deliberately not "`76 not in section3`": that is true on the branch and false on
    every tree the card has merged into, so it would pass in the gate and fail the moment the
    work landed -- an assertion about the branch, not about the code. What is durable is the
    pair the authority rule promises: §3 has the row, and the §4 card records this card's own
    board id (`edf32`), which is what makes `--check` read it as claimed-and-recorded rather
    than as a collision with a live card.
    """
    assert 76 in real_doc.section3, "T76 must have a §3 row once the card is closed"
    assert "registry" in real_doc.section3[76].lower()
    assert real_doc.records_card(76, "edf32"), "the §4 card must name the board card it landed"


def test_the_section_three_gap_is_closed(real_doc):
    """`T34`/`T35` were a §3 gap; §T77 wrote their rows, so the registry has no hole.

    This assertion used to read `real_doc.claimed_without_a_row == {34, 35}` and was a
    deliberate snapshot of a known defect: both cards merged with a §2 row and a §4 card and
    §3 never got a row, which is why `--check` warned on every run. §T77 wrote those two rows
    — recording numbers that already belonged to those cards, not re-allocating them — so the
    expectation is now the empty set. Flipping it is the whole point of that card, not a
    weakening of this test: the parser rule it used to rely on is still pinned by
    `test_a_merged_card_with_no_section_three_row_is_claimed_not_free`, which builds its own
    `§2 + §4, no §3` fixture and must keep proving the gap is `claimed`, never `free`.
    """
    # Recorded in the card so a future reader can re-check the claim in one line.
    assert real_doc.claimed_without_a_row == set()
    assert nr.check(real_doc, []).failures == []
    assert not [w for w in nr.check(real_doc, []).warnings if "§3 gap" in w]


def test_a_merged_neighbour_is_claimed_with_its_section_three_row(real_doc):
    # T72 is the card this one follows; if §3 ever stops carrying it, the parse is wrong.
    entries = {e.number: e for e in nr.classify(real_doc, [])}
    assert entries[72].status == nr.CLAIMED
    assert entries[72].tasks_row == "§3"


def test_read_history_survives_a_tree_with_no_git(real_doc):
    # `read_history` shells out to git; on an exported copy it must return an empty History
    # rather than raise, because `--write` is meant to work outside a checkout.
    history = nr.read_history(str(REPO_ROOT))
    assert isinstance(history, nr.History)
    empty = nr.read_history("/nonexistent-path-for-the-registry-test")
    assert empty.branches == {}
    assert empty.subjects == {}
    assert empty.on_main == set()


def test_the_real_report_reproduces_the_committed_file(real_doc):
    """Acceptance (b) on the real tree: regenerate and compare to what is committed.

    This is the strongest form of the claim, so it needs all three inputs -- `TASKS.md`, the
    board and git. Inside the image `TASKS.md` is absent (`.dockerignore`) and there is no
    Kanban runtime, so it skips with that reason; the two `--write`-twice tests above prove
    reproducibility without any of the three, and the host run of
    `python3 scripts/number-registry.py --write && git diff --exit-code docs/` is the gate
    that this test stands in for.
    """
    committed = REPO_ROOT / "docs" / "number-registry.md"
    if not committed.exists():
        pytest.skip("docs/ is not in this tree (.dockerignore excludes it from the image)")
    try:
        cards = nr.read_board(str(REPO_ROOT))
    except RuntimeError as exc:
        pytest.skip(f"no Kanban board in this environment: {exc}")

    regenerated = nr.render(real_doc, cards, nr.read_history(str(REPO_ROOT)),
                            nr.tasks_digest(str(REPO_ROOT / "TASKS.md")))
    assert regenerated == committed.read_text(encoding="utf-8"), (
        "docs/number-registry.md is stale -- run `python3 scripts/number-registry.py --write`"
    )


def test_another_cards_prose_does_not_record_a_card():
    """The join must be scoped to the number's own §4 card, not the whole document.

    This is a regression test for a real defect found while writing this card: the first
    implementation searched all of `TASKS.md` for a board id, and this card's own evidence
    table *cites* `78faa`, `55970`, `c655a` as examples -- so `T69`, `T70`, `T74` and `T75`
    were reclassified from in-flight to reserved by the very evidence that proved they were
    still open. An id named anywhere but its own card must not count.
    """
    text = _tasks_text(
        section3=(1,),
        section4=(1,),
        card_notes={1: "real01"},
        prose="> T2 was shipped under `cited9`, and `cited9` is not T1's card.",
    )
    doc = _parse(text)
    # A card claiming T9 whose id is only cited in T1's prose is NOT recorded.
    assert nr.recorded_board_ids(doc, [_card("cited9", 9)]) == set()
    # The card whose own §4 section names it IS recorded.
    assert nr.recorded_board_ids(doc, [_card("real01", 1)]) == {"real01"}


def test_the_report_has_no_count_that_moves_with_the_commit_history():
    """A rendered count the repo's own commits move cannot be reproduced (acceptance (b)).

    This is a regression test for a real defect: the *Sources read* section printed how many
    numbers `git log --all` names by subject, and the commit that writes the file names one
    more -- so three regenerations of an otherwise unchanged tree disagreed (64, then 65,
    then 66) and `--write` could never reach a fixed point. Git is still *read* to classify a
    reserved number; what must not appear is a figure derived from history.
    """
    # Both numbers are already CLAIMED, which is the case that must be stable: one more commit
    # naming a claimed number cannot change its status, so nothing in the report may move. (A
    # commit naming a brand-new number *should* add a reserved row -- that is real information,
    # not a drifting figure, and it is covered by the parser tests.)
    doc = _parse(_tasks_text(section3=(1, 2)))
    history = nr.History(
        branches={1: ["feat/t1-a"]},
        subjects={2: ["x (T2)"]},
        on_main=set(),
    )
    first = nr.render(doc, [], history, "d" * 12)
    history.subjects[2] = ["y (T2)", "z (T2)"]
    history.branches[1] = ["feat/t1-a", "feat/t1-b"]
    assert nr.render(doc, [], history, "d" * 12) == first
