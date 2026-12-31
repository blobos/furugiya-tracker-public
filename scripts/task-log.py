#!/usr/bin/env python3
"""One file per card under `docs/tasks/`, plus a generated index (T116).

    python3 scripts/task-log.py --list            # one line per card -- read this, not TASKS.md
    python3 scripts/task-log.py --show T104       # that card's body, and nothing else
    python3 scripts/task-log.py --index           # regenerate docs/tasks/INDEX.md
    python3 scripts/task-log.py --check           # the number check, over the same document
    python3 scripts/task-log.py --split           # the ONE-SHOT migration (refuses to run twice)
    python3 scripts/task-log.py --verify          # 0 = the parts reassemble byte for byte
    python3 scripts/task-log.py --add-card f.md --number T116   # a new card, in the new format

**Why this exists.** `TASKS.md` was **13,779 lines / 1,455,950 bytes** on 2026-12-03, and its
§4 card bodies alone were 1,180,121 bytes of that. Every card's brief prints the file, so a
card that needed one row read a megabyte -- `f2dce` (T104) spent 288 KB in 10 `read_files`
calls and 28 of its 94 turns ran past 300 s. Card bodies now live in `docs/tasks/T<n>.md`;
`TASKS.md` keeps a heading and a one-line pointer per card, and stays navigable because every
top-level section divider is left in place.

**The trap this tool had to avoid.** The number registry parses `TASKS.md` for the closing
analysis (§T109) and for the board ids that prove a card merged (§T76). Moving the bodies
would have blinded it: every finished card would report all six closing headings missing, and
every merged card would look in-flight again. So the pointer is expanded by
`number_registry.expand_pointers()` *before* parsing, byte-identically to what it replaced,
and `python3 scripts/number-registry.py --check` prints the same report before and after.

**Read-only** except `--split` (once), `--index` and `--add-card`. It never touches
`TASKS.md`'s §1–§3, and `--verify` writes nothing at all.

The logic lives in `python_app/tools/task_log.py` for the same reason `number_registry.py`
does: the Docker `test` stage copies `python_app/`, so that is the only place the suite can
see it. This file is the thin entry point.
"""

import os
import sys

TOOLS_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "python_app", "tools"
)
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

import task_log  # noqa: E402  (after the sys.path bootstrap above)


if __name__ == "__main__":
    sys.exit(task_log.main())