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

What this module pins, in five groups:

1. **The parser reads the four surfaces of `TASKS.md`** -- §3 rows (claimed), §2 + §4 (a
   merged card whose §3 row is missing is *not* free), and prose (a forward-reference).
2. **A card's number comes from its prompt**, and only from the `PRE-ASSIGNED NUMBER:` line;
   two cards on one number is a **duplicate**, and a card on a §3 number is a **collision**.
3. **A card whose id is written in `TASKS.md` is merged, not in flight** -- otherwise a board
   agent that has not tidied up would make this file claim a merged number is still open.
4. **The CLI's exit codes and reproducibility**, proved through `main()` because an exit
   code is the acceptance criterion, plus the report's shape (authority rule first).
5. **Delivery is judged by git, never by the board's column** (§T94). A card in `done`/`trash`
   is only *delivered* when `main` can prove it: a commit subject carrying `(T<n>)`, or a
   branch carrying `t<n>` that is an ancestor of `main`. The column, which said `done` for a
   card that produced **zero commits** (`723d2`, T93) and for one whose 1,038 lines sat
   uncommitted in a detached worktree (`d2465`, T85), is the thing that lied -- so it is never
   the input. The finding is a **warning keyed by number**, because a duplicate card closed in
   favour of its re-issue (`723d2` superseded by `85a79`) is a legitimate closure, and the
   tests below pin both sides: T93 warned when nothing merged, silent once the re-issue did.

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
def _tasks_text(section3=(), section2=(), section4=(), prose="", card_notes=None,
                card_bodies=None) -> str:
    """Build a `TASKS.md` with only the surfaces the parser reads.

    Deliberately minimal and shaped like the real file: the same `## 2`/`## 3`/`## 4`
    headings and the same `| T<n> |` / `| **P1** | **T<n>** |` / `### T<n> —` forms, so the
    regexes are exercised against the shape they actually meet.

    `card_bodies` is the §4 body of a card, verbatim -- the surface §T109's closing-analysis
    check reads. It is separate from `card_notes` (the board id) because a card can record the
    id and still have an empty body, and that is exactly the case the finding must catch.
    """
    rows3 = "\n".join(f"| T{n} | Task {n} | low | ships as {n} |" for n in section3)
    rows2 = "\n".join(f"| **P1** | **T{n}** | Ladder {n} | Grp | -- | -- |" for n in section2)
    card_notes = card_notes or {}
    card_bodies = card_bodies or {}
    cards4 = "\n".join(
        f"### T{n} — Card {n}  ·  P1  ·  Done  ·  follows §T0\n"
        + (f"\n{card_bodies[n]}\n" if n in card_bodies else "")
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


def _git(repo: Path, *args: str) -> str:
    """Run git in `repo` and return stdout, failing loudly rather than silently.

    Delivery is judged by `git merge-base --is-ancestor`, so the tests build **real
    repositories**: mocking git here would test the mock, and the whole finding is a claim
    about what git can prove.
    """
    import subprocess

    proc = subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True, text=True,
        env={
            "GIT_AUTHOR_NAME": "test", "GIT_AUTHOR_EMAIL": "test@example.invalid",
            "GIT_COMMITTER_NAME": "test", "GIT_COMMITTER_EMAIL": "test@example.invalid",
            "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null",
            "PATH": "/usr/local/bin:/usr/bin:/bin",
        },
    )
    assert proc.returncode == 0, f"git {' '.join(args)} failed: {proc.stderr}"
    return proc.stdout


@pytest.fixture()
def git_repo(tmp_path):
    """A throwaway repository whose default branch is **`main`**, and a commit on it.

    `git init -b main` rather than a rename, because the check compares against the ref
    literally named `main` -- the same name `read_delivery`'s default uses on the real tree.
    """
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.name", "test")
    _git(repo, "config", "user.email", "test@example.invalid")
    (repo / "README").write_text("base\n", encoding="utf-8")
    _git(repo, "add", "README")
    _git(repo, "commit", "-m", "chore: base (T0)")
    return repo


def _commit(repo: Path, subject: str, name: str = "f.txt", body: str = "") -> None:
    (repo / name).write_text(f"{subject}\n", encoding="utf-8")
    _git(repo, "add", name)
    args = ["commit", "-m", subject]
    if body:
        args += ["-m", body]
    _git(repo, *args)


def _warnings(result, needle: str) -> list:
    return [w for w in result.warnings if needle in w]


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


# ---------------------------------------------------------------------------
# 5b. The §3 row on a live card: allowed once the work is on `main` (§T107)
# ---------------------------------------------------------------------------
# The contradiction §T107 fixes. §T100's brief asked for a §2 row, a §3 row and a §4
# card, and writing the §3 row made `--check` fail:
#
#     FAIL collision: T100 has a row in TASKS.md §3 and is also claimed by `fdc1e`
#
# So the card shipped WITHOUT the row, and then the gate warned that the row was
# missing. `collisions()` treats ANY §3 row whose number a live card claims as a
# defect, and `claimed_without_a_row` treats a merged card with no §3 row as a defect
# -- and a card is live exactly *while* its §3 row would be written. Both rules were
# right and together they forbade the correct workflow. The resolution is keyed on
# **delivery** (git), not on the board's column, because the column cannot express
# "this card's work is on `main`" -- which is the only fact that makes the row a
# RECORD rather than a SECOND CLAIM. Measured a third time on 2026-11-26 *after* the
# board had closed the card, which is why a column-keyed exemption would be wrong:
# `done` still exposes the card to `collisions()`.
def test_a_section_three_row_is_not_a_collision_when_the_work_is_on_main(git_repo):
    """Acceptance (a): a delivered live card MAY have its §3 row; it is a note, not a failure."""
    # The work for T100 landed: `main` carries the §6 subject trailer.
    _commit(git_repo, "feat(brand-page): a row per platform and a scoped pull (T100)")

    doc = _parse(_tasks_text(section3=(100,)))          # the row the card's brief asked for
    cards = [_card("fdc1e", 100, column="in_progress")]  # and the card still live
    delivery = nr.read_delivery(str(git_repo))

    result = nr.check(doc, cards, delivery)
    assert result.failures == [], result.failures
    notes = [n for n in result.notes if "T100" in n]
    assert len(notes) == 1, result.notes
    assert "§3 row accepted" in notes[0], notes[0]
    assert "already on `main`" in notes[0], "the note must say which fact decided it"
    assert "record, not a second claim" in notes[0], notes[0]
    # The SHA is what makes the note checkable in one command, so it must be quoted.
    assert "`" in notes[0].split("already on `main`")[1], notes[0]


def test_a_section_three_row_is_still_a_collision_when_nothing_is_delivered(git_repo):
    """The control: the exemption must not swallow the real collision.

    Nothing on `main` carries `(T100)`, so the §3 row and the live card are two claims
    on one number and that is exactly what `collision` exists to catch.
    """
    _commit(git_repo, "chore: an unrelated change (T1)")   # some history, just not T100

    doc = _parse(_tasks_text(section3=(100,)))
    cards = [_card("fdc1e", 100, column="in_progress")]
    delivery = nr.read_delivery(str(git_repo))

    result = nr.check(doc, cards, delivery)
    assert any("collision: T100" in f and "fdc1e" in f for f in result.failures), result
    # No receipt either: the exemption is for DELIVERED work only, so an undelivered card
    # must not even be noted as accepted.
    assert result.notes == [], result.notes


def test_the_collision_exemption_is_keyed_on_git_not_on_the_column(git_repo):
    """Acceptance (c) / §T94's failure mode: a `done` card with NO merged commit stays a collision.

    This is the strongest form of the §T107 defect and the reason the exemption reads
    git instead of the column: the board says `done`, but nothing merged, so the §3 row
    is still a *second claim* and must still be reported. An exemption keyed on the
    column would launder it.
    """
    _commit(git_repo, "chore: an unrelated change (T1)")

    doc = _parse(_tasks_text(section3=(100,)))
    cards = [_card("fdc1e", 100, column="done")]   # the board closed it -- git did not
    delivery = nr.read_delivery(str(git_repo))

    assert delivery.delivered_by(100) == ""
    result = nr.check(doc, cards, delivery)
    assert any("collision: T100" in f for f in result.failures), result.failures
    assert result.notes == [], "a `done` card whose work never merged gets no receipt"


def test_the_section_three_gap_warning_says_when_the_row_may_be_written():
    """Acceptance (d): the gap warning names closure AND `main`, and drops the dead phrase.

    The old wording ended *"pre-existing; this tool is read-only and does not add the
    row"*, which never told an author WHEN the row became safe to add -- the whole
    reason §T100 could not finish its brief. It must read as an instruction.
    """
    doc = _parse(_tasks_text(section3=(1,), section2=(100,), section4=(100,)))
    gaps = _warnings(nr.check(doc, []), "§3 gap: T100")
    assert len(gaps) == 1, gaps
    warning = gaps[0]
    assert "closed" in warning, warning
    assert "on `main`" in warning or "on main" in warning, warning
    assert "pre-existing" not in warning, warning
    assert "does not add the row" not in warning, warning


def test_the_report_stays_byte_reproducible(git_repo):
    """Acceptance (f): the exemption adds a NOTE to `--check`, never an input to `--write`.

    The report is a snapshot of NUMBERS, not of findings: `render()` takes no `Delivery`,
    so the note `--check` prints for an accepted §3 row cannot reach the file; two renders
    of one tree stay byte-identical (§T76's pin, re-run with this card's rule in place).

    The test pins BOTH halves against the same inputs -- the note exists when the check
    has a delivery, and the rendered file carries no trace of it -- because a test that
    only compared two renders would pass on a tree where nothing had been added at all.
    """
    import inspect

    _commit(git_repo, "feat(brand-page): a row per platform and a scoped pull (T100)")
    delivery = nr.read_delivery(str(git_repo))
    doc = _parse(_tasks_text(section3=(100,), section2=(100,), section4=(100,)))
    cards = [_card("fdc1e", 100)]

    # Half 1: with the delivery, the check DOES produce the receipt.
    assert nr.check(doc, cards, delivery).notes, "the exemption must be reported, not silent"

    # Half 2: and the file carries nothing of it, twice.
    history = nr.History()
    first = nr.render(doc, cards, history, "d" * 12)
    assert nr.render(doc, cards, history, "d" * 12) == first
    assert "§3 row accepted" not in first, "the delivery note must stay out of the file"
    assert "record, not a second claim" not in first
    assert "delivery" not in inspect.signature(nr.render).parameters


# ---------------------------------------------------------------------------
# 5. Delivery: a CLOSED number whose work is not on `main` (§T94)
# ---------------------------------------------------------------------------
# The two live incidents these tests exist for, as the board reported them:
#   1. `723d2` (T93) reached `review` with **zero commits** -- its agent died on a tool
#      problem. Closing it dropped its dependency edges and the backlog read `DEPS: NONE`.
#   2. `d2465` (T85) reached `review` with **1,038 uncommitted lines** in a detached-HEAD
#      worktree. Closing it would have unblocked `T88`, which edits the same three files.
# In both cases `--check` printed `ok`, because it verified NUMBERS, not DELIVERY.
def test_a_closed_card_with_no_merged_commit_is_reported_not_delivered(git_repo):
    """Acceptance (a): the warning names the card id **and** the T-number."""
    doc = _parse(_tasks_text(section3=(1,)))
    cards = [_card("723d2", 93, column="trash")]
    delivery = nr.read_delivery(str(git_repo))
    result = nr.check(doc, cards, delivery)

    assert result.failures == [], "a missing delivery is a warning, never a hard failure"
    found = _warnings(result, "not delivered")
    assert len(found) == 1, result.warnings
    assert "`723d2`" in found[0], "the warning must name the CARD"
    assert "T93" in found[0], "the warning must name the NUMBER"
    assert "not an ancestor of `main`" in found[0] or "no commit subject" in found[0]
    assert nr.not_delivered(cards, delivery) == {93: cards}


def test_a_closed_card_whose_number_merged_is_not_reported(git_repo):
    """Acceptance (b), the supersede case: `723d2` closed empty, `85a79`'s merge covers T93.

    The re-issue commits on a branch that is merged into `main`; the original card produced
    nothing. Keyed by number, the number IS delivered, so there is nothing to warn about --
    and the deliberate supersede is not reported as a defect.
    """
    _git(git_repo, "checkout", "-b", "feat/t93-feed-watchlist")
    _commit(git_repo, "fix(feed): the saved filter is a server query (T93)")
    _git(git_repo, "checkout", "main")
    _git(git_repo, "merge", "--no-ff", "-m", "merge feat/t93: three feed controls (T93)",
         "feat/t93-feed-watchlist")

    doc = _parse(_tasks_text(section3=(1,)))
    cards = [_card("723d2", 93, column="trash"), _card("85a79", 93, column="trash")]
    delivery = nr.read_delivery(str(git_repo))

    assert delivery.delivered_by(93) == "both", "subject AND branch should both prove it"
    assert nr.not_delivered(cards, delivery) == {}
    assert _warnings(nr.check(doc, cards, delivery), "not delivered") == []


def test_a_card_still_in_progress_is_not_judged(git_repo):
    """Acceptance (c): only CLOSED cards are examined -- an open card has not failed yet.

    `dc8a0` is this card at the moment it is written: in `in_progress`, nothing merged. If
    the check judged open cards it would fire on every card ever created.
    """
    doc = _parse(_tasks_text(section3=(1,)))
    delivery = nr.read_delivery(str(git_repo))
    for column in ("backlog", "in_progress", "review"):
        cards = [_card("dc8a0", 94, column=column)]
        assert nr.not_delivered(cards, delivery) == {}, column
        assert _warnings(nr.check(doc, cards, delivery), "not delivered") == [], column


def test_delivery_is_read_from_git_not_from_the_column(git_repo):
    """Acceptance (d): the column says `done`, git says nothing merged -- git wins.

    Two cards on **one number**, both closed: one with a merged commit, one with none. The
    number is delivered (so nothing is reported); then the same column-only card on a number
    with no commit at all IS reported. The column is identical in both halves, which is the
    proof that it is not the input.
    """
    _commit(git_repo, "feat(brands): a brand can be pulled by hand (T85)")

    # Half 1: closed in `done`, and `main` carries the work -- nothing to say.
    clean = [_card("d2465", 85, column="done")]
    assert nr.not_delivered(clean, nr.read_delivery(str(git_repo))) == {}

    # Half 2: closed in `done` too, and `main` carries nothing for T86 -- reported, although
    # the column is *exactly as green* as it was in half 1.
    dirty = [_card("d2465", 86, column="done")]
    reported = nr.not_delivered(dirty, nr.read_delivery(str(git_repo)))
    assert list(reported) == [86]
    assert [c.id for c in reported[86]] == ["d2465"]


def test_a_branch_that_never_merged_is_not_delivery(git_repo):
    """The second incident's shape: the commits exist, on a branch that never reached `main`.

    `merge-base --is-ancestor` exits 1 for it -- which is the test the card names -- so the
    branch is kept in `unmerged` and the warning says the work exists and did not land, rather
    than the weaker "no commit anywhere".
    """
    _git(git_repo, "checkout", "-b", "feat/t85-brand-pull-now")
    _commit(git_repo, "feat(brands): a brand can be pulled by hand (T85)")
    _git(git_repo, "checkout", "main")

    delivery = nr.read_delivery(str(git_repo))
    assert delivery.delivered_by(85) == ""
    assert delivery.unmerged[85] == ["feat/t85-brand-pull-now"]
    assert not delivery.branches.get(85)

    doc = _parse(_tasks_text(section3=(1,)))
    found = _warnings(nr.check(doc, [_card("d2465", 85, column="trash")], delivery),
                      "not delivered")
    assert len(found) == 1
    assert "`feat/t85-brand-pull-now`" in found[0]
    assert "not an ancestor of `main`" in found[0]


def test_delivery_is_proved_by_the_subject_trailer_alone(git_repo):
    """Proof 1 firing on its own: a squashed commit, no branch left behind.

    `CONTRIBUTING.md` §6 requires `(T<n>)` at the end of the subject, and a `--squash` merge
    leaves no branch to ask about -- so the trailer is the only proof available. It must be
    enough on its own, and the report must say which proof fired.
    """
    _commit(git_repo, "test(tools): the delivered check (T94)")
    delivery = nr.read_delivery(str(git_repo))
    assert delivery.delivered_by(94) == "commit"
    assert delivery.subjects[94].endswith("(T94)")

    cards = [_card("dc8a0", 94, column="done")]
    assert nr.not_delivered(cards, delivery) == {}
    doc = _parse(_tasks_text(section3=(1,)))
    assert _warnings(nr.check(doc, cards, delivery), "not delivered") == []


def test_a_scope_that_looks_like_a_number_is_not_a_delivery(git_repo):
    """`fix(t93): …` is a SCOPE, not the §6 trailer -- and a number in a BODY is not either.

    This is why delivery parses only `(T<n>)` in parentheses instead of reusing `_NUMBER`,
    which reads any `T<n>` token: a conventional-commit scope is not a claim that the card
    landed, and treating it as one would make this check blind in exactly the direction it
    exists to catch.
    """
    _commit(git_repo, "fix(t93): a scope that is not a trailer",
            body="TASKS.md §3 row for T94 is quoted in this body, and is not a delivery.")
    delivery = nr.read_delivery(str(git_repo))
    assert delivery.delivered_by(93) == ""
    assert delivery.delivered_by(94) == ""


def test_an_unreadable_git_reports_nothing_rather_than_accusing():
    """`read_delivery` on a tree with no git is unreadable, and `not_delivered` stays silent.

    The same rule as `--check` exiting 2 instead of 0 when it cannot see the board: a check
    that cannot see its input must not answer. The pytest image has no `.git` (it is
    `.dockerignore`d), so this is the shape every closure would otherwise be accused in.
    """
    delivery = nr.read_delivery("/nonexistent-path-for-the-delivery-test")
    assert delivery.readable is False
    assert delivery.numbers == set()
    cards = [_card("723d2", 93, column="trash")]
    assert nr.not_delivered(cards, delivery) == {}
    assert _warnings(nr.check(_parse(_tasks_text(section3=(1,))), cards, delivery),
                      "not delivered") == []


def test_check_without_a_delivery_still_reports_the_three_number_findings():
    """Back-compatible: `check(doc, cards)` keeps the duplicate/collision/§3-gap behaviour.

    The `--write` path calls `check` with no delivery (a live closure list cannot be
    reproduced byte for byte), and every existing test calls it that way -- so the default has
    to be "delivery unproven, say nothing", not "delivery unproven, warn".
    """
    cards = [_card("c655a", 74), _card("55970", 74, column="backlog")]
    doc = _parse(_tasks_text(section3=(1,), section2=(34,), section4=(34,)))
    result = nr.check(doc, cards)
    assert any("duplicate in-flight number: T74" in f for f in result.failures)
    assert any("§3 gap: T34" in w for w in result.warnings)
    assert _warnings(result, "not delivered") == []


def test_the_cli_judges_a_closed_card_through_the_from_json_seam(git_repo, capsys):
    """Acceptance (a) end to end: `--check --from-json` warns on stderr and still exits 0.

    The board is a fixture (the `--from-json` seam the suite already uses) and the git tree is
    a real repository, which is exactly the split the real invocation has: a snapshot stand-in
    for the runtime, and the checkout for the proof.
    """
    (git_repo / "TASKS.md").write_text(_tasks_text(section3=(9,)), encoding="utf-8")
    board = git_repo / "board.json"
    board.write_text(_board([_card("723d2", 93, column="trash")]), encoding="utf-8")

    code = nr.main(["--root", str(git_repo), "--from-json", str(board), "--check"])
    captured = capsys.readouterr()
    assert code == 0, "a delivery warning must never fail the gate"
    assert "WARN not delivered: T93" in captured.err
    assert "`723d2`" in captured.err
    assert "1 not delivered" in captured.out


def test_write_does_not_read_delivery_so_the_report_stays_reproducible():
    """`--write` must not gain an input that changes without `TASKS.md` changing.

    A closed-card set moves every time somebody closes a card, so baking it into the generated
    file would break *"running it twice produces no diff"* for reasons unrelated to the
    registry -- the same defect the history count had. `render` therefore takes no `Delivery`,
    and this pins the signature so it cannot quietly gain one.
    """
    import inspect

    assert "delivery" not in inspect.signature(nr.render).parameters
    assert "delivery" in inspect.signature(nr.check).parameters


# ---------------------------------------------------------------------------
# 6. The closing analysis: a card is not closed until its §4 entry says what it MEANT (§T109)
# ---------------------------------------------------------------------------
# §T101 wrote a six-heading closing report into `.clinerules` and `CONTRIBUTING.md` §7, and it
# was **prose**: nothing checked it. A card could ship a §4 *Evidence* table (which IS checked,
# by `not-delivered`) and a closing message reading "done, see above", and nobody learned until
# a human read the thread.
#
# WHERE THE CHECK LOOKS, AND WHY THERE. A Kanban card's closing message is not stored anywhere
# this repo can read: `kanban task list --column done` returns
# `autoReviewEnabled, autoReviewMode, baseRef, column, createdAt, id, prompt, session,
# startInWorktree, updatedAt` and `session` is `{"state", "agentId", "pid", ...}` -- state, not
# content. There is no field to read, so a check on the message would be a check that always
# passes, which is worse than none. `.clinerules`' *This is a message, not a commit* already
# rules out pasting the report into `TASKS.md` twice, so the durable half is §4's *Evidence*
# table (`CONTRIBUTING.md` §5) and the six headings sit inside that entry. That is what these
# tests read: the number's own §4 section, never the transcript.
#
# THE RULE IS FOR SECTIONS THAT CLAIM COMPLETION. Every §4 entry ends in an *Out of scope* line,
# so "this section is non-empty" is true of every card ever written and would enforce nothing.
# A section that says it is DONE, CLOSED, FIXED or SHIPPED is making the claim the report
# exists to back, so that is the set judged. Unmarked planning sections are silent, exactly as
# an open card is silent to `not-delivered`.
_CLOSING_HEADINGS = (
    "WHAT WAS WRONG",
    "WHAT SOLVED IT",
    "WHAT I SHOULD LEARN",
    "CAN WE CLOSE THE CARD",
    "WHAT I NEED FROM YOU",
    "DO WE NEED A FOLLOW-UP",
)


def _closing_report() -> str:
    """A §4 body carrying all six headings, in order -- the shape the finding must accept."""
    return "\n".join(
        f"**{index}. {heading}** -- answered in one sentence.\n"
        for index, heading in enumerate(_CLOSING_HEADINGS, start=1)
    )


def _landed_report() -> str:
    """The §4 body of a card that recorded an *Evidence* table and stopped there.

    This is the exact defect: a DONE card whose durable half is a table of gate counts and
    probe output, with nothing that answers the owner's four questions (§T101's finding).
    """
    return (
        "> **Status 2026-11-27 — DONE.**\n\n"
        "| # | Criterion | Evidence |\n"
        "| --- | --- | --- |\n"
        "| (a) | the gate | `850 passed, 12 skipped` |\n\n"
        "**Out of scope.** Nothing else changed.\n"
    )


def test_a_card_whose_task_entry_carries_the_six_headings_is_not_reported():
    """This is the CONTROL, and on its own it proves nothing -- say what does.

    Alone it is green on the parent commit too (the parent reports nothing at all, so every test
    asserting "not reported" passes there). What makes it evidence is the RED test beside it:
    `test_a_card_whose_task_entry_is_empty_or_heading_less_is_reported_by_id` fires on the same
    code path with a §4 body that lacks the headings, and the two differ in exactly one input.
    A control that stayed green *after* the fix while the defect test went red is the pair that
    proves the check discriminates; the control alone only proves it is not a constant.
    """
    doc = _parse(_tasks_text(
        section3=(109,), section4=(109,),
        card_bodies={109: f"> **Status 2026-11-27 — DONE.**\n\n{_closing_report()}\n"},
    ))
    cards = [_card("0d239", 109, column="trash")]

    assert nr.closing_analysis(doc, 109) == []
    assert _warnings(nr.check(doc, cards), "closing analysis") == []


def test_a_card_whose_task_entry_is_empty_or_heading_less_is_reported_by_id():
    """Acceptance (a): an entry with no analysis is reported, and the warning NAMES the card.

    Both halves are the same defect -- a section that claims DONE and answers nothing, and a
    section that claims DONE and carries only an *Evidence* table -- because a table of gate
    counts is evidence for the reviewer, not an explanation for the owner.
    """
    empty = _parse(_tasks_text(
        section3=(109,), section4=(109,),
        card_bodies={109: "> **Status 2026-11-27 — DONE.**\n"},
    ))
    assert nr.closing_analysis(empty, 109) == list(_CLOSING_HEADINGS)

    table_only = _parse(_tasks_text(
        section3=(109,), section4=(109,), card_bodies={109: _landed_report()},
    ))
    missing = nr.closing_analysis(table_only, 109)
    assert missing == list(_CLOSING_HEADINGS), missing

    found = _warnings(nr.check(table_only, []), "closing analysis")
    assert len(found) == 1, found
    assert "T109" in found[0], "the warning must name the NUMBER"
    assert "WHAT WAS WRONG" in found[0], "the warning must say what is missing"


def test_a_card_missing_one_heading_alone_is_reported():
    """Six headings means six: a name in prose does not satisfy a heading (§T109).

    The almost-right card is the interesting one. A report that answers five questions is not a
    report, and a check that matched on the whole section text would be satisfied by a document
    that merely *describes* the six headings -- which is exactly what §T109's own §4 entry does
    while explaining them. So each heading must be **bold at the start of a line**, the shape
    `.clinerules` mandates, and dropping any one of the six must fail.
    """
    for dropped in _CLOSING_HEADINGS:
        body = "\n".join(
            f"**{index}. {heading}** -- answered.\n"
            for index, heading in enumerate(
                [h for h in _CLOSING_HEADINGS if h != dropped], start=1)
        )
        doc = _parse(_tasks_text(
            section3=(109,), section4=(109,),
            card_bodies={109: f"> **Status 2026-11-27 — DONE.**\n\n{body}"},
        ))
        assert nr.closing_analysis(doc, 109) == [dropped], dropped

    # ... and a section that merely NAMES the headings in a sentence is not a report.
    prose_only = _parse(_tasks_text(
        section3=(109,), section4=(109,),
        card_bodies={109: "> **Status 2026-11-27 — DONE.**\n\nThe six are WHAT WAS WRONG, "
                           "WHAT SOLVED IT, WHAT I SHOULD LEARN, CAN WE CLOSE THE CARD, WHAT I "
                           "NEED FROM YOU, DO WE NEED A FOLLOW-UP. See above.\n"},
    ))
    assert nr.closing_analysis(prose_only, 109) == list(_CLOSING_HEADINGS)


def test_a_closed_card_with_no_closing_analysis_is_still_reported():
    """Acceptance (c), no laundering: closing the card must not silence the finding.

    `not-delivered` is silent for a card whose work merged, so a DELIVERED card is the case this
    must survive -- the board says `done`, git proves the merge, and the §4 entry still says
    nothing about what it meant. A finding keyed on the column would be laundered by the very
    act it exists to police, which is §T94's defect repeated on a different axis. The finished
    card beside it is the control: same column, same delivery, one heading set apart.
    """
    doc = _parse(_tasks_text(
        section3=(108, 109), section4=(108, 109),
        card_bodies={
            108: f"> **Status 2026-11-30 — DONE.**\n\n{_closing_report()}\n",
            109: "> **Status 2026-11-30 — DONE.**\n\nShipped and merged.\n",
        },
    ))
    cards = [_card("b7cb0", 108, column="done"), _card("0d239", 109, column="done")]

    reported = set(nr.missing_closing_analysis(doc, cards))
    assert reported == {109}, reported
    warnings = _warnings(nr.check(doc, cards), "closing analysis")
    assert len(warnings) == 1, warnings
    assert "T109" in warnings[0] and "T108" not in warnings[0]


def test_the_cli_warns_and_still_exits_zero_on_a_missing_closing_analysis(tree, capsys):
    """Acceptance (d): the severity of `not-delivered`, and the exit code is unchanged.

    A warning, not a failure, for the same reason §T94's is one: this finding fires on cards
    that predate the rule -- T100, T102, T107 and T108 all close on an *Evidence* table today --
    so a hard exit would fail every invocation until somebody rewrote ~five `TASKS.md` entries
    by hand, and a gate that is always red is a gate that gets switched off. The card id lives
    in the fixture board, so the warning has to name the NUMBER to be actionable.
    """
    root, _, board = tree
    # The two cards are NOT given §3 rows: a closed card with a §3 row and no merged commit is
    # §T107's collision, which is a FAILURE and would make this test fail for the other reason.
    (root / "TASKS.md").write_text(
        _tasks_text(section4=(108, 109),
                    card_bodies={108: _closing_report(), 109: _landed_report()}),
        encoding="utf-8",
    )
    board.write_text(_board([_card("b7cb0", 108, column="done"),
                             _card("0d239", 109, column="done")]), encoding="utf-8")

    assert _run(tree, "--check") == 0, "a missing closing analysis must never fail the gate"
    captured = capsys.readouterr()
    assert "WARN closing analysis: T109" in captured.err, captured.err
    assert "WARN closing analysis: T108" not in captured.err, captured.err


def test_write_twice_produces_no_diff_with_the_new_finding_in_place(tree):
    """§T76's byte-reproducibility pin, re-run: the finding must not reach the generated file.

    `docs/number-registry.md` is a snapshot of NUMBERS. This finding is about a document whose
    closed-card set moves every time somebody closes a card, so embedding it would break
    *"running it twice produces no diff"* for a reason unrelated to the registry -- the same
    defect the history count had (`test_the_report_has_no_count_that_moves_with_the_commit_
    history`). This test only says "still reproducible"; the test that says "and the finding is
    real on the same tree" is the RED one above, which is what stops this one from being
    satisfied by a check that does nothing.
    """
    import inspect

    root, _, _ = tree
    assert "closing_analysis" not in inspect.signature(nr.render).parameters

    assert _run(tree, "--write") == 0
    first = (root / "docs" / "number-registry.md").read_bytes()
    assert _run(tree, "--write") == 0
    assert (root / "docs" / "number-registry.md").read_bytes() == first
    # The *warning line* must not be in the file (`closing analysis: T<n> ...`); the prose that
    # documents the finding may be, exactly as the `not-delivered` prose is.
    assert b"closing analysis: T" not in first, "findings belong to --check, not to the report"


def test_the_real_tasks_md_answers_the_closing_analysis_question_for_any_number(real_doc):
    """The seam a person uses: ask about one card by number, get the missing headings back.

    `closing_analysis(doc, n)` is the whole answer -- no board, no git, no transcript -- which is
    what makes the finding standalone (`--check` calls it, and a reader can call it too). §T101
    is the one real card on the tree whose §4 entry carried the six headings at the time this
    was written, so it is the number this test can assert is clean; the rest is asserted as a
    *shape* rather than a snapshot, because reporting the current backlog here would fail the
    gate the day somebody closes a card (the same trap `test_this_card_took_t76_...` documents).
    """
    assert nr.closing_analysis(real_doc, 101) == [], "§T101 wrote the six headings; it stays clean"

    # Every number the real document has a §4 card for answers with a list, and that list is
    # always a subset of the six, in order -- never `None`, never an arbitrary string.
    for number in list(real_doc.section4)[:20]:
        missing = nr.closing_analysis(real_doc, number)
        assert isinstance(missing, list), number
        assert set(missing) <= set(_CLOSING_HEADINGS), number
        assert missing == [h for h in _CLOSING_HEADINGS if h in missing], number
