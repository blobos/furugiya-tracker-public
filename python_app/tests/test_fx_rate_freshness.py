"""One rule, one number: the server's threshold and the two client thresholds are the same
(TASKS.md §T123).

The report was *"Also it's ways saying stale, so why isn't it updating? need new card?"*. The
cause was three constants that each meant "how old may a rate be before we stop trusting it",
written down separately, in two languages:

| # | constant | file | job |
| --- | --- | --- | --- |
| 1 | `FX_AGING_WITHIN_SECONDS` | `src/utils/fxFreshness.ts` | the **display**: amber -> red |
| 2 | `RATE_STALE_AFTER_SECONDS` | `src/utils/exchangeRate.ts` | the client's **re-fetch** trigger |
| 3 | `FX_STALE_AFTER_SECONDS` | `python_app/database.py` | this file's `stale:` field |

(3) is imported here, so it is the real value. (1) and (2) are **parsed out of the TypeScript**
and evaluated with `ast`, which is what makes this a mechanical check of the cross-language
equality rather than a hardcoded `36000` three times.

**Why the split between this file and `src/utils/fxRateFreshness.test.ts`.** Neither Docker stage
contains both trees: `docker build --target check` copies `src/` only and the `test` stage copies
`python_app/` only. So each gate closes the half of the comparison it can see, and every test
below that needs `src/` **skips with that reason** -- and running the case from the repo root
(both trees present) checks all three constants against each other in one place, which is the
strongest form of the check this repo can run.

Run from the repo root: `docker build --target test -t furugiya-test . && docker run --rm furugiya-test`
"""
import ast
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

import database

# `python_app/tests/` -> `python_app/` -> the repo root, where `src/` lives (absent in the image).
REPO_ROOT = Path(__file__).resolve().parents[2]
SRC_UTILS = REPO_ROOT / "src" / "utils"


def _read_ts(name: str) -> str:
    """One file under `src/utils/`, or skip with the reason it cannot be read."""
    path = SRC_UTILS / name
    if not path.is_file():
        pytest.skip(
            f"`src/utils/{name}` is not in this tree (the pytest image copies `python_app/` only); "
            f"the tsx case `src/utils/fxRateFreshness.test.ts` covers the client half"
        )
    return path.read_text(encoding="utf-8")


def _ts_seconds_constant(source: str, name: str) -> int:
    """Evaluate `export const <name> = 10 * 60 * 60;` from TypeScript source.

    Only digits, `*`, `+` and parentheses are accepted, so this reads an arithmetic literal and
    cannot execute anything else. It is deliberately NOT a search for `36000`: a value written as
    `6 * 60 * 60` has to be caught too, because that is exactly how the three drifted apart.
    """
    match = re.search(rf"(?:export\s+)?const\s+{name}\s*=\s*([0-9*+()\s]+);", source)
    assert match, f"`{name}` is not declared as an arithmetic literal -- cannot check its value"
    expression = match.group(1).strip()
    assert re.fullmatch(r"[0-9*+()\s]+", expression), f"unsupported expression {expression!r}"
    tree = ast.parse(expression, mode="eval")
    for node in ast.walk(tree):
        assert isinstance(node, (ast.Expression, ast.BinOp, ast.Constant, ast.Add, ast.Mult)), (
            f"unsupported node {type(node).__name__} in {expression!r}"
        )
        if isinstance(node, ast.Constant):
            assert isinstance(node.value, int), f"non-integer literal in {expression!r}"
    return int(eval(compile(tree, "<ts-constant>", "eval")))  # noqa: S307 -- ast-validated above


# ---------------------------------------------------------------------------
# test_the_three_thresholds_are_one_number
# ---------------------------------------------------------------------------


def test_the_server_threshold_is_ten_hours():
    """The owner's answer, 2026-12-03: *"b1, a) set both to 10 then"* -- TEN hours, not twelve."""
    assert database.FX_STALE_AFTER_SECONDS == 10 * 60 * 60, database.FX_STALE_AFTER_SECONDS


def test_the_client_thresholds_are_the_same_number_as_the_server():
    """**The invariant this card exists to leave behind.**

    Read the three real declarations, one from each file, and assert they are equal. This is the
    check that fails the day somebody moves one and not the others -- which is how the display
    rule, the re-fetch rule and the server's verdict came to disagree in the first place.
    """
    display = _ts_seconds_constant(_read_ts("fxFreshness.ts"), "FX_AGING_WITHIN_SECONDS")
    refetch = _ts_seconds_constant(_read_ts("exchangeRate.ts"), "RATE_STALE_AFTER_SECONDS")
    server = database.FX_STALE_AFTER_SECONDS

    assert display == refetch == server, (
        "the three thresholds disagree: FX_AGING_WITHIN_SECONDS="
        f"{display}, RATE_STALE_AFTER_SECONDS={refetch}, FX_STALE_AFTER_SECONDS={server}"
    )
    assert display == 10 * 60 * 60, display


def test_the_live_window_is_still_fifteen_minutes():
    """`FX_FRESH_WITHIN_SECONDS` is OUT OF SCOPE, and that is a decision, not an oversight.

    The owner asked about *stale*. Widening the "live" window to ten hours would make the word
    cover most of a working day -- a larger claim he did not make -- and it would leave no amber
    band at all.
    """
    live = _ts_seconds_constant(_read_ts("fxFreshness.ts"), "FX_FRESH_WITHIN_SECONDS")
    display = _ts_seconds_constant(_read_ts("fxFreshness.ts"), "FX_AGING_WITHIN_SECONDS")
    assert live == 15 * 60, live
    assert live < display, "the live band must stay INSIDE the aging band, or amber disappears"


def test_the_server_uses_its_constant_where_it_decides_stale():
    """Reading a number out of a file is only evidence if that number is the one in force."""
    source = Path(database.__file__).read_text(encoding="utf-8")
    assert re.search(r"age\s*>\s*FX_STALE_AFTER_SECONDS", source), (
        "`get_exchange_rate_status()` no longer compares the age against FX_STALE_AFTER_SECONDS"
    )


# ---------------------------------------------------------------------------
# The server's half of the boundary, measured through the real status function
# ---------------------------------------------------------------------------


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


def _backdate_stored_rate(seconds: int) -> None:
    """Move the stored rate's timestamp into the past by `seconds`, keeping its value.

    **The `value` column, not `updated_at`.** `get_exchange_rate_status()` ages the rate from
    `app_settings['jpy_hkd_rate_updated']`'s *value* (`_age_seconds(stored.get("_updated"))`), and
    that value is the naive-UTC fetch stamp `store_exchange_rate()` wrote. An `UPDATE ... SET
    updated_at = ...` moves the row's own bookkeeping column and leaves the age at **0** — which is
    exactly how the first cut of this helper made six cases fail with `assert 0 >= 35940`.
    """
    stamp = (datetime.now(UTC) - timedelta(seconds=int(seconds))).strftime("%Y-%m-%d %H:%M:%S")
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE app_settings SET value = ? WHERE key = 'jpy_hkd_rate_updated'",
            (stamp,),
        )


@pytest.mark.parametrize(
    ("age_seconds", "expected"),
    [
        (4 * 60 * 60, False),
        (5 * 60 * 60, False),
        (5 * 60 * 60 + 59 * 60, False),
        (9 * 60 * 60 + 59 * 60, False),
        (10 * 60 * 60, False),
        (10 * 60 * 60 + 60, True),
    ],
)
def test_the_server_calls_a_rate_stale_only_after_the_window(temp_db, age_seconds, expected):
    """`stale:` flips where the badge goes red -- two views of one number, on one age.

    The report was a 4 h 47 m rate the UI called red while the API said `stale: false`. A
    5-hour-old and a 9 h 59 m rate must both stay `stale: False`; 10 h 01 m must be `True`.
    """
    database.store_exchange_rate("HKD", 0.048854, "open.er-api")
    _backdate_stored_rate(age_seconds)

    status = database.get_exchange_rate_status("HKD")
    assert status["rate"] == pytest.approx(0.048854)
    assert status["stale"] is expected, status
    assert status["age_seconds"] >= age_seconds, status


def test_a_rate_with_no_timestamp_is_still_stale(temp_db):
    """Unknown is not fresh, and this card changes nothing about that rule (§T57)."""
    database.store_exchange_rate("HKD", 0.048854, "open.er-api")
    with database.get_connection() as conn:
        conn.execute("DELETE FROM app_settings WHERE key = 'jpy_hkd_rate_updated'")

    assert database.get_exchange_rate_status("HKD")["stale"] is True


def test_a_never_fetched_currency_is_fallback_not_a_stale_rate(temp_db):
    """A different sentence: *this currency has never been fetched*, not *the rate went stale*.

    Measured on the live dashboard 2026-12-03 (`target=USD`). Its wording stays distinct here and
    its own repair is out of scope for this card.
    """
    status = database.get_exchange_rate_status("USD")
    assert status["source"] == "fallback"
    assert status["rate_known"] is False
    assert status["updated_at"] is None
    assert status["age_seconds"] is None
    assert status["error"] == "no rate has been stored yet"


def test_a_failed_refresh_keeps_the_rate_and_its_true_age(temp_db):
    """A rejected refresh never becomes an optimistic blank (§T22: a failed answer is not one)."""
    database.store_exchange_rate("HKD", 0.048854, "open.er-api")
    _backdate_stored_rate(5 * 60 * 60)
    before = database.get_exchange_rate_status("HKD")

    database.record_exchange_rate_failure("HKD", "offline")

    after = database.get_exchange_rate_status("HKD")
    assert after["rate"] == pytest.approx(before["rate"])
    assert after["updated_at"] == before["updated_at"]
    assert after["age_seconds"] >= 5 * 60 * 60
    assert "offline" in (after["error"] or "")