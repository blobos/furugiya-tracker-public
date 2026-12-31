/**
 * Offline assertions for the brand page's per-platform rows (TASKS.md §T100).
 *
 * Same shape as `brandDropdown.test.ts` / `brandsPage.test.ts` — pure data in, pure data
 * out, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/brandPlatformRows.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is the card's `check` gate for the
 * row states, the four pull states and every sentence a refusal shows.
 *
 * **The failing-first proof.** On the parent commit there is no `brandPlatformRows.ts`, so
 * this suite cannot even be imported (`Cannot find module './brandPlatformRows'`) — and the
 * page it covers only built two links per brand (`buildMercariUrl` / `buildRakutenUrl`,
 * `App.tsx:3329-3330`), with no row for Kindal, Vector Park, Trefac or Bazzstore and no
 * pull control at all.
 */
import {
  CATALOG_PLATFORMS,
  classifyPlatformRow,
  countReady,
  describeRows,
  platformLabel,
  pullBlockerFor,
  pullKey,
  pullLabelFor,
  pullStateFor,
  rowsForPlatforms,
  ClassifiedRow,
  PlatformTargetRow,
} from './brandPlatformRows';

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

const ready = (platform: string, url = `https://example.test/${platform}`): PlatformTargetRow => ({
  platform,
  url,
  stored: true,
  is_active: true,
  state: "derived",
  ok: true,
  reason: "",
});

// ---------------------------------------------------------------------------
// (a) A row for EVERY platform — the user asked for "all the link"
// ---------------------------------------------------------------------------

equal("the six platforms, in the backend's order", [...CATALOG_PLATFORMS], [
  "mercari", "rakuten", "kindal", "vector_park", "trefac", "bazzstore",
]);

const allReady = rowsForPlatforms(CATALOG_PLATFORMS.map((p) => ready(p)));
equal("a brand with six targets renders six rows", allReady.map((r) => r.platform), [...CATALOG_PLATFORMS]);
equal("...all of them ready", allReady.map((r) => r.state), Array(6).fill("ready"));
equal("describeRows counts them", describeRows(allReady), "6 of 6 platforms have a link");

// A brand answer that carries ONLY mercari (a §T80 narrowed brand) still renders six rows:
// "Kindal is off" must not be indistinguishable from "there is no Kindal row".
const mercariOnly = rowsForPlatforms([ready("mercari", "https://jp.mercari.com/search?brand_id=1")]);
equal("a Mercari-only brand still renders six rows", mercariOnly.length, 6);
equal(
  "...and the other five say no_target",
  mercariOnly.map((r) => r.state),
  ["ready", "no_target", "no_target", "no_target", "no_target", "no_target"]
);
equal("...with one link", countReady(mercariOnly), 1);
equal(
  "the mercari row carries the SERVER's URL, verbatim",
  mercariOnly[0].url,
  "https://jp.mercari.com/search?brand_id=1"
);

// An EMPTY answer is not a crash: six explained rows, no link. (§T22's rule — an empty
// successful answer is the answer, and it is said out loud.)
const empty = rowsForPlatforms([]);
equal("an empty answer renders six explained rows", empty.length, 6);
equal("...none ready", countReady(empty), 0);
check("...every one refused", empty.every((r) => r.refused));
check(
  "...each naming its platform",
  empty.every((r) => r.message.includes(platformLabel(r.platform))),
  empty.map((r) => r.message).join(" | ")
);
// ---------------------------------------------------------------------------
// (c) Parked and no-target are REFUSED with a sentence naming the platform
// ---------------------------------------------------------------------------

const parked = classifyPlatformRow(ready("ragtag"), "ragtag", ["2ndstreet", "ragtag"]);
equal("a parked platform is `parked`", parked.state, "parked");
equal("...even though a target row exists, it offers no link", parked.url, "");
check("...its sentence names it", /ragtag/i.test(parked.message), parked.message);
check("...and says it is parked", /parked/i.test(parked.message), parked.message);
check("...and it is not pullable", parked.pullable === false);

const noTarget = classifyPlatformRow(
  { platform: "kindal", url: "", stored: false, state: "not_stored", reason: "" },
  "kindal"
);
equal("a platform with no stored row is `no_target`", noTarget.state, "no_target");
check("...its sentence names it", /kindal/i.test(noTarget.message), noTarget.message);
equal("...it offers no link", noTarget.url, "");

const serverReason = classifyPlatformRow(
  { platform: "kindal", url: "", stored: false, state: "not_stored", reason: "Kindal is off for this brand." },
  "kindal"
);
equal("the SERVER's reason wins when it gave one", serverReason.message, "Kindal is off for this brand.");

// A parked platform whose row also says stored:false is still `parked` — precedence.
const parkedAndAbsent = classifyPlatformRow(
  { platform: "ragtag", url: "", stored: false, state: "not_stored" }, "ragtag", ["ragtag"]
);
equal("parked beats no-target", parkedAndAbsent.state, "parked");

// ---------------------------------------------------------------------------
// A switched-off target is named, never silently hidden
// ---------------------------------------------------------------------------

const off = classifyPlatformRow(
  { ...ready("bazzstore"), is_active: false, reason: "The bazzstore target is switched off, so a scan skips it.", ok: false },
  "bazzstore"
);
equal("a deactivated target is `off`", off.state, "off");
check("...with the server's sentence", /switched off/.test(off.message), off.message);
equal("...and no link", off.url, "");

// ---------------------------------------------------------------------------
// An older backend is `unknown`, never a confident link
// ---------------------------------------------------------------------------

const legacy = classifyPlatformRow(
  { platform: "trefac", url: "https://derived.example", state: "derived", ok: true },
  "trefac"
);
equal("a backend with no `stored` key is `unknown`", legacy.state, "unknown");
equal("...it does not link the derived URL", legacy.url, "");
check("...and says where to look", /Brands page/.test(legacy.message), legacy.message);

// ---------------------------------------------------------------------------
// A second stored row is named, because a pull visits both
// ---------------------------------------------------------------------------

const twoRows = classifyPlatformRow(
  { ...ready("rakuten"), also_stored: [{ url: "https://old.example/rakuten", is_active: true }] },
  "rakuten"
);
equal("two stored rows stay ONE row", twoRows.state, "ready");
equal("...the newest URL is the link", twoRows.url, "https://example.test/rakuten");
check("...and the second is stated", /also stored/i.test(twoRows.message), twoRows.message);

// ---------------------------------------------------------------------------
// (e) The PULL button: §T85's four states, per (brand, platform)
// ---------------------------------------------------------------------------

const brand = 7;
equal("a fresh brand/platform pair is idle", pullStateFor(brand, "mercari", {}, "idle"), "idle");
equal("a click is `running`, never `done`", pullStateFor(brand, "mercari", { [pullKey(brand, "mercari")]: { state: "running", message: "" } }, "idle"), "running");
equal(
  "the server's `done` wins over a stale local running",
  pullStateFor(brand, "mercari", { [pullKey(brand, "mercari")]: { state: "running", message: "" } }, "done"),
  "done"
);
equal(
  "a local refusal survives a stale server `running`",
  pullStateFor(brand, "mercari", { [pullKey(brand, "mercari")]: { state: "failed", message: "busy" } }, "running"),
  "failed"
);
equal(
  "another platform is untouched (keys are per platform)",
  pullStateFor(brand, "kindal", { [pullKey(brand, "mercari")]: { state: "failed", message: "busy" } }, "idle"),
  "idle"
);

// (e) no bare tick: every non-idle state carries a sentence, and `done` carries the counts.
const doneLabel = pullLabelFor("done", null, { pull_message: "Pulled 1 target(s): 12 found, 3 new.", pull_total_targets: 1 }, "mercari");
equal("done reads `Pulled`", doneLabel.text, "Pulled");
equal("...and repeats the server's counts", doneLabel.detail, "Pulled 1 target(s): 12 found, 3 new.");
check("...so it is never a bare tick", doneLabel.detail.trim().length > 0);

const doneNoMessage = pullLabelFor("done", null, {}, "mercari");
check("done with no server sentence still says something", doneNoMessage.detail.trim().length > 0, doneNoMessage.detail);

const refusedLabel = pullLabelFor("failed", { state: "failed", message: "A scan is already running. Wait for it to finish, then pull this brand." }, {}, "kindal");
equal("a refusal is `Pull failed`", refusedLabel.text, "Pull failed");
check("...and names the platform in its sentence", /Kindal:/.test(refusedLabel.detail), refusedLabel.detail);
check("...and repeats the server's reason", /already running/.test(refusedLabel.detail), refusedLabel.detail);

const runningLabel = pullLabelFor("running", { state: "running", message: "", targets: 1 }, {}, "mercari");
equal("running says how many targets", runningLabel.text, "Pulling 1 target…");
equal("idle says `Pull now`", pullLabelFor("idle", null, {}, "mercari").text, "Pull now");

// (c) the disabled button carries its reason ON it
const parkedRow: ClassifiedRow = classifyPlatformRow(ready("ragtag"), "ragtag", ["ragtag"]);
check(
  "a parked row's button is disabled with the platform named",
  /ragtag/i.test(pullBlockerFor(parkedRow, true, false)),
  pullBlockerFor(parkedRow, true, false)
);
check(
  "a no-target row's button is disabled with the platform named",
  /kindal/i.test(pullBlockerFor(noTarget, true, false)),
  pullBlockerFor(noTarget, true, false)
);
equal("a ready row has no blocker", pullBlockerFor(allReady[0], true, false), "");
check(
  "a running scan disables every ready row, with the reason",
  /already running/i.test(pullBlockerFor(allReady[0], true, true)),
  pullBlockerFor(allReady[0], true, true)
);
check(
  "an inactive brand is refused in words",
  /inactive/i.test(pullBlockerFor(allReady[0], false, false))
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nbrandPlatformRows: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} brandPlatformRows assertion(s) failed`);
}

console.log(`brandPlatformRows: ${checks} checks passed`);
