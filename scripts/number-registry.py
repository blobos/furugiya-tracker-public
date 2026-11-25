#!/usr/bin/env python3
"""Regenerate and check `docs/number-registry.md` (T76).

    python3 scripts/number-registry.py             # print the table (claimed / in-flight /
                                                   # reserved / free, one row per number)
    python3 scripts/number-registry.py --write     # regenerate docs/number-registry.md
    python3 scripts/number-registry.py --check     # exit 1 on a duplicate in-flight number,
                                                   #   a card colliding with a §3 row, or a
                                                   #   merged card missing its §3 row
    python3 scripts/number-registry.py --from-json saved-board.json --check
                                                   # the same check against a saved snapshot

**Read-only.** It never writes `TASKS.md` and never writes to the Kanban board. `--write`
touches `docs/number-registry.md` and nothing else.

This file is the entry point the rest of the repo names (`CONTRIBUTING.md` §10, `TASKS.md`
§3 and the `TASKS.md` §T76 card). The logic lives in
`python_app/tools/number_registry.py` for one reason: the Docker `test` stage copies
`python_app/` and runs pytest over it, so putting the logic there is what lets the suite
cover the parser and the two collision rules. A `scripts/` module alone would be invisible
to the gate.

**It is a pre-flight, not a Docker gate**, and that is deliberate: `TASKS.md` is
`.dockerignore`d and the in-flight set comes from the host Kanban runtime, so an in-image
check would have neither input. See the generated file's *Running the check* section.

Sources, and which wins when they disagree:

* `TASKS.md` §3 -- the **claimed** set, and authoritative for it;
* the Kanban board (`PRE-ASSIGNED NUMBER: T<n>` in each card's prompt) -- the **in-flight**
  set, and this report is authoritative for that, because §3 cannot know about anything
  that has not merged;
* git (branch names, commit subjects) and `TASKS.md` prose -- the **reserved** set.

A number no source names is **free**. Exit code 2 (not 0) when an input cannot be read: a
check that cannot see the board must never report that a number is free.
"""

import os
import sys

TOOLS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "python_app", "tools")
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

import number_registry  # noqa: E402  (after the sys.path bootstrap above)


if __name__ == "__main__":
    sys.exit(number_registry.main())
