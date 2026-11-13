#!/usr/bin/env bash
#
# Container start-up: seed the SQLite database into the mounted volume on first boot,
# then hand off to the real command (`uvicorn app:app ...` for the dashboard,
# `python worker.py --daemon` for the worker).
#
# Why this is not a build step: the image must stay stateless. `bookmarks_parser.py`
# writes tracker.db, and baking that into the image layer would freeze the target list at
# build time -- and would be shadowed by the `tracker_data` volume on every run anyway.
#
# Race safety: the dashboard seeds first and the worker waits on its healthcheck, so only
# one process ever creates the DB. If the worker is started alone it seeds itself.
set -euo pipefail

cd /app

if [ -f data/tracker.db ]; then
    echo "[entrypoint] tracker.db found in /app/data -- skipping seed"
else
    echo "[entrypoint] no tracker.db in /app/data -- seeding from bookmarks.html + catalog"
    python bookmarks_parser.py
fi

# Display stack (Xvfb :99 + x11vnc + noVNC), so the in-UI CAPTCHA solve panel has a surface
# to show and a headed scan has somewhere to render. Best effort on purpose: a display
# failure must never abort the boot -- without it a headed request degrades to headless
# (§T24), which is exactly what the container did before this existed. Pid/log files go to
# /tmp (VNC_STATE_DIR), never into the tracker_data volume.
CAPTCHA_DISPLAY="${CAPTCHA_DISPLAY:-:99}"
CAPTCHA_X_SOCK="/tmp/.X11-unix/X${CAPTCHA_DISPLAY#:}"
if bash /app/vnc.sh start >/tmp/display-stack.log 2>&1 && [ -S "$CAPTCHA_X_SOCK" ]; then
    echo "[entrypoint] display stack up: Xvfb $CAPTCHA_DISPLAY + noVNC (log: /tmp/display-stack.log)"
else
    echo "[entrypoint] display stack NOT up (no socket at $CAPTCHA_X_SOCK) -- booting without one; headed scans degrade to headless. Log: /tmp/display-stack.log"
fi

exec "$@"
