"""Automatic data retention (TASKS.md sections T13.7 and T15).

One entry point -- `run_retention_cleanup()` -- that ages out everything the tracker
accumulates but nobody reads any more:

- `listings` older than `LISTING_RETENTION_DAYS` (180 by default), plus the
  `price_history` / `viewed_items` rows that hang off them (see
  `database.apply_retention`);
- `scan_runs` older than `SCAN_RUN_RETENTION_DAYS` (90);
- `data/triage/` probe dumps older than `TRIAGE_RETENTION_DAYS` (14);
- and then VACUUMs the SQLite file so the space a prune freed is actually returned
  (`RETENTION_VACUUM`), because a DELETE on its own only moves pages to SQLite's
  freelist.

It is called on API boot (`app.on_startup`), at daemon start and after every daemon
scan (`worker.daemon_loop`), so a long-running `worker.py --daemon` prunes on every
sweep -- every `SCAN_INTERVAL_HOURS` (6 by default, §T78) -- instead of never touching
the DB between restarts. Manual trigger:
`uv run python worker.py --prune` from `python_app/`.

Deliberately out of scope: `data/browser_profile/` (Playwright's cookie/cache store,
the only thing making the anti-bot edges treat us as a returning visitor -- 1.8 GB on
2026-10-28, but pruning it logs the scanners out) and `data/captcha_state/` (transient
hand-off files that are already deleted when a challenge resolves). `brands` and
`targets` are configuration, never pruned.

**Where the windows come from (§T66).** A window is resolved **at call time** through
`settings.resolve()`, so a value saved in the Options page wins over the `.env` default
and takes effect on the next prune — no restart, and nothing that a restart could
silently undo. `effective_windows()` is the one place that happens; every entry point
below calls it and never touches `config.LISTING_RETENTION_DAYS` directly.

Three callers, one prune:

- `run_retention_cleanup()` — the prune itself (API boot, daemon start, after a scan).
- `dry_run()` — the same counts with **no DELETE**, for the page's "What would be
  deleted?" button. It is `settings.candidates()`, whose COUNTs read the same SQL
  predicates the DELETEs use (`database._LISTINGS_AGED_SQL` & friends).
- `execute()` — a prune with explicit windows, for the page's "Prune now" button.
"""
import shutil
import time
from pathlib import Path
from typing import Any, Dict, Iterable, Optional

import settings as app_settings
from config import DATA_DIR
from database import apply_retention, compact_database

# Directory `tools/triage.py` writes its page dumps and report JSON into. Module-level
# (rather than inlined) so a test can point it at a tmp_path instead of the real dumps.
TRIAGE_DIR = DATA_DIR / "triage"


def effective_windows() -> Dict[str, int]:
    """The four day windows this process will prune by, resolved **now** (§T66).

    Delegates to `settings.effective_windows()`, which is `settings.resolve()` per
    field: a stored override wins over `.env`, and it is read here — at call time —
    rather than at import. Nothing in this module reads a `config` constant directly.
    """
    return app_settings.effective_windows()


def effective_vacuum() -> bool:
    """`RETENTION_VACUUM`, with a stored override winning (§T66)."""
    return app_settings.effective_vacuum()


def _aged_entries(root: Path, days: int) -> Iterable[Path]:
    """Every entry under `root` older than `days` — the one age predicate.

    `count_triage_dumps()` and `prune_triage_dumps()` both go through this, so the
    "12 files would be deleted" a user is shown is computed with the same cutoff the
    delete uses.
    """
    if not root.is_dir():
        return []
    cutoff = time.time() - (days * 86400)
    aged = []
    for entry in sorted(root.iterdir()):
        try:
            if entry.stat().st_mtime < cutoff:
                aged.append(entry)
        except OSError:  # vanished between iterdir() and stat(): not ours to report
            continue
    return aged


def count_triage_dumps(days: Optional[int] = None, root: Optional[Path] = None) -> int:
    """How many triage dumps `prune_triage_dumps()` would delete for `days`. **Read-only.**"""
    window = effective_windows()["triage_days"] if days is None else int(days)
    base = Path(root) if root is not None else TRIAGE_DIR
    return len(_aged_entries(base, window))


def prune_triage_dumps(days: Optional[int] = None, root: Optional[Path] = None) -> int:
    """Delete triage dumps under `root` (default `data/triage/`) older than `days`.

    A dump is one `<platform>-<timestamp>/` directory of HTML snippets or one
    `report-<timestamp>.json`; both are compared by mtime and removed wholesale.
    Diagnostic scratch space only -- `tools/triage.py` writes it and nothing in the
    app reads it -- but a probe sweep leaves ~20 directories behind, so it is the only
    unbounded file growth besides the DB.

    Returns the number of entries removed. Individual failures are logged and skipped
    (a dump held open by a running probe must not abort the rest of the cleanup).
    """
    window = effective_windows()["triage_days"] if days is None else int(days)
    base = Path(root) if root is not None else TRIAGE_DIR
    removed = 0
    for entry in _aged_entries(base, window):
        try:
            if entry.is_dir():
                shutil.rmtree(entry)
            else:
                entry.unlink()
            removed += 1
        except OSError as exc:
            print(f"[retention] could not remove {entry}: {exc}")
    return removed


def run_retention_cleanup(
    listing_days: Optional[int] = None,
    scan_run_days: Optional[int] = None,
    triage_days: Optional[int] = None,
    vacuum: Optional[bool] = None,
    notifier_log_days: Optional[int] = None,
) -> Dict[str, int]:
    """Run every retention window once and report what was reclaimed.

    Returns `{"listings": n, "price_history": n, "viewed_items": n, "scan_runs": n,
    "notifier_log": n, "triage_files": n, "compacted": 0|1}`. Every window can be
    overridden per call (tests and `worker.py --prune` do); anything left as `None` is
    resolved **now** from the Options page's stored value or, failing that, `.env`
    (`effective_windows()` / `effective_vacuum()`, §T66).

    Compaction only runs when something was actually removed -- VACUUM on an unchanged
    DB buys nothing and takes a write lock. A compaction failure is logged and swallowed:
    the rows are already gone, and a locked file is not a reason to fail a boot.
    """
    windows = effective_windows()
    if vacuum is None:
        vacuum = effective_vacuum()
    # Every window is resolved **here**, at call time, and then passed explicitly. Two
    # reasons: a stored override has to reach the DELETE (not just the log line), and an
    # explicit argument must win over `apply_retention()`'s own fallback — otherwise this
    # function's parameters would be a second, ignored source of truth.
    listing_days = windows["listing_days"] if listing_days is None else listing_days
    scan_run_days = windows["scan_run_days"] if scan_run_days is None else scan_run_days
    if notifier_log_days is None:
        notifier_log_days = windows["notifier_log_days"]

    removed = apply_retention(
        listing_days=listing_days,
        scan_run_days=scan_run_days,
        notifier_log_days=notifier_log_days,
    )
    removed["triage_files"] = prune_triage_dumps(days=triage_days)
    removed["compacted"] = 0

    if any(removed.values()):
        if vacuum:
            try:
                compact_database()
                removed["compacted"] = 1
            except Exception as exc:  # pragma: no cover - depends on a locked DB file
                print(f"[retention] compaction skipped: {exc}")
        print(
            "[retention] "
            + " ".join(f"{key}={value}" for key, value in removed.items() if key != "compacted")
            + f" compacted={removed['compacted']} windows={windows}"
        )
    return removed


def dry_run(
    listing_days: Optional[int] = None,
    scan_run_days: Optional[int] = None,
    triage_days: Optional[int] = None,
    notifier_log_days: Optional[int] = None,
) -> Dict[str, Any]:
    """What a prune would delete, for these windows, **without deleting anything**.

    The card's `test_the_impact_preview_counts_without_deleting` is the contract:
    every count here is a `SELECT COUNT(*)` over the same predicate the DELETE in
    `apply_retention()` uses (`database.retention_counts()` shares the SQL constants
    with it), and no row, file or timestamp is touched.

    Windows left as `None` resolve through `settings` — i.e. the stored override or
    the env default, whichever is in force *now*.
    """
    overrides: Dict[str, Any] = {}
    if listing_days is not None:
        overrides["listings_days"] = listing_days
    if scan_run_days is not None:
        overrides["scan_run_days"] = scan_run_days
    if triage_days is not None:
        overrides["triage_days"] = triage_days
    if notifier_log_days is not None:
        overrides["notifier_log_days"] = notifier_log_days
    preview = app_settings.candidates(overrides)
    preview["dry_run"] = True
    return preview


def execute(
    listing_days: Optional[int] = None,
    scan_run_days: Optional[int] = None,
    triage_days: Optional[int] = None,
    notifier_log_days: Optional[int] = None,
    vacuum: Optional[bool] = None,
) -> Dict[str, Any]:
    """Prune now with these windows, pre-computing the counts it will remove.

    This is the page's "Prune now" button: `before` is `dry_run()` computed first and
    `removed` is what the prune really removed. The two agree unless a row was inserted
    between them, which is exactly the case where the user should be shown `removed`.
    """
    before = dry_run(
        listing_days=listing_days,
        scan_run_days=scan_run_days,
        triage_days=triage_days,
        notifier_log_days=notifier_log_days,
    )
    windows = before["values"]
    removed = run_retention_cleanup(
        listing_days=windows["listings_days"],
        scan_run_days=windows["scan_run_days"],
        triage_days=windows["triage_days"],
        vacuum=before["vacuum"] if vacuum is None else vacuum,
    )
    return {"before": before, "removed": removed, "dry_run": False}
