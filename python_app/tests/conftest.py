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