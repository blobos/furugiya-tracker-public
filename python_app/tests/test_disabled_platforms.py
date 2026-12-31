"""Regression tests for the parked-platform scan skip (TASKS.md §T10).

`2ndstreet` and `ragtag` sit behind the Akamai edge that answers this host with
HTTP 403 (§T1), so every sweep of either one paid a browser launch, a WAF-block
counter tick (`reset_waf_blocks`) and rate-limit sleeps to store zero rows.
`config.DISABLED_PLATFORMS` parks them until §T1 lands and
`worker.scannable_targets()` drops them before `BrowserManager` ever starts.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import app
import config
import tools.triage as triage
import worker


def test_akamai_blocked_platforms_are_parked_by_default():
    assert {"2ndstreet", "ragtag"} <= config.DISABLED_PLATFORMS


def test_working_platforms_are_not_parked():
    for platform in ("mercari", "rakuten", "kindal", "trefac", "vector_park", "bazzstore"):
        assert not config.is_platform_disabled(platform)


def test_is_platform_disabled_normalises_case_and_whitespace():
    assert config.is_platform_disabled("2ndStreet")
    assert config.is_platform_disabled("  RAGTAG ")


def test_is_platform_disabled_handles_missing_platform():
    assert not config.is_platform_disabled("")
    assert not config.is_platform_disabled(None)


def test_scannable_targets_drops_parked_platforms():
    targets = [
        {"platform": "mercari", "url": "https://jp.mercari.com/a"},
        {"platform": "2ndstreet", "url": "https://www.2ndstreet.jp/b"},
        {"platform": "ragtag", "url": "https://www.ragtag.jp/c"},
        {"platform": "kindal", "url": "https://www.kind.co.jp/d"},
    ]

    kept = worker.scannable_targets(targets)

    assert [t["platform"] for t in kept] == ["mercari", "kindal"]


def test_scannable_targets_tolerates_a_target_without_a_platform():
    orphan = {"url": "https://example.test/x"}

    assert worker.scannable_targets([orphan]) == [orphan]


def test_api_targets_hides_parked_platforms_but_can_include_them():
    targets = [
        {"platform": "mercari", "url": "https://jp.mercari.com/a"},
        {"platform": "2ndstreet", "url": "https://www.2ndstreet.jp/b"},
        {"platform": "ragtag", "url": "https://www.ragtag.jp/c"},
    ]

    assert [t["platform"] for t in app.visible_targets(targets)] == ["mercari"]
    assert len(app.visible_targets(targets, include_disabled=True)) == 3


def test_api_scan_rejects_a_filter_on_a_parked_platform():
    body = app.parked_scan_rejection("ragtag")

    assert body is not None
    assert body["status"] == "skipped"
    assert body["platform"] == "ragtag"
    assert "ragtag" in body["disabled_platforms"]


def test_api_scan_allows_a_working_platform_or_no_filter_at_all():
    assert app.parked_scan_rejection("mercari") is None
    assert app.parked_scan_rejection(None) is None
    assert app.parked_scan_rejection("") is None


def test_triage_probe_skips_parked_platforms():
    assert triage.scannable_platforms(["mercari", "2ndstreet", "ragtag"]) == ["mercari"]


def test_triage_probe_can_be_told_to_probe_them_anyway():
    assert triage.scannable_platforms(["ragtag"], allow_parked=True) == ["ragtag"]
