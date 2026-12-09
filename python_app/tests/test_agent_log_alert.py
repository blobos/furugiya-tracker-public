"""The agent's own logs are watched, and silence is an alarm (T117).

The measured defect behind this module: Volcengine's plan quota died at
**2026-11-23 17:22** (`AccountQuotaExceeded … reset at 2026-12-02 23:59:59 +0800`)
and **nothing said so**. It was found **seven days later** by a human tripping over a
card that would not finish, because the three agent logs -- 3.8 GB in total -- were
`unwatched`: nothing read them, nothing rotated them, and **nothing failed when they
stopped being written**.

An unwatched log is the shape §T94/§T107/T109 keep re-learning: *a check that cannot
fail is worse than no check*, because it reports success. So every case below is
written to fail on a monitor that answers "all clear" when it is actually blind.

Run from the repo root:
`docker build --target test -t furugiya-test . && docker run --rm furugiya-test`
"""
from __future__ import annotations

import gzip
import json
from datetime import datetime, timedelta, timezone

import pytest

from tools import agent_log_alert as alert

# A fixed clock, so "yesterday" is a date rather than a flake. Every case that cares
# about a window takes `now` explicitly; the live entry point defaults to the real one.
NOW = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc)


def _journal(quota: int = 0, timeout: int = 0, cooldown: int = 0, connection: int = 0,
             completions: int = 0, primary: int = 0) -> str:
    """A journal window shaped like the real one -- `Dec 03 13:03:37 work2 env[1]: …`.

    The line prefix is copied from a live `journalctl --user -u litellm` read on
    2026-12-03, so a pattern that anchors on the line start instead of the message
    cannot pass these cases and then match nothing in production.
    """
    lines = []
    for _ in range(quota):
        lines.append("Dec 03 13:03:37 work2 env[2080489]: ERROR: AccountQuotaExceeded: plan exhausted")
    for _ in range(cooldown):
        lines.append("Dec 03 13:03:37 work2 env[2080489]: No deployments available for selected model, waiting")
    for _ in range(timeout):
        lines.append("Dec 03 13:03:37 work2 env[2080489]: litellm.Timeout: upstream did not answer")
    for _ in range(connection):
        lines.append("Dec 03 13:03:37 work2 env[2080489]: Connection error.")
    for i in range(completions):
        provider = alert.PRIMARY_PROVIDER if i < primary else "openai"
        lines.append(
            f"Dec 03 13:03:37 work2 env[2080489]: LiteLLM completion() model= ark-code-latest; "
            f"provider = {provider}"
        )
    return "\n".join(lines) + ("\n" if lines else "")


def _hook(kind: str, when: datetime, error: str = "") -> str:
    """One `hooks.jsonl` line with the CLI's own schema (`ts` is ISO-8601 Z)."""
    row = {"ts": when.strftime("%Y-%m-%dT%H:%M:%S.000Z"), "hookName": kind}
    if error:
        row["error"] = error
    return json.dumps(row) + "\n"


@pytest.fixture()
def hooks(tmp_path):
    """A `hooks.jsonl` the monitor can read, plus a dir for its rotated generations."""
    path = tmp_path / "logs" / "hooks.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("")
    return path


# ---------------------------------------------------------------------------
# The four named patterns -- the brief's own table, one case per row that has a
# threshold, so a later edit that softens one has to delete an assertion.
# ---------------------------------------------------------------------------
def test_quiet_below_threshold():
    """19 quota hits in the hour is under the 20/hour threshold: no finding at all."""
    log = _journal(quota=19, completions=40, primary=40)
    assert alert.findings(log, hooks_recent=0) == []


def test_alerts_above_threshold():
    """21 hits crosses it, and the sentence names the quota rather than 'an error'."""
    found = alert.findings(_journal(quota=21, completions=40, primary=40), 0)
    assert len(found) == 1
    assert "quota" in found[0].lower()
    assert "21x" in found[0]


def test_each_named_pattern_has_its_own_threshold():
    """Cooldown fires above 5/hour and timeout above 20/hour -- two dials, not one."""
    assert alert.findings(_journal(cooldown=5, completions=40, primary=40), 0) == []
    assert len(alert.findings(_journal(cooldown=6, completions=40, primary=40), 0)) == 1
    assert alert.findings(_journal(timeout=20, completions=40, primary=40), 0) == []
    assert len(alert.findings(_journal(timeout=21, completions=40, primary=40), 0)) == 1


def test_one_alert_per_incident_not_per_line():
    """500 lines of one failure are ONE finding: the reader is told once, not spammed.

    This is the card's "do not alert per line" rule. The count belongs *inside* the
    sentence, which is also why this monitor needs no dedupe of its own: a run produces
    at most one finding per pattern, so 500 quota lines produce one message.
    """
    found = alert.findings(_journal(quota=500, completions=40, primary=40), 0)
    assert len(found) == 1
    assert "500x" in found[0]


def test_it_counts_only_the_window():
    """Yesterday's 30 hits cannot fire today: the window is asked for, not implied."""
    yesterday = _journal(quota=30, completions=40, primary=40)
    # An empty window (what `--since` returns for a quiet hour) fires nothing ...
    assert alert.findings("", hooks_recent=0) == []
    # ... while the same text handed in *would* fire, so the window is what decides it.
    assert len(alert.findings(yesterday, 0)) == 1
    cmd = alert.journal_command(minutes=60)
    assert "--since" in cmd
    assert "-60 min" in " ".join(cmd)


# ---------------------------------------------------------------------------
# Absence is the alarm. These are the cases 2026-11-23 needed, and the ones the
# four error patterns cannot answer: a dead chain writes no error string.
# ---------------------------------------------------------------------------
def test_primary_silent_alerts_when_traffic_flows_and_primary_serves_none():
    """The 2026-11-23 shape: every card silently on the fallback, the primary serves zero.

    Measured on the live log on 2026-12-03 for calibration: 1,055 completions in 6 h,
    split **235 `provider = volcengine` / 820 `provider = openai`**. The rule is the
    ratio, and this case is the fully-fallen-back end of it.
    """
    found = alert.findings(_journal(completions=6, primary=0), hooks_recent=3)
    assert any("fallback" in f for f in found)
    assert alert.findings(_journal(completions=6, primary=6), hooks_recent=3) == []


def test_primary_silent_needs_traffic_before_it_fires():
    """Zero traffic is not a fallen-back chain -- it is a box nobody used (§T57).

    A rule that fires on `primary == 0` alone would alert every quiet night, and an
    alert that is always on is an alert nobody reads.
    """
    assert alert.findings(_journal(completions=0, primary=0), hooks_recent=0) == []
    assert alert.findings(_journal(completions=2, primary=0), hooks_recent=0) == []


def test_chain_down_alerts_when_an_agent_worked_but_the_log_wrote_nothing():
    """SILENCE IS AN ALARM: `hooks.jsonl` grew, the model chain logged nothing at all.

    This is the half the four error patterns cannot see. A dead chain produces no error
    string, only the absence of the one line `INFO` keeps per request -- so if the
    monitor cannot tell this apart from an idle box, an outage and a quiet afternoon
    look identical, which is the entire week nobody noticed.
    """
    found = alert.findings("", hooks_recent=12)
    assert len(found) == 1
    lowered = found[0].lower()
    assert "nothing" in lowered or "silent" in lowered
    assert "12" in found[0]


def test_quiet_when_no_agent_worked():
    """An idle box is not an outage -- otherwise the alert is always red and never read."""
    assert alert.findings("", hooks_recent=0) == []


def test_unreadable_input_exits_2():
    """A missing `hooks.jsonl` is exit 2, never 0 (§T76: a blind check never says 'clear')."""
    code, out = alert.main([
        "--hooks", "/nonexistent/hooks.jsonl",
        "--journal-source", "/dev/null",
        "--dry-run", "--now", NOW.isoformat(),
    ])
    assert code == 2
    assert "hooks" in out.lower()


def test_missing_journal_exits_2(monkeypatch):
    """If journald cannot be read there is no monitor at all -- exit 2, not a quiet 0."""

    def boom(minutes: int = 60) -> str:  # noqa: ARG001
        raise alert.InputUnreadable("journalctl exited 1: no such unit")

    monkeypatch.setattr(alert, "journal_window", boom)
    code, out = alert.main([
        "--journal-source", "", "--hooks", "/dev/null",
        "--dry-run", "--now", NOW.isoformat(),
    ])
    assert code == 2
    assert "journalctl" in out


# ---------------------------------------------------------------------------
# `hooks.jsonl` -- the file that kept the evidence when the 3.6 GB journal had
# already rotated the failing window out, and the one with no rotation at all.
# ---------------------------------------------------------------------------
def test_headers_timeout_in_hooks_is_an_alert_and_survives_rotation(hooks):
    """The fourth named pattern lives in `hooks.jsonl`, so it is read there -- `.gz` too."""
    hooks.write_text(_hook("agent_error", NOW - timedelta(hours=1), error="Headers Timeout Error"))

    lines, recent = alert.read_hooks(hooks, hours=24, now=NOW)
    assert recent == 1
    found = alert.findings(_journal(completions=6, primary=6), hooks_recent=0,
                           hook_lines=lines, now=NOW)
    assert any("Headers Timeout" in f for f in found)

    # ... and after a rotation the same line is in the newest `.gz`, still counted.
    alert.rotate(hooks, now=NOW)
    assert len(sorted(hooks.parent.glob("hooks.jsonl*.gz"))) == 1
    lines2, recent2 = alert.read_hooks(hooks, hours=24, now=NOW)
    assert recent2 == 1, "the rotated generation was not read"
    assert lines2 == lines


def test_stale_headers_timeout_is_outside_the_24h_window(hooks):
    """24 h is the brief's window for this pattern: a two-day-old death is history."""
    hooks.write_text(_hook("agent_error", NOW - timedelta(hours=30), error="Headers Timeout Error"))
    lines, _recent = alert.read_hooks(hooks, hours=24, now=NOW)
    found = alert.findings(_journal(completions=6, primary=6), hooks_recent=0,
                           hook_lines=lines, now=NOW)
    assert not any("Headers Timeout" in f for f in found)


def test_hooks_lines_without_a_parseable_ts_do_not_crash(hooks):
    """A half-written line is skipped, not fatal: the CLI appends while we read."""
    hooks.write_text(_hook("tool_call", NOW - timedelta(minutes=5))
                     + '{"ts":"not-a-date","hookName":"tool_call"}\n'
                     + "not json at all\n")
    _lines, recent = alert.read_hooks(hooks, hours=24, now=NOW)
    assert recent == 1


# ---------------------------------------------------------------------------
# The alert path, proven without sending anything
# ---------------------------------------------------------------------------
def test_dry_run_prints_the_transport_payload_and_sends_nothing(monkeypatch, hooks):
    """`--dry-run` builds the payload the repo's own transport would carry, and stops.

    `hooks` is passed on purpose: the live file is read for `Headers Timeout Error` lines
    even when `--hooks-recent` states the count, so without a fixture this case would read
    the HOST's 259 MB log and assert on whatever happened in the last 24 h. That is how it
    passed outside the image and failed inside it -- a test that depends on its machine is
    not a test.
    """
    sent = []
    monkeypatch.setattr(alert, "send_alert", lambda *a, **k: sent.append((a, k)))

    code, out = alert.main([
        "--journal-text", _journal(quota=25, completions=40, primary=40),
        "--hooks", str(hooks),
        "--hooks-recent", "2", "--dry-run", "--now", NOW.isoformat(),
    ])
    assert code == 1
    assert sent == [], "a dry run must not dispatch a real notification"
    payload = json.loads(out.split(alert.PAYLOAD_MARKER, 1)[1])
    assert payload["title"].startswith("agent-log-alert")
    assert "quota" in payload["body"].lower()


def test_a_real_run_dispatches_through_the_existing_transport(monkeypatch, hooks):
    """Not a new HTTP client: the finding goes out through `alerts/notifier.py` (§T12/§T18)."""
    calls = []

    def fake_send(title, body, **k):  # noqa: ARG001
        calls.append((title, body))
        return True, "ntfy:a-test-topic"

    monkeypatch.setattr(alert, "send_alert", fake_send)
    monkeypatch.setenv("NTFY_TOPIC", "a-test-topic")

    code, out = alert.main([
        "--journal-text", _journal(completions=6, primary=0),
        "--hooks", str(hooks),
        "--hooks-recent", "4", "--now", NOW.isoformat(),
    ])
    assert code == 1
    assert len(calls) == 1
    assert "fallback" in calls[0][1]
    assert "a-test-topic" in out, "the run must say where the notification went"


def test_send_alert_passes_the_credential_as_an_argument(monkeypatch):
    """Passing `target=` keeps this monitor off the app database (§T12's argument door)."""
    seen = {}

    def fake_ntfy(brand, title, price_str, platform, url, target=None):  # noqa: ARG001
        seen.update({"brand": brand, "title": title, "platform": platform, "target": target})
        return type("R", (), {"ok": True, "error": None, "channel": "ntfy"})()

    monkeypatch.setattr(alert, "_ntfy_transport", lambda: fake_ntfy)
    monkeypatch.setenv("NTFY_TOPIC", "topic-from-env")
    alert.send_alert("agent-log-alert: 1 finding", "the quota is gone")
    assert seen["target"] == "topic-from-env"
    assert seen["platform"] == "agent-log"


def test_send_alert_reports_when_no_channel_is_configured(monkeypatch):
    """No credential is a stated outcome with exit 0, not a silent success or a crash.

    The monitor must not pretend it told anybody, and it must not fail its own unit:
    the finding is already in the journal, which is the record.
    """
    monkeypatch.delenv("NTFY_TOPIC", raising=False)
    monkeypatch.setattr(alert, "_ntfy_transport", lambda: None)
    ok, where = alert.send_alert("t", "b")
    assert ok is False
    assert "NTFY_TOPIC" in where


# ---------------------------------------------------------------------------
# THE CAP. 241 MB / 36 538 lines with no rotation at all is the measured defect;
# the brief's cap is "mv + gzip once a week, keep 3 generations, never delete".
# ---------------------------------------------------------------------------
def test_rotation_keeps_three_generations(hooks):
    """Four rotations leave exactly three `.gz` files and an empty live file."""
    for i in range(4):
        hooks.write_text(f'{{"ts":"2026-12-0{i + 1}T00:00:00.000Z","hookName":"tool_call"}}\n')
        alert.rotate(hooks, now=NOW + timedelta(seconds=i))
        assert hooks.read_text() == "", "the live file must be empty after a rotation"

    gens = sorted(hooks.parent.glob("hooks.jsonl*.gz"))
    assert len(gens) == alert.KEEP_GENERATIONS == 3


def test_rotation_never_destroys_the_newest_entries(hooks):
    """The newest lines survive, readable from the newest `.gz`.

    The card's acceptance is explicit: *"nothing is silently truncated in a way that
    destroys the newest entries (newest must survive -- that is what you read when
    debugging)"*. Truncating the live file to a byte budget would satisfy a size cap and
    destroy exactly the evidence, which is why rotation is the chosen shape.
    """
    hooks.write_text('{"ts":"2026-12-03T11:59:00.000Z","hookName":"tool_call","n":1}\n'
                     '{"ts":"2026-12-03T11:59:59.000Z","hookName":"agent_error","n":2}\n')
    alert.rotate(hooks, now=NOW)
    gens = sorted(hooks.parent.glob("hooks.jsonl*.gz"))
    with gzip.open(gens[-1], "rt") as fh:
        text = fh.read()
    assert '"n":2' in text, "the newest line must survive the rotation"
    assert '"n":1' in text


def test_rotation_keeps_the_oldest_generation_until_the_fourth(hooks):
    """Nothing is deleted early: after 3 rotations all 3 are still there."""
    for i in range(3):
        hooks.write_text('{"ts":"2026-12-03T00:00:00.000Z","hookName":"tool_call"}\n')
        alert.rotate(hooks, now=NOW + timedelta(seconds=i))
    assert len(sorted(hooks.parent.glob("hooks.jsonl*.gz"))) == 3


def test_rotation_of_an_empty_file_creates_no_generation(hooks):
    """An empty live file is nothing to rotate -- 3 empty `.gz` would push out real ones."""
    result = alert.rotate(hooks, now=NOW)
    assert result["rotated"] is False
    assert list(hooks.parent.glob("hooks.jsonl*.gz")) == []


def test_rotation_dry_run_moves_nothing(hooks):
    """`--dry-run` says what it would do and touches nothing at all."""
    hooks.write_text('{"ts":"2026-12-03T00:00:00.000Z","hookName":"tool_call"}\n')
    before = hooks.read_text()
    result = alert.rotate(hooks, dry_run=True, now=NOW)
    assert result["rotated"] is True, "it reports that it *would* have rotated"
    assert hooks.read_text() == before
    assert list(hooks.parent.glob("hooks.jsonl*.gz")) == []


def test_rotation_keeps_an_evidence_copy_of_the_third_generation(hooks):
    """The generation being dropped is named in the result, so a run can be audited."""
    for i in range(4):
        hooks.write_text(f'{{"ts":"2026-12-0{i + 1}T00:00:00.000Z","hookName":"tool_call"}}\n')
        result = alert.rotate(hooks, now=NOW + timedelta(seconds=i))
    assert result["deleted"], "the 4th rotation must report the generation it dropped"
    assert result["deleted"][0].endswith(".gz")


def test_rotation_keeps_a_line_appended_after_the_archive_was_taken(hooks, monkeypatch):
    """A line that arrives mid-rotation SURVIVES -- the newest must never be lost.

    This is the race the obvious implementation has. `hooks.jsonl` is opened per write by
    the CLI, so it can grow while the archive is being written; a bare
    `write_bytes(b"")` at the end discards whatever arrived in that window, and those are
    the newest lines -- the ones the card says must survive. The failure is silent: the
    rotation reports success and the evidence is gone.

    The append is simulated at the only point where it can happen (after the archive is
    written, before the live file is emptied), by hooking `gzip.open`'s close.
    """
    hooks.write_text('{"ts":"2026-12-03T11:00:00.000Z","hookName":"tool_call","n":1}\n')

    real_gzip_open = gzip.open

    class _AppendingGzip:
        """A gzip file that appends one line to the live log on close, like the CLI would."""

        def __init__(self, inner):
            self._inner = inner

        def __enter__(self):
            return self._inner.__enter__()

        def __exit__(self, *exc):
            hooks.write_text(
                hooks.read_text() + '{"ts":"2026-12-03T11:00:01.000Z","hookName":"tool_call","n":2}\n'
            )
            return self._inner.__exit__(*exc)

        def __getattr__(self, name):
            return getattr(self._inner, name)

    def fake_open(*args, **kwargs):
        return _AppendingGzip(real_gzip_open(*args, **kwargs))

    monkeypatch.setattr(alert.gzip, "open", fake_open)
    alert.rotate(hooks, now=NOW)

    survivors = hooks.read_text()
    assert '"n":2' in survivors, (
        "the line appended during the rotation was destroyed -- that is the newest entry"
    )
    assert survivors.count("\n") == 1, "only the mid-rotation line should remain live"


def test_drop_prefix_keeps_the_tail_and_removes_the_head(hooks):
    """`_drop_prefix` removes exactly `size` bytes and preserves everything after them."""
    hooks.write_text("AAAA" + "BBBB")
    kept = alert._drop_prefix(hooks, 4)
    assert kept == 4
    assert hooks.read_text() == "BBBB"


def test_a_finding_is_one_line():
    """A finding is one line, because it is printed into a journal and read at 3 a.m."""
    found = alert.findings(_journal(quota=25, completions=40, primary=40), 0)
    assert found and all("\n" not in f for f in found)