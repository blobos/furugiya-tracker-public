# Contributing — cards on branches, one commit per card

How a card in [`TASKS.md`](./TASKS.md) becomes a commit on `main`. This file is the **only**
place the workflow is written down; `README.md` and `RUNNING.md` describe how to *run* the
project, `.clinerules` lists the non-negotiable environment rules, and `TASKS.md` holds the
backlog itself. Nothing here restates them — it links.

| Document | Answers |
| --- | --- |
| [`README.md`](./README.md) | what the project is, how it is wired; §4 *Docker* is the supported runtime |
| [`RUNNING.md`](./RUNNING.md) | legacy host commands on this machine, CAPTCHA/VNC surface, troubleshooting |
| [`.clinerules`](./.clinerules) | the hard rules: docker-only runtime, never `pip install`, gates run in the image, **and the six-heading closing report every card ends with** |
| [`TASKS.md`](./TASKS.md) | the priority ladder (§2), the task index — **the T-number registry** — (§3) and the task cards (§4) |
| **this file** | how to take a card from "open" to "committed on `main`" |

---

## 1. The rule in one sentence

**One or more cards = one branch off an up-to-date `main` = green gates in a freshly built image =
one `TASKS.md` update and one commit per card in that same branch, each commit's subject carrying
its own `(T<n>)`.** A branch may carry a **batch** — several cards that share a base and a review
— provided every card keeps its own commit, its own `TASKS.md` row and its own closing report.

Nothing is done until `TASKS.md` says it is. A green test run with a backlog that still lists
the card as open is an unfinished card, not a finished one.

---

## 2. Branch per batch

Branches are created **by the work that needs them** — one branch may carry a single card or a
**batch** of cards that share a base and a review.

```bash
git switch main && git pull --ff-only          # main is now the newest main
git status --short                             # must print nothing (see below)
git switch -c fix/t30-never-scanned-flag       # one card: a bug fix
git switch -c feat/t31-per-platform-budget     # one card: new behaviour
git switch -c feat/mobile-pass                 # a batch: several cards, no number in the name
```

- `fix/<slug>`, `feat/<slug>`, or `night/<cards>` for an unattended batch — lower-case,
  hyphen-separated.
- A branch that closes **one** card may name its number (`fix/t30-never-scanned-flag`). A branch
  that closes **several** carries **no** number of its own (`feat/mobile-pass`): the registry reads
  every `t<n>` token in a ref as a claim (`python_app/tools/number_registry.py`, `_BRANCH_NUMBER`),
  so a name spelled `feat/t140-t142-…` claims T140 and T142 and silently misses T141. **In a batch
  the join is the commit subject, one per card.**
- The slug is 2–5 words describing the change, not the card title.
- Branch from `main` **only**, and only when `main` is current (`git pull --ff-only` first). A
  branch cut days ago and rebased from memory at the end is a branch that hides its conflicts.
- A batch commits **once per card**, updates `TASKS.md` once per card inside that branch, and
  closes no card without its own `(T<n>)` subject and its own `TASKS.md` diff. One card per
  commit, or one merge that closes a batch: never a merge that closes a card without a
  `TASKS.md` diff.

### Never branch from a dirty tree

`git status --short` must be empty before `git switch -c`. This is not hygiene advice — it is
exactly how T29 went wrong. Eight files were left uncommitted at the end of the T28 work, and
the only green test run anyone had was from an image built **before** those eight files
existed: everything looked verified and nothing was. See §8 for the corrected shape.

If `git status` is not clean: commit it on the current branch (or stash it) **before** cutting a
new one. Never carry the change across with `git stash pop` into a branch that was supposed to
start from `main` — the reviewer then cannot tell the card's work from the leftovers.

---

## 3. While the card is open

1. Read the card in `TASKS.md` §4 — its *Acceptance criteria* are the contract, its *Plan seed*
   is a paste-ready brief for a fresh chat.
2. If the card does not exist yet, add it first: a priority row in §2, an index row in §3 and the
   full card in §4. Small follow-ups get their own card rather than a paragraph bolted onto
   someone else's.
3. Keep the branch to the card. Unrelated cleanups go into their own card — see §7, *no
   unrelated files swept in*.
4. Update `README.md` / `RUNNING.md` in the same branch when the card changes something a reader
   can observe (a new endpoint parameter, a published container port, a changed CLI flag). Do not
   duplicate their content anywhere else.

---

## 4. The gate — docker only

There is **no host `.venv` and no `node_modules/`** since 2026-10-30. Every gate is a container.
The canonical list lives in `.clinerules`; this is the copy you run per card:

```bash
# backend / scraper cards: the whole pytest suite in a freshly built, throwaway image
docker build --target test -t furugiya-test . && docker run --rm furugiya-test

# frontend cards: type-check + the utils suite (the `check` stage added in §T28)
docker build --target check .

# cards that change runtime wiring: the stack itself must still come up
docker compose up -d --build && curl -s localhost:8080/api/stats
```

On this workstation the Docker socket is root-only, so prefix with `sudo` (`README.md` §4).

**Record the number.** The suite count is the evidence a reviewer checks against the card, and
it moves every time a card lands a test: `201` (T25) → `206` (T27) → `207` + `check` green
(T28) → `217` (T29) → … → `327` (T35/T37) → `349` (T36). A card whose `TASKS.md` update does
not name a count did not run the gate.

`uv run pytest` and `npm run …` on the host are **legacy** (`README.md` §*Getting Started*
table, `RUNNING.md`). They are not a card's gate, even where an older card still quotes them as
historical evidence.

---

## 5. The card is not done until `TASKS.md` is updated — in the same branch

Five edits, all on the card's branch, alongside the code:

1. **§2 Priority ladder** — the card's row, with its final state in the *Task* column
   (`— Done <date> (§T<n>)`). If the row already exists, update it; do not add a second.
2. **§3 Task index** — the card's row, with what actually shipped and `· Done <date>`.
3. **§4 Task card** — since §T116 the card **body is not in `TASKS.md`**; it is
   `docs/tasks/T<n>.md`, and `TASKS.md` §4 carries one heading plus a one-line pointer per card.
   So this is where the edits land, and `TASKS.md` is not hand-edited for them:

   ```bash
   python3 scripts/task-log.py --show T<n>             # read the card before you write it
   python3 scripts/task-log.py --add-card draft.md --number T<n>   # a NEW card, in the new format
   python3 scripts/task-log.py --list                  # every card, one line each
   python3 scripts/task-log.py --index                 # regenerate docs/tasks/INDEX.md
   python3 scripts/task-log.py --verify                # 0 = the parts still reassemble losslessly
   ```

   The status block at the top of that file flips to `> **Status <date> — DONE.**` plus a
   paragraph of what landed, a **DONE** *Evidence* table (the gate count and the probes that
   prove the behaviour) and an *Out of scope* line for what was deliberately left undone.

   **Why the bodies moved.** `TASKS.md` was 13,779 lines / 1,455,950 bytes, and §4 alone was
   1,180,121 of them; a card that needed one row read a megabyte, and the measured cost was
   `f2dce` (T104) spending 288 KB in 10 `read_files` calls with 28 of 94 turns over 300 s. The
   split is byte-lossless (`docs/archive/TASKS-<date>.md` holds the pre-split file verbatim, and
   `--verify` compares the two) and `python3 scripts/number-registry.py --check` prints the same
   report before and after -- the registry *follows* the pointer, so §T109's closing-analysis
   finding and §T76's board-id join keep reading the same text they always did. **Never paste a
   body back into `TASKS.md`**: the pointer is the join, and an inlined copy is read twice.
4. **§1 Current state snapshot** — only when the card moved the numbers in it (row counts,
   scannable platforms, container layout). Quote the new figures and the probe that produced
   them.
5. **A test that fails without the change** — when the card changes what the product *does*, the
   new behaviour needs a test that goes red on the parent commit. The card does not have to move
   the count on its own (a frontend card moves `check`, a docs card moves neither), but a card
   that changes behaviour and reports a suite count **identical** to its parent's is not done:
   either add the failing-first test, or say under *Out of scope* why the behaviour cannot be
   pinned that way (a config default, a CSS class, a display stack) — stated, never assumed.
   §7 *Backlog* carries the checkbox that applies this.

The bias is to write the evidence at the moment you have it. Reconstructing it later from
memory produces exactly the `error_log = '[reaper] process restarted'` problem the T29 card
exists to fix: a record with no platform, no target and no reason.

### Leave the SHA to the commit that creates it

A card cannot record its own commit SHA inside the commit that creates it. So:

- the *Evidence* table carries the gate result and the probes — facts you have **before**
  committing;
- the commit body repeats them and carries its own short SHA (§6);
- where the card's text wants "commit `abc1234`", write `(this commit)` on the branch and let the
  commit supply the SHA. Never leave a placeholder such as `TODO-SHA` on `main`.

---

## 6. One commit per card on `main`

```bash
# on the card's branch: everything committed, the gate green
git switch main && git pull --ff-only
git merge --squash fix/t30-never-scanned-flag
git commit          # subject below, body = the card's evidence
```

- **Subject:** `<type>(<scope>): <what changed> (T<n>)` — the card number is mandatory, in
  parentheses, at the end. Types in use: `fix`, `feat`, `docs`, `chore`, `build`, `refactor`,
  `test`.
- **Body:** why the defect existed, what changed, and the gate line —
  `Gate: docker run --rm furugiya-test -> 217 passed in 20.31 s.`
- `git merge --no-ff` is fine instead of `--squash` when the card legitimately has more than one
  commit; the merge commit then carries `(T<n>)` in its subject. What is **not** allowed is a
  merge with no card number, or a merge that closes a card without the `TASKS.md` diff.
- **Batch (§2):** merge `--no-ff`, so each card keeps its own commit and its own `(T<n>)`, and the
  merge subject names the batch. Do **not** squash a batch into one commit — several numbers in
  one subject break the §9 join, and the §3 rows are per card.

---

## 7. Definition of done — the checklist a reviewer applies mechanically

Tick every line against the commit, not against the description of the commit.

**Backlog**

- [ ] The card exists in `TASKS.md` §4 **and** has a row in §2 *and* §3.
- [ ] Its status block reads `Status <date> — DONE` with an *Evidence* table.
- [ ] The evidence names the **gate result and its test count**, plus the probes that prove the
      behaviour (a `curl`, a SQL read, a log line) — not "tests pass".
- [ ] Anything unfinished is listed under *Out of scope*. A card is never silently partial.
- [ ] **A behaviour change moved the count UP.** Two numbers, compared: the last green count
      recorded on `main` before this branch, and the count in this card's *Evidence* table. If the
      card changed what the product does, the second must be **larger** — in the suite that card's
      gate runs (§4: `pytest`, or `check` for a `src/` card) — and the *Evidence* table must name
      the new test. **Or** the card is docs/config/cosmetic only and the two numbers are equal by
      construction (§4). A count that stayed flat across a behaviour change is a finding, not a
      pass: either the test is missing, or *Out of scope* says why the behaviour cannot be pinned
      (a config default, a CSS class) — a valid answer, but only when it is written down.
- [ ] Those `TASKS.md` edits are on the **same branch** as the code, and therefore in the same
      commit.

**Gates**

- [ ] `docker build --target test -t furugiya-test . && docker run --rm furugiya-test` was run on
      the tree being committed, and the count matches the card — **or** the card touches no file
      under `python_app/` or `src/` and says so, quoting the last green count it inherits.
- [ ] `docker build --target check .` is green **if any file under `src/` changed**.
- [ ] The stack still starts if `Dockerfile`, `docker-compose.yml`, `entrypoint.sh` or a config
      default changed.
- [ ] No gate was satisfied by an image built before the last edit (image timestamps are the tell).

**Commit**

- [ ] One commit for the card on `main` (or one squash), subject carries `(T<n>)`.
- [ ] `git status --short` is empty afterwards.
- [ ] `git show --stat HEAD` lists only the card's files — **no unrelated files swept in**: no
      `python_app/data/`, no `dist/`, no compiled artefacts, no `.env`, no reformatting the card
      never mentioned.
- [ ] `git log --oneline -3` reads like a row in §8.

**Report**

The final message on the card is a **closing report**: six headings, in order, in plain English,
for an owner who did not read the diff. The requirement — the six headings, what each one must
contain, which answers are allowed, and how it reconciles with `# Output style` — is written
**once, in [`.clinerules`](./.clinerules)** under *Closing report -- every card, before you say
you are done*, and this list is the checkbox that applies it. It is a pointer on purpose: see
*one source of truth*, below.

- [ ] **1. WHAT WAS WRONG** — the defect in one paragraph with measured evidence (`file:line`,
      probe output, the number), not a label like "the parser was broken".
- [ ] **2. WHAT SOLVED IT** — the change, the file, why it fixes the **cause** and not the
      symptom, **and** the obvious-but-wrong fix that was rejected plus what it would have broken.
- [ ] **3. WHAT I SHOULD LEARN** — 1–3 bullets phrased so each applies to a *different* card, or
      `none`. A manufactured lesson fails this line.
- [ ] **4. CAN WE CLOSE THE CARD** — `yes` / `no` / `yes-with-caveats` **and** the single fact that
      decides it (gate count, merge SHA, probe result). If `no`, what is missing.
- [ ] **5. WHAT I NEED FROM YOU TO CLOSE IT** — the concrete human decisions/actions (pick a name
      from N candidates, provide a proxy, approve a form relaxation), or `nothing`. A vague ask
      fails this line.
- [ ] **6. DO WE NEED A FOLLOW-UP CARD** — `yes`/`no`; if yes, its one-sentence prompt and whether
      it **blocks** this card or is **independent**. Read *Out of scope* first.
- [ ] The report **cites** §4's *Evidence* table rather than restating it, invents no SHA, and the
      card is not reported as done when heading 4 cannot be answered honestly.
- [ ] **The report ends with the short version: three sentences, plain English, no bullets** — what
      was actually broken, what the fix actually did, and what the owner must do next (or
      `nothing`). It is the only part a tired reader may read, so it must stand alone and must not
      contradict the six headings above. The full version is the six headings; this is the gist at
      the end of them, and it lives in the **same** place so the two cannot drift apart.

**The report is checked, and only at its durable half.** The six headings are not a hope: `python3
scripts/number-registry.py --check` reports a **`closing analysis`** warning — keyed by T-number,
naming the missing headings — for any card whose `TASKS.md` §4 entry claims it is finished without
them. A card's closing *message* is not stored anywhere this repo can read (`kanban task list`
returns prompts and session state, not the transcript), so **the six headings and the three-sentence
summary must also appear inside that card's §4 entry**, beside the *Evidence* table. That is where
§5 already puts the durable record; a report that lives only in the chat message cannot be found by
the check and is, for the purpose of this definition of done, not written. One card, one question,
no board or git needed:

```bash
python3 scripts/number-registry.py --closing-analysis T109   # exit 0 clean, 1 missing, 2 no §4 entry
```

The warning never changes the exit code — the same severity as §T94's `not-delivered`, and for the
same reason: it fires on ~97 cards that predate the rule (`T0`–`T108` recorded an *Evidence* table
and stopped), so a hard failure would fail every run until the whole backlog was rewritten by hand,
and a gate that is always red is a gate that gets switched off.

### One source of truth, and it is `.clinerules`

The six paragraphs live in `.clinerules`; this subsection is a checklist that points at them.
The split is not arbitrary — each file is read at a different moment by a different reader, and
duplicating the text would let the two drift:

- **`.clinerules` is the agent's** — it is loaded for *every* task on this repo, so the rule is in
  front of the agent while the card is still being worked, which is when it can still change the
  report. It is also the file `# Output style` lives in, so the reconciliation between "cap at 5
  bullets" and "the report may be longer" sits in one place instead of being argued twice.
- **`CONTRIBUTING.md` §7 is the reviewer's** — this section exists to be ticked *mechanically
  against the commit*, so it carries a checkbox per heading and no second copy of the prose. A
  reviewer who needs the detail follows the link; a reviewer who only needs to know whether a
  heading is present ticks the box.

**What would go wrong if this file restated the six paragraphs:** §7 is already the longest
checklist in the repo and is the one a reviewer reads *last*, at the end of a tired day. A second
copy of the prose would be the copy that goes stale — `.clinerules` would be updated by the next
card that finds a heading wrong, and §7's copy would keep demanding the old wording. That is the
same failure §10's *the registry is `TASKS.md` §3 — there is no second list* exists to prevent,
applied to a rule instead of a number.

---

## 8. Precedent — this convention is already the history

Each row is a real commit on `main`. They are why the rule is written down: it is being
followed, was never recorded, and therefore drifts.

| Card | Branch | Commit subject on `main` | Gate in the record |
| --- | --- | --- | --- |
| T14 | — | `fix(ui): rehydrate the scan banner from /api/scan/status after refresh (T14)` · `33debad` | — |
| T16/T17/T20 | `night/t16-t17-t20` | one commit per card (`d4be2f6`, `60e0395`, `15afadb`, `e3320e2`) → fast-forward `3a4ed1f` | 176 passed (host, legacy) |
| T23 | `night/t23-feed` | `feat(feed): query the platform and rank pages by brand (T23)` · `ed629b4` → fast-forward `50f3050` | — |
| T24, T22, T21, T13.3 | `night/t24-t22-t21` | `ec0e2f6`, `25b7047`, `6926600`, `e5795d7` (one per card) → fast-forward, then `6356958 docs(tasks): record T24/T22/T21/T13.3 as done and the docker-only switch` | `TASKS.md` diff in the same branch |
| T25 | `chore/host-run-legacy` | `41b1763 docs(tasks): add T25 …` → `a10ec9f build: add a test stage …` → `f633dd2 docs(tasks): close T25 - the test stage builds and the suite runs in the image` → fast-forward | **201 passed** |
| T26 | — | `chore(deprecations): aware UTC clock and lifespan, killing 2361 warnings (T26)` · `0e8b1e6` | **201 passed**, no warnings summary |
| T27 | — | `feat(display): Xvfb + noVNC in the container, so the CAPTCHA panel works (T27)` · `68aeaac` | **206 passed** |
| T28 | — | `c5d2814 docs(tasks): add T28 …` then `98909e0 fix(feed): platform totals come from the server, not the loaded page (T28)` | **207 passed** + `check` |
| T29 | `night/t29-sweep-order` | `0740c28 fix(scan): round-robin the sweep across platforms (T29)` → merge `279bc73` | **217 passed** |
| T35, T36 | `chore/t35-post-merge-hardening`, `feat/t36-notifier-batching-retry` | `85c289e chore(notifier): … (T35)` → merge `f3fa930`; `324847e feat(notifier): … (T36)` → merge `1f10080` | **327 passed** (T35) → **349 passed** (T36), **+22** |
| T42 | `test/t42-freeze-delta-suite` | one commit per card → merge `0ca42fc` | **366 passed** → **374 passed** (+8) |
| T43 | `docs/t43-failing-first-rule` | `docs(process): require a failing-first test when a card changes behaviour (T43)` · (this commit) | **374 passed** inherited, unchanged — docs only, no `python_app/` or `src/` file |
| T45 | `fix/t45-proxy-egress-scope` | `fix(scrapers): make proxy egress per-context and redact it in the launch log (T45)` → merge `d2923db` | **377 passed** (374 → 377, +3) |
| T46 | `fix/t46-filterbar-control-row` | `fix(feed): make the toolbar's column control stick and keep it inside the panel (T46)` · (this commit) | `check` green — **650 checks** across 4 suites (was 208 across 3: the new `columns` suite adds **442**, and **241 of them fail on the parent clamp**) |

**2026-11-10 — the *count must go UP* rule was written because of `T36`.** Sections 5 and 7
previously required the *Evidence* table to name "the gate result and its test count" and required
that count to **match** the card — neither required it to be **higher** than the parent's. So a
card could change behaviour, run the suite, quote the same number unchanged, and tick every box
while nothing pinned the new behaviour: the gate proved the *old* tests still passed. `T36` is the
measured case — the notifier had thorough unit coverage of its rules and transports and still lost
**25 of 106 live dispatches** to `discord 429`, because no test asserted the effect a user sees
(one request per ten alerts, not one per alert). `T35` (`327 passed`) → `T36` (`349 passed`) is
what a behaviour change *should* look like; `T42` (`366` → `374`, +8) is the same shape applied
deliberately. The rule landed as `T43` on 2026-11-10: §5 item 5 and the §7 *Backlog* checkbox.
The docs-only cards in the window (`T37`, `T38`, `T43` itself) are the explicit exemption — they
inherit the last green count and say so. `T39` is the mixed case, and it shows why the checkbox is
about *behaviour*, not file paths: it shipped a runbook **and** 13 tests, so its count moved
(`349` → `362`) even though no `python_app/` module changed.

Two lessons straight out of those rows:

1. **T24–T29 did it right**: the card row went into §2/§3, the status block flipped to DONE in
   the same branch, and the merge carried the backlog change with the code. The `docs(tasks):`
   commits (`2413543`, `3d5ff78`, `6356958`, `f633dd2`, `c5d2814`) are the habit this file makes
   explicit — they are backlog edits, not afterthoughts.
2. **T29 also shows the failure mode.** `0740c28` carries the fix, its tests, `README.md` **and**
   the whole 113-line `TASKS.md` card in one commit with six code files, because the tree had
   been dirty before the branch was cut and the gate was only ever green on a pre-dirty-tree
   image. It landed, but the reviewer had to accept eight files on trust. §2's clean-tree rule
   exists to stop that becoming the normal shape.

---

## 9. Quick reference

**Step 0 — before anything else, confirm the T-number.** The `T<n>` in a commit subject and a
`TASKS.md` row is not decoration: it is the key that joins `TASKS.md`, the commit subject and the
Kanban card, and a collision breaks all three at once. (A batch branch carries several cards and
therefore no number of its own — §2.) Read the registry — [`TASKS.md`](./TASKS.md)
**§3 Task index** — then grep for the number you intend to use; **§10** has the rule in full:

```bash
# 0. allocate or confirm the T-number BEFORE branching (see §10)
python3 scripts/number-registry.py --check                     # expect: ok, exit 0
grep -rn 'T32' TASKS.md CONTRIBUTING.md README.md RUNNING.md   # expect: no hit at all
git log --all --grep='T32'                                     # expect: nothing
```

The first line is the one that catches what the greps cannot: it fails (exit 1) when two live
Kanban cards claim one number, or when a live card's number already has a §3 row, and exit 2
when it cannot read the board at all — never 0 in that case, because a check that cannot see
the board must not call a number free. It is a **pre-flight, not a Docker gate** (`TASKS.md` is
`.dockerignore`d and the Kanban runtime is host-only), so it belongs here, in step 0.

If either line prints something the number is taken — even when the hit is only a forward-reference like
§T29's *"§T30 candidates"*. Take `max+1` from the §3 index instead. Only then run step 1. (`T32` above is
a placeholder; substitute the number you intend to use.)

Two things step 0 cannot do, and §10's *When several cards run at once* is what covers them: it reads
**your** branch, so a parallel card's unmerged reservation is invisible to it; and it is run **now**,
not at the merge. If more than one card is running off the same base, get the numbers handed out up
front (§10 a); otherwise **re-run this step immediately before writing the row and the commit subject**,
because the merge is where the number is actually decided (§10 b).

```bash
# 1. start a card (the tree must be clean first)
git switch main && git pull --ff-only && git status --short
git switch -c fix/t30-never-scanned-flag

# 2. work, then gate
docker build --target test -t furugiya-test . && docker run --rm furugiya-test

# 3. close the card in TASKS.md: §2 row, §3 row, §4 status block + evidence, §1 numbers if moved
git add -A && git status --short          # read the list before committing

# 4. land one commit on main
git switch main && git pull --ff-only && git merge --squash fix/t33-never-scanned-flag
git commit -m "fix(feed): flag never-scanned platforms (T33)" \
           -m "Gate: docker run --rm furugiya-test -> 219 passed"

# 5. confirm
git log --oneline -2 && git status --short
```

---

## 10. Allocating a T-number

The `(T<n>)` in a commit subject, the `fix/t<n>-slug` in a branch name, the row in `TASKS.md` and the
Kanban card are four views of one identifier. A collision breaks all four at once and is invisible until
somebody greps by accident — see *the case that motivated this section*, below.

### The rule

1. **The highest allocated number in [`TASKS.md`](./TASKS.md) §3 is the only source of truth.** The
   next card takes `max + 1`. Not "the next hole in the sequence" — the next number after the highest,
   full stop.
2. **Never reuse a number**, including one whose card is closed, superseded or out of scope. A retired
   number stays retired: `T6` and `T7` are closed and nobody may become `T6`.
3. **Never backfill a gap without recording why.** The sequence already has holes, and no hole in it is
   free: `T30` is *reserved* (see §T29's *Out of scope*), `T13.4` was *folded into `T17`* and never
   issued, and `T13.6` was *renumbered* to `T20`. A gap is a number that is **spoken for** — reserved,
   renumbered away from, or split into other cards — not a number that is available. Filling one is
   allowed only when the card's status block states which gap it fills and what used to be there.

### Before you allocate: grep for the number you intend to use

```bash
# every document that can name a card
grep -rn 'T32' TASKS.md CONTRIBUTING.md README.md RUNNING.md

# the history: a subject, a branch name or an old commit is still a claim
git log --all --oneline --grep='T32'

# the strongest form — every version of every file on every ref, not just HEAD
git grep -n 'T32' $(git rev-list --all) -- '*.md'
```

**A hit means the number is taken — even if the hit is not a card.** A forward-reference counts. So does
a branch name, a commit subject, a `docs/handoff/` note, or an *Out of scope* line that says a number is
being saved for later. `§T29`'s sentence *"All three are worthwhile (§T30 candidates)"* is a full claim
on `T30`: it promised that number to the scan-budget / per-platform-visibility work. It did not need a
`### T30 —` heading to be binding.

### The registry is `TASKS.md` §3 — there is no second list

The task index in [`TASKS.md`](./TASKS.md) §3 **is** the registry. This section does not restate it,
because a list in two places drifts within a month. Allocate by reading §3, confirm by grepping, and
record the number by adding the §3 row (§5). If §3 and any other document disagree about what a number
means, §3 is right and the other document is the bug.

**The §3 row is written at closure, and once the work is on `main` it is a RECORD, not a
reservation.** A reservation is the board's `PRE-ASSIGNED NUMBER:` line — the only thing that can
express a number nobody has merged yet; a §3 row is the register of work that *landed*, so it is
added when the card closes (`python3 scripts/number-registry.py --check` accepts it the moment git
can show the card's commit on `main`, and reports that decision as a `NOTE` rather than a
collision).

**§3 cannot see a card that has not merged, and that is what
[`docs/number-registry.md`](./docs/number-registry.md) is for (T76).** A §3 row lives on your branch
until the merge, so a card that is open reserves nothing the next agent can read — which is how two
cards each took the same next number on 2026-11-09, and how `T74`/`T75` came to exist twice on the
board. The registry adds the half §3 cannot know: every number that is **in flight**, with its Kanban
card, read from the `PRE-ASSIGNED NUMBER:` line in that card's prompt.

- **Authority rule.** `TASKS.md` §3 wins for a **claimed** number; `docs/number-registry.md` wins for
  an **in-flight** one. They are not two lists of the same thing — one is what merged, the other is
  what is spoken for and has not.
- **Before you allocate**, read it for `free` and read §3, then grep as above. A number listed
  `in-flight` or `reserved` is taken even though it has no row.
- **`python3 scripts/number-registry.py --check`** fails (exit 1) if two live cards claim one number,
  or if a live card's number already has a §3 row. It is a **pre-flight**, not a Docker gate: `TASKS.md`
  is `.dockerignore`d and the board is a host runtime, so an in-image check would have neither input.
  Run it in step 0 below, beside the grep.
- **`--write`** regenerates the file from `TASKS.md`, the board and git. The output is reproducible, so
  a regeneration of an unchanged tree is no diff — and never hand-edit a row, because the next
  regeneration would undo it silently.

### Reserving a number ahead of work

Reserving is allowed and §T29 already relies on it: a card that defers work can claim a number for it
before the card exists.

- **Write the reservation down at the moment you make it**, in the text where the deferral happens —
  normally the deferring card's *Out of scope* line, which is what §T29 did with
  *"All three are worthwhile (§T30 candidates)"*. Say the number plainly enough to grep for.
- **When the reserved work becomes a card**, it takes the row in §2 and §3 it already owns, and the
  reserving sentence stays where it is as the reason the number was chosen.
- **A reservation is not transferable by omission.** If you take a number that any document reserved,
  you have taken a card somebody else is going to write. The `T31` and `T33` renumbers in `TASKS.md` are
  the worked examples of noticing late and paying for it — `T33` is the one where a *part* of the reserved
  work took the reserved number while the rest of that work was still open.
- **A placeholder in this file is not a reservation.** The `T33` in §6's `git merge --squash` example, the
  `T30` in §2's branch examples and §9's step 1/4 are illustrative `T<n>`s — they show the *shape* of a
  branch name or subject, and they confer nothing. Do not read an example here as a claim on a number,
  and do not copy an example number into a real branch.

### When several cards run at once

`max + 1` is a rule about **one** card at a time. It answers *"what comes after everything already on
`main`?"* — and it is only correct while cards are **serialised**: branch, merge, branch, merge. Two
cards that branch off the same commit read the same §3, compute the same `max + 1`, and both get the
same answer.

**The failure mode, stated plainly.** A reservation written in [`TASKS.md`](./TASKS.md) lives on
**your branch** until you merge it. The parallel card has its own copy of that file, cut from the same
base commit, and your row is not in it. So all three habits above — take `max + 1`, grep for the
number, write the reservation down — can be followed **exactly**, by both cards, and still hand one
number to two cards. Nothing about that is a mistake in the rule; it is the rule applied to a case it
does not cover. Every check in this section reads the repository, and a parallel card's uncommitted
claim is not in the repository yet.

The order below is the order of preference: **(a)** if you can plan the batch, do that; **(b)** if you
cannot, let the merge decide; **(c)** if it still goes wrong, one card moves, not two.

**a. Allocate the numbers up front, one card one number, before any branch is cut.** If you know more
than one card will run off the same base — an overnight batch, two chats working the same afternoon,
a release freeze's parallel cards — do not let each of them compute `max + 1` and hope. A coordinator
(or whoever starts the batch) **reserves the whole range in writing first**: *"the next three cards
are `T<n>`, `T<n> + 1` and `T<n> + 2`"*, in the §3 note or the batch's handoff document, and hands one
number to each card. This is the only option that works without a merge to serialise it, because the
decision is taken **before** the branches diverge. (Written as `T<n>` on purpose — per *A placeholder
in this file is not a reservation*, above, a concrete number in an example here would read as a claim
on it.)

**b. If you cannot pre-allocate, claim the number at merge time, not at branch time.** The number
belongs to the **merge into `main`**, which is serialised by definition: `main` has one writer at a
time. So a number chosen on the branch is **provisional** — good enough for a branch name and a card
heading, never good enough to commit as final. **Re-read §3 immediately before you write the row and
the commit subject**, not when the branch was cut. If `main` has moved and `max + 1` has moved with
it, take the new number. §T42 is the worked example: it was cut when `max + 1` was `T41`, `T41` was
claimed while it was open, and it re-read §3 before writing rather than merging under a number that
had gone.

**c. If two cards do collide, the first to merge keeps the number and the second renumbers.** Not
both, and not the one that wrote first — *written down on a branch* is not *landed*, and only the
merge is visible to everybody. The second card takes `max + 1` again and **never reuses a number a
merged card has already spent**: a number that reached `main` is retired even if the card that spent
it shipped very little. Record the renumber in the moved card's status block — old number, new number,
date, reason — as *A renumber is recorded, never hidden* below requires.

**Evidence — two collisions inside one work period, both found by grepping and never by a gate.** They
are the reason this subsection exists, and they are cited the way §8 cites precedent: real commits, and
only the dates the history actually records.

| # | The two claims | What each card read | Outcome |
| --- | --- | --- | --- |
| 1 | the workflow-docs card took `T30` in `7e3fc53`, while §T29's *Out of scope* had already promised `T30` to the scan-budget work (*"All three are worthwhile (§T30 candidates)"*, Kanban `a6a5a`) | both claims were real and in writing, and **neither was a §3 row** — so `max + 1` saw neither | the docs card renumbered to `T31` in `edf5919`; `T30` stayed with the backend card |
| 2 | `docs/t38-environment-reference` and `feat/t38-notifier-e2e-proof`, the environment reference and the E2E notification proof | both cut from `main` @ `7ec12b9`, where the highest §3 row was `T37` — so both computed **`38`**, and neither branch could see the other's row | the environment reference merged first (`9f832ac` → `fdac7f5`) and kept `T38`; the notifier card renumbered to **`T39`** (`6908bba` → `da5d19b`) |

Collision 1 is the *"the claim lives somewhere `max + 1` does not read"* case: a forward-reference and
a Kanban card, a branch and a commit subject, and no registry row anywhere. Collision 2 is the pure
parallel case and the one this subsection adds: two branches, one base commit, no merge between them,
so each card's reservation was invisible to the other by construction. In both, every individual card
did what §10 asks. The rule is sound; it is the parallel case it did not cover.

**The measurement is now a file instead of a habit.**
[`docs/number-registry.md`](./docs/number-registry.md) reports every number as claimed, in
flight, reserved or free, and `python3 scripts/number-registry.py --check` fails on the two
failures above — two live cards on one number (`duplicate`), or a live card on a number §3
already has a row for (`collision`). It reads the board, so it sees the parallel card that §3
cannot; that is the whole reason it exists. Run it in step 0 of §9.

**The branch name is not authoritative — the merge carries the number.** A branch named after a
number you have not merged yet may end up carrying a different number: `feat/t38-notifier-e2e-proof`
lands as `T39`, and that is expected and permitted, not a mistake to be papered over. The **`TASKS.md`
row and the commit subject carry the FINAL number**; the branch name is a label on a private ref, not
a claim in the registry. Rename the branch if it helps a future reader — a ref that never reached
`main` can be renamed freely — but never amend a merged subject and never force-push to make the old
one agree (see *A renumber is recorded, never hidden*).

### A renumber is recorded, never hidden

Renumbering happens. Hiding it does not.

- **State it in the card's status block**: the old number, the new number, the date and the reason, in
  the words of `TASKS.md` §T31 — *"Number changed to T31 on 2026-11-03 — the earlier label in
  `7e3fc53`'s subject is expected, not an error."*
- **Never rewrite pushed history.** `git commit --amend` and `git push --force` are how a renumber
  becomes a lie: the branch, the Kanban card and the commit subject stop agreeing with the file, and
  the old number's owner finds their work already cited. Leave the old subject alone and let the
  status block explain the mismatch. A reader who sees the old label in `git log` should be able to
  find the sentence that accounts for it.
- **Re-grep the new number before adopting it**, exactly as in *Before you allocate* above. `T31` was
  verified free — `git grep T31` returned nothing on any branch or ref — before the renumber landed.

### The case that motivated this section

Three pieces of work answered to `T30` inside two days, and all three collisions were found by grepping,
never by a gate.

**Act one — the workflow card.** It landed as `7e3fc53 docs(process): write down the one-branch-per-card
workflow (T30)`, while §T29 had already promised `T30` to the scan-budget / per-platform-visibility work.
It was renumbered to `T31` in `TASKS.md` §T31 and **`7e3fc53`'s published subject was left untouched**.

**Act two — the scan-state UI card.** It reasoned that it was *part* of the work `T30` was reserved for, so
`T30` was its number; it shipped as `15ae4f7 feat(feed): surface each platform's scan state, in words
(T30)`. That is a second way to lose a number: a reservation covers the work as a whole, and the whole was
still open in Kanban `a6a5a`, so the part spent a number its sibling still needed. A branch for the same
work also called itself `T31` — the number act one had already taken — and the merge that followed
conflicted in `TASKS.md` on exactly that. Since `T31` (workflow) and `T32` (registry) were both spent, the
card took `max + 1` = `T33`, verified free across every document, every ref and every commit subject, with
`15ae4f7`'s subject again left untouched.

The rule that would have avoided both is the whole of this section, and it reduces to three habits: take
`max + 1` from `TASKS.md` §3, grep for the number before you allocate it, and put the number in writing
the moment you claim it — including when the work you are starting is only a *part* of a reserved card.

**Two collisions, both of them this class, and every card followed those three habits.** The `T30`
case above is the shape where the claim was written down but not as a §3 row: `7e3fc53` took `T30`
for the workflow docs while §T29 had already promised it to the scan-budget work *("§T30 candidates")*,
and the fix was the renumber to `T31` in `edf5919`, leaving `T30` to the backend card. The pure
parallel shape was measured on 2026-11-09: `T38` was claimed twice — `feat/t38-notifier-e2e-proof`
(the E2E notification card) and `docs/t38-environment-reference` (the environment reference card) —
because both branches were cut from `main` @ `7ec12b9`, where the highest §3 row was `T37`, and both
independently got `38`. The environment reference merged first (`fdac7f5`) and kept `T38`, so the
notifier card landed as **`T39`** (`da5d19b`). Neither collision was a card ignoring this section.
Both were the **parallel** case, which the three habits above do not cover: a reservation lives on
your branch, so a card running off the same base commit cannot see it. That gap has its own rules —
*When several cards run at once*, above: hand the numbers out **before** the branches are cut
(§10 a), or claim the number at the **merge**, re-reading §3 immediately before writing the row and
the subject (§10 b), and when two still collide, the **first to merge** keeps the number and the
second renumbers (§10 c). The branch name is not authoritative; the merged `TASKS.md` row and the
commit subject are.
