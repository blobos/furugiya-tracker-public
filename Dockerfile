# syntax=docker/dockerfile:1
#
# One image, two containers (see docker-compose.yml): the FastAPI dashboard
# (`fashion-dashboard`) and the scheduled scraper (`fashion-worker`) run the same Python
# tree and differ only by their command.
#
# The dashboard also carries the React UI: `npm run build` runs in the Node stage below
# and its `dist/` lands at /app/web, which `app.py` serves at `/`. That is the point of
# the second stage -- without it the container could only show the legacy Jinja page
# (still available at /legacy), which is not what `npm run dev` shows.

# ---------------------------------------------------------------------------
# Stage 1 -- React dashboard (`src/` + root index.html)
# ---------------------------------------------------------------------------
# Node 22 (bookworm, not alpine) so @tailwindcss/oxide's glibc native binding resolves;
# the repo README requires Node >= 20 for a fresh Tailwind v4 build.
# VITE_API_BASE is intentionally empty: an empty base makes every API call relative,
# which is what lets the dashboard work on any host/port it is reached through.
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts tsconfig.json ./
COPY src ./src
COPY public ./public
ARG VITE_API_BASE=
ENV VITE_API_BASE=${VITE_API_BASE}
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 1b -- frontend gate (TASKS.md §T28)
# ---------------------------------------------------------------------------
# `web` builds the UI but never type-checks it: `vite build` strips types through
# esbuild, so `tsc` errors and the utils suite (src/utils/interleave.test.ts, the
# §T23 brand round-robin comparator) never ran anywhere -- a UI change was verified by
# "the bundle compiled" alone (2026-10-30 handoff, Known gap). This stage reuses the
# `web` layer, so `node_modules`, `tsc` and `tsx` are already installed and the only
# cost is the two commands:
#   docker build --target check .
# Both scripts live in package.json (`lint` = `tsc --noEmit`, `test:utils` = tsx).
FROM web AS check
RUN npm run lint && npm run test:utils

# ---------------------------------------------------------------------------
# Stage 2 -- pytest image (dev group only; never the runtime target)
# ---------------------------------------------------------------------------
# The runtime image installs with --no-dev, so pytest is not in it. This stage adds the dev group
# for tests, and because it is declared *before* the runtime stage the default build target used by
# `docker compose build` still produces the runtime image. Build it explicitly when you want the
# suite (host `uv run pytest` is legacy):
#   docker build --target test -t furugiya-test .
#   docker run --rm furugiya-test
FROM mcr.microsoft.com/playwright/python:v1.62.0-noble AS test

COPY --from=ghcr.io/astral-sh/uv:0.11.28 /uv /uvx /usr/local/bin/

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH

WORKDIR /app

# dev group on purpose: `uv sync` without --no-dev installs pytest from uv.lock.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project

COPY python_app/ ./

# data/ is .dockerignore'd, so config.DATA_DIR is created empty on import and every test that needs
# a database builds its own in a temp dir.
CMD ["python", "-m", "pytest", "tests", "-q"]

# ---------------------------------------------------------------------------
# Stage 3 -- Python + Chromium (dashboard and worker)
# ---------------------------------------------------------------------------
# The Playwright base image is what makes this viable at all: it ships Chromium plus every
# shared library the browser needs, and its tag is version-matched to the Playwright
# release. `playwright` is pinned at 1.62.0 in uv.lock, so this tag has to move in
# lockstep with it -- a mismatch means Chromium will not launch.
FROM mcr.microsoft.com/playwright/python:v1.62.0-noble

# uv is the only installer this repo allows (.clinerules) and uv.lock is the source of
# truth, so the image gets exactly what `uv sync --frozen` resolves. Pinned to the same uv
# as the dev box (`uv --version` -> 0.11.28).
COPY --from=ghcr.io/astral-sh/uv:0.11.28 /uv /uvx /usr/local/bin/

# UV_PYTHON_DOWNLOADS=never makes a wrong base image fail loudly instead of silently
# downloading a second interpreter: the image's own python (3.12, satisfies
# requires-python >= 3.11) must be the one used. UV_PROJECT_ENVIRONMENT points the project
# venv at /opt/venv and PATH/VIRTUAL_ENV put it first, so plain `python` / `uvicorn` work.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH

WORKDIR /app

# Dependencies before code: pyproject.toml + uv.lock change far less often than the
# scrapers, so a code edit reuses this layer instead of re-resolving the whole tree.
# --no-install-project: the app is run from the working directory (its modules import
# cwd-relative, e.g. `from config import ...`), so there is no package to install.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

# Display stack for the in-UI CAPTCHA solve surface (TASKS.md §T27). Xvfb already ships in
# the Playwright base image; these three do not. `novnc` is the web client websockify serves
# from /usr/share/novnc (it pulls nodejs for its build tooling -- that dependency is most of
# the image growth), and `iproute2` gives `vnc.sh` the `ss` its readiness check uses; without
# it those warnings would be false negatives. Installed *before* the app code so editing a
# scraper never re-runs apt.
RUN apt-get update \
    && apt-get install -y --no-install-recommends x11vnc novnc websockify iproute2 \
    && rm -rf /var/lib/apt/lists/*

# Application code. `python_app/` lands at /app, which makes config.BASE_DIR resolve to
# /app and DATA_DIR to /app/data -- the path the compose volume mounts and the path the
# entrypoint seeds. data/ and .env are excluded by .dockerignore, so nothing private or
# stale is baked in.
COPY python_app/ ./
# The built React dashboard (`index.html` + `assets/`) sits next to app.py, so `/` serves
# exactly what `npm run dev` serves locally; the legacy Jinja dashboard moves to `/legacy`.
COPY --from=web /web/dist ./web
RUN chmod +x /app/entrypoint.sh

EXPOSE 8080

# Seeds tracker.db into the volume on first boot, then execs the CMD.
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080"]
