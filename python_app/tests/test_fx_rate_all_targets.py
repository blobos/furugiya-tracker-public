"""One request, seven writes: a sweep stores a rate for **every** currency the app offers
(TASKS.md §T126).

The report was card I, whose headline was *"six of the seven convertible currencies have never
been fetched"*. Re-measured on 2026-12-08 the truth was **four of seven** — USD and KRW had been
fetched by §T123's per-currency refresh control, so the set of currencies with a stored rate was a
**side effect of clicking**, not a policy, and it would drift. The defect underneath had not moved:
`worker.run_scan()` called `update_exchange_rate("HKD")` — one currency, every sweep, forever.

**Why this is a loop and not seven fetches.** `update_exchange_rate(target)` fetches the payload and
reads its one target out of it. Calling it once per currency would turn one pull into seven HTTP
requests. The provider's payload already carries all of them (measured 2026-12-08: **166 rates** in
one `latest/JPY` body) and `parse_exchange_payload(payload, target)` already takes a target, so the
honest shape is **one request, seven writes** — which is what the count below asserts.

The count is the point of case 1: not "the rows look right" but **`answer.calls == 1`**. A shape
assertion would pass with seven requests.

No network: `urllib.request.urlopen` is replaced by a stub that answers with one real-shaped payload
or raises, exactly as `tests/test_exchange_rate_refresh.py` does.

Run from the repo root: `docker build --target test -t furugiya-test . && docker run --rm furugiya-test`
"""
import asyncio
import json
import re
import urllib.error
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

import database
import worker

# `python_app/tests/` -> `python_app/` -> the repo root, where `src/` lives (absent in the image).
REPO_ROOT = Path(__file__).resolve().parents[2]
CURRENCY_PAIRS_TS = REPO_ROOT / "src" / "utils" / "currencyPairs.ts"

# One real `latest/JPY` body, trimmed to the seven targets (rates measured 2026-12-08).
PAYLOAD = {
    "result": "success",
    "base_code": "JPY",
    "rates": {
        "JPY": 1.0,
        "HKD": 0.048854,
        "USD": 0.006236,
        "EUR": 0.00574,
        "GBP": 0.004799,
        "CNY": 0.041607,
        "KRW": 8.185861,
        "TWD": 0.205568,
    },
}


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Point the whole database layer at a per-test SQLite file."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.fixture(autouse=True)
def _release_scan_lock():
    """A failing test must never leak the global scan lock into the next one."""
    worker.IS_SCAN_RUNNING = False
    yield
    worker.IS_SCAN_RUNNING = False


class _Answer:
    """`urllib.request.urlopen` stand-in: returns a JPY payload, or raises. **Counts its calls.**"""

    def __init__(self, payload=None, error: Exception = None):
        self.payload = payload
        self.error = error
        self.calls = 0

    def __call__(self, request, timeout=None):
        self.calls += 1
        if self.error is not None:
            raise self.error
        body = json.dumps(self.payload).encode("utf-8")

        class _Response:
            def read(self_inner):
                return body

            def __enter__(self_inner):
                return self_inner

            def __exit__(self_inner, *exc_info):
                return False

        return _Response()


def _stub_fetch(monkeypatch, payload=None, error: Exception = None) -> _Answer:
    answer = _Answer(payload=payload, error=error)
    monkeypatch.setattr("urllib.request.urlopen", answer)
    return answer


class ExplodingBrowser:
    """Stands in for BrowserManager: fails the moment a scan opens the browser.

    Keeps the pull path under test (`run_scan` up to the FX refresh, which happens *before* the
    browser) while making sure no scraper or Chromium runs.
    """

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        raise RuntimeError("browser exploded")

    async def __aexit__(self, *exc_info):
        return False


def _rate_rows() -> dict:
    """The seven **value** rows — one per target — and nothing else.

    The companion rows (`_updated`, `_source`, `_pair`, `_error`) are per-target too, so a query
    that just asked for `jpy_hkd_rate%` would answer four times per currency. This asks for the
    number itself, which is the row the feed's conversion reads.
    """
    with database.get_connection() as conn:
        rows = conn.execute(
            "SELECT key, value FROM app_settings "
            "WHERE key LIKE 'jpy_hkd_rate%' "
            "AND key NOT LIKE '%\\_updated' ESCAPE '\\' "
            "AND key NOT LIKE '%\\_source' ESCAPE '\\' "
            "AND key NOT LIKE '%\\_pair' ESCAPE '\\' "
            "AND key NOT LIKE '%\\_error' ESCAPE '\\'"
        ).fetchall()
    return {row["key"]: row["value"] for row in rows}


def _backdate_all(seconds: int) -> None:
    """Age every stored pair so a kept rate is visibly kept (its stamp must not move)."""
    old = (datetime.now(UTC) - timedelta(seconds=seconds)).strftime("%Y-%m-%d %H:%M:%S")
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE app_settings SET value = ?, updated_at = ? "
            "WHERE key LIKE 'jpy_hkd_rate%\\_updated' ESCAPE '\\'",
            (old, old),
        )
        conn.execute(
            "UPDATE app_settings SET updated_at = ? "
            "WHERE key LIKE 'jpy_hkd_rate%' AND key NOT LIKE '%\\_%' ESCAPE '\\'",
            (old,),
        )


# ---------------------------------------------------------------------------
# test_one_sweep_makes_one_request_and_writes_every_target
# ---------------------------------------------------------------------------


def test_one_sweep_makes_one_request_and_writes_every_target(temp_db, monkeypatch):
    """**The card, in one case.** One `run_scan()` sweep -> ONE HTTP request -> seven stored pairs.

    The count is asserted, not the shape: seven requests would satisfy every row-level claim here
    while defeating the card's whole point (`update_exchange_rate()`'s docstring says it runs on
    every pull, so seven requests per pull is the defect the card exists to prevent).
    """
    monkeypatch.setattr(worker, "BrowserManager", ExplodingBrowser)
    answer = _stub_fetch(monkeypatch, payload=PAYLOAD)

    result = asyncio.run(worker.run_scan(platform_filter="mercari"))
    # The browser still fails -- this card must not change scan behaviour -- but the rates were
    # stored *before* it, which is what "every pull" has meant since §T57.
    assert result["status"] == "failed", result

    assert answer.calls == 1, f"one sweep must make ONE source request, made {answer.calls}"

    stored = _rate_rows()
    assert len(stored) == 7, f"expected one value row per target, got {sorted(stored)}"
    for target in database.FX_TARGET_CURRENCIES:
        key = database.fx_key(target)
        assert key in stored, f"no stored rate row for {target} ({key}): {sorted(stored)}"
        assert float(stored[key]) == pytest.approx(PAYLOAD["rates"][target]), target
        status = database.get_exchange_rate_status(target)
        assert status["rate_known"] is True, status
        assert status["source"] == "open.er-api", status
        assert status["stale"] is False, status


def test_the_target_list_is_the_client_s_currency_list():
    """The backend's list of pairs is the client's list of **targets**. One drift, no silence.

    `TARGET_CURRENCY_OPTIONS` (`src/utils/currencyPairs.ts`) is what the menu's currency dropdown
    offers, so it is what a user can pick and therefore what must have a stored rate. The two trees
    share no module, so the list is written twice -- and this case is what stops the copies walking
    apart (§T126 measured **four** of seven answering `rate_known: false`, which is what a silently
    missing pair looks like from the outside).

    The TypeScript half is **parsed out of the real file**, the technique §T123's suite established,
    rather than restated here as a literal. `docker build --target test` copies `python_app/` only,
    so when `src/` is absent this case SKIPS with that reason instead of pretending to pass.
    """
    if not CURRENCY_PAIRS_TS.is_file():
        pytest.skip(
            "`src/utils/currencyPairs.ts` is not in this tree (the pytest image copies "
            "`python_app/` only); `src/utils/fxRateFreshness.test.ts` closes the same comparison "
            "from the other side"
        )
    source = CURRENCY_PAIRS_TS.read_text(encoding="utf-8")
    match = re.search(
        r"export const TARGET_CURRENCY_OPTIONS\s*:\s*Currency\[\]\s*=\s*CURRENCY_OPTIONS\.filter",
        source,
    )
    assert match, (
        "`TARGET_CURRENCY_OPTIONS` is no longer `CURRENCY_OPTIONS.filter(...)` -- this comparison "
        "cannot read the client's target list"
    )
    options = re.search(
        r"export const CURRENCY_OPTIONS\s*:\s*Currency\[\]\s*=\s*\[([^\]]*)\]", source
    )
    assert options, "`CURRENCY_OPTIONS` is not declared as a literal list any more"
    client = [item.strip().strip("'\"") for item in options.group(1).split(",") if item.strip()]
    client_targets = [code for code in client if code != "JPY"]
    assert client_targets == list(database.FX_TARGET_CURRENCIES), (
        "the backend's target list and the client's differ: "
        f"python={list(database.FX_TARGET_CURRENCIES)} ts={client_targets}"
    )


# ---------------------------------------------------------------------------
# The failure paths, which must keep every stored rate
# ---------------------------------------------------------------------------


def test_a_failed_fetch_keeps_every_stored_rate_and_records_why(temp_db, monkeypatch):
    """An unreachable source keeps all seven numbers **and their timestamps**, and says why.

    This is §T57's rule carried to seven rows: a failed pull is not an answer, so nothing is
    substituted and nothing looks freshly fetched. It is also the case that makes the feed's
    labelling owe its honesty to `rate_known` rather than to "today's fetch worked".
    """
    for target in database.FX_TARGET_CURRENCIES:
        database.store_exchange_rate(target, PAYLOAD["rates"][target], "open.er-api")
    _backdate_all(3 * 24 * 60 * 60)
    before = _rate_rows()

    answer = _stub_fetch(monkeypatch, error=urllib.error.URLError("Name or service not known"))
    kept = database.update_exchange_rates()

    assert answer.calls == 1, f"a failed sweep must still make ONE request, made {answer.calls}"
    assert _rate_rows() == before, "a failed fetch must not move any stored number"
    assert len(kept) == 7, sorted(kept)
    for target in database.FX_TARGET_CURRENCIES:
        assert kept[target] == pytest.approx(PAYLOAD["rates"][target]), target
        status = database.get_exchange_rate_status(target)
        assert status["rate_known"] is True, status
        assert status["updated_at"] is not None, status
        assert status["stale"] is True, status
        assert "URLError" in (status["error"] or ""), status


def test_one_bad_target_does_not_stop_the_other_six(temp_db, monkeypatch):
    """A payload missing one target updates the other six and records the seventh's own reason.

    The pre-§T57 reader turned a missing key into the hardcoded constant. The rule here is the
    honest version of that: the targets the payload *can* answer for are stored, the one it cannot
    keeps its last known number, and its own `_error` row says which currency went unanswered --
    so the feed's per-currency label is still true.
    """
    database.store_exchange_rate("TWD", 0.205568, "open.er-api")
    _backdate_all(3 * 24 * 60 * 60)
    twd_before = database.get_exchange_rate_status("TWD")

    payload = {"rates": dict(PAYLOAD["rates"])}
    del payload["rates"]["TWD"]
    _stub_fetch(monkeypatch, payload=payload)

    database.update_exchange_rates()

    twd = database.get_exchange_rate_status("TWD")
    assert twd["rate"] == pytest.approx(0.205568), "the kept number must not be replaced"
    assert twd["updated_at"] == twd_before["updated_at"], "nor re-stamped"
    assert "TWD" in (twd["error"] or ""), twd
    for target in ("HKD", "USD", "EUR", "GBP", "CNY", "KRW"):
        status = database.get_exchange_rate_status(target)
        assert status["rate_known"] is True, status
        assert status["stale"] is False, status
        assert status["rate"] == pytest.approx(PAYLOAD["rates"][target]), target


def test_a_pair_the_payload_cannot_believe_is_its_own_failure(temp_db, monkeypatch):
    """An out-of-band number is rejected per target, exactly as `update_exchange_rate()` rejects it."""
    database.store_exchange_rate("KRW", 8.185861, "open.er-api")
    payload = {"rates": dict(PAYLOAD["rates"], KRW=0.000001)}  # outside KRW's band
    _stub_fetch(monkeypatch, payload=payload)

    database.update_exchange_rates()

    krw = database.get_exchange_rate_status("KRW")
    assert krw["rate"] == pytest.approx(8.185861), krw
    assert krw["error"], "the rejection is recorded, not swallowed"
    assert database.get_exchange_rate_status("HKD")["rate"] == pytest.approx(0.048854)


def test_the_single_currency_pull_is_unchanged(temp_db, monkeypatch):
    """`update_exchange_rate(target)` still fetches on its own -- §T123's refresh control needs it.

    The menu's refresh button sends `force_refresh=true`, which calls this function for ONE
    currency. It must not have been rewritten into a seven-target sweep: that would make one click
    on one currency's refresh write six rows the user did not ask about.
    """
    answer = _stub_fetch(monkeypatch, payload=PAYLOAD)
    rate = database.update_exchange_rate("EUR")

    assert rate == pytest.approx(0.00574)
    assert answer.calls == 1
    stored = _rate_rows()
    assert list(stored) == [database.fx_key("EUR")], sorted(stored)


def test_the_worker_calls_the_sweep_helper_once(temp_db, monkeypatch):
    """The worker's sweep calls the one helper, once -- the wiring, not just the helper.

    The helper passing its own tests would mean nothing if `run_scan()` still called the
    single-currency function. This is the §T126 line, asserted where the card measured it:
    `grep -n 'update_exchange_rate(' python_app/worker.py` must not find `"HKD"`.
    """
    calls = []

    def fake_sweep():
        calls.append(1)
        return {target: PAYLOAD["rates"][target] for target in database.FX_TARGET_CURRENCIES}

    monkeypatch.setattr(worker, "update_exchange_rates", fake_sweep)
    monkeypatch.setattr(worker, "BrowserManager", ExplodingBrowser)
    _stub_fetch(monkeypatch, payload=PAYLOAD)

    asyncio.run(worker.run_scan(platform_filter="mercari"))

    assert calls == [1], f"the sweep must refresh the pairs once, called {len(calls)} time(s)"

    # The source check reads CODE, not prose: `worker.py` explains the old line in a comment (that
    # explanation is the point), so a plain substring search would match its own note. Every line
    # whose stripped form starts with `#` is dropped first -- the §T51/§T112 rule, applied to Python.
    source = Path(worker.__file__).read_text(encoding="utf-8")
    code = "\n".join(
        line for line in source.splitlines() if not line.lstrip().startswith("#")
    )
    assert 'update_exchange_rate("HKD")' not in code, (
        "`worker.py` still asks for one currency by name -- the pre-§T126 line"
    )
    assert "update_exchange_rates(" in code, (
        "`worker.py` does not call the all-targets helper at all"
    )