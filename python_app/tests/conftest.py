"""Pytest path bootstrap so `uv run pytest` works from the repo root.

The Python application imports assume `python_app/` is the working directory
(`from config import ...`, `from scrapers.base import ...`). This conftest puts
`python_app/` on sys.path so tests collected as `python_app/tests/...` resolve.
"""
import sys
from pathlib import Path

import pytest

PYTHON_APP_DIR = Path(__file__).resolve().parents[1]
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

import scrapers.base as base  # imported after the sys.path bootstrap above

#: §T193 — the user id every single-account test drives the routes as.
#:
#: The route coroutines declare `user_id: int = Depends(current_user_id)`, which is a
#: FastAPI **marker object** when a test calls the coroutine directly (there is no request
#: for the dependency to resolve against). So a direct call has to pass `user_id=` itself,
#: exactly as it passes the other parameters. One constant for the whole suite, so a test
#: that reads it back and a test that wrote as it cannot drift — and the two-account
#: isolation tests use a SECOND id (`OTHER_USER_ID`) rather than a different literal.
TEST_USER_ID = 1
OTHER_USER_ID = 2


def seed_test_users(*user_ids) -> None:
    """Insert the `users` rows a per-user test writes against. Idempotent.

    **§T193: `viewed_items.user_id` and `watchlist.user_id` are `NOT NULL REFERENCES
    users(id)`**, so a test that marks something seen or saves a listing needs a `users` row
    for that id or SQLite refuses the insert (`FOREIGN KEY constraint failed`). This is the
    constraint working, not a test problem — the migration backfills every pre-§T193 row to
    `user_id = 1` on the same rule, and `tools/seed_user.py` is what creates a real one.

    Called from the `temp_db` fixtures that exercise the scoped tables. The password hash is
    a placeholder: no test that uses this helper logs in, and `tests/test_auth.py` seeds its
    own users through `auth.upsert_user()`.
    """
    import database  # imported here: this module is imported before conftest's sys.path line
    ids = user_ids or (TEST_USER_ID, OTHER_USER_ID)
    with database.get_connection() as conn:
        for user_id in ids:
            conn.execute(
                "INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (?, ?, ?)",
                (int(user_id), f"test-user-{int(user_id)}", "!not-a-real-hash"),
            )


@pytest.fixture(autouse=True)
def redirect_captcha_state(tmp_path, monkeypatch):
    """Run every test against a throwaway CAPTCHA state directory.

    The pending-challenge / cancellation bridge is file-backed, so without this
    the suite would write into the real `python_app/data/captcha_state/`. The
    module global is read at call time (`_state_file()`), so monkeypatching it is
    enough; in-process state is reset before and after each test.
    """
    state_dir = tmp_path / "captcha_state"
    state_dir.mkdir()
    monkeypatch.setattr(base, "CAPTCHA_STATE_DIR", state_dir)
    base.force_clear_pending_captcha()
    base.reset_waf_blocks()
    yield state_dir
    base.force_clear_pending_captcha()
    base.reset_waf_blocks()