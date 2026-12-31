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
    python3 scripts/number-registry.py --closing-analysis T<n>
                                                   # does ONE card carry the six closing
                                                   # headings? 0 clean / 1 missing / 2 no section 4 entry

`--check` also **warns** (exit code stays 0) about a number the board reports as CLOSED whose
work is not on `main` -- §T94. That warning is about **delivery**, not numbers: the board's
one terminal column cannot tell a card that delivered from one that was abandoned, so a closed
card is judged by git instead (`git merge-base --is-ancestor <ref> main`, plus the `(T<n>)`
subject trailer `CONTRIBUTING.md` §6 requires). It is a warning because a duplicate card
closed in favour of the re-issue that did merge is a legitimate closure; naming the card, the
number and both failed proofs is what makes the two cases distinguishable.

`--check` also **warns** (exit code stays 0) with a **`closing analysis`** finding -- §T109 --
when a card recorded as finished in `TASKS.md` §4 is missing any of the six closing headings
`CONTRIBUTING.md` §7 and `.clinerules` mandate, or the three-sentence summary that ends them. A
card's closing *message* is not stored anywhere this repo can read, so the finding is enforced at
the durable half: the §4 entry. `--closing-analysis T<n>` answers that question for one card with
no board and no git (exit 0 clean, 1 missing, 2 no §4 entry). It is a warning because it fires on
the 90 cards that closed before the rule existed.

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
