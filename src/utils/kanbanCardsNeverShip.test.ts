/**
 * Offline assertions that the agent's card inbox never ships (TASKS.md §T185).
 *
 * Same shape as `brandSelectAlign.test.ts` / `feedLabels.test.ts` — pure source reads, no DOM,
 * no test runner, no new dependency:
 *
 *     npx tsx src/utils/kanbanCardsNeverShip.test.ts   # or `npm run test:utils`
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The defect this pins.** `docs/kanban-cards/` is the AGENT'S work inbox — the queue a card is
 * cut FROM — and it was both **tracked** (`git ls-files docs/kanban-cards/` -> 16 files, touched
 * by 33 commits since 2026-11-27) and **published** (`git ls-tree -r --name-only showcase/main |
 * grep -c kanban-cards` -> 16) because `scripts/sync-showcase.sh`'s step-4 remove list named
 * `docs/tasks` and `docs/archive` and not the inbox. The owner, 2026-12-28: *"they shoudl've
 * never been commited in any repo, was always for the agent"*.
 *
 * **What is pinned here, and what is not.** The rendered *publishing* is a fact about a built
 * tree and is recorded in the card's Evidence table (the dry run, the mirror's tree listing and
 * its three-commit shape). What a source read can prove is the SHAPE the sync builds from: the
 * path is in the remove list, the pre-push gate also refuses it, the gate is not weakened, and
 * `.gitignore` keeps a new brief from ever being tracked again.
 *
 * **The failing-first proof.** On the parent (`main` @ `937aeec`) the remove list carries
 * `docs/tasks docs/archive \\` and `.gitignore` has no `docs/kanban-cards/` line at all, so every
 * inbox check below is red there. The guards in the second half (the dirty-tree refusal, the
 * private-brand grep, the other remove-list entries) are green on both trees and are what says
 * this card ADDED a rule and did not trade a gate away for it.
 *
 * **Why it does nothing inside `docker build --target check`.** That stage copies `src/` only —
 * `.dockerignore` keeps `.gitignore` out of the build context and `scripts/` is never copied —
 * so both files are genuinely absent in the image. A red gate for an absent file is a gate
 * nobody can turn green from inside the image, which is how a gate gets switched off (§T109's
 * own argument, and the reason `feedLabels.test.ts` prints `SKIPPED` for `docs/`). So the suite
 * says out loud which mode it is in and counts nothing in the image; on the host it runs.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let checks = 0;
const failures: string[] = [];

/**
 * Which group is running. Inside `docker build --target check` neither file exists (the stage
 * copies `src/` only), so a section whose input is absent counts nothing instead of failing an
 * assertion it could not possibly have read — the `SKIPPED` answer `feedLabels.test.ts` prints
 * for `docs/`. On the host `checking` is true for every group.
 */
let checking = true;

const check = (label: string, condition: boolean, detail = "") => {
  if (!checking) return;
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const syncScriptPath = resolve(repoRoot, "scripts", "sync-showcase.sh");
const gitignorePath = resolve(repoRoot, ".gitignore");

const canSeeSync = existsSync(syncScriptPath);
const canSeeGitignore = existsSync(gitignorePath);

if (!canSeeSync || !canSeeGitignore) {
  console.log(
    "kanbanCards: NOTE the host files are not in this stage " +
      `(scripts/sync-showcase.sh ${canSeeSync ? "present" : "absent"}; .gitignore ${
        canSeeGitignore ? "present" : "absent"
      }) -- the inbox remove-list and ignore rules are NOT CHECKED HERE. Run this suite from ` +
      "the repo root:  npx tsx src/utils/kanbanCardsNeverShip.test.ts"
  );
}

const syncSource = canSeeSync ? readFileSync(syncScriptPath, "utf8") : "";
const gitignore = canSeeGitignore ? readFileSync(gitignorePath, "utf8") : "";

/** Blank a comment but keep its newlines, so a `file:line` in a failure still points at code. */
const blankKeepingNewlines = (text: string): string => text.replace(/[^\n]/g, "");

/**
 * The shell script with its `#` comment prose removed. The comments QUOTE the path they describe
 * (the block this card edited does), so a pin that matched a comment would pass on a tree whose
 * remove list had lost the entry — the same rule `brandSelectAlign.test.ts` applies to JSX.
 */
const shellCodeOnly = (source: string): string =>
  source
    .split("\n")
    .map((line) => {
      const hash = line.indexOf("#");
      if (hash < 0) return line;
      return line.slice(0, hash) + blankKeepingNewlines(line.slice(hash));
    })
    .join("\n");

const syncCode = shellCodeOnly(syncSource);

// Groups 1 and 2 read the sync script; group 3 reads `.gitignore`. Each is judged only when the
// file it reads is actually on disk, so the image stage reports SKIPPED instead of 16 failures.
checking = canSeeSync;

/* ---------------------------------------------------------------------------
 * 1. Step 4's remove list names the inbox
 *
 * The list is one `for path in \ ... ; do` loop over whitespace-separated paths. Both the block
 * and its token list are sliced out of the CODE (comments blanked), so the assertion is about
 * what the loop would `rm -rf`, not about prose describing it.
 * -------------------------------------------------------------------------*/

const removeLoop = syncCode.match(/for path in \\\n([\s\S]*?); do/);
const removePaths = removeLoop ? removeLoop[1].split(/\s+/).filter(Boolean) : [];

check(
  "§T185 step 4's remove loop was found in scripts/sync-showcase.sh",
  removePaths.length > 0,
  "no `for path in \\ ...; do` loop -- the parse is wrong, not the script"
);
check(
  "§T185 the remove list contains docs/kanban-cards",
  removePaths.includes("docs/kanban-cards"),
  `the list is: ${removePaths.join(" ")}`
);
// Added BESIDE the entries it belongs with, never in place of them: a card that swapped one
// path for another would start publishing the card bodies instead of the inbox.
for (const kept of ["docs/tasks", "docs/archive", "showcase", "TASKS.md", "docs/number-registry.md"]) {
  check(`§T185 the remove list still contains ${kept}`, removePaths.includes(kept));
}
check(
  "§T185 the inbox entry is the directory itself, not a glob or a single file",
  removePaths.includes("docs/kanban-cards") &&
    !removePaths.some((path) => path.includes("*")) &&
    !removePaths.some((path) => path.startsWith("docs/kanban-cards/")),
  removePaths.join(" ")
);
check(
  "§T185 the loop `rm -rf`s every path it names",
  /rm -rf "\$\{path\}"/.test(syncCode),
  "the loop body no longer removes the path it just reported"
);

/* ---------------------------------------------------------------------------
 * 2. The pre-push gate refuses the inbox too — the second half
 *
 * Removing it in step 4 is the fix; asserting its absence before the commit is what stops a
 * future edit that drops the list entry from publishing 16 files in silence (§T185 measured
 * exactly that: tracked AND published for a month, and nothing said so).
 * -------------------------------------------------------------------------*/

check(
  "§T185 the pre-push gate asserts docs/kanban-cards/ is absent",
  /require_absent '\^docs\/kanban-cards\/'/.test(syncCode),
  "no require_absent for the inbox -- step 4 alone would fail open on a dropped entry"
);
check(
  "§T185 the gate's own helpers are still there",
  /require_absent\(\)/.test(syncCode) && /require_present\(\)/.test(syncCode),
  "require_absent / require_present were removed"
);
// The two refusals this card must NOT touch: a dirty tree, and a private brand term.
check(
  "§T185 the sync still refuses a dirty working tree",
  /git status --porcelain/.test(syncCode) && /the working tree is dirty/.test(syncSource),
  "the dirty-tree precondition is gone"
);
check(
  "§T185 the sync still greps the tracked set for the private brand list",
  /git ls-files -z \| xargs -0 grep -inIw/.test(syncCode) &&
    /a private brand name is still in the public tree/.test(syncSource),
  "the private-brand grep is gone or no longer reads `git ls-files`"
);
check(
  "§T185 a refusal still exits non-zero",
  /REFUSED:/.test(syncSource) && /exit 1/.test(syncCode),
  "the gate no longer exits non-zero on a refusal"
);

checking = canSeeGitignore;

/* ---------------------------------------------------------------------------
 * 3. `.gitignore` keeps a future brief from being tracked again
 *
 * The files STAY ON DISK (the owner: *"keep"*) — the ignore rule only stops a new one from being
 * committed. So the assertion is on a whole line, exactly `docs/kanban-cards/`, and on the
 * ABSENCE of a negation: a `!docs/kanban-cards/README.md` added later would quietly re-open the
 * inbox while this file still looked right.
 * -------------------------------------------------------------------------*/

const ignoreLines = gitignore
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.length > 0);
const ignoreRules = ignoreLines.filter((line) => !line.startsWith("#"));

check(
  "§T185 .gitignore carries a docs/kanban-cards/ rule",
  ignoreRules.includes("docs/kanban-cards/"),
  `rules mentioning kanban: ${ignoreRules.filter((line) => line.includes("kanban")).join(", ") || "(none)"}`
);
check(
  "§T185 nothing re-includes the inbox (`!docs/kanban-cards…`)",
  !ignoreRules.some((line) => line.startsWith("!") && line.includes("kanban-cards")),
  "a negation rule would let a brief back in while the ignore line still looked right"
);
check(
  "§T185 the ignore rule names no other docs path",
  !ignoreRules.some(
    (line) => line.startsWith("docs/") && line !== "docs/kanban-cards/" && line !== "docs/handoff/"
  ),
  `docs rules: ${ignoreRules.filter((line) => line.startsWith("docs/")).join(", ")}`
);
check(
  "§T185 .gitignore still ignores docs/handoff/ (the rule above it is untouched)",
  ignoreRules.includes("docs/handoff/")
);

/* ---------------------------------------------------------------------------
 * The gate
 * -------------------------------------------------------------------------*/

if (failures.length > 0) {
  console.error(`kanbanCards: ${failures.length} of ${checks} check(s) FAILED\n`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

if (checks === 0) {
  console.log(
    "kanbanCards: SKIPPED -- scripts/ and .gitignore are not in this stage, so the inbox " +
      "remove-list and ignore rules were NOT CHECKED HERE"
  );
} else {
  console.log(`kanbanCards: ${checks} checks passed`);
}