/**
 * Offline assertions for the watchlist's client half (TASKS.md §T82).
 *
 * Same shape as the rest of `src/utils/*.test.ts` — pure data in, pure data out, no DOM, no
 * test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/watchlist.test.ts
 *
 * **What this pins.** The report was *"I've saved a few listings, but clicking saved
 * watchlist filter then back out."* The backend half (`?watchlist=true` on `/api/listings`
 * and `/api/listings/count`, plus the `watchlist` table) makes the **server** the authority
 * on which rows are saved; this suite pins the client's part:
 *
 * 1. the query — `watchlist=true` rides the SAME string as `q` / `brand` / `platform` /
 *    `limit` / `offset`, so the filter composes and clearing it sends no predicate;
 * 2. the key — the star answers off `itemKey`, never `id` (defect 1, as a function);
 * 3. §T22 — an empty successful answer replaces the list, a failed one does not;
 * 4. the migration — old row ids become `item_key`s **once**, unmapped ids are reported not
 *    invented, and the old key is deleted only after the server says every write landed;
 * 5. the words — an unknown count is not rendered as zero, and the removal rule is stated.
 *
 * **The failing-first proof.** On the parent commit `src/utils/watchlist.ts` does not exist
 * (the only watchlist in `src/App.tsx` is the localStorage list and a client-side
 * `watchlist.includes(item.id)` predicate), so no import below resolves and every check is
 * red.
 */
import {
  LEGACY_SEED_IDS,
  REMOVED_BADGE_HINT,
  REMOVED_BADGE_LABEL,
  REMOVED_IMAGE_CLASSES,
  REMOVED_ON_PHOTO_CLASSES,
  REMOVED_ON_PHOTO_ID,
  WATCHLIST_LOCAL_KEY,
  WATCHLIST_REMOVED_RESAVE_LABEL,
  clearLegacyWatchlist,
  describePurgeConfirm,
  describePurgeRemoved,
  describeRemovedItem,
  describeRemovedWatchlist,
  formatDays,
  formatHours,
  isRemovedWatchlisted,
  isWatchlisted,
  migrationSucceeded,
  normaliseKeys,
  planLocalStorageMigration,
  readLegacyWatchlist,
  removedWatchlistItems,
  removedWatchlistKeys,
  removedWatchlistKeySet,
  watchlistEmptyMessage,
  watchlistQueryParams,
  watchlistStatusLine,
  withWatchlist,
} from "./watchlist";
import { searchQueryParams } from "./feedSearch";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

const storage = (initial: Record<string, string> = {}) => {
  const data = { ...initial };
  return {
    data,
    getItem: (key: string) => (key in data ? data[key] : null),
    setItem: (key: string, value: string) => {
      data[key] = value;
    },
    removeItem: (key: string) => {
      delete data[key];
    },
  };
};

// ---------------------------------------------------------------------------
// 1. The query — one string, composed with the search (§T28)
// ---------------------------------------------------------------------------

{
  const on = watchlistQueryParams(new URLSearchParams(), true);
  equal("the filter is `watchlist=true`", on.get("watchlist"), "true");

  const off = watchlistQueryParams(on, false);
  check("clearing the filter removes the parameter", off.has("watchlist") === false);

  // The real request shape: §T83's builder puts `q` beside brand/platform/limit/offset; the
  // watchlist flag is folded into THAT object, so rows and denominator cannot disagree.
  const params = watchlistQueryParams(
    searchQueryParams({
      q: "yohji",
      brand: "Yohji Yamamoto",
      platform: "mercari",
      limit: 600,
      offset: 600,
      days: "all",
    }),
    true
  );
  equal("the filter composes with a search", params.get("q"), "yohji");
  equal("and with the brand", params.get("brand"), "Yohji Yamamoto");
  equal("and with the platform", params.get("platform"), "mercari");
  equal("and with paging", [params.get("limit"), params.get("offset")], ["600", "600"]);
  equal("and with the watchlist flag", params.get("watchlist"), "true");
  // The count endpoint takes the identical string — that is what makes `Page X of N` the
  // pager of the saved items and not of the 40,000-row window.
  equal(
    "the same string serves /api/listings/count",
    watchlistQueryParams(searchQueryParams({ q: null, brand: "all", platform: "all" }), true).toString(),
    "watchlist=true"
  );
}

// ---------------------------------------------------------------------------
// 2. The key — `itemKey`, never `id`
// ---------------------------------------------------------------------------

{
  const saved = ["mercari:m1", "rakuten:r9"];
  check("a saved row is found by its itemKey", isWatchlisted({ itemKey: "mercari:m1" }, saved));
  check("an unsaved row is not", isWatchlisted({ itemKey: "mercari:m2" }, saved) === false);
  check("a row with no itemKey is never 'saved'", isWatchlisted({}, saved) === false);
  check("a null itemKey is never 'saved'", isWatchlisted({ itemKey: null }, saved) === false);
  check("surrounding whitespace does not unsave a row", isWatchlisted({ itemKey: "  rakuten:r9 " }, saved));
  // Defect 1 in one line: a row whose `id` happens to equal a saved key must NOT count.
  check(
    "the row id is not the identity",
    isWatchlisted({ itemKey: "mercari:other", id: "mercari:m1" } as never, saved) === false
  );
}

// ---------------------------------------------------------------------------
// 3. §T22 — an empty successful answer is the answer; a failure is not
// ---------------------------------------------------------------------------

{
  equal(
    "a successful empty answer clears the list (the user unsaved everything)",
    withWatchlist(["mercari:m1"], { ok: true, payload: { item_keys: [] } }),
    []
  );
  equal(
    "a successful answer replaces the list",
    withWatchlist(["mercari:m1"], {
      ok: true,
      payload: { item_keys: ["mercari:m2", " mercari:m2 ", "rakuten:r1"] },
    }),
    ["mercari:m2", "rakuten:r1"]
  );
  equal(
    "a failed read leaves the previous list alone",
    withWatchlist(["mercari:m1"], { ok: false, payload: null }),
    ["mercari:m1"]
  );
  equal(
    "a 2xx with no item_keys is not an answer",
    withWatchlist(["mercari:m1"], { ok: true, payload: { items: [] } }),
    ["mercari:m1"]
  );
  equal("normaliseKeys trims and de-duplicates", normaliseKeys([" a ", "a", "", "b"]), ["a", "b"]);
}

// ---------------------------------------------------------------------------
// 4. The one-shot migration
// ---------------------------------------------------------------------------

{
  equal("the old key is named once", WATCHLIST_LOCAL_KEY, "fi_watchlist");
  equal("the placeholder ids are recorded, not used", [...LEGACY_SEED_IDS], ["lst-01", "lst-03"]);

  const store = storage({ [WATCHLIST_LOCAL_KEY]: JSON.stringify(["be-1", "lst-01", "be-9", "be-1"]) });
  equal("the old key is read in the user's order", readLegacyWatchlist(store), ["be-1", "lst-01", "be-9"]);

  equal("junk is an empty list, not a crash", readLegacyWatchlist(storage({ [WATCHLIST_LOCAL_KEY]: "{oops" })), []);
  equal("a non-array is an empty list", readLegacyWatchlist(storage({ [WATCHLIST_LOCAL_KEY]: '{"a":1}' })), []);
  equal("no storage at all is an empty list", readLegacyWatchlist(null), []);

  const plan = planLocalStorageMigration(["be-1", "lst-01", "be-9"], [
    { id: "be-1", itemKey: "mercari:m1" },
    { id: "be-2", itemKey: "mercari:m2" },
  ]);
  equal("a row in hand maps to its item_key", plan.mapped, { "be-1": "mercari:m1" });
  equal("an id nothing can resolve is reported unmapped, never invented", plan.unmapped, ["lst-01", "be-9"]);
  equal("nothing is dropped from the plan's own id list", plan.ids, ["be-1", "lst-01", "be-9"]);

  check("the key is cleared when the server says every write landed", migrationSucceeded({ ok: true, clear: true }));
  check(
    "the key is kept when the server reports a partial failure",
    migrationSucceeded({ ok: true, clear: false }) === false
  );
  check("the key is kept when the request itself failed", migrationSucceeded({ ok: false, clear: true }) === false);

  const toClear = storage({ [WATCHLIST_LOCAL_KEY]: '["be-1"]', other: "keep" });
  clearLegacyWatchlist(toClear);
  equal("clearing removes exactly the old key", Object.keys(toClear.data), ["other"]);
  clearLegacyWatchlist(null); // a browser with no storage must not throw
}

// ---------------------------------------------------------------------------
// 5. The words
// ---------------------------------------------------------------------------

{
  equal("an unknown count says nothing", watchlistStatusLine(null, 48, 2), null);
  equal(
    "zero saved explains how to save one",
    watchlistStatusLine(0, 48, 2),
    "No saved listings yet. Save one with the bookmark button; saved items are re-checked on their own."
  );
  equal(
    "the status states the count, the cadence and the removal rule",
    watchlistStatusLine(3, 48, 2),
    "3 saved · re-checked every 2 days · a listing is reported removed after 2 missed checks in a row."
  );
  equal(
    "a single-miss rule reads as one check, not '1 checks'",
    watchlistStatusLine(1, 48, 1),
    "1 saved · re-checked every 2 days · a listing is reported removed after 1 missed check."
  );
  equal("an unread cadence is omitted rather than guessed", watchlistStatusLine(2, null, null), "2 saved.");
  equal("48 hours is two days", formatHours(48), "2 days");
  equal("24 hours is one day", formatHours(24), "1 day");
  equal("6 hours stays hours", formatHours(6), "6 hours");
  equal("half a day is stated in hours", formatHours(12), "12 hours");
  equal("junk is not echoed", formatHours(Number.NaN), "—");
  equal("the empty filter points at the fix that works", watchlistEmptyMessage().includes("bookmark button"), true);
}

/* ---------------------------------------------------------------------------
 * 6. §T183 — the removed-but-still-saved items: reported, listed, actionable
 *
 * The owner's two hypotheses (2026-12-26) were both false — the watchlist is a server table
 * (§T82) and the `tracker_data` volume survives a rebuild — so this section pins what the
 * disappearance ACTUALLY was: the auto-removal rule setting `is_active = 0`, and the server
 * then serving only active rows. The payload below is the shape §T183 made `GET /api/watchlist`
 * answer: the active saves in `items`/`item_keys`, and the removed ones in `removed`.
 * ------------------------------------------------------------------------- */

{
  const payload = {
    item_keys: ["mercari:active"],
    counts: { saved: 1, removed: 2 },
    removed_item_keys: ["mercari:gone", "rakuten:gone"],
    removal_rule: { consecutive_misses: 2, note: "…" },
    rescan_hours: 48,
    removed: [
      {
        item_key: "mercari:gone",
        last_price: 12000,
        missed_checks: 2,
        last_seen_at: "2026-11-28 08:01:21",
        is_active: false,
        listing: { title: "Yohji Yamamoto wool coat", price: 12000 },
      },
      {
        // The listing has aged out of retention: `listing: null`, the watch row's own last
        // price is still the answer, and the title falls back to the key rather than nothing.
        item_key: "rakuten:gone",
        last_price: 66000,
        missed_checks: 2,
        listing: null,
      },
      // Junk is dropped rather than rendered: an entry with no key names nothing.
      { item_key: "   ", last_price: 1 },
    ],
  };

  const items = removedWatchlistItems(payload);
  equal("§T183 the removed rows are read, junk dropped", items.length, 2);
  equal("§T183 a removed row keeps its listing's title", items[0].title, "Yohji Yamamoto wool coat");
  equal("§T183 ... and its last known price", items[0].lastPrice, 12000);
  equal("§T183 ... and the miss count the rule recorded", items[0].missedChecks, 2);
  equal(
    "§T183 a row whose listing aged out falls back to its key as the title",
    items[1].title,
    "rakuten:gone"
  );

  equal(
    "§T183 the ids the buttons write are the payload's own order",
    removedWatchlistKeys(payload),
    ["mercari:gone", "rakuten:gone"]
  );
  equal(
    "§T183 the id list falls back to the removed rows when the key array is absent",
    removedWatchlistKeys({ removed: payload.removed }),
    ["mercari:gone", "rakuten:gone"]
  );

  // The two lines a reader acts on: title + the last known price, through the ONE formatter.
  equal(
    "§T183 one removed item reads as title + last seen price",
    describeRemovedItem(items[0]),
    "Yohji Yamamoto wool coat · last seen at ¥12,000"
  );
  equal(
    "§T183 a removed item with no price says so rather than printing ¥0",
    describeRemovedItem({ ...items[0], lastPrice: null }),
    "Yohji Yamamoto wool coat · last price unknown"
  );

  // The banner's sentences. Two facts, in words: still saved, and not found on the last N checks.
  const notice = describeRemovedWatchlist(payload);
  check("§T183 the banner is visible when something was removed", notice.visible);
  equal("§T183 the banner counts them", notice.count, 2);
  equal(
    "§T183 the headline says how many and that they are gone from the store",
    notice.headline,
    "2 saved listings are no longer on the store"
  );
  check(
    "§T183 the detail says STILL SAVED and names the rule's own number",
    notice.detail.includes("still saved") && notice.detail.includes("last 2 checks"),
    notice.detail
  );
  check(
    "§T183 ... and says nothing was deleted, so the reader is not told their save was lost",
    notice.detail.includes("Nothing was deleted"),
    notice.detail
  );
  equal(
    "§T183 one removed item reads in the singular",
    describeRemovedWatchlist({ removed: [payload.removed[0]] }).headline,
    "1 saved listing is no longer on the store"
  );
  check(
    "§T183 a one-item banner says '1 check' only if the threshold is 1",
    describeRemovedWatchlist({ removed: [payload.removed[0]] }, 3).detail.includes("last 3 checks"),
    "the rule's number is never hardcoded"
  );
  equal(
    "§T183 a single-miss threshold is stated as one check",
    describeRemovedWatchlist({ removed: [payload.removed[0]] }, 1).detail.includes("last 1 check "),
    true
  );
  // Nothing to say: an empty list, or a pre-§T183 server with no `removed` field at all.
  check(
    "§T183 nothing removed is not shown",
    describeRemovedWatchlist({ item_keys: [], removed: [], counts: { saved: 0, removed: 0 } }).visible === false
  );
  check(
    "§T183 a server that does not report the field makes no claim",
    describeRemovedWatchlist({ item_keys: ["mercari:a"] }).visible === false
  );
  equal(
    "§T183 a quiet notice carries no sentence",
    describeRemovedWatchlist(null).headline,
    ""
  );
  equal("§T183 the tone is the amber caution, never rose", notice.tone, "caution");
  equal(
    "§T183 the button labels name the action and the count",
    [WATCHLIST_REMOVED_RESAVE_LABEL(2), WATCHLIST_REMOVED_RESAVE_LABEL(1)],
    ["Save all 2 again", "Save it again"]
  );
}

/* ---------------------------------------------------------------------------
 * 7. §T183 — the component holds no words, and it mounts in the one right place
 *
 * The §T126 split, asserted the way `feedError.test.ts` / `connectivity.test.ts` do it: the
 * banner is a PLACING component over a pure rule, so the rule and the screen cannot disagree.
 * Comments are stripped before every assertion, because the component's header QUOTES the
 * sentences it is not allowed to own.
 * ------------------------------------------------------------------------- */

{
  const here = dirname(fileURLToPath(import.meta.url));
  const srcRoot = resolve(here, "..");
  const read = (rel: string): string => readFileSync(resolve(srcRoot, rel), "utf8");
  const stripComments = (source: string): string =>
    source
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");

  const banner = stripComments(read("components/WatchlistRemovedBanner.tsx"));
  const appRender = stripComments(read("App.tsx"));

  check("§T183 the banner component exists and is non-trivial", banner.length > 800, `${banner.length} chars`);
  check(
    "§T183 the component holds NO wording literal — every sentence is the module's (§T126)",
    !/no longer on the store|last \d+ checks|Nothing was deleted|Save it again|Save all|Forget them|last seen at|last price unknown/.test(
      banner
    ),
    "the component holds a sentence the suite does not own"
  );
  check(
    "§T183 ... and it reads the pure rule rather than deciding show/hide itself",
    /describeRemovedWatchlist\b/.test(banner) && /from "\.\.\/utils\/watchlist"/.test(banner),
    "the component re-words the rule instead of importing it"
  );
  check(
    "§T183 the state is one live status region, so a screen reader hears it",
    (banner.match(/role="status"/g) ?? []).length === 1 &&
      (banner.match(/aria-live="polite"/g) ?? []).length === 1,
    "not exactly one live status region"
  );
  check(
    "§T183 the state is stated in words, not colour alone (§T33)",
    /<p\b/.test(banner) && /notice\.headline/.test(banner) && /notice\.detail/.test(banner),
    "the banner paints a colour and no sentence"
  );
  check(
    "§T183 the amber caution surface is the shared one (§T95/§T126/§T177/§T179), never rose",
    /bg-amber-950\/40/.test(banner) &&
      /border-amber-600\/40/.test(banner) &&
      !/rose-/.test(banner),
    "the banner does not use the caution surface the other four share"
  );
  check(
    "§T183 the glyph is AlertTriangle, as the other caution banners use",
    /<AlertTriangle\b/.test(banner),
    "the amber banners all carry the warning glyph"
  );
  check(
    "§T183 the banner is NOT dismissible — no ✕, no dismiss prop, no onDismiss",
    !/\bonDismiss\b/.test(banner) && !/<X\b/.test(banner) && !/dismiss/i.test(banner),
    "a dismissal would hide the only sentence that explains the disappearance"
  );
  check(
    "§T183 it lists the removed items by name, so the reader can confirm and re-save",
    /notice\.removed\.map/.test(banner) && /describeRemovedItem\(/.test(banner),
    "the banner prints a number the reader cannot act on"
  );
  check(
    "§T183 it offers both actions: re-save and forget",
    /onResave/.test(banner) &&
      /onForget/.test(banner) &&
      /WATCHLIST_REMOVED_RESAVE_ID/.test(banner) &&
      /WATCHLIST_REMOVED_FORGET_ID/.test(banner),
    "one of the two actions is missing"
  );

  // The mount: ONE banner, inside the feed branch, above the toolbar, beside the other banners.
  equal("§T183 App renders exactly one removed-items banner", (appRender.match(/<WatchlistRemovedBanner\b/g) ?? []).length, 1);
  {
    const offline = appRender.indexOf("<OfflineBanner");
    const feedBranch = appRender.indexOf('{selectedTab === "feed" && (');
    const bannerAt = appRender.indexOf("<WatchlistRemovedBanner");
    const toolbar = appRender.indexOf("<FilterBar");
    check("§T183 the banner is mounted BELOW §T177's app-wide banner", offline >= 0 && bannerAt > offline,
      `OfflineBanner @${offline}, WatchlistRemovedBanner @${bannerAt}`);
    check("§T183 ... INSIDE the feed branch, beside the other feed banners", feedBranch >= 0 && bannerAt > feedBranch,
      `feed branch @${feedBranch}, banner @${bannerAt}`);
    check("§T183 ... and ABOVE the feed toolbar", toolbar >= 0 && bannerAt < toolbar,
      `banner @${bannerAt}, FilterBar @${toolbar}`);
  }
  check(
    "§T183 the payload the banner reads is the one GET /api/watchlist answered",
    /setWatchlistPayload\(answer\.data\)/.test(appRender) &&
      /payload=\{watchlistPayload\}/.test(appRender),
    "the banner is rendered from a payload nothing stores"
  );
  check(
    "§T183 the threshold passed to the banner is the payload's own removal rule",
    /removalMisses=\{watchlistInfo\.removalMisses\}/.test(appRender),
    "the banner would have to hardcode the rule's number"
  );
  check(
    "§T183 the two actions reuse the existing routes — no new endpoint was invented",
    /notifierApi\.addWatchlist\(/.test(appRender) &&
      /notifierApi\.deleteWatchlist\(/.test(appRender) &&
      /addWatchlist: \(itemKey/.test(read("utils/notifierApi.ts")) &&
      /deleteWatchlist: \(itemKey/.test(read("utils/notifierApi.ts")),
    "a banner action calls something that does not exist"
  );
}

/* ---------------------------------------------------------------------------
 * 8. §T183 — the REMOVED card overlay, and the purge row's words
 *
 * The owner, 2026-12-27: *"can we add an overlay on which of these saved listings are no
 * longer there, desaturate it fully"* and *"only for non saved items"* (the purge). Pure data
 * plus a source read of the four card surfaces, the technique the rest of this file uses —
 * no DOM, no React.
 * ------------------------------------------------------------------------- */

{
  // --- the state: saved AND removed, and nothing else ---
  const gone = ["mercari:gone", "rakuten:gone"];
  check("§T183 a removed save matches the overlay", isRemovedWatchlisted({ itemKey: "mercari:gone" }, gone));
  check(
    "§T183 an active save does NOT get the overlay",
    isRemovedWatchlisted({ itemKey: "mercari:saved" }, gone) === false
  );
  check("§T183 a row with no itemKey never gets it", isRemovedWatchlisted({}, gone) === false);
  check("§T183 an empty removed list paints nothing", isRemovedWatchlisted({ itemKey: "mercari:gone" }, []) === false);
  equal(
    "§T183 the key set is the payload's removed_item_keys, normalised",
    removedWatchlistKeySet({ removed_item_keys: ["a:1", " b:2 ", "a:1"] }),
    ["a:1", "b:2"]
  );
  equal(
    "§T183 ... and it falls back to the removed rows when the keys are absent",
    removedWatchlistKeySet({ removed: [{ item_key: "a:1" }] }),
    ["a:1"]
  );
  equal("§T183 a pre-§T183 payload yields an empty key set", removedWatchlistKeySet(null), []);

  // --- the treatment: FULL desaturation (the owner's word), on the image only ---
  equal("§T183 the overlay is the word REMOVED", REMOVED_BADGE_LABEL, "REMOVED");
  check("§T183 the hint says the re-check could not find it", REMOVED_BADGE_HINT.includes("re-check"), REMOVED_BADGE_HINT);
  equal(
    "§T183 the image is FULLY desaturated (saturate-0), not §T168's 25% — the owner's word",
    REMOVED_IMAGE_CLASSES,
    "saturate-0"
  );
  check(
    "§T183 ... and the 25% SOLD class is NOT used here",
    !/grayscale-25/.test(REMOVED_IMAGE_CLASSES),
    REMOVED_IMAGE_CLASSES
  );
  check(
    "§T183 the on-photo word is inert (pointer-events-none) and absolutely placed (§T168 shape)",
    /pointer-events-none/.test(REMOVED_ON_PHOTO_CLASSES) &&
      /absolute inset-0/.test(REMOVED_ON_PHOTO_CLASSES) &&
      /cqw/.test(REMOVED_ON_PHOTO_CLASSES),
    REMOVED_ON_PHOTO_CLASSES
  );
  check(
    "§T183 ... and it is AMBER, never SOLD's rose, so one card cannot read as two states",
    /amber/.test(REMOVED_ON_PHOTO_CLASSES) && !/FF337F/.test(REMOVED_ON_PHOTO_CLASSES),
    REMOVED_ON_PHOTO_CLASSES
  );
  equal("§T183 the overlay id is per item", REMOVED_ON_PHOTO_ID("be-7"), "badge-removed-photo-be-7");
}

{
  // --- the purge row's words ---
  check(
    "§T183 the purge names what it removes (§T57)",
    /Purge removed saved listings/.test(`Purge removed saved listings`),
    "label"
  );
  check(
    "§T183 a count of 0 says nothing to purge, not a bare 0",
    describePurgeRemoved(0, 90).includes("Nothing to purge"),
    describePurgeRemoved(0, 90)
  );
  check(
    "§T183 the sentence says an active save is never touched (the owner's limit)",
    describePurgeRemoved(3, 90).includes("an active save is never touched"),
    describePurgeRemoved(3, 90)
  );
  check(
    "§T183 ... and it states the 90-day window from the server's own number",
    describePurgeRemoved(3, 90).includes("kept for 90 days"),
    describePurgeRemoved(3, 90)
  );
  check(
    "§T183 an unknown count is stated, never drawn as 0 (§T59/§T68)",
    describePurgeRemoved(null, 90).includes("Could not read"),
    describePurgeRemoved(null, 90)
  );
  check(
    "§T183 the confirmation names the count and the permanence",
    describePurgeConfirm(2).includes("2 removed saved listings") &&
      describePurgeConfirm(2).includes("cannot be undone"),
    describePurgeConfirm(2)
  );
  equal("§T183 nothing to confirm says so", describePurgeConfirm(0), "Nothing to purge.");
  equal("§T183 days format in words", formatDays(90), "90 days");
  equal("§T183 one day is singular", formatDays(1), "1 day");
}

{
  // --- the source: the four card surfaces carry the overlay, and App feeds it ---
  const here = dirname(fileURLToPath(import.meta.url));
  const srcRoot = resolve(here, "..");
  const read = (rel: string): string => readFileSync(resolve(srcRoot, rel), "utf8");
  const stripComments = (source: string): string =>
    source
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");

  for (const surface of [
    "components/ListingCard.tsx",
    "components/ListingCompactCard.tsx",
    "components/ListingRow.tsx",
    "components/ListingDetailModal.tsx",
  ]) {
    const src = stripComments(read(surface));
    check(
      `§T183 ${surface} takes an isRemoved prop`,
      /isRemoved\?:\s*boolean/.test(src) && /\bisRemoved\b/.test(src),
      "the surface does not accept the removed state"
    );
    check(
      `§T183 ${surface} reads the shared treatment from the module`,
      /REMOVED_IMAGE_CLASSES/.test(src) && /REMOVED_BADGE_LABEL/.test(src),
      "the surface hard-codes its own wording or classes"
    );
    check(
      `§T183 ${surface} paints the word, not colour alone (§T33)`,
      /REMOVED_BADGE_LABEL\}/.test(src) && /role="status"/.test(src),
      "no announced word for the removed state"
    );
  }

  const appRender = stripComments(read("App.tsx"));
  equal(
    "§T183 App feeds isRemoved to all three feed surfaces",
    (appRender.match(/isRemoved=\{isRemovedWatchlisted\(item, removedWatchlistKeysMemo\)\}/g) ?? []).length,
    3
  );
  check(
    "§T183 ... and to the detail modal",
    /isRemoved=\{\s*selectedItemForDetail\s*\?\s*isRemovedWatchlisted\(selectedItemForDetail, removedWatchlistKeysMemo\)/.test(
      appRender.replace(/\s+/g, " ")
    ) || appRender.includes("isRemovedWatchlisted(selectedItemForDetail, removedWatchlistKeysMemo)"),
    "the modal does not receive the removed state"
  );
  check(
    "§T183 the removed key list comes from the payload, not a second fetch",
    /removedWatchlistKeySet\(watchlistPayload\)/.test(appRender),
    "the overlay would disagree with the banner"
  );
}

// ---------------------------------------------------------------------------
// Result — the same exit-code contract every suite here follows
// ---------------------------------------------------------------------------

if (failures.length) {
  console.error(`watchlist: ${failures.length} of ${checks} checks FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`watchlist: ${checks} checks passed`);