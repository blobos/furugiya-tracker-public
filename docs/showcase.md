# The public showcase mirror

This repository is private. There is a second, **public** repository that carries
the same code with a curated brand catalogue, and it is **not** a push of this
one's `main`.

| | Private (this repo) | Public |
| --- | --- | --- |
| Remote | `origin` | `showcase` |
| Branch | `main`, plus a branch per card | `main`, an orphan line grafted onto its first root |
| History | the real one, warts and all | **3 commits and permanent** (§5): a fresh tree commit per resync, a graft, and the root `be94ec8` (2026-11-13) |
| Catalogue | the full watchlist | a curated five |
| Email in `git log` | the author's | `7018624+blobos@users.noreply.github.com` — the GitHub noreply address (§4.2), on **every** commit |

The public history is not a fixed number of commits (§T97). It is a **new root
plus graft** per resync, so the only thing that stays true is that its root is
permanent and every commit in it carries the publish identity — not a count.

Read this document top to bottom **once** before the first publish. After that,
§5 is the only section you need.

---

## 1. Why an orphan branch and not a push of `main`

Two measured reasons, either of which is disqualifying on its own:

1. **The personal address is in the history.** 170 of `main`'s commits are
   authored from a personal mailbox. A pushed commit cannot be un-published —
   deleting the branch afterwards does not remove it from anyone who fetched, or
   from the provider's own reflog and event feed.
2. **A database is in the history.** `python_app/data/tracker.db` was committed
   on 2026-09-10 (`2014d2a`) and removed a week later (`f8938f2`). The removal
   deleted the *file*, not the *blob*: every clone of `main`, and every fetch of
   it, still carries that SQLite file, and it holds the full brand catalogue and
   the targets those brands were searched under.

Neither can be fixed by a `.mailmap` (that only changes display, never `%ae`) or
by a `.gitignore` (that only stops *future* adds). The only way to publish this
code without publishing the watchlist is a **new root commit** — a tree with no
history behind it.

The cost is real and accepted: the public repo shows no development story of
*this* work — no private commit is published. Keeping the brand list private was
judged the more important of the two.

**What it does show, and did not before §T97, is its own history.** The mirror
keeps every tree it has ever published, from `be94ec8` (2026-11-13) forward. That
is not a leak: those commits are the mirror's own, built from the sanitised tree,
and every one of them is authored by the publish identity. It is the record of
*when* each public snapshot existed, which §5 now protects on every resync.

---

## 2. What the public repo deliberately differs in

One thing, and only one: **the private brand names**. **Fifty-nine** files differ
from `main`, and `showcase/` holds every one of them: 58 entries in `OVERLAYS` plus
`showcase/README-public.md`, which overlays `README.md`. The count rose from 32 to 57
in §T92 — not because anything new leaked, but because 25 files that had drifted since
the first publish finally got the overlay they always needed — and to 59 in §T97,
when `python_app/tests/test_trefac_sale_price.py` arrived with §T98 and drifted the
same way:

| What | Private | Public |
| --- | --- | --- |
| `python_app/bookmarks_parser.py` | `MASTER_CATALOG` = the full watchlist, plus two lists of hand-curated brand-named search URLs | a curated five, and both URL lists empty so the generators rebuild them |
| `src/data/catalog.ts` | the same watchlist for the UI | the same curated five |
| `src/data/seedListings.ts` | offline demo rows for private brands | generic rows, one per curated brand |
| `README.md` | worked examples naming brands | the same examples, said generically |
| 24 source files (`config.py`, the scrapers, the tools, `index.html`, `App.tsx`, `NotifierPanel.tsx`, `brandPicker.ts`) | comments, docstrings and placeholder copy citing a brand as the measured example | the same prose, saying what the code does without the name |
| 25 `python_app/tests/test_*.py` modules and 4 saved store pages | fixtures that *are* brand data | the same fixtures over curated rows |
| `python_app/database.py`, `src/utils/{interleave,notifier}.ts` and their tests | comments and fixtures naming brands | the same mechanism, described without the name |

Everything else — the API, the scraper control flow, the notifier logic, the
React dashboard, the Docker stack — is identical to `main`. The **tests are the
same tests at the same counts**: `showcase/README.md` carries the per-file
detail, and the T65 card in `TASKS.md` carries the per-module assertion table.

### What the public repo does not carry at all

Some files cannot be sanitised, and they are **removed by step 4 of the sync**
rather than shipped. This is a decision, not a gap:

| Path | Why it is out |
| --- | --- |
| `showcase/` | it is the build input: already overlaid by step 3, and its sanitise map names both the private and the curated spelling of every rename, so shipping it would be the leak it exists to prevent |
| `TASKS.md` | the private decision record. It quotes the watchlist as evidence in hundreds of places, and it is this project's whole backlog |
| `PLAN.md`, `RUNNING.md` | the two operator documents that point at the backlog |
| `python_app/bookmarks.html` | a browser bookmark export, 43 brands. `parse_and_seed()` prints `bookmarks.html not found, skipped` and carries on, because every target is generated from the catalogue |
| `docs/number-registry.md` | the **number registry**, which `scripts/number-registry.py` generates from `TASKS.md`. One row per T-number, and each row quotes a card's own summary — so it is the backlog by another name (§T92) |
| `python_app/data/`, `docs/handoff/`, every `.env*` but `.env.example` | the database, the handoff notes, the dotenvs |

**The public repo gets `README.md` + `docs/`, not the backlog.** A reader can
follow the code and its tests; they cannot read what was being shopped for, or
the notes written while building it.

---

## 3. The pre-push gate

`scripts/sync-showcase.sh` will not commit a tree that fails any of these. Each
one prints what it found and exits 1, with the worktree restored.

| Check | Refuses when |
| --- | --- |
| SQLite | any `*.db`, `*.db-shm`, `*.db-wal`, `*.db.bak*` is staged anywhere |
| dotenv | a `.env*` other than `.env.example` is staged, or `.env.example` is missing |
| handoff notes | `docs/handoff/` is staged |
| **private brands** | any of the ~97 catalogue names, Japanese names or aliases for the non-curated brands appears **as a whole word** in any tracked file |
| **personal email** | the author's personal mailbox domain appears in any tracked file |
| catalogue size | the public `MASTER_CATALOG` is not exactly the curated set |
| UI catalogue | `src/data/catalog.ts` does not carry the same curated set |
| history | **any** commit in the pushed history is not authored by `PUBLIC_EMAIL`, or any of its author/committer fields carries a personal mailbox (§T97) |

The brand list is **derived at run time** from the private catalogue, not from a
copy checked into this repo: add a brand to `MASTER_CATALOG` and the very next
sync forbids it. The match is whole-word, so a short name cannot fire on a
lockfile hash — the same notion of a match the scrapers use.

The scan reads `git ls-files`, i.e. exactly what `git add -A` would publish. It
cannot wander into `.git/` (whose logs carry private branch names) or into an
untracked scratch file.

**Why "history" is a predicate and not a count (§T97).** Until §T97 this table said
*"the new commit is not the only commit"*, and the script asserted `COMMIT_COUNT = 1`.
That was true only while every run re-rooted. Now the mirror keeps its history (§5),
so a count cannot be the property: the run makes one tree commit and one graft, and a
future layout could change the number without publishing anything it should not. What
matters — and what is now checked over **every** commit in the pushed history — is
that all of them carry `PUBLIC_EMAIL` and none carries a personal mailbox in any of
their four identity fields. That is a **relaxation in form** (a fixed number became a
predicate) and a **strengthening in substance** (the old check could only vouch for
the one commit the run had just made). It is not permission to weaken a gate: every
other rule here is unchanged, and it must not be read as a precedent for one.

### Where the tree is built, and why that is a gate too (§T97)

The build happens in a **linked worktree at `.git/showcase-build`**, never in the
tree the script was invoked from. The first version checked the orphan branch out in
the caller's own worktree: for the length of a run this repo was therefore on the
*public* branch, with no `TASKS.md` and no private catalogue, so any gate run in that
window read the wrong tree while looking like it passed. Two guards now exist, both
in step 0 before a single file is read:

1. the run **refuses a dirty tree** (`git status --short` non-empty), and
2. it **refuses a checkout that is not `SOURCE_BRANCH`** (default `main`).

And because the build worktree is the only thing ever checked out, the script can
assert on **every** exit path that the caller is still on the branch it started on —
and fails loudly (exit 1, with the branch restored) if it is not. That check exists to
catch a future edit that reintroduces the old behaviour.
---

## 4. The first publish, step by step

You need push access to the public repo, `gh` authenticated, and a clean
worktree here.

### 4.1 Check the remote

```bash
git remote -v | grep showcase
# showcase  git@github.com:<you>/<public-repo>.git (fetch)
# showcase  git@github.com:<you>/<public-repo>.git (push)
```

If it is missing:

```bash
git remote add showcase git@github.com:<you>/<public-repo>.git
```

### 4.2 Choose the public commit's identity

**The default is the publish identity, not a placeholder:**

```
Aaron Tsang <7018624+blobos@users.noreply.github.com>
```

`<id>+<user>@users.noreply.github.com` is the address GitHub itself offers for
this: anyone can look it up, nobody can mail it, and it links the public commit
to the owner's account without publishing a mailbox. The sync commits with it and
then **asserts it** — if the commit is authored as anything else, the run fails
before it can be pushed.

To publish under a different identity, set it for one run (or export it):

```bash
PUBLIC_NAME="Your Name" PUBLIC_EMAIL="you@users.noreply.github.com" \
  scripts/sync-showcase.sh --dry-run
```

Whatever you choose, it is published on **every** commit of the mirror — the run
asserts that over the whole history, not just the commit it just made — and a
published commit cannot be unpublished.

> A `.mailmap` cannot do this job. It rewrites display only; `git log
> --format=%ae` — the field the gate reads — is unchanged by it. A mailmap entry
> that *looked* like it fixed the address would change nothing the gate sees,
> which is why this repo's `.mailmap` has none. See `.mailmap` for the long
> version.

### 4.3 Dry run

```bash
scripts/sync-showcase.sh --dry-run
```

This builds the orphan, overlays `showcase/`, removes what must not ship,
applies every gate, commits, then throws the branch away and returns you to where
you started. Nothing is pushed. **Read the refusal if it refuses** — it names the
file and the count.

A green run ends with the gate's own evidence: 97 forbidden terms grepped and
none present, no personal email in the tree, the catalogue is the curated set,
**every** commit in the history authored by the publish identity, the pre-graft and
post-graft tree hashes printed side by side and identical, and the branch it started
on named beside the branch it returned on — they must match.

The build itself happens in `.git/showcase-build`, so your checkout is never moved
(§3). The thrown-away commit's SHA and tree are printed before the branch is deleted;
the commit stays readable by SHA until git garbage-collects it.

### 4.4 Push

```bash
gh auth login          # once, if you have not
scripts/sync-showcase.sh
```

The script builds, gates, commits and pushes in one run, then puts you back on
your branch.

### 4.5 Confirm

```bash
gh repo view "$(git remote get-url showcase)" --web

git log showcase-root --format='%h %ad %an <%ae> %s' --date=short
#   the new tree commit, the graft, and be94ec8 (2026-11-13) as the root
git rev-list --max-parents=0 showcase-root          # must include be94ec8
git log showcase-root --format='%ae' | sort -u      # one address, never a personal mailbox
git ls-tree -r --name-only showcase-root | grep -E '\.db$' || echo 'no .db'
```

---

## 5. Re-syncing after `main` moves

```bash
git switch main && git pull
scripts/sync-showcase.sh --dry-run     # expect the gate's verdict
scripts/sync-showcase.sh               # if it passes
```

Each run builds a **fresh root** from `main` — the sanitised tree, never a diff
against the last publish — and then **grafts the mirror's first root back on**:

```
<new tree commit>            ← built this run, the only commit whose tree is new
 └── graft (T97)             ← `merge --allow-unrelated-histories -s ours`
      └── be94ec8            ← the mirror's root, 2026-11-13, permanent
```

The graft is **permanent and re-applied on every resync**. It exists because the
first version of this script re-rooted unconditionally and then asserted
`COMMIT_COUNT = 1`: the very next resync silently dropped `be94ec8` and the dates
the mirror had already published. Now the oldest root is discovered (from the local
`showcase-root` **and** the fetched `showcase/main`, since each can carry a root the
other does not), re-attached with `-s ours`, and the tree hash is asserted identical
across the merge. If it ever moved, the run fails before the push — a changed tree
under a force-push is exactly what must never ship unreviewed.

So the count is **3**, and it stays 3 across resyncs: the new tree commit, the graft,
and the permanent root. One resync adds one tree commit and one graft and drops the
previous pair — the history is a moving window over a permanent base, not a growing
log, and not "exactly one commit" either.

Because the push is forced (`--force-with-lease`), **anything added directly to the
public repo is lost**. If you want the mirror to carry an issue, a README badge or a
CI file, add it to `showcase/` and to `OVERLAYS` here, not there. The graft commits
are the one thing a resync does *not* throw away, and they are this script's own.

---

## 6. Restoring `showcase-root` after a fresh clone

`showcase-root` lives only in the clone that built it — it is not a branch
anything fetches. After a fresh clone there is nothing to restore: run
`scripts/sync-showcase.sh --dry-run` and it rebuilds the branch from `main`.

The branch is listed in `.gitignore`, so it can never be mistaken for something
to push to `origin`. It is not a *copy* of the public repo — it **is** the public
repo's tree, built from `main` plus `showcase/`.

To look at what was actually published, fetch it instead:

```bash
git fetch showcase main
git branch showcase-root-view FETCH_HEAD
git ls-tree -r --name-only showcase-root-view | head
```

`sync-showcase.sh` always rebuilds from `main`, not from that view, so it will
not preserve anything added on the public side. It **does** read that view for one
thing: `git rev-list --max-parents=0 refs/remotes/showcase/main` is where a fresh
clone finds `be94ec8`, so the graft in §5 works after a clone that has never held
`showcase-root`. Fetch `showcase` once and the resync keeps the history.

---

## 7. If the gate refuses

The refusal names files and counts. Usually it is one of:

- **A file you changed in `main` now names a brand.** Copy it to `showcase/` **at
  the same relative path** (`showcase/python_app/scrapers/base.py`), change the
  name, add the path to `OVERLAYS` in the script and a row to
  `showcase/README.md`.
- **A test fixture names a brand.** The fixture is data: replace the brand
  spelling in place, keep every count and price, and rename the file if the brand
  was in its name (a filename cannot hold a space — use a hyphen).
- **A brand was added to the private catalogue.** The forbidden list grew. If
  the brand is meant to be public, add it to `SHOWCASE` in the script's
  catalogue step and to `scripts/showcase-catalogue-check.py`; otherwise cover
  the file that names it.
- **A dotenv was added.** Only `.env.example` ships, and it must carry no real
  value.

Do not add a path exclusion to make the gate pass. The gate's whole job is to be
the thing you cannot talk out of it.

---

## 8. Reproducing the gate without pushing

```bash
# a throwaway remote
git init --bare /tmp/showcase-remote.git
git remote add showcase /tmp/showcase-remote.git    # if not already set
scripts/sync-showcase.sh
git --git-dir=/tmp/showcase-remote.git rev-list --count main   # 3 (tree, graft, root)
git --git-dir=/tmp/showcase-remote.git log --format='%h %ad %ae %s' --date=short main
```

To prove the gate refuses, plant one name in a scratch file and re-run:

```bash
printf 'leak: <a private brand>\n' > NOTES-LEAK.md
git add NOTES-LEAK.md && git commit -m 'prove the gate'
scripts/sync-showcase.sh --dry-run     # REFUSED, exit 1, names NOTES-LEAK.md
git reset --hard HEAD~1 && rm NOTES-LEAK.md
```

---

## 9. Deliberately out of scope

- **Rewriting the private history.** It is what it is. That is the reason for a
  mirror rather than a filter. `git filter-repo` on a shared repo is a
  different, larger decision.
- **A CI workflow in the public repo.** Worthwhile; a separate card.
- **Keeping the two repos in step automatically.** The sync is a command you run
  on purpose, and it stops when the tree is not publishable.
- **Publishing the backlog.** `TASKS.md` is the private decision record. It
  quotes the watchlist throughout as evidence; step 4 removes it rather than
  sanitising it (§2).
