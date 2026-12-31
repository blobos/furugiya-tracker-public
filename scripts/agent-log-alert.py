#!/usr/bin/env python3
"""Alert on the agent's own log failures, and on the logs falling silent (T117).

    python3 scripts/agent-log-alert.py                  # one pass; exit 0 quiet / 1 finding / 2 blind
    python3 scripts/agent-log-alert.py --dry-run        # print the payload, send nothing
    python3 scripts/agent-log-alert.py --rotate         # the cap: gzip + keep 3 generations
    python3 scripts/agent-log-alert.py --rotate --dry-run
    python3 scripts/agent-log-alert.py --minutes 1440    # a day's window instead of an hour

Exit codes are the whole interface for a timer, so they are deliberate:

* ``0`` quiet -- nothing crossed a threshold and nothing is missing;
* ``1`` a finding (**an alert, not a failure**: the unit sets ``SuccessExitStatus=0 1``,
  so a finding lands in the journal and in a push notification without the unit going
  red);
* ``2`` an input could not be read. ``2`` is deliberately **not** ``0``: §T76's lesson,
  a check that cannot see its input must never report "all clear", because that is
  exactly the report that let a seven-day outage read as a healthy system.

It reads `journalctl --user -u litellm` and `~/.cline/data/logs/hooks.jsonl` (plus its
rotated `.gz` generations) and **sends nothing unless a finding exists**, through the
repo's own `alerts/notifier.py` transport with the credential passed as an argument
(§T12) -- so it needs neither the app database nor a running dashboard.

The logic lives in `python_app/tools/agent_log_alert.py` for the reason
`scripts/number-registry.py` gives: the Docker `test` stage copies `python_app/` and runs
pytest over it, so putting the logic there is what lets the suite cover the thresholds,
the absence rules and the cap. A `scripts/` module alone would be invisible to the gate.

**It is not a Docker gate**, and cannot be: the two logs it reads are the *host's* --
journald's storage is root-owned and `~/.cline/` belongs to the CLI runtime -- so the
image would have neither input. The five cases that matter run in the image against
fixtures; the live read is the runbook's step (`docs/runbooks/agent-log-hygiene.md`).
"""

import os
import sys

# Same bootstrap as `scripts/number-registry.py`: the logic is one directory away and
# `python_app/` is not an installed package.
APP_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "python_app")
for path in (APP_DIR, os.path.join(APP_DIR, "tools")):
    if path not in sys.path:
        sys.path.insert(0, path)

import agent_log_alert  # noqa: E402  (after the sys.path bootstrap above)


if __name__ == "__main__":
    code, text = agent_log_alert.main()
    print(text)
    sys.exit(code)