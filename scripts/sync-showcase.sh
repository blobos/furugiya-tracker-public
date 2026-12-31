#!/usr/bin/env bash
#
# sync-showcase.sh — build the public mirror from this private repo (TASKS.md §T59, §T97).
#
# The public repo is NOT a push of this repo's `main`. Its history is an orphan line,
# because:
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
# IT BUILDS IN ITS OWN WORKTREE (§T97). The tree is assembled in `.git/showcase-build`,
# never in the caller's worktree. The first version ran `git checkout --orphan` in
# whatever tree it was invoked from, so for the whole duration of a build the caller's
# tree was checked out on the PUBLIC branch — no `TASKS.md`, no private catalogue — and
# any gate run in that window read the wrong tree while looking like it passed. This
# script never checks the caller out, and it verifies on EVERY exit path that the
# caller is still on the branch it started on, failing loudly if not.
#
# THE GRAFT IS PERMANENT (§T97). Each run builds a new commit, then
# `git merge --allow-unrelated-histories -s ours` re-attaches the mirror's OLDEST
# commit (`be94ec8`, 2026-11-13) as an ancestor, so a routine publish can never
# truncate the public history again. `-s ours` keeps the new tree whole, and the tree
# hash is asserted unchanged across the graft — that assertion is what makes a
# force-push safe.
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
#   * run from inside the private repo, ON `SOURCE_BRANCH`, with a clean tree
#   * a `showcase` remote that answers (the public repo already exists)
#   * `gh auth login` first if you intend to push — see docs/showcase.md
#
# WHAT IT REFUSES
#   A dirty tree, or a checkout that is not `SOURCE_BRANCH`, before anything is read
#   (the §T97 guard: the build must never happen in the private tree). Then a tree
#   that still contains a private brand, a personal email address, a `*.db`, a
#   `.env`, or `docs/handoff/`. Each refusal names the offending path and stops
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
  # T92: the files below were added to the tree after the first publish and are the
  # only place a private brand name appears in them — prose, a docstring or a fixture,
  # never the public behaviour. Each was drifted past the overlay list, so the gate
  # refused them; `showcase/<path>` carries the same file with the name stated as a shape.
  "python_app/worker.py"
  "python_app/app.py"
  "python_app/tools/number_registry.py"
  "python_app/tools/probe_single_word_aliases.py"
  "python_app/scrapers/base.py"
  "python_app/scrapers/bazzstore.py"
  "python_app/scrapers/kindal.py"
  "python_app/scrapers/mercari.py"
  "python_app/scrapers/rakuten.py"
  "python_app/scrapers/secondstreet.py"
  "python_app/scrapers/trefac.py"
  "python_app/scrapers/vector_park.py"
  "python_app/tools/probe_alias_leaks.py"
  "python_app/tools/retire_belt_search_targets.py"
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
  # T108: §T85's per-platform-pull docstring cites a private brand as the server's own
  # sentence (*"'<brand>' has no target on kindal…"*). The file was never in the overlay
  # list, so the sentence shipped verbatim and the 97-term gate refused the resync. The
  # copy says the brand as a shape; no identifier, route string, type or logic differs.
  "src/utils/notifierApi.ts"
  # T92: the Brands-page half of the same drift — the page, the form, the dropdown and
  # the brand-identity module/suite all grew a brand name past the overlay.
  "src/utils/brandsPage.ts"
  "src/utils/brandsPage.test.ts"
  "src/utils/brandMatch.ts"
  "src/utils/brandMatch.test.ts"
  "src/utils/brandDropdown.ts"
  "src/utils/brandDropdown.test.ts"
  # T181: the brand list language suite. Its fixtures name brands the way the dropdown suite's
  # do, so it is an overlay like any other — same checks, curated spellings only.
  "src/utils/brandLanguage.test.ts"
  "src/utils/catalogSearch.test.ts"
  "src/components/BrandsPage.tsx"
  "src/components/BrandForm.tsx"
  # T92: the test modules carry brand names in their FIXTURES (a stored title, a
  # seeded row, a measured example), so each is an overlay like any other. Their
  # counts are unchanged -- only the spelling of the brand a fixture is about.
  "python_app/tests/test_belt_search_retired.py"
  "python_app/tests/test_brand_alias_tokens.py"
  "python_app/tests/test_brand_platforms.py"
  "python_app/tests/test_brand_scan.py"
  "python_app/tests/test_brand_umbrellas.py"
  "python_app/tests/test_brands_api.py"
  "python_app/tests/test_feed_sort.py"
  "python_app/tests/test_mercari_url_exclusions.py"
  "python_app/tests/test_notifier_links.py"
  "python_app/tests/test_private_brand_block.py"
  "python_app/tests/test_probe_single_word_aliases.py"
  # T97: added by §T98 (merged 2026-11-26) and drifted past the overlay the same way
  # §T92's 25 files did — its docstring cites a private brand twice as the measured
  # example. Only the spellings change; every count, price and assertion is identical.
  "python_app/tests/test_trefac_sale_price.py"
  # T125: the shop-URL card's tool and its two suites. `mercari.py` was ALREADY an overlay
  # (§T92) and needed only its usual one-line spelling; the tool file is new here, and both
  # suites use the measured payload and the reported id. No identifier, count, price or
  # assertion differs between the copy and the private file — only the brand spellings.
  "python_app/tools/repair_mercari_shop_urls.py"
  "python_app/tests/test_mercari_shop_urls.py"
  "python_app/tests/test_repair_mercari_shop_urls.py"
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
    --help) sed -n '2,57p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown argument: %s (try --help)\n' "${arg}" >&2; exit 2 ;;
  esac
done

cd "${REPO_ROOT}"

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
info() { printf '   %s\n' "$*"; }
fail() { printf '\n\033[31mREFUSED:\033[0m %s\n' "$*" >&2; exit 1; }

# The branch the CALLER is on. This script never moves it (§T97): the build lives in
# its own worktree. It is recorded here only so every exit path can prove the caller
# was never moved -- see `cleanup`.
ORIGINAL_REF="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"

# The build worktree (§T97). `BUILD_WORKTREE` is set once step 2 has created it and
# cleared once it has been removed; the trap removes it on every path that leaves it
# behind, so a crash cannot leak a second checkout into the repo.
BUILD_WORKTREE=""
BUILD_BRANCH=""
FORBIDDEN_FILE=""
LEAKS=""

# `$?` is read on the first line, before anything else can clobber it.
cleanup() {
  local status=$?
  # `[ -n x ] && cmd` returns 1 when the test fails, which under `set -e` would
  # abort the trap before it can restore the branch. `|| true` keeps it inert.
  [ -n "${FORBIDDEN_FILE}" ] && rm -f "${FORBIDDEN_FILE}" "${FORBIDDEN_FILE}.parser.py" || true
  [ -n "${LEAKS}" ] && rm -f "${LEAKS}" || true
  [ -n "${OVERLAY_STASH:-}" ] && rm -rf "${OVERLAY_STASH}" || true

  # Tear the build worktree down first: while it exists it holds BUILD_BRANCH checked
  # out, and `git branch -D` refuses a branch that a worktree has checked out.
  if [ -n "${BUILD_WORKTREE}" ]; then
    git -C "${REPO_ROOT}" worktree remove --force "${BUILD_WORKTREE}" >/dev/null 2>&1 || true
    git -C "${REPO_ROOT}" worktree prune >/dev/null 2>&1 || true
  fi

  # A refused run leaves no branch behind; a successful one keeps it. KEEP_BRANCH is
  # set by the paths that mean to leave the mirror in place for inspection.
  if [ -n "${BUILD_BRANCH}" ] && [ "$status" -ne 0 ] && [ "${KEEP_BRANCH:-0}" -eq 0 ]; then
    git -C "${REPO_ROOT}" branch --quiet -D "${BUILD_BRANCH}" >/dev/null 2>&1 || true
  fi

  # THE §T97 GUARD, HALF (b): the caller must be exactly where it started. Nothing in
  # this script checks the caller out any more, so this can only fire if a future edit
  # reintroduces the old behaviour -- which is precisely the regression it is here to
  # catch. It is checked on EVERY exit path, including success, and it FAILS LOUDLY:
  # a silent restore would hide the window it is meant to prove never happened.
  local now_ref
  now_ref="$(git -C "${REPO_ROOT}" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  if [ -n "${ORIGINAL_REF}" ] && [ "${now_ref}" != "${ORIGINAL_REF}" ]; then
    printf '\n\033[31mFATAL:\033[0m the caller was moved off %s onto %s.\n' \
      "${ORIGINAL_REF}" "${now_ref:-<unborn>}" >&2
    # Restore, and STILL fail. The restore is best-effort so the user is not stranded
    # on an unborn branch; the non-zero exit is non-negotiable, because a script whose
    # last act was to move the private tree must never look like it succeeded.
    git -C "${REPO_ROOT}" checkout --quiet -f "${ORIGINAL_REF}" >/dev/null 2>&1 || true
    local after_restore
    after_restore="$(git -C "${REPO_ROOT}" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    if [ "${after_restore}" = "${ORIGINAL_REF}" ]; then
      printf '         Restored to %s automatically; this run still FAILS.\n\n' "${ORIGINAL_REF}" >&2
    else
      printf '         Could not restore it. Do it by hand:  git checkout %s\n\n' "${ORIGINAL_REF}" >&2
    fi
    exit 1
  fi
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# 0. Preconditions
# ---------------------------------------------------------------------------
say "0. preconditions"

git rev-parse --git-dir >/dev/null 2>&1 || fail "not inside a git repository (${REPO_ROOT})"

# THE §T97 GUARD, HALF (a): refuse BEFORE anything is read, and in particular before
# anything is checked out. The first version built the mirror by checking the orphan
# out in this very tree, so a dirty tree did not merely mix the user's edits with the
# overlay's -- for the length of the run this repo was not on `main` at all.
if [ -n "$(git status --porcelain)" ]; then
  git status --short >&2
  fail "the working tree is dirty. Commit or stash first, then re-run.
       (The build now happens in its own worktree, but a dirty tree still means the
       tree being mirrored is not the tree you think it is.)"
fi
info "working tree clean"

ON_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
[ "${ON_BRANCH}" = "${SOURCE_BRANCH}" ] \
  || fail "this checkout is on '${ON_BRANCH:-<unborn>}', not ${SOURCE_BRANCH}.
       The mirror is cut from ${SOURCE_BRANCH}, so a run from here would publish a
       branch's tree under main's name. Switch first:  git switch ${SOURCE_BRANCH}"
info "checked out on ${SOURCE_BRANCH} (the branch being mirrored)"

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
# 2. Build the orphan branch — in a worktree of its own (§T97)
# ---------------------------------------------------------------------------
say "2. building ${ORPHAN_BRANCH} as a fresh root over ${SOURCE_BRANCH}"

# WHY A WORKTREE AND NOT THE CALLER'S TREE (§T97). Until this card, step 2 ran
# `git checkout --orphan` in whatever worktree the script was invoked from. For the
# length of the build this repo was therefore checked out on the PUBLIC branch: no
# `TASKS.md`, no private catalogue, and `python3 scripts/number-registry.py --check`
# answering `cannot read .../TASKS.md`. A gate run in that window read the wrong tree
# while looking exactly like a passing one, and a crash inside it left the private
# worktree on the public branch -- the "staged wide deletions" state this repo has
# hit before. The trap restored the branch on exit, but a window you have to restore
# from is a window you should not open.
#
# So the build lives in `${GIT_COMMON_DIR}/showcase-build`: a linked worktree of the
# same repository, so `git checkout ${SOURCE_BRANCH} -- .` still reads the real
# objects and `git push` still finds the remotes -- while the caller's checkout is
# never touched. It sits INSIDE the git directory, which means it cannot appear in
# the private tree's `git status`, cannot be committed by accident, and needs no
# `.gitignore` entry. The caller's tree is read-only to this script from here on.
GIT_COMMON_DIR="$(cd "$(git rev-parse --git-common-dir)" && pwd)"
BUILD_WORKTREE="${GIT_COMMON_DIR}/showcase-build"
BUILD_BRANCH="${ORPHAN_BRANCH}.new"

# A previous run that was killed may have left the worktree or the branch behind.
git worktree remove --force "${BUILD_WORKTREE}" >/dev/null 2>&1 || true
rm -rf "${BUILD_WORKTREE}"
git worktree prune >/dev/null 2>&1 || true
git branch --quiet -D "${BUILD_BRANCH}" >/dev/null 2>&1 || true

git worktree add --quiet --detach "${BUILD_WORKTREE}" "${SOURCE_BRANCH}" \
  || fail "could not create the build worktree at ${BUILD_WORKTREE}.
       Nothing was checked out in ${REPO_ROOT}: the mirror is built here, not there."
info "build worktree: ${BUILD_WORKTREE} (caller left on ${ORIGINAL_REF})"

# `GRAFT_ROOT` overrides the graft set for a test (a run against a scratch remote whose
# roots the union below would not see). The union itself is in step 6.5, after the tree
# is built: it reads the mirror branch as it was BEFORE this run re-rooted it, so it has
# to be evaluated there -- but the branch is re-rooted in a moment, so the roots are
# captured HERE, while the old branch still exists.
GRAFT_ROOTS_FILE="$(mktemp)"
: > "${GRAFT_ROOTS_FILE}"
for ref in "refs/heads/${ORPHAN_BRANCH}" "refs/remotes/${REMOTE}/${REMOTE_BRANCH}"; do
  git rev-parse --verify --quiet "${ref}" >/dev/null 2>&1 || continue
  # Every root reachable from `ref`. Sorted, so two runs give the same parent order.
  git rev-list --max-parents=0 "${ref}" >> "${GRAFT_ROOTS_FILE}" 2>/dev/null || true
done
if [ -n "${GRAFT_ROOT:-}" ]; then
  printf '%s\n' "${GRAFT_ROOT}" >> "${GRAFT_ROOTS_FILE}"
fi

# Everything below runs INSIDE the build worktree: from here on, `git add`, `git
# ls-files`, `git commit` and the gates all act on the mirror, not on `main`.
cd "${BUILD_WORKTREE}"

git checkout --quiet --orphan "${BUILD_BRANCH}"
if git rev-parse --verify --quiet "refs/heads/${ORPHAN_BRANCH}" >/dev/null; then
  git branch --quiet -D "${ORPHAN_BRANCH}"
  info "re-rooted the existing ${ORPHAN_BRANCH} (its oldest commit is kept by the graft)"
else
  info "created a new orphan branch — no commit history is carried over"
fi
git branch --quiet -m "${ORPHAN_BRANCH}"
BUILD_BRANCH="${ORPHAN_BRANCH}"
git rm -rq --cached . >/dev/null 2>&1 || true

# Keep showcase/ outside the tree while it is emptied: the overlay in step 3
# reads from it, and the wipe below removes every path except `.git`.
#
# The stash lives beside the build worktree in the git directory (NOT in the caller's
# tree, and not in the worktree being wiped): a `mktemp -d` under /tmp can be lost at a
# sandbox/container boundary, and `${REPO_ROOT}/..` collides with the worktree root
# itself. A failed `cp` is loud (`set -e`), and the count below refuses a stash that
# copied nothing -- an empty stash would apply no overlay and every gate would scan the
# PRIVATE copy of each file.
OVERLAY_STASH="$(mktemp -d "${GIT_COMMON_DIR}/showcase-overlay-XXXXXX")"
cp -a "${REPO_ROOT}/showcase" "${OVERLAY_STASH}/showcase"
STASH_COUNT="$(find "${OVERLAY_STASH}/showcase" -type f | wc -l | tr -d ' ')"
SOURCE_COUNT="$(find "${REPO_ROOT}/showcase" -type f | wc -l | tr -d ' ')"
[ "${STASH_COUNT}" = "${SOURCE_COUNT}" ] && [ "${STASH_COUNT}" -gt 0 ] \
  || fail "the overlay stash copied ${STASH_COUNT} of ${SOURCE_COUNT} file(s) into ${OVERLAY_STASH}.
       An empty stash would apply no overlay and every gate below would scan the PRIVATE
       copy of each file. Nothing was committed."

# Wipe the worktree — keeping `.git`, which is a FILE here, not a directory.
find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +

info "bringing the tree over from ${SOURCE_BRANCH}"
git checkout "${SOURCE_BRANCH}" -- .
# `git checkout main -- .` already restores showcase/; only re-add it if the
# wipe left it missing, or the copy would land as showcase/showcase/.
if [ ! -d showcase ]; then
  cp -a "${OVERLAY_STASH}/showcase" showcase
fi
# `OVERLAY_STASH` is kept until step 3 has read it: the overlay sources are the stash's
# copy, so the wipe above cannot make an overlay silently apply nothing.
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
# The sources are read from the stash, not from `showcase/`: step 2's wipe below removes
# every path but `.git`, so the worktree copy only exists when the tree happened to carry
# it. Reading `showcase/${path}` would silently overlay nothing for any file added to the
# tree after the last resync. QUIET_OVERLAY suppresses the per-file "same" lines.
for path in "${OVERLAYS[@]}"; do
  apply_overlay "${OVERLAY_STASH}/showcase/${path}" "${path}"
done
rm -rf "${OVERLAY_STASH}"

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
#     evidence throughout; `PLAN.md` and `RUNNING.md` are its companions), the
#     number registry the backlog generates (`docs/number-registry.md`: one row per
#     T-number, and each row quotes the card's own summary, which names brands), and
#     the browser bookmark export a private reader made.
#
# `docs/tasks/` and `docs/archive/` are §T116's card bodies, and they are here for
# exactly the reason `TASKS.md` is. Before the split, a card body lived inside a file
# that was already removed; the move put the SAME text -- measured 2026-12-03: 79 of
# the 117 part files name a private brand, and the archive is the whole pre-split file
# verbatim -- into two new paths that nothing removed. Without this line the split
# would have started publishing the private brand evidence it exists to keep local.
# `docs/tasks/INDEX.md` is included by the directory: every row quotes a card's title.
#
# `docs/kanban-cards/` is the AGENT'S INBOX, and it is here for the same reason (§T118, §T185).
# The owner, 2026-12-28: *"they shoudl've never been commited in any repo, was always for the
# agent"* — it is the work queue a card is cut FROM, never a repo file. Its README is the inbox's
# own rulebook and quotes card titles, and each brief is the brief verbatim, so it is the same
# kind of text `TASKS.md` is. Measured 2026-12-28: it had been tracked since 2026-11-27 (16 files)
# AND published — `git ls-tree -r --name-only showcase/main | grep -c kanban-cards` -> **16** —
# because nothing in this list removed it. The directory STAYS ON DISK for agents to read; it is
# `.gitignore`d so a new brief is never tracked again, and this line is what stops a tracked one
# from reaching the public tree.
#
# The public repo gets README.md + docs/, not the backlog.
removed=0
for path in \
  python_app/data docs/handoff \
  .env .env.local .env.development .env.production \
  showcase \
  TASKS.md PLAN.md RUNNING.md docs/number-registry.md \
  docs/tasks docs/archive docs/kanban-cards \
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

rm -rf "${OVERLAY_STASH}"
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
# The agent's inbox, asserted rather than assumed (§T185): step 4 removes the directory, and this
# is the second half. Without it a future edit that dropped the remove-list entry would publish
# the briefs silently -- the 16 files were tracked AND published for a month before this card,
# and nothing here ever said so.
require_absent '^docs/kanban-cards/' "docs/kanban-cards/"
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

A NEW ROOT on purpose: the private repository's history is not public, and the
personal mailbox and the committed \`tracker.db\` blob in it could never be
unpublished. The mirror's earlier roots are then grafted back on as extra
parents, so the dates this mirror has already published stay in its history.

Generated by scripts/sync-showcase.sh from the private repository."

COMMIT_EMAIL="$(git log -1 --format=%ae)"
[ "${COMMIT_EMAIL}" = "${PUBLIC_EMAIL}" ] \
  || fail "the commit is authored as ${COMMIT_EMAIL}, not ${PUBLIC_EMAIL}"
info "built one commit, authored by ${PUBLIC_NAME} <${PUBLIC_EMAIL}>"

# ---------------------------------------------------------------------------
# 6.5 The graft — permanent, and re-applied on every resync (§T97)
# ---------------------------------------------------------------------------
# Until this card every run re-rooted and the push was a one-commit force-push, so
# the mirror's history was whatever the LAST run happened to build. The next resync
# would have silently dropped `be94ec8` (2026-11-13) and undone the history the
# owner asked for — on a routine publish, with no error anywhere.
#
# So the new commit gets the mirror's earlier ROOTS attached as extra parents, with
# `-s ours`: the merge strategy that takes OUR tree wholesale and never touches a
# file. That is what makes the graft free — but "free" is a claim, so it is ASSERTED
# below: the tree hash must be identical across every merge, and the run fails if it
# moved.
#
# WHY THE ROOTS AND NOT THE PREVIOUS TIP. Grafting the previous tip would add one
# commit per publish (3, then 4, then 5 ...) and duplicate the rebuild commit whose
# tree is already byte-identical to its own graft. Grafting the roots keeps the count
# stable: one new tree commit per resync on top of the same permanent roots.
#
# The set is the UNION of the roots of the local mirror branch and of the fetched
# public tip, because each carries a root the other does not: the local branch is
# `b255b65` (2026-11-25) while `be94ec8` (2026-11-13) is reachable only from
# `showcase/main`. The union is what makes "be94ec8 stays an ancestor forever" true
# on a fresh clone as well as on this machine.
say "6.5 grafting the mirror's roots back on (permanent history, §T97)"

# `GRAFT_ROOTS_FILE` was captured in step 2, BEFORE this run re-rooted the mirror
# branch, so it still names the roots the previous mirror had. It is only read here.
#
# ONE root is grafted -- the OLDEST by author date -- and that is what keeps the count
# at three: this run's tree commit, the graft, and the permanent root. Grafting the
# previous TIP as well would add a commit on every publish (3, 4, 5 ...) and duplicate
# a rebuild whose tree is already byte-identical, and grafting every root in one
# octopus would add one more per root. The oldest is also the one that must never be
# lost: it is the date the public repo was first published (2026-11-13).
GRAFT_TARGET=""
GRAFT_TARGET_CT=""
while IFS= read -r root; do
  [ -n "${root}" ] || continue
  # Skip anything that is no longer a commit (a pruned ref, a bad override).
  git cat-file -e "${root}^{commit}" 2>/dev/null || continue
  # Skip a root this run's own commit already carries.
  git merge-base --is-ancestor "${root}" HEAD 2>/dev/null && continue
  root_ct="$(git log -1 --format=%ct "${root}")"
  if [ -z "${GRAFT_TARGET_CT}" ] || [ "${root_ct}" -lt "${GRAFT_TARGET_CT}" ]; then
    GRAFT_TARGET="${root}"
    GRAFT_TARGET_CT="${root_ct}"
  fi
done < <(sort -u "${GRAFT_ROOTS_FILE}")
rm -f "${GRAFT_ROOTS_FILE}"

if [ -z "${GRAFT_TARGET}" ]; then
  info "nothing to graft — no earlier mirror root is reachable from this clone"
  GRAFT_TARGET_SHORT="(none)"
else
  PRE_GRAFT_TREE="$(git rev-parse 'HEAD^{tree}')"
  GRAFT_DATE="$(git log -1 --format=%ad --date=short "${GRAFT_TARGET}")"
  GRAFT_TARGET_SHORT="$(git rev-parse --short "${GRAFT_TARGET}")"
  git -c user.name="${PUBLIC_NAME}" -c user.email="${PUBLIC_EMAIL}"     merge --quiet --no-verify --allow-unrelated-histories -s ours     -m "Graft the mirror's root ${GRAFT_TARGET_SHORT} (${GRAFT_DATE}) back on (T97)

The mirror is rebuilt from the private tree on every resync, so each run starts a
fresh root. This commit re-attaches the mirror's first root as an extra parent, so
that published date can never be truncated by a routine publish. \`-s ours\`: the tree
of the commit above is kept whole, and the tree hash is asserted identical before and
after this merge." "${GRAFT_TARGET}"
  POST_GRAFT_TREE="$(git rev-parse 'HEAD^{tree}')"
  # THE SAFETY PROPERTY. `-s ours` is meant to leave the tree untouched; if it ever did
  # not, a force-push would publish a tree nobody reviewed. Both hashes are printed so
  # the claim is checkable in the run's own output.
  [ "${PRE_GRAFT_TREE}" = "${POST_GRAFT_TREE}" ] || fail "the graft MOVED the tree:
       before ${PRE_GRAFT_TREE}
       after  ${POST_GRAFT_TREE}
       Refusing: a force-push of a changed tree is not safe. Nothing was pushed."
  info "pre-graft  tree: ${PRE_GRAFT_TREE}"
  info "post-graft tree: ${POST_GRAFT_TREE}  (identical)"
  info "grafted root ${GRAFT_TARGET_SHORT} (${GRAFT_DATE}) — the history now survives a resync"
fi

# ---------------------------------------------------------------------------
# 6.6 What the history must satisfy — the property, not a count (§T97)
# ---------------------------------------------------------------------------
# THIS REPLACES `COMMIT_COUNT = 1`, WHICH IS NOW FALSE BY DESIGN. It is a relaxation
# IN FORM (a fixed count became a predicate over every commit) and a STRENGTHENING of
# what is actually verified: the old check proved only that the single commit this run
# had just made carried the neutral address, and said nothing about the commits around
# it. This one proves EVERY commit in the pushed history is authored by PUBLIC_EMAIL,
# and that none carries a personal mailbox in ANY of its four identity fields (the old
# check read `%ae %ce` and would have shipped a personal `%an`/`%cn` unnoticed).
#
# It is not permission to weaken a gate: every rule in step 5 is untouched, and the
# brand list, the `.db` check and the tree-level email scan still have to pass first.
say "6.6 asserting the published history (all commits, not a count)"

HISTORY_COUNT="$(git rev-list --count HEAD)"
HISTORY_AUTHORS="$(git log --format=%ae HEAD | sort -u)"
if [ "${HISTORY_AUTHORS}" != "${PUBLIC_EMAIL}" ]; then
  printf '\n\033[31mREFUSED:\033[0m not every commit in the published history is authored by %s.\n' \
    "${PUBLIC_EMAIL}" >&2
  printf '         %s commit(s); the author addresses found are:\n' "${HISTORY_COUNT}" >&2
  printf '%s\n' "${HISTORY_AUTHORS}" | sed 's/^/           /' >&2
  printf '         A published commit cannot be unpublished. Nothing was pushed.\n' >&2
  exit 1
fi
info "OK   every one of ${HISTORY_COUNT} commit(s) is authored by <${PUBLIC_EMAIL}>"

# Every identity field of every commit — author AND committer, name and address.
git log --format='%an|%ae|%cn|%ce' HEAD > /tmp/t59-authors.txt
if grep -q '@gmail\.com' /tmp/t59-authors.txt; then
  printf '\n\033[31mREFUSED:\033[0m a personal email address is in the mirror history:\n' >&2
  grep '@gmail\.com' /tmp/t59-authors.txt >&2
  printf '         A published commit cannot be unpublished. Nothing was pushed.\n' >&2
  exit 1
fi
rm -f /tmp/t59-authors.txt
info "OK   no personal email in any author/committer field of git log"

# The graft's whole point, asserted rather than assumed: the oldest published date is
# still reachable. A resync that silently re-rooted would show today's date here.
OLDEST_PUBLISHED="$(git log --format='%ad' --date=short HEAD | sort | head -1)"
info "history: ${HISTORY_COUNT} commit(s), oldest ${OLDEST_PUBLISHED}"
info "tree: $(git ls-files | wc -l | tr -d ' ') file(s)"

# ---------------------------------------------------------------------------
# 7. Push, or stop here — and never touch the caller's checkout (§T97)
# ---------------------------------------------------------------------------
# The build worktree is the ONLY thing that was ever checked out, so "putting the
# caller back" is not a restore here -- it is a check. `finish` runs the same
# verification the EXIT trap does, so a run that somehow moved the caller fails on
# the spot rather than at the trap; and the trap has removed the worktree on every
# path by the time the shell exits.
finish() {
  local tree_sha
  tree_sha="$(git rev-parse 'HEAD^{tree}')"
  cd "${REPO_ROOT}"
  local now_ref
  now_ref="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  [ -z "${ORIGINAL_REF}" ] || [ "${now_ref}" = "${ORIGINAL_REF}" ]     || fail "the caller was moved off ${ORIGINAL_REF} onto ${now_ref:-<unborn>}. Refusing to report success."
  info "branch: started on ${ORIGINAL_REF}, still on ${now_ref} — the caller never moved"
  info "${ORPHAN_BRANCH} @ $(git -C "${REPO_ROOT}" rev-parse --short "refs/heads/${ORPHAN_BRANCH}") · tree ${tree_sha}"
}

if [ "${DRY_RUN}" -eq 1 ]; then
  say "7. dry run — discarding ${ORPHAN_BRANCH}"
  # The branch is deleted but the commit stays reachable by SHA until GC, so its tree
  # can still be inspected; nothing is pushed and nothing is kept as a branch.
  BUILT_TREE="$(git rev-parse 'HEAD^{tree}')"
  BUILT_SHA="$(git rev-parse --short HEAD)"
  BUILT_COUNT="$(git rev-list --count HEAD)"
  BUILT_OLDEST="${OLDEST_PUBLISHED}"
  cd "${REPO_ROOT}"
  # The worktree holds the branch checked out, so it goes first: `git branch -D`
  # refuses a branch a worktree has checked out, and a silent `|| true` there would
  # leave `showcase-root` behind on a run that promises to keep nothing.
  git worktree remove --force "${BUILD_WORKTREE}" >/dev/null 2>&1 || true
  BUILD_WORKTREE=""
  git branch --quiet -D "${ORPHAN_BRANCH}" >/dev/null 2>&1 || true
  BUILD_BRANCH=""
  local_ok=$(git rev-parse --abbrev-ref HEAD)
  printf '\n   built commit %s (%s commit(s), oldest %s), tree %s\n' \
    "${BUILT_SHA}" "${BUILT_COUNT}" "${BUILT_OLDEST}" "${BUILT_TREE}"
  printf '   branch: started on %s, back on %s — the caller never moved\n' \
    "${ORIGINAL_REF}" "${local_ok}"
  info "the gate passed; nothing was pushed and no branch was kept"
  exit 0
fi

if [ "${DO_PUSH}" -eq 0 ]; then
  say "7. --no-push — leaving ${ORPHAN_BRANCH} in place"
  finish
  info "push it yourself with (after checking the tree hash above):"
  info "  git push --force-with-lease ${REMOTE} ${ORPHAN_BRANCH}:${REMOTE_BRANCH}"
  exit 0
fi

say "7. pushing to ${REMOTE}"
finish
# `--force-with-lease` for the same reason the graft is asserted: a forced push is
# only safe when it is known to be replacing what we think it is.
git push --force-with-lease "${REMOTE}" "${ORPHAN_BRANCH}:${REMOTE_BRANCH}"
info "pushed; ${ORPHAN_BRANCH} left in place for inspection"
info "verify with: gh repo view"
