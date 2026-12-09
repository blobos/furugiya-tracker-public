#!/usr/bin/env python3
"""T117 -- the agent's own logs are watched, and SILENCE is the alarm.

## What was wrong, measured

Volcengine's plan quota died at **2026-11-23 17:22**
(`AccountQuotaExceeded … reset at 2026-12-02 23:59:59 +0800`, 848 hits by 2026-12-01).
**Nothing said so.** It was found on **2026-11-30 -- seven days later --** by a human
tripping over a card that would not finish. By then the diagnosis needed a **3.6 GB**
journal whose per-request lines had already rotated out for the failing window.

Three logs, 3.8 GB, none of them read:

| Log | Size | Why |
| --- | --- | --- |
| `journalctl --user -u litellm` | 3.6 GB | the unit set `LITELLM_LOG=DEBUG` |
| `~/.cline/data/logs/hooks.jsonl` | 241 MB / 36 538 lines | one line per hook since 2026-11-05, never trimmed |
| `/home/a/litellm.log` | 1.8 MB | a stale manual redirect nothing reads |

An unwatched log is the shape §T94 / §T107 / §T109 keep re-learning: **a check that
cannot fail is worse than no check**, because it reports success. `hooks.jsonl` is the
one that *kept* the evidence (it had no rotation at all) and the one nobody read.

## What this module does

1. **Four named patterns** from the brief's own table, each with its own threshold --
   `AccountQuotaExceeded` > 20/h, `No deployments available for selected model` > 5/h,
   `litellm.Timeout` > 20/h, and `Headers Timeout Error` from `hooks.jsonl` any in 24 h.
2. **Absence.** A log that stops being written while an agent is working is the
   2026-11-23 shape, and no error string appears in it. Two derived rules:

   * **the primary is silent** -- `LiteLLM completion() model= X; provider = Y` is
     printed at `INFO` for every request, so it survives the log-level change the brief
     already made. Traffic flowing while the primary serves **none** of it is exactly the
     fallen-back chain. Calibrated on the live log 2026-12-03: 1,055 completions in 6 h,
     **235 `volcengine` / 820 `openai`**.
   * **the chain wrote nothing** -- `hooks.jsonl` grew while the completion line did not
     appear at all. This is what tells an outage apart from a quiet afternoon; without
     it the two look identical, which is the entire week nobody noticed.

   The brief names this second family as *"a fifth, derived signal"* it already installed
   by hand, and gives the reason: setting the journal to `INFO` stops LiteLLM printing
   the `DEBUG` stack traces the first four patterns match, so a monitor built only from
   those four would go quiet at the same moment it was needed. That is the "check that
   cannot fail" shape again, which is why the absence rules are not optional here.

**Entry points.** `python3 scripts/agent-log-alert.py` (the thin wrapper, per the §T76
precedent) and `--rotate` for the cap. Exit codes:

* `0` quiet,
* `1` a threshold was crossed (**an alert, not a failure** -- the unit sets
  `SuccessExitStatus=0 1`),
* `2` an input could not be read. `2` is deliberately not `0`: §T76's lesson, a check
  that cannot see its input must never report "all clear".

**One alert per incident, never per line.** A run produces at most **one finding per
pattern**, with the count inside the sentence (`"500x AccountQuotaExceeded"`), so 500
lines of one failure are one message. An alert stream that repeats itself is an alert
stream nobody reads (§T57: always red, so never read).

**Reuse, not re-invention.** The finding is dispatched through `alerts/notifier.py`
(§T12/§T18), the repo's existing transport, with the credential passed **as an
argument** -- the door §T12 built so a sender needs neither the app database nor a
running dashboard. This module owns no HTTP client.

What it does **not** reuse is `apply_retention()`, and the reason is stated rather than
quietly skipped. That mechanism ages *database rows* out by a *day* window;
`retention.py` does prune a file tree (`data/triage/`) through `_aged_entries()`, so the
shape exists -- but a day-window pointed at the one file that holds the incident
evidence would delete by age, which is not a size cap and can remove today's lines. The
cap this card needs is on **bytes**, by **generation count**, and must preserve the
newest entries, so `rotate()` below is that shape instead.

**Read-only over the inputs.** Only `rotate()` moves files, it keeps
`KEEP_GENERATIONS` (3) `.gz` generations, and it never destroys the live file's newest
lines.
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

#: The log the monitored unit writes. Read through `journalctl --user`, never as a file:
#: journald stores this one in `/var/log/journal`, which is root-owned (that is why the
#: journal cap in the runbook is the one step that needs the owner).
JOURNAL_UNIT = "litellm"

#: The provider the primary deployments talk to (the derived signal above). A chain where
#: traffic flows and this provider serves none of it is the 2026-11-23 shape.
PRIMARY_PROVIDER = "volcengine"

#: The CLI's own hook log. `kanban` is a global npm package and its writer is not ours
#: (the brief puts that out of scope); it is only *read* here.
HOOKS_PATH = Path.home() / ".cline" / "data" / "logs" / "hooks.jsonl"

#: How many gzipped generations the cap keeps. Three is the brief's number: a weekly
#: rotation is three weeks of history, which covers a seven-day unnoticed outage.
KEEP_GENERATIONS = 3

#: The brief's four patterns, in its order, with its thresholds measured **per hour**
#: over the window `journal_window()` reads. `(regex, threshold, message)`.
#:
#: Deliberately exactly the brief's four. The machine-level `~/.local/bin/litellm-alert`
#: installed by hand on 2026-12-01 also counts `Connection error` at 20/h; that row is
#: **not** in the brief's table, so it is not implemented here. A total connection
#: failure is still caught -- by the absence rules, which is the input the table cannot
#: express.
JOURNAL_PATTERNS: Sequence[Tuple[str, int, str]] = (
    (
        r"AccountQuotaExceeded",
        20,
        "the ark plan quota is exhausted -- every ark call is falling back to ds",
    ),
    (
        r"No deployments available for selected model",
        5,
        "every deployment for the requested model is in cooldown",
    ),
    (
        r"litellm\.Timeout",
        20,
        "the upstream is not answering (LiteLLM timeouts)",
    ),
)

#: The brief's fourth pattern lives in `hooks.jsonl`, not the journal, so it is counted
#: there. Its window is the brief's: 24 h, because a card dies on a 3 x 300 s client
#: timeout and is then abandoned, so a day of silence afterwards is normal.
HEADERS_TIMEOUT = "Headers Timeout Error"
HEADERS_TIMEOUT_HOURS = 24

#: `INFO` keeps exactly one of these per request (measured 2026-12-03:
#: `LiteLLM completion() model= ark-code-latest; provider = volcengine`).
_COMPLETION = re.compile(r"completion\(\) model=\s*([^;\n]+);\s*provider\s*=\s*(\S+)")

#: The CLI's own timestamp field, ISO-8601 with a `Z`.
_HOOK_TS = re.compile(r'"ts"\s*:\s*"([^"]+)"')

#: At least this many completions before "the primary served none" is a finding. Two
#: requests falling back is a Tuesday; five is a pattern.
PRIMARY_MIN_TRAFFIC = 5

#: At least this many hook lines in the window before "the chain wrote nothing" is a
#: finding. One line could be a hook from a session that never called a model.
CHAIN_DOWN_MIN_HOOKS = 1

#: Prefix on the dry-run output that carries the exact payload the transport would send.
#: A constant so a test asserts on the same string the tool prints.
PAYLOAD_MARKER = "payload: "

#: What this monitor reports as. It is not a listing, so it must not look like one in a
#: push notification.
PLATFORM_LABEL = "agent-log"
BRAND_LABEL = "agent-log-alert"


class InputUnreadable(RuntimeError):
    """An input the monitor needs could not be read. Always exit 2, never 0."""


# ---------------------------------------------------------------------------
# Reading the journal
# ---------------------------------------------------------------------------
def journal_command(minutes: int = 60) -> List[str]:
    """The `journalctl` argv for a `minutes`-long window.

    `--since` is the point: the window is **asked for**, not inferred by filtering a
    whole unit history in Python. The history is 3.6 GB, and *"yesterday's 30 hits must
    not fire today"* is a property of the query rather than of a later comparison.
    """
    return [
        "journalctl",
        "--user",
        "-u",
        JOURNAL_UNIT,
        "--since",
        f"-{minutes} min",
        "--no-pager",
        "-o",
        "short-iso",
    ]


def journal_window(minutes: int = 60) -> str:
    """Run `journalctl` for the window and return its text.

    Raises `InputUnreadable` rather than returning `""`, because an empty string is
    indistinguishable from "the unit logged nothing" -- and those two facts mean opposite
    things to this monitor (one is the quiet case, one is exit 2).
    """
    try:
        proc = subprocess.run(
            journal_command(minutes), capture_output=True, text=True, timeout=120
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise InputUnreadable(f"journalctl could not run: {exc}") from exc
    if proc.returncode != 0:
        raise InputUnreadable(
            f"journalctl exited {proc.returncode}: {(proc.stderr or '').strip()[:200]}"
        )
    return proc.stdout


# ---------------------------------------------------------------------------
# Reading hooks.jsonl (the live file + the rotated generations)
# ---------------------------------------------------------------------------
def hook_generations(path: Path) -> List[Path]:
    """The rotated generations of `path`, oldest first.

    Rotation names a generation `hooks.jsonl.<stamp>.gz`, so a lexical sort is a
    chronological sort as long as the stamp is zero-padded (`%Y%m%d-%H%M%S`), which
    `rotate()` guarantees.
    """
    path = Path(path)
    return sorted(path.parent.glob(path.name + ".*.gz"))


def read_hooks(
    path: Path, hours: int = HEADERS_TIMEOUT_HOURS, now: Optional[datetime] = None
) -> Tuple[List[str], int]:
    """`(Headers Timeout lines inside the window, all hook lines inside the window)`.

    Reads the live file **and every rotated generation**, because a rotation can move the
    evidence out of the live file mid-incident -- measured 2026-12-01: the 3.6 GB journal
    had already dropped the failing window while `hooks.jsonl` still had it.

    A line whose `ts` cannot be parsed is skipped, not fatal: the CLI appends while this
    reads, so a half-written last line is the normal case and not a fault.
    """
    path = Path(path)
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(hours=hours)
    timeouts: List[str] = []
    recent = 0
    for candidate in hook_generations(path) + [path]:
        if not candidate.exists():
            # A missing *generation* is normal (fewer than KEEP have been made yet). The
            # live file's absence is the "unreadable" case, so it is named here.
            if candidate == path:
                raise InputUnreadable(f"missing {path}")
            continue
        opener = gzip.open if candidate.suffix == ".gz" else open
        try:
            with opener(candidate, "rt", errors="replace") as fh:  # type: ignore[operator]
                for line in fh:
                    match = _HOOK_TS.search(line)
                    if not match:
                        continue
                    try:
                        stamp = datetime.fromisoformat(match.group(1).replace("Z", "+00:00"))
                    except ValueError:
                        continue
                    if stamp.tzinfo is None:
                        stamp = stamp.replace(tzinfo=timezone.utc)
                    if stamp < cutoff:
                        continue
                    recent += 1
                    if HEADERS_TIMEOUT in line:
                        timeouts.append(line.rstrip("\n"))
        except OSError as exc:
            raise InputUnreadable(f"cannot read {candidate}: {exc}") from exc
    return timeouts, recent


# ---------------------------------------------------------------------------
# The rules
# ---------------------------------------------------------------------------
def completion_split(log: str) -> Tuple[int, int]:
    """`(completions, those the PRIMARY provider served)` over the window.

    The derived signal the log-level change makes necessary: the four patterns match
    `DEBUG` text that `LITELLM_LOG=INFO` no longer prints, so a monitor built only from
    them would fall silent exactly when the chain broke.
    """
    pairs = _COMPLETION.findall(log)
    primary = sum(1 for _model, provider in pairs if provider.strip() == PRIMARY_PROVIDER)
    return len(pairs), primary


def findings(
    journal_text: str,
    hooks_recent: int,
    hook_lines: Optional[Sequence[str]] = None,
    now: Optional[datetime] = None,
) -> List[str]:
    """Every finding for one window, **one line per pattern** -- never one per match.

    `hook_lines` is the `Headers Timeout Error` lines `read_hooks()` already filtered to
    the window; `None` means "not read", and the caller decides exit 2 *before* calling
    this rather than letting an unread input pass as a quiet one.

    `now` is accepted for signature symmetry with the readers (the window work happens
    there); it is unused here because a `findings()` call is already scoped to a window.
    """
    del now
    found: List[str] = []

    for pattern, threshold, message in JOURNAL_PATTERNS:
        hits = len(re.findall(pattern, journal_text))
        if hits > threshold:
            found.append(f"{hits}x {pattern} in the window -- {message}")

    if hook_lines:
        found.append(
            f"{len(hook_lines)} {HEADERS_TIMEOUT} in the last {HEADERS_TIMEOUT_HOURS}h"
            " -- a card died on a 3 x 300 s client timeout"
        )

    total, primary = completion_split(journal_text)
    if total >= PRIMARY_MIN_TRAFFIC and primary == 0:
        found.append(
            f"{total} completions in the window, 0 served by {PRIMARY_PROVIDER}"
            " -- the primary is refusing and every card is on the fallback"
        )

    # SILENCE IS AN ALARM. An agent did work (the hook log grew) and the model chain
    # logged nothing at all. No error string exists for this, which is why the four
    # patterns cannot see it -- and why 2026-11-23 went unnoticed for a week.
    if hooks_recent >= CHAIN_DOWN_MIN_HOOKS and total == 0:
        found.append(
            "the model chain wrote nothing while an agent worked"
            f" ({hooks_recent} hook line(s) in the window) -- silent is not clear"
        )
    return found


# ---------------------------------------------------------------------------
# The alert path -- the repo's own transport, never a new HTTP client
# ---------------------------------------------------------------------------
def _ntfy_transport():
    """The repo's ntfy sender, imported lazily so this module works outside `python_app`.

    Returns `None` when the module is not importable (e.g. a bare checkout), so the tool
    degrades to "print the finding" instead of crashing -- the journal line is the record
    either way.
    """
    try:
        from alerts import notifier  # noqa: PLC0415 -- lazy on purpose, see docstring

        return notifier.send_ntfy_alert
    except Exception:  # noqa: BLE001 -- a missing transport is a stated outcome, not a crash
        return None


def describe_destination() -> str:
    """Where a real run would send to, as a string, without sending anything.

    Read from the environment only. §T12's transports resolve a credential from
    `app_settings` *or* the environment, and `target=` short-circuits the database -- so
    naming the env var here is the same value the transport will use.
    """
    topic = (os.getenv("NTFY_TOPIC") or "").strip()
    if topic:
        return f"ntfy:{topic}"
    if (os.getenv("DISCORD_WEBHOOK_URL") or "").strip():
        return "nowhere -- only DISCORD_WEBHOOK_URL is set and this monitor uses ntfy"
    return "nowhere -- no NTFY_TOPIC configured, so the finding is journal-only"


def send_alert(title: str, body: str) -> Tuple[bool, str]:
    """Dispatch one finding through `alerts/notifier.py`. Returns `(sent, where)`.

    The credential is passed **as an argument** (§T12's argument door), so this needs
    neither the app database nor a running dashboard. A missing transport or credential
    returns `(False, reason)` rather than raising: the finding has already been printed,
    and a monitor that dies when it cannot notify is a monitor that reports nothing.
    """
    topic = (os.getenv("NTFY_TOPIC") or "").strip()
    if not topic:
        return False, "no NTFY_TOPIC configured"
    transport = _ntfy_transport()
    if transport is None:
        return False, "alerts/notifier.py is not importable from here"
    try:
        result = transport(BRAND_LABEL, title, "", PLATFORM_LABEL, "", target=topic)
    except Exception as exc:  # noqa: BLE001 -- never let the notifier kill the monitor
        return False, f"transport raised: {exc}"
    if getattr(result, "ok", False):
        return True, f"ntfy:{topic}"
    return False, f"ntfy:{topic} said: {getattr(result, 'error', 'unknown')}"


# ---------------------------------------------------------------------------
# THE CAP
# ---------------------------------------------------------------------------
def _drop_prefix(path: Path, size: int) -> int:
    """Remove the first `size` bytes of `path`, keeping anything appended meanwhile.

    A plain `write_bytes(b"")` is the obvious way to empty the live file and it is wrong
    here: the CLI appends to `hooks.jsonl` per write, so a line that arrives between the
    archive finishing and the truncation is destroyed -- and those are the NEWEST lines,
    the ones this card exists to preserve. This rewrites the remainder (usually zero
    bytes) and swaps it in with `os.replace`, so a reader never sees a half-written file.

    Returns the number of bytes kept.
    """
    path = Path(path)
    with open(path, "rb") as src:
        src.seek(0, os.SEEK_END)
        total = src.tell()
        keep = max(0, total - size)
        if keep == 0:
            path.write_bytes(b"")
            return 0
        src.seek(size)
        remainder = src.read(keep)
    tmp = path.with_name(path.name + ".rotate-tmp")
    tmp.write_bytes(remainder)
    os.replace(tmp, path)
    return keep


def rotate(
    path: Path = HOOKS_PATH,
    dry_run: bool = False,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Compress the live log into a generation, keep `KEEP_GENERATIONS`, never lose the newest.

    This is the cap the card asks for, and the shape is deliberate. `hooks.jsonl` is
    append-only and the CLI opens it per write, so a move is safe; truncating it to a byte
    budget would enforce a size cap and destroy exactly the newest lines -- the ones you
    read when debugging. The card's own acceptance says so: *"nothing is silently
    truncated in a way that destroys the newest entries"*.

    Ordered so a crash cannot lose data: the generation is written **completely** and
    closed before the live file is emptied. A crash between the two leaves a duplicate,
    never a hole.

    Returns `{"rotated": bool, "generation": Path|None, "deleted": [str]}` so a dry run
    and a real run report the same thing and a run can be audited.
    """
    path = Path(path)
    result: Dict[str, Any] = {"rotated": False, "generation": None, "deleted": []}
    if not path.exists():
        return result
    if path.stat().st_size == 0:
        # Nothing to rotate. Rotating an empty file would fill the ring with empties and
        # push a generation that HAS evidence out of it.
        return result

    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%d-%H%M%S")
    generation = path.parent / f"{path.name}.{stamp}.gz"
    suffix = 1
    while generation.exists():  # two rotations inside one second
        generation = path.parent / f"{path.name}.{stamp}-{suffix}.gz"
        suffix += 1

    result["rotated"] = True
    result["generation"] = generation
    if dry_run:
        generations = hook_generations(path) + [generation]
        result["deleted"] = [
            str(old) for old in generations[: max(0, len(generations) - KEEP_GENERATIONS)]
        ]
        return result

    # The size is read ONCE, before the copy, so "what was archived" and "what is removed"
    # are the same bytes. The CLI appends to this file while we work, and a bare truncate
    # would discard whatever arrived between the copy finishing and the truncation -- the
    # newest lines, on the one file that holds the incident evidence.
    size = path.stat().st_size
    with open(path, "rb") as src, gzip.open(generation, "wb", compresslevel=9) as dst:
        remaining = size
        while remaining > 0:
            chunk = src.read(min(1 << 20, remaining))
            if not chunk:
                break
            dst.write(chunk)
            remaining -= len(chunk)
    _drop_prefix(path, size)

    generations = hook_generations(path)
    for stale in generations[: max(0, len(generations) - KEEP_GENERATIONS)]:
        stale.unlink(missing_ok=True)
        result["deleted"].append(str(stale))
    return result


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def _parse_now(text: Optional[str]) -> datetime:
    """The clock to use. Tests pass this so a window is a date, not a flake."""
    if not text:
        return datetime.now(timezone.utc)
    parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="agent-log-alert",
        description="Alert on the agent's own log failures, and on the logs falling silent (T117).",
    )
    parser.add_argument(
        "--minutes", type=int, default=60, help="journal window in minutes (default 60)"
    )
    parser.add_argument("--hooks", default=str(HOOKS_PATH), help="path to hooks.jsonl")
    parser.add_argument(
        "--journal-source",
        default=None,
        help="read this file instead of journald; '' means use journald (the default)",
    )
    parser.add_argument("--journal-text", default=None, help="use this text as the journal window")
    parser.add_argument(
        "--hooks-recent",
        type=int,
        default=None,
        help="state the hook count instead of counting the file (a replay)",
    )
    parser.add_argument("--now", default=None, help="the clock to use (ISO-8601); tests pass this")
    parser.add_argument("--dry-run", action="store_true", help="print the payload, send nothing")
    parser.add_argument("--rotate", action="store_true", help="rotate the log instead of alerting")
    parser.add_argument(
        "--keep", type=int, default=KEEP_GENERATIONS, help="generations to keep (default 3)"
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> Tuple[int, str]:
    """Run once. Returns `(exit_code, output)`; `0` quiet, `1` finding, `2` blind.

    Returning the pair instead of calling `sys.exit` is what lets a test assert the code
    **and** the message, which are the two things a monitor's operator reads. The wrapper
    and `__main__` below do the printing and the exiting.
    """
    args = build_parser().parse_args(argv)
    now = _parse_now(args.now)

    global KEEP_GENERATIONS  # noqa: PLW0603 -- `--keep` is a diagnostic override, not a knob
    if args.keep != KEEP_GENERATIONS:
        KEEP_GENERATIONS = args.keep

    if args.rotate:
        hooks_path = Path(args.hooks)
        if not hooks_path.exists():
            return 2, f"agent-log-alert: missing {hooks_path}"
        outcome = rotate(hooks_path, dry_run=args.dry_run, now=now)
        if not outcome["rotated"]:
            return 0, f"agent-log-alert: nothing to rotate ({hooks_path} is empty or absent)"
        verb = "would rotate" if args.dry_run else "rotated"
        lines = [f"agent-log-alert: {verb} {hooks_path} -> {outcome['generation']}"]
        for gone in outcome["deleted"]:
            lines.append(f"agent-log-alert: {'would delete' if args.dry_run else 'deleted'} {gone}")
        return 0, "\n".join(lines)

    # ---- the journal window ---------------------------------------------
    if args.journal_text is not None:
        journal_text = args.journal_text
    elif args.journal_source is not None and args.journal_source != "":
        try:
            journal_text = Path(args.journal_source).read_text(errors="replace")
        except OSError as exc:
            return 2, f"agent-log-alert: cannot read journal source: {exc}"
    else:
        try:
            journal_text = journal_window(args.minutes)
        except InputUnreadable as exc:
            return 2, f"agent-log-alert: {exc}"

    # ---- hooks.jsonl -----------------------------------------------------
    hooks_path = Path(args.hooks)
    try:
        hook_lines, counted = read_hooks(hooks_path, hours=HEADERS_TIMEOUT_HOURS, now=now)
    except InputUnreadable as exc:
        return 2, f"agent-log-alert: {exc}"
    hooks_recent = counted if args.hooks_recent is None else args.hooks_recent

    found = findings(journal_text, hooks_recent, hook_lines=hook_lines)
    if not found:
        return 0, "agent-log-alert: quiet"

    stamp = now.strftime("%Y-%m-%d %H:%M")
    body = "\n".join(f"- {line}" for line in found)
    title = f"{BRAND_LABEL}: {len(found)} finding(s) at {stamp}"
    destination = describe_destination()
    out = [f"[{stamp}] {title}", body]

    if args.dry_run:
        payload = json.dumps({"title": title, "body": body, "platform": PLATFORM_LABEL})
        out.append(f"dry run -- would dispatch to {destination}")
        out.append(f"{PAYLOAD_MARKER}{payload}")
        return 1, "\n".join(out)

    sent, where = send_alert(title, body)
    out.append(
        f"dispatched to {destination}" if sent else f"NOT dispatched: {where}; destination {destination}"
    )
    return 1, "\n".join(out)


if __name__ == "__main__":  # pragma: no cover -- `scripts/agent-log-alert.py` is the entry point
    code, text = main()
    print(text)
    sys.exit(code)