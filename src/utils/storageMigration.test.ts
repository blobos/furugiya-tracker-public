/**
 * Offline assertions for the storage-prefix migration (TASKS.md §T148).
 *
 * Same shape as `platformSelect.test.ts` — pure data plus source reads, no DOM, no runner:
 *
 *     npm run test:utils        # npx tsx src/utils/storageMigration.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * ## The failing-first proof
 *
 * `src/utils/storageMigration.ts` does not exist on the parent commit (`38ed3df`), so on the parent
 * this file cannot be imported at all (`TS2307`). The rename is also red there by eye: 56 call sites
 * spell `jdf_` literals in `src/` (measured), `main.tsx` never imports a migration, and the server
 * answers `local_key == "jdf_seen_items"` (pinned red by the pytest half of this card).
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FI_PREFIX,
  JDF_PREFIX,
  legacyStorageKeys,
  migratedKeyName,
  migrateStorageKeys,
  readStorageValue,
  type MigratableStorage,
} from "./storageMigration";

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "..");

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}
function equal(label: string, actual: unknown, expected: unknown): void {
  check(label, JSON.stringify(actual) === JSON.stringify(expected),
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** A fake `Storage`: insertion-ordered, with counters the assertions can read. */
class FakeStorage implements MigratableStorage {
  private map = new Map<string, string>();
  clearCalls = 0;
  setCalls = 0;
  removeCalls = 0;
  constructor(seed: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(seed)) this.map.set(k, v);
  }
  get length(): number { return this.map.size; }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null; }
  getItem(k: string): string | null { return this.map.get(k) ?? null; }
  setItem(k: string, v: string): void { this.setCalls++; this.map.set(k, v); }
  removeItem(k: string): void { this.removeCalls++; this.map.delete(k); }
  clear(): void { this.clearCalls++; this.map.clear(); }
  snapshot(): Record<string, string> { return Object.fromEntries(this.map); }
}

// ---------------------------------------------------------------------------
// 1. THE CARD'S TABLE — all 15 keys from the inventory, byte-identical
// ---------------------------------------------------------------------------

const OLD = "jdf_";
const FIFTEEN: ReadonlyArray<readonly [string, string]> = [
  ["jdf_seen_items", '["be-1","be-2"]'],
  ["jdf_watchlist", '["lst-01","lst-03"]'],
  ["jdf_currency", "HKD"],
  ["jdf_exchange_rate_jpy_hkd", "0.0515"],
  ["jdf_exchange_rate_updated", "2026-10-01T00:00:00.000Z"],
  ["jdf_feed_all_time", "0"],
  ["jdf_feed_page_size", "600"],
  ["jdf_grid_columns", "5"],
  ["jdf_compact_columns", "3"],
  ["jdf_hide_no_condition", "true"],
  ["jdf_hide_sold", "true"],
  ["jdf_hide_viewed", "true"],
  ["jdf_only_detailed", "true"],
  ["jdf_sort_by", "newest"],
  ["jdf_unified_listings", '[{"id":"z"}]'],
];

{
  const store = new FakeStorage(Object.fromEntries(FIFTEEN));
  const report = migrateStorageKeys(store);
  equal("T148 all 15 keys migrate", report.migrated.length, 15);
  equal("T148 nothing skipped on a clean legacy profile", report.skipped, []);
  equal("T148 nothing failed on a clean legacy profile", report.failed, []);
  for (const [oldKey, value] of FIFTEEN) {
    const newKey = "fi_" + oldKey.slice(OLD.length);
    equal(`T148 ${newKey} holds the identical bytes`, store.getItem(newKey), value);
    equal(`T148 ${oldKey} is removed only after the copy verified`, store.getItem(oldKey), null);
  }
  equal("T148 clear() was never called", store.clearCalls, 0);

  // Second boot: nothing to find, nothing written, values unchanged.
  const before = store.snapshot();
  const sets = store.setCalls;
  const removes = store.removeCalls;
  const second = migrateStorageKeys(store);
  equal("T148 second run reports nothing migrated", second.migrated, []);
  equal("T148 second run writes nothing", store.setCalls, sets);
  equal("T148 second run removes nothing", store.removeCalls, removes);
  equal("T148 second run changes no value", store.snapshot(), before);
}

// ---------------------------------------------------------------------------
// 2. NEVER OVERWRITE — a newer fi_ value wins, both keys left alone
// ---------------------------------------------------------------------------

{
  const store = new FakeStorage({ "jdf_a": "OLD", "fi_a": "NEW", other: "keep" });
  const report = migrateStorageKeys(store);
  equal("T148 never-overwrite: fi_a still NEW", store.getItem("fi_a"), "NEW");
  equal("T148 never-overwrite: jdf_a left in place", store.getItem("jdf_a"), "OLD");
  equal("T148 never-overwrite: reported skipped", report.skipped, ["fi_a"]);
  equal("T148 never-overwrite: nothing migrated", report.migrated, []);
  equal("T148 never-overwrite: unrelated key untouched", store.getItem("other"), "keep");
}

// ---------------------------------------------------------------------------
// 3. VERIFY-THEN-DELETE — a lying read-back keeps the old key
// ---------------------------------------------------------------------------

{
  class TamperingStorage extends FakeStorage {
    override setItem(k: string, v: string): void {
      super.setItem(k, v + "\u0000tampered");
    }
  }
  const store = new TamperingStorage({ "jdf_a": "1" });
  const report = migrateStorageKeys(store);
  equal("T148 verify: jdf_a NOT removed on a mismatched read-back", store.getItem("jdf_a"), "1");
  equal("T148 verify: reported failed", report.failed, ["fi_a"]);
  equal("T148 verify: nothing migrated", report.migrated, []);
}

// ---------------------------------------------------------------------------
// 4. THROW ON WRITE — every old key survives, no exception escapes
// ---------------------------------------------------------------------------

{
  class ThrowingStorage extends FakeStorage {
    override setItem(): void { throw new Error("QuotaExceededError"); }
  }
  const store = new ThrowingStorage({ "jdf_a": "1", "jdf_b": "2", keep: "x" });
  let report: ReturnType<typeof migrateStorageKeys> | null = null;
  let escaped = "";
  try { report = migrateStorageKeys(store); } catch (e) { escaped = String(e); }
  equal("T148 throw-on-write: no exception escapes", escaped, "");
  equal("T148 throw-on-write: jdf_a still present", store.getItem("jdf_a"), "1");
  equal("T148 throw-on-write: jdf_b still present", store.getItem("jdf_b"), "2");
  equal("T148 throw-on-write: both reported failed", report?.failed, ["fi_a", "fi_b"]);
  equal("T148 throw-on-write: clear() never called", store.clearCalls, 0);
}

// ---------------------------------------------------------------------------
// 5. ENUMERATION + DYNAMIC KEYS — versioned and pair-keyed keys migrate too
// ---------------------------------------------------------------------------

{
  const store = new FakeStorage({
    "jdf_fx_target_v2": "USD",
    "jdf_fx_rate_v2:JPY->HKD": "0.0515",
    "jdf_fx_rate_v2:JPY->HKD:updated": "2026-01-01T00:00:00.000Z",
    "jdf_fx_rate_v2:JPY->HKD:error": "boom",
    "jdf_only_detailed_v2": "true",
    "jdf_unified_listings_v2": "[]",
    "unrelated": "keep",
  });
  equal("T148 enumeration sees every old-prefixed key", legacyStorageKeys(store).length, 6);
  const report = migrateStorageKeys(store);
  equal("T148 dynamic keys all migrate", report.migrated.length, 6);
  equal("T148 fi_fx_target_v2 migrated", store.getItem("fi_fx_target_v2"), "USD");
  equal("T148 pair rate key migrated", store.getItem("fi_fx_rate_v2:JPY->HKD"), "0.0515");
  equal("T148 pair error key migrated", store.getItem("fi_fx_rate_v2:JPY->HKD:error"), "boom");
  equal("T148 versioned detailed key migrated", store.getItem("fi_only_detailed_v2"), "true");
  equal("T148 unrelated key untouched", store.getItem("unrelated"), "keep");
  equal("T148 migratedKeyName maps a plain key", migratedKeyName("jdf_seen_items"), "fi_seen_items");
  equal("T148 prefixes are named once, here", [FI_PREFIX, JDF_PREFIX], ["fi_", "jdf_"]);
}

// ---------------------------------------------------------------------------
// 6. READ-BOTH — the one-release safety net
// ---------------------------------------------------------------------------

{
  const legacyOnly = new FakeStorage({ "jdf_currency": "HKD" });
  equal("T148 read-both serves the old value when fi_ is absent", readStorageValue(legacyOnly, "fi_currency"), "HKD");
  const both = new FakeStorage({ "jdf_currency": "JPY", "fi_currency": "USD" });
  equal("T148 read-both prefers the fi_ value", readStorageValue(both, "fi_currency"), "USD");
  equal("T148 read-both of a missing key is null", readStorageValue(both, "fi_nope"), null);
  equal("T148 read-both of null storage is null", readStorageValue(null, "fi_currency"), null);
  equal("T148 read-both never falls back for a non-fi_ key", readStorageValue(legacyOnly, "other"), null);
}

// ---------------------------------------------------------------------------
// 7. SOURCE READ — no old-prefixed literal survives; boot order; no clear()
// ---------------------------------------------------------------------------

/**
 * The migration module itself is the ONE file that may spell the old prefix (it owns the pair), so
 * it is excluded from the literal scan — and so is this test, which must name the old keys to seed
 * them. Everywhere else the literal is a reader that would silently stop seeing migrated data.
 */
const PREFIX_OWNERS = new Set(["storageMigration.ts", "storageMigration.test.ts"]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(entry.name) && !PREFIX_OWNERS.has(entry.name)) out.push(path);
  }
  return out;
}

{
  const offenders: string[] = [];
  for (const file of sourceFiles(srcRoot)) {
    const text = readFileSync(file, "utf8");
    if (/jdf_/.test(text)) offenders.push(file.slice(srcRoot.length + 1));
  }
  equal("T148 no old-prefixed literal survives outside the migration module", offenders, []);

  const clearCalls = sourceFiles(srcRoot).filter((f) => /localStorage\.clear\s*\(/.test(readFileSync(f, "utf8")));
  equal("T148 localStorage.clear() appears nowhere in src/", clearCalls, []);

  // Regression pin (re-verification, 2026-12-15): a direct `localStorage.getItem`/`removeItem` on a
  // preference key bypasses the read-both fallback, so an unmigrated old-prefix value is invisible.
  // Every read/delete goes through `readStorageValue()`/`removeStorageValue()`; writes may stay direct.
  const directReads: string[] = [];
  for (const file of sourceFiles(srcRoot)) {
    if (/\.test\.tsx?$/.test(file)) continue;
    // Strip block comments first: the prose above a function may *mention* the call it replaces.
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    if (/localStorage\.(getItem|removeItem)\s*\(/.test(text)) directReads.push(file.slice(srcRoot.length + 1));
  }
  equal("T148 no direct localStorage read/delete bypasses the fallback", directReads, []);

  const main = readFileSync(resolve(srcRoot, "main.tsx"), "utf8");
  check("T148 main.tsx imports the migration", main.includes("./utils/storageMigration"), "main.tsx does not import storageMigration");
  check("T148 main.tsx calls the migration before createRoot",
    main.indexOf("migrateStorageKeys") >= 0 && main.indexOf("migrateStorageKeys") < main.indexOf("createRoot("),
    "the migration call is not above createRoot");
  check("T148 the boot call is wrapped so a throw cannot white-screen",
    /try\s*\{[^}]*migrateStorageKeys/s.test(main), "no try/catch around the migration call");
  check("T148 main.tsx passes window.localStorage when it exists",
    main.includes("window.localStorage"), "the migration is not handed localStorage");
}

// ---------------------------------------------------------------------------
// 8. THE TWO-SIDED CONTRACT, READ FROM SOURCE — browser constants match the rename
// ---------------------------------------------------------------------------

{
  const seen = readFileSync(resolve(here, "seenState.ts"), "utf8");
  check("T148 SEEN_LOCAL_KEY is the fi_ name", seen.includes('SEEN_LOCAL_KEY = "fi_seen_items"'), "seenState.ts still names the old key");
  const watch = readFileSync(resolve(here, "watchlist.ts"), "utf8");
  check("T148 WATCHLIST_LOCAL_KEY is the fi_ name", watch.includes('WATCHLIST_LOCAL_KEY = "fi_watchlist"'), "watchlist.ts still names the old key");
  const sold = readFileSync(resolve(here, "soldState.ts"), "utf8");
  check("T148 SOLD_FILTER_STORAGE_KEY is the fi_ name", sold.includes('SOLD_FILTER_STORAGE_KEY = "fi_hide_sold"'), "soldState.ts still names the old key");
  const feed = readFileSync(resolve(here, "feedDefaults.ts"), "utf8");
  check("T148 FEED_ALL_TIME_STORAGE_KEY is the fi_ name", feed.includes('FEED_ALL_TIME_STORAGE_KEY = "fi_feed_all_time"'), "feedDefaults.ts still names the old key");
  check("T148 ONLY_DETAILED_STORAGE_KEY is the fi_ name", feed.includes('ONLY_DETAILED_STORAGE_KEY = "fi_only_detailed_v2"'), "feedDefaults.ts still names the old key");
  const pairs = readFileSync(resolve(here, "currencyPairs.ts"), "utf8");
  check("T148 the fx target key is the fi_ name", pairs.includes("'fi_fx_target_v2'"), "currencyPairs.ts still names the old target key");
  check("T148 the pair rate keys are fi_ names", pairs.includes("`fi_fx_rate_v2:"), "currencyPairs.ts still builds old-prefixed pair keys");
  const appForKey = readFileSync(resolve(here, "..", "App.tsx"), "utf8");
  check("T162 no fi_last_pull_display preference remains (last-scan time removed from label/title)", !appForKey.includes('"fi_last_pull_display"'), "the deleted last-pull display preference came back");
}

if (failures > 0) {
  throw new Error(`storageMigration.test.ts: ${failures} of ${checks} checks FAILED`);
}
console.log(`storageMigration.test.ts: ${checks} checks passed`);
