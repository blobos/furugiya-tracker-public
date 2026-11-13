# The public showcase mirror

This repository is private. There is a second, **public** repository that carries
the same code with a curated brand catalogue, and it is **not** a push of this
one's `main`.

| | Private (this repo) | Public |
| --- | --- | --- |
| Remote | `origin` | `showcase` |
| Branch | `main`, plus a branch per card | `main`, one commit, no parents |
| History | the real one, warts and all | a single orphan commit |
| Catalogue | the full watchlist | a curated five |
| Email in `git log` | the author's | `7018624+blobos@users.noreply.github.com` — the GitHub noreply address (§4.2) |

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

The cost is real and accepted: the public repo shows one commit and no
development story. Keeping the brand list private was judged the more important
of the two.

---

## 2. What the public repo deliberately differs in

One thing, and only one: **the private brand names**. Fifty-three files differ
from `main`, and `showcase/` holds every one of them:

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
| history | the new commit is not authored by `PUBLIC_EMAIL`, is not the only commit, or any commit in the orphan history carries a personal mailbox |

The brand list is **derived at run time** from the private catalogue, not from a
copy checked into this repo: add a brand to `MASTER_CATALOG` and the very next
sync forbids it. The match is whole-word, so a short name cannot fire on a
lockfile hash — the same notion of a match the scrapers use.

The scan reads `git ls-files`, i.e. exactly what `git add -A` would publish. It
cannot wander into `.git/` (whose logs carry private branch names) or into an
untracked scratch file.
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

Whatever you choose, it is published on the one commit and cannot be unpublished.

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
and one commit authored by the publish identity. Re-syncing re-roots the branch,
so the run is the proof — there is no state to inspect afterwards.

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

git log showcase-root --format='%h %an <%ae> %s'   # one commit, neutral author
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

The script re-roots every run: the public repo always holds exactly one commit,
and the push is a force-push of that one commit. There is no history to
reconcile, and a bad push is undone by fixing `main` and pushing again.

Because the push is forced, **anything added directly to the public repo is
lost**. If you want the mirror to carry an issue, a README badge or a CI file,
add it to `showcase/` and to `OVERLAYS` here, not there.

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
not preserve anything added on the public side.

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
git --git-dir=/tmp/showcase-remote.git rev-list --count main   # 1
git --git-dir=/tmp/showcase-remote.git log --format='%an <%ae>' main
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
