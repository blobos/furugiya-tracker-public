#!/usr/bin/env bash
#
# sync-showcase.sh — build the public mirror from this private repo (TASKS.md §T59).
#
# The public repo is NOT a push of this repo's `main`. It is an orphan branch with
# one commit, because:
#
#   * most of `main`'s commits carry a personal email address, and a pushed commit
#     can never be unpublished; and
#   * `python_app/data/tracker.db` was committed once (`2014d2a`) and removed later
#     (`f8938f2`), so that blob is in every clone of `main` — and it holds the
#     whole brand catalogue.
#
# So the public tree is a fresh root: take `main`'s tree, overlay the sanitised
# files from `showcase/`, delete everything that must never ship, and refuse to
# commit if a single private brand name or the personal address is still there.
#
# USAGE
#   scripts/sync-showcase.sh --dry-run     # build + gate + commit, then roll back
#   scripts/sync-showcase.sh --no-push     # build + gate + commit, leave the branch
#   scripts/sync-showcase.sh               # build + gate + commit + push
#
# ENVIRONMENT
#   SOURCE_BRANCH  branch to mirror            (default: main)
#   ORPHAN_BRANCH  the public tree's branch    (default: showcase-root)
#   REMOTE         the public repo's remote    (default: showcase)
#   REMOTE_BRANCH  branch name in that repo    (default: main)
#   PUBLIC_NAME / PUBLIC_EMAIL  the public commit's identity
#                               (default: "Aaron Tsang" <7018624+blobos@users.noreply.github.com>,
#                               the owner's GitHub noreply address -- see docs/showcase.md §4.2)
#
# REQUIREMENTS
#   * run from anywhere inside the private repo; a clean working tree is required
#   * a `showcase` remote that answers (the public repo already exists)
#   * `gh auth login` first if you intend to push — see docs/showcase.md
#
# WHAT IT REFUSES
#   A tree that still contains a private brand, a personal email address, a `*.db`,
#   a `.env`, or `docs/handoff/`. Each refusal names the offending path and stops
#   before anything is committed, so a bad sync costs nothing to re-run.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

SOURCE_BRANCH="${SOURCE_BRANCH:-main}"
ORPHAN_BRANCH="${ORPHAN_BRANCH:-showcase-root}"
REMOTE="${REMOTE:-showcase}"
REMOTE_BRANCH="${REMOTE_BRANCH:-main}"

# The public tree's commit identity. The default is the owner's GitHub noreply
# address (`<id>+<user>@users.noreply.github.com`), which GitHub offers for exactly
# this purpose: it is published on the one commit, it is not a mailbox, and it links
# the commit to the account. Override it for a single run with PUBLIC_NAME /
# PUBLIC_EMAIL (docs/showcase.md §4.2).
PUBLIC_NAME="${PUBLIC_NAME:-Aaron Tsang}"
PUBLIC_EMAIL="${PUBLIC_EMAIL:-7018624+blobos@users.noreply.github.com}"

# Overlay sources, by the path they take in the tree. `showcase/` mirrors the
# real tree, so `<path>` is both where the file is read from
# (`showcase/<path>`) and where it lands (`<path>`).
#
# `showcase/README-public.md` is the one exception: it overlays `README.md`.
# `showcase/README.md` is not an overlay at all -- it documents this directory.
#
# The whole of `showcase/` is removed in step 4 after the overlay: it is this
# script's build input, not part of the public repo (docs/showcase.md §2).
OVERLAYS=(
  "python_app/bookmarks_parser.py"
  "python_app/config.py"
  "python_app/alerts/notifier.py"
  "python_app/alerts/rules.py"
  "python_app/scrapers/base.py"
  "python_app/scrapers/bazzstore.py"
  "python_app/scrapers/kindal.py"
  "python_app/scrapers/mercari.py"
  "python_app/scrapers/rakuten.py"
  "python_app/scrapers/secondstreet.py"
  "python_app/scrapers/trefac.py"
  "python_app/scrapers/vector_park.py"
  "python_app/tools/probe_alias_leaks.py"
  "python_app/tools/probe_brand_labels.py"
  "python_app/tools/probe_mercari_gate.py"
  "python_app/tools/purge_kindal.py"
  "python_app/tools/purge_mercari_padding.py"
  "python_app/tools/purge_offbrand_gate.py"
  "python_app/tools/purge_offbrand.py"
  "python_app/tools/purge_rakuten_padding.py"
  "python_app/templates/index.html"
  "python_app/database.py"
  "src/App.tsx"
  "src/components/NotifierPanel.tsx"
  "src/data/catalog.ts"
  "src/data/seedListings.ts"
  "src/utils/brandPicker.ts"
  "src/utils/brandPicker.test.ts"
  "src/utils/interleave.ts"
  "src/utils/interleave.test.ts"
  "src/utils/notifier.ts"
  "src/utils/notifier.test.ts"
)

# The one overlay whose source name differs from its destination.
OVERLAY_README_SOURCE="showcase/README-public.md"
OVERLAY_README_TARGET="README.md"

DRY_RUN=0
DO_PUSH=1
for arg in "$@"; do
  case "${arg}" in
    --dry-run) DRY_RUN=1 ;;
    --no-push) DO_PUSH=0 ;;
    -h|--help) sed -n '2,38p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown argument: %s (try --help)\n' "${arg}" >&2; exit 2 ;;
  esac
done

cd "${REPO_ROOT}"

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
info() { printf '   %s\n' "$*"; }
fail() { printf '\n\033[31mREFUSED:\033[0m %s\n' "$*" >&2; exit 1; }

ORIGINAL_REF="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
# Set the moment step 2 moves the worktree onto the orphan branch; the trap
# reads it because an unborn branch cannot be named back from HEAD.
ON_ORPHAN=0
FORBIDDEN_FILE=""
LEAKS=""

# `$?` is read on the first line, before anything else can clobber it.
cleanup() {
  local status=$?
  # `[ -n x ] && cmd` returns 1 when the test fails, which under `set -e` would
  # abort the trap before it can restore the branch. `|| true` keeps it inert.
  [ -n "${FORBIDDEN_FILE}" ] && rm -f "${FORBIDDEN_FILE}" "${FORBIDDEN_FILE}.parser.py" || true
  [ -n "${LEAKS}" ] && rm -f "${LEAKS}" || true
  # Never leave the caller on the orphan branch: on any exit path — a refusal, a
  # crash, Ctrl-C — the original branch is where the work belongs. A refusal that
  # stranded the user on a half-built tree would be the worst possible failure
  # mode for a script whose whole job is "stop before you publish".
  # `git rev-parse --abbrev-ref HEAD` answers "HEAD" on an unborn branch, so the
  # branch we are on has to be tracked, not re-derived. ON_ORPHAN is set once
  # step 2 has moved the worktree onto the orphan and cleared once it is back.
  if [ -n "${ORIGINAL_REF}" ] && [ "${ON_ORPHAN:-0}" -eq 1 ]; then
    git checkout --quiet -f "${ORIGINAL_REF}" || true
    # A refused run leaves no branch behind; a successful one keeps it.
    if [ "${status}" -ne 0 ] && [ "${KEEP_BRANCH:-0}" -eq 0 ]; then
      git branch --quiet -D "${ORPHAN_BRANCH}" 2>/dev/null || true
    fi
  fi
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# 0. Preconditions
# ---------------------------------------------------------------------------
say "0. preconditions"

git rev-parse --git-dir >/dev/null 2>&1 || fail "not inside a git repository (${REPO_ROOT})"

if [ -n "$(git status --porcelain)" ]; then
  git status --short >&2
  fail "the working tree is dirty. Commit or stash first: the sync checks files
       out over the real tree, so a dirty tree makes your edits
       indistinguishable from the overlay's."
fi
info "working tree clean"

git rev-parse --verify --quiet "refs/heads/${SOURCE_BRANCH}" >/dev/null \
  || fail "source branch '${SOURCE_BRANCH}' does not exist"
info "source branch: ${SOURCE_BRANCH} @ $(git rev-parse --short "${SOURCE_BRANCH}")"

[ -f showcase/README.md ] || fail "showcase/README.md is missing — run this from the private repo"

[ -f "${OVERLAY_README_SOURCE}" ] \
  || fail "overlay source missing: ${OVERLAY_README_SOURCE} (overlays ${OVERLAY_README_TARGET})"

for path in "${OVERLAYS[@]}"; do
  [ -f "showcase/${path}" ] || fail "overlay source missing: showcase/${path}"
done
info "${#OVERLAYS[@]} overlay file(s) present in showcase/, plus ${OVERLAY_README_TARGET}"

if [ "${DO_PUSH}" -eq 1 ] && [ "${DRY_RUN}" -eq 0 ]; then
  git remote get-url "${REMOTE}" >/dev/null 2>&1 \
    || fail "git remote '${REMOTE}' is not configured. Add it with:
       git remote add ${REMOTE} git@github.com:<you>/<public-repo>.git"
  info "remote ${REMOTE}: $(git remote get-url "${REMOTE}")"
fi

# ---------------------------------------------------------------------------
# 1. The private brand list this run must not publish
# ---------------------------------------------------------------------------
# Read from the PRIVATE catalogue at run time rather than a checked-in copy, so a
# brand added upstream is caught the first time it is synced.
say "1. deriving the forbidden brand list from ${SOURCE_BRANCH}'s catalogue"

FORBIDDEN_FILE="$(mktemp)"
git show "${SOURCE_BRANCH}:python_app/bookmarks_parser.py" > "${FORBIDDEN_FILE}.parser.py"

python3 - "${FORBIDDEN_FILE}" "${FORBIDDEN_FILE}.parser.py" <<'PY'
import ast
import re
import sys
import unicodedata

out_path, source_path = sys.argv[1], sys.argv[2]
tree = ast.parse(open(source_path, encoding="utf-8").read())
catalogue = next(
    node for node in tree.body
    if isinstance(node, ast.Assign)
    and any(getattr(t, "id", None) == "MASTER_CATALOG" for t in node.targets)
)
rows = ast.literal_eval(catalogue.value)

# The curated public set, folded. Anything else in the private catalogue is
# forbidden in the public tree.
SHOWCASE = {
    "yohji yamamoto", "yohji yamamoto pour homme", "yohji yamamoto all lines",
    "comme des garcons", "comme des garcons multi", "beautiful people",
    "mihara yasuhiro", "vivienne westwood man",
}


def fold(text):
    text = unicodedata.normalize("NFKD", text.lower())
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9 ]+", " ", text).strip()


terms = []
for row in rows:
    if fold(row.get("name") or "") in SHOWCASE:
        continue
    for key in ("name", "japanese_name"):
        value = (row.get(key) or "").strip()
        if value:
            terms.append(value)
    for alias in (row.get("aliases") or "").split(","):
        alias = alias.strip()
        if alias:
            terms.append(alias)

seen, ordered = set(), []
for term in terms:
    key = term.lower()
    if key not in seen:
        seen.add(key)
        ordered.append(term)

with open(out_path, "w", encoding="utf-8") as handle:
    for term in sorted(ordered):
        handle.write(term + "\n")
print(f"   {len(rows)} private catalogue rows -> {len(ordered)} forbidden term(s)")
PY
rm -f "${FORBIDDEN_FILE}.parser.py"

[ -s "${FORBIDDEN_FILE}" ] || fail "the forbidden brand list came out empty — the catalogue parser
       did not find MASTER_CATALOG, so the gate would pass anything. Fix the
       parser in this script before syncing."
info "$(wc -l < "${FORBIDDEN_FILE}" | tr -d ' ') term(s) must not appear; the curated brands are exempt"

# ---------------------------------------------------------------------------
# 2. Build the orphan branch
# ---------------------------------------------------------------------------
say "2. building ${ORPHAN_BRANCH} as a fresh root over ${SOURCE_BRANCH}"

# Re-root on every run: the public repo always holds exactly one commit, so there
# is no history to reconcile and a re-sync is a one-commit force-push.
ON_ORPHAN=1
git checkout --quiet --orphan "${ORPHAN_BRANCH}.new"
if git rev-parse --verify --quiet "refs/heads/${ORPHAN_BRANCH}" >/dev/null; then
  git branch --quiet -D "${ORPHAN_BRANCH}"
  info "re-rooted the existing ${ORPHAN_BRANCH}"
else
  info "created a new orphan branch — no commit history is carried over"
fi
git branch --quiet -m "${ORPHAN_BRANCH}"
git rm -rq --cached . >/dev/null 2>&1 || true

# Keep showcase/ outside the tree while it is emptied: the overlay in step 3
# reads from it, and the wipe below removes every path except .git.
OVERLAY_STASH="$(mktemp -d)"
cp -a showcase "${OVERLAY_STASH}/showcase"
find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +

info "bringing the tree over from ${SOURCE_BRANCH}"
git checkout "${SOURCE_BRANCH}" -- .
# `git checkout main -- .` already restores showcase/; only re-add it if the
# wipe left it missing, or the copy would land as showcase/showcase/.
if [ ! -d showcase ]; then
  cp -a "${OVERLAY_STASH}/showcase" showcase
fi
rm -rf "${OVERLAY_STASH}"
[ -f .gitignore ] && info ".gitignore came over with the tree (it keeps *.db out of the index)"

# ---------------------------------------------------------------------------
# 3. Overlay the sanitised files
# ---------------------------------------------------------------------------
say "3. overlaying showcase/ onto the real paths"

# `apply_overlay <source> <destination>`
apply_overlay() {
  local src="$1" dst="$2"
  if [ ! -f "${dst}" ]; then
    info "SKIP    ${dst} — ${SOURCE_BRANCH} no longer has it"
    return 0
  fi
  if cmp -s "${src}" "${dst}"; then
    info "same    ${dst}"
  else
    info "overlay ${dst} <- ${src}"
  fi
  cp "${src}" "${dst}"
}

apply_overlay "${OVERLAY_README_SOURCE}" "${OVERLAY_README_TARGET}"
for path in "${OVERLAYS[@]}"; do
  apply_overlay "showcase/${path}" "${path}"
done

# ---------------------------------------------------------------------------
# 4. Remove what must never ship
# ---------------------------------------------------------------------------
say "4. removing paths that must not ship"

# Two kinds of path, both deliberate and both written down (docs/showcase.md §2):
#
#   * what must never be published at all -- the database directory, the handoff
#     notes, every private dotenv, and `showcase/` itself (it has already been
#     overlaid by step 3; it is this script's build input, and the rename map in
#     it names both the private and the curated spelling, so shipping it would be
#     the leak it exists to prevent);
#   * what the public repo does not want -- the private decision record and the
#     two operator documents that point at it (`TASKS.md` quotes the watchlist as
#     evidence throughout; `PLAN.md` and `RUNNING.md` are its companions), and the
#     browser bookmark export a private reader made.
#
# The public repo gets README.md + docs/, not the backlog.
removed=0
for path in \
  python_app/data docs/handoff \
  .env .env.local .env.development .env.production \
  showcase \
  TASKS.md PLAN.md RUNNING.md \
  python_app/bookmarks.html; do
  if [ -e "${path}" ]; then
    info "removed ${path}"
    removed=$((removed + 1))
  fi
  rm -rf "${path}"
done

# Any straggling SQLite file or private dotenv, wherever it sits. `.env.example`
# is the one dotenv-shaped file that is allowed to ship.
SQLITE_OR_ENV='[.]db(-shm|-wal)?$|[.]db[.]bak|(^|/)[.]env([.].+)?$'
git ls-files > /tmp/t59-shipped.txt
grep -E "${SQLITE_OR_ENV}" /tmp/t59-shipped.txt > /tmp/t59-drop.txt || true
grep -v "[.]env[.]example" /tmp/t59-drop.txt > /tmp/t59-drop2.txt || true
while IFS= read -r path; do
  if [ -n "${path}" ]; then
    info "removed ${path}"
    rm -f "${path}"
    removed=$((removed + 1))
  fi
done < /tmp/t59-drop2.txt
rm -f /tmp/t59-shipped.txt /tmp/t59-drop.txt /tmp/t59-drop2.txt

info "${removed} path(s) removed"
# ---------------------------------------------------------------------------
# 5. The pre-push gate — the deliverable, not an afterthought
# ---------------------------------------------------------------------------
say "5. pre-push gate"

git add -A
git diff --cached --name-only > /tmp/t59-staged.txt

require_present() {
  if grep -qxF "$1" /tmp/t59-staged.txt; then
    info "OK   $1 is in the tree"
    return 0
  fi
  fail "$1 is missing from the public tree. docs/showcase.md promises a reader will
       find it; restore it in ${SOURCE_BRANCH}."
}

require_absent() {
  if grep -qE "$1" /tmp/t59-staged.txt; then
    printf '\n\033[31mREFUSED:\033[0m %s is staged and must not be:\n' "$2" >&2
    grep -E "$1" /tmp/t59-staged.txt >&2
    exit 1
  fi
  info "OK   $2 is absent"
}

# --- 5a. no SQLite database, anywhere -------------------------------------
if grep -qE '[.]db(-shm|-wal)?$|[.]db[.]bak' /tmp/t59-staged.txt; then
  printf '\n\033[31mREFUSED:\033[0m a SQLite file is staged:\n' >&2
  grep -E '[.]db(-shm|-wal)?$|[.]db[.]bak' /tmp/t59-staged.txt >&2
  printf '         `2014d2a` committed python_app/data/tracker.db and that blob holds\n' >&2
  printf '         the whole brand catalogue. No .db may ever reach the public tree.\n' >&2
  exit 1
fi
info "OK   no .db anywhere in the tree"

# --- 5b. no .env, no docs/handoff/, .env.example present ------------------
require_absent '(^|/)[.]env($|[.][^e]|[.]e[^x])' "a dotenv file other than .env.example"
require_absent '^docs/handoff/' "docs/handoff/"
require_present ".env.example"
require_present "README.md"

# .env.example ships, but only if it carries no real credential: a value that is
# neither empty nor an obvious placeholder would be published.
grep -nE '^[A-Z0-9_]+=.?[^"#]{12,}' .env.example > /tmp/t59-env.txt || true
grep -viE 'example|placeholder|your|change|xxx|todo|localhost|127[.]0[.]0[.]1|<|MY_APP_URL|DISABLED_PLATFORMS|VNC_URL' \
  /tmp/t59-env.txt > /tmp/t59-env2.txt || true
if [ -s /tmp/t59-env2.txt ]; then
  printf '\n\033[31mREFUSED:\033[0m .env.example looks like it holds a real value:\n' >&2
  cat /tmp/t59-env2.txt >&2
  printf '         Every value there is published. Empty it, or make it a placeholder.\n' >&2
  exit 1
fi
rm -f /tmp/t59-env.txt /tmp/t59-env2.txt
info "OK   .env.example carries no long literal value"

# --- 5c. no private brand anywhere in the tree ----------------------------
LEAKS="$(mktemp)"
term_count=0
while IFS= read -r term; do
  if [ -n "${term}" ]; then
    term_count=$((term_count + 1))
    # -w whole word, so a short brand name cannot fire on a lockfile hash or on
    # `lefafort`-style text; -F fixed string (the terms contain `.` and `-`),
    # -i case-insensitive, -n line numbers, -I skip binaries. A Latin term inside
    # a longer word is a different brand by the product's own matcher rule, so
    # this gate uses the same notion of a match the scrapers do.
    # Scan the TRACKED files (`git ls-files`), not the working directory: this is
    # exactly the set `git add -A` will publish, and it cannot wander into .git/
    # (whose logs carry private branch names) or any untracked scratch file.
    git ls-files -z | xargs -0 grep -inIw -- "${term}" >>"${LEAKS}" 2>/dev/null || true
  fi
done < "${FORBIDDEN_FILE}"

if [ -s "${LEAKS}" ]; then
  printf '\n\033[31mREFUSED:\033[0m a private brand name is still in the public tree.\n\n' >&2
  # Group by file so the report says WHICH overlays are missing, not 40 raw lines.
  cut -d: -f1 "${LEAKS}" | sort | uniq -c | sort -rn > /tmp/t59-byfile.txt || true
  printf '         %s file(s) still name a private brand, most first:\n' \
    "$(wc -l < /tmp/t59-byfile.txt | tr -d ' ')" >&2
  head -25 /tmp/t59-byfile.txt >&2
  rm -f /tmp/t59-byfile.txt
  printf '\n' >&2
  head -10 "${LEAKS}" >&2
  printf '\n' >&2
  printf '         Add the file it appears in to showcase/ and to OVERLAYS in this\n' >&2
  printf '         script, then re-run. The showcase must not leak the full brand\n' >&2
  printf '         list from a secondary file — that is the point of the exercise.\n' >&2
  exit 1
fi
info "OK   ${term_count} private brand term(s) grepped, none present"

# --- 5d. no personal email anywhere in the tree ---------------------------
# The scan pattern is built from a variable so this script does not match
# itself, and the sync script is exempt by path anyway.
MAIL_DOMAIN="@""gmail.com"
git ls-files -z | xargs -0 grep -inI -e "${MAIL_DOMAIN}" \
  | grep -v '^scripts/sync-showcase.sh:' > /tmp/t59-mail.txt 2>/dev/null || true
if [ -s /tmp/t59-mail.txt ]; then
  printf '\n\033[31mREFUSED:\033[0m a personal email address is in the public tree:\n' >&2
  head -20 /tmp/t59-mail.txt >&2
  exit 1
fi
rm -f /tmp/t59-mail.txt
info "OK   no personal email address in the tree"

# --- 5e. the catalogue is the curated set and nothing else -----------------
BRAND_CHECK="$(python3 scripts/showcase-catalogue-check.py python_app/bookmarks_parser.py)"
if [ "${BRAND_CHECK}" != "ok" ]; then
  printf '\n\033[31mREFUSED:\033[0m the public catalogue is not the curated set (%s).\n' "${BRAND_CHECK}" >&2
  printf '         showcase/bookmarks_parser.py must define the curated brands and\n' >&2
  printf '         nothing else — any extra row means the watchlist leaked back in.\n' >&2
  exit 1
fi
info "OK   the public catalogue is the curated set (5 brands over 6 rows)"

UI_ROWS="$(grep -cE '^  [{] id: "[0-9]+", name:' src/data/catalog.ts || true)"
if [ "${UI_ROWS}" != "6" ]; then
  printf '\n\033[31mREFUSED:\033[0m src/data/catalog.ts holds %s row(s), not 6.\n' "${UI_ROWS}" >&2
  printf '         It must carry the same curated set as the Python catalogue.\n' >&2
  exit 1
fi
info "OK   the UI catalogue holds the same curated set"

# ---------------------------------------------------------------------------
# 6. Commit with the neutral identity
# ---------------------------------------------------------------------------
say "6. committing"

git -c user.name="${PUBLIC_NAME}" -c user.email="${PUBLIC_EMAIL}" \
    commit --quiet --no-verify -m "Initial public mirror of the Japanese designer tracker

A sanitised snapshot of a private cross-site listing aggregator: the scrapers,
the API, the React dashboard and the test suites, with a curated five-brand
catalogue in place of the private one.

Squashed to a single commit on purpose. The private repository's history is not
public, and this branch shares no commit with it.

Generated by scripts/sync-showcase.sh from the private repository."

COMMIT_EMAIL="$(git log -1 --format=%ae)"
[ "${COMMIT_EMAIL}" = "${PUBLIC_EMAIL}" ] \
  || fail "the commit is authored as ${COMMIT_EMAIL}, not ${PUBLIC_EMAIL}"

COMMIT_COUNT="$(git rev-list --count HEAD)"
[ "${COMMIT_COUNT}" = "1" ] \
  || fail "${ORPHAN_BRANCH} has ${COMMIT_COUNT} commits; the public repo must have exactly 1"
info "OK   one commit, authored by ${PUBLIC_NAME} <${PUBLIC_EMAIL}>"

git log --format='%ae %ce' > /tmp/t59-authors.txt
grep -q '@gmail.com' /tmp/t59-authors.txt && {
  printf '\n\033[31mREFUSED:\033[0m a personal email address is in the orphan history:\n' >&2
  cat /tmp/t59-authors.txt >&2
  exit 1
}
rm -f /tmp/t59-authors.txt
info "OK   no personal email in git log"
info "tree: $(git ls-files | wc -l | tr -d ' ') file(s)"

# ---------------------------------------------------------------------------
# 7. Push, or stop here
# ---------------------------------------------------------------------------
if [ "${DRY_RUN}" -eq 1 ]; then
  say "7. dry run — discarding ${ORPHAN_BRANCH} and returning to ${ORIGINAL_REF}"
  ON_ORPHAN=0
git checkout --quiet "${ORIGINAL_REF}"
  git branch --quiet -D "${ORPHAN_BRANCH}"
  info "the gate passed; nothing was pushed and no branch was kept"
  exit 0
fi

if [ "${DO_PUSH}" -eq 0 ]; then
  say "7. --no-push — leaving ${ORPHAN_BRANCH} in place"
  ON_ORPHAN=0
git checkout --quiet "${ORIGINAL_REF}"
  info "push it yourself with:"
  info "  git push --force ${REMOTE} ${ORPHAN_BRANCH}:${REMOTE_BRANCH}"
  exit 0
fi

say "7. pushing to ${REMOTE}"
git push --force "${REMOTE}" "${ORPHAN_BRANCH}:${REMOTE_BRANCH}"
ON_ORPHAN=0
git checkout --quiet "${ORIGINAL_REF}"
info "back on ${ORIGINAL_REF}; ${ORPHAN_BRANCH} left in place for inspection"
info "verify with: gh repo view"
