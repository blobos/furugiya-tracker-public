/**
 * The feed's two **defaults**, in one testable place (TASKS.md §T138).
 *
 * The owner, 2026-12-11: *"show all time by default, show regardless if have condition info
 * by default"*. Two `useState` initialisers in `App.tsx` decided those two answers, and both
 * were written as inline `try { … localStorage.getItem(…) … } catch` blocks — which meant the
 * *rule* (what a missing key means, what a corrupt one means) was only assertable by rendering
 * the app. That is why a default can be wrong for a whole release with a green suite:
 * §T22's `true` default hid every one of the ~4.9k Mercari rows and nothing failed.
 *
 * So the rule moved here, and `App.tsx` reads it. Nothing else moved: the state, the setters,
 * the toggle handler and the two FilterBar props are unchanged.
 *
 * ## The two answers, and why only one of them was wrong
 *
 * | key | what was there | what the owner asked for | verdict |
 * | --- | --- | --- | --- |
 * | `fi_feed_all_time` | `getItem(…) === "1"` → a missing key read `false`, so a fresh browser fetched `days=30` | **all time** | **wrong — flipped here** |
 * | `fi_only_detailed_v2` | `saved !== null ? JSON.parse(saved) : false` → a missing key read `false` | **show regardless** | **already right — pinned, not touched** |
 *
 * The second row is the load-bearing one. `hideNoCondition` is a *hiding* filter, so `false`
 * **is** "show regardless of condition info"; flipping it to `true` "to match the words" would
 * re-ship §T22 — the defect where a `true` default made the feed look like Mercari was broken.
 * Read it as: the owner's sentence is satisfied by `false`, and the only thing wrong with that
 * half of the ask was that the chip is *labelled* `Only Detailed`, i.e. a switch that reads as
 * though something is already hidden. The label is §T137's business; the default is right.
 *
 * ## Why the corrupt-read rule is asymmetric
 *
 * **Only an explicit stored `0` may narrow the feed.** Everything else — no key, `""`,
 * `"[object Object]"`, a half-written JSON fragment, a value from a future build — reads as
 * **all time**. The two directions are not equally expensive: reading junk as "all time" shows
 * a few more rows than the user expected, while reading junk as "30 days" silently drops ~half
 * the library and the pager still divides correctly, so nothing looks broken. A default that
 * can fail must fail towards showing more.
 *
 * The same argument drives `readOnlyDetailedPreference()`'s strictness: only a literal JSON
 * `true` hides, so a corrupt value can never make the feed look like a platform is empty.
 *
 * No DOM, no React, no fetch, no new dependency — `feedDefaults.test.ts` pins every branch
 * with `tsx`, and `App.tsx` is read as source by the same suite (§T43's failing-first rule).
 */

/**
 * Which retention window a browser with **no stored preference** asks for.
 *
 * `true` = all time (`days=all`), the owner's ask. It is a named constant rather than a bare
 * `true` in the initialiser so the test can assert the *default* separately from the *reader*:
 * a future edit that changes the default without changing the reader (or the reverse) is the
 * kind of drift that reads fine in review.
 */
import { readStorageValue, removeStorageValue } from "./storageMigration";

export const DEFAULT_FEED_ALL_TIME = true;

/**
 * Whether the `fi_feed_all_time` preference is stored **on** or **off**.
 *
 * Kept as the legacy `"1"` / `"0"` spelling, because that is what every existing browser on
 * this product already holds — changing the wire format would silently reset the preference of
 * every user who deliberately chose "Last 30 days", which §T138 item 3 forbids.
 */
export const FEED_ALL_TIME_STORAGE_KEY = "fi_feed_all_time";

/** The `Only Detailed` key §T22 versioned; the two older names are retired below. */
export const ONLY_DETAILED_STORAGE_KEY = "fi_only_detailed_v2";

/**
 * The `days` query value the feed sends for a given mode — **the one mapping**.
 *
 * `"all"` is the full retention window (`LISTING_RETENTION_DAYS`, §T59), not "every row that
 * ever existed": this module never changes what retention keeps, and `days=all` means *all of
 * what is retained*. `App.tsx` calls this at both request sites (the rows and the count), so a
 * request cannot describe a different window from the toggle above it (§T135's defect class).
 */
export const feedDaysParam = (allTime: boolean): "all" | "30" => (allTime ? "all" : "30");

/**
 * Read a stored all-time preference. **Anything unreadable means all time.**
 *
 * The accepted spellings are deliberately narrow and then biased: `"1"` / `"true"` are on,
 * `"0"` / `"false"` are off, and *everything else* — absent, empty, corrupt, out of band —
 * falls back to `DEFAULT_FEED_ALL_TIME`. `JSON.parse` is not used, because `localStorage`
 * survives across builds and a hand-edited `"yes"` must not throw inside a `useState`
 * initialiser (a throw there unmounts the tree — §T84's failure mode).
 *
 * @param raw the raw `localStorage.getItem()` result, or `null` when the key is absent.
 */
export function readFeedAllTimePreference(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return DEFAULT_FEED_ALL_TIME;
  const value = raw.trim().toLowerCase();
  if (value === "1" || value === "true" || value === '"1"') return true;
  if (value === "0" || value === "false" || value === '"0"') return false;
  // Out of band, empty, or corrupt: fall back to the DEFAULT, never to the narrowing answer.
  return DEFAULT_FEED_ALL_TIME;
}

/**
 * The same rule, behind the `localStorage` read that may throw.
 *
 * `getItem()` throws outright in a sandboxed iframe and in some private-mode browsers, and a
 * throw inside a `useState` initialiser takes the whole tree down (§T84). A failed read is a
 * *missing* preference, so it resolves to the default — with the same bias as above: never
 * towards hiding rows.
 */
export function feedAllTimePreferenceOrDefault(
  read: () => string | null | undefined = () => readStorageValue(window.localStorage, FEED_ALL_TIME_STORAGE_KEY)
): boolean {
  try {
    return readFeedAllTimePreference(read());
  } catch {
    return DEFAULT_FEED_ALL_TIME;
  }
}

/**
 * The string `toggleFeedAllTime()` persists — the inverse of the reader above, so a write and
 * a read can never disagree (`feedDefaults.test.ts` round-trips both directions).
 *
 * It returns rather than writes so the writer stays a pure function; `App.tsx` keeps the
 * `try { setItem } catch` it always had, because a preference that fails to persist must not
 * fail the press.
 */
export function writeFeedAllTimePreference(allTime: boolean): "1" | "0" {
  return allTime ? "1" : "0";
}

/**
 * Showing rows that carry **no condition/detail info** is the default (§T22, re-affirmed by
 * §T138's second ask). Named, because this is the value a future "tidy-up" is most likely to
 * flip by accident — and §T22 exists because it already happened once.
 */
export const DEFAULT_HIDE_NO_CONDITION = false;

/**
 * Read the persisted `Only Detailed` preference. **Only a literal `true` hides.**
 *
 * Two rules are enforced here, both of them §T22's:
 *
 * 1. **A missing key is `false`** — the chip is a *hiding* filter, so the safe default is the
 *    one that hides nothing. The owner's *"show regardless if have condition info by default"*
 *    is this line; flipping it is the defect, not the fix.
 * 2. **A corrupt value is `false`.** `JSON.parse` is guarded, and only `=== true` is accepted,
 *    so `"1"` (a number-as-string another build might write), `"[true]"`, `"null"` and junk all
 *    read as "hide nothing". Before §T22 the same key read as truthy and hid 87% of Mercari.
 *
 * The two legacy key names (`fi_hide_no_condition`, `fi_only_detailed`) are **deleted on
 * read** rather than left behind: a persisted `true` under an old name outlived the default
 * change once already, which is why the surviving key carries `_v2`.
 */
export function readOnlyDetailedPreference(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return DEFAULT_HIDE_NO_CONDITION;
  try {
    return JSON.parse(raw) === true;
  } catch {
    return DEFAULT_HIDE_NO_CONDITION;
  }
}

/** The legacy key names §T22 removed, deleted on every read so no stale `true` can survive. */
export const RETIRED_ONLY_DETAILED_KEYS: readonly string[] = ["fi_hide_no_condition", "fi_only_detailed"];

/**
 * The same rule, behind the two `removeItem()` calls that may throw (private mode).
 *
 * The removals are *cleanup*, not a preference: the value that is honoured is read from the
 * versioned key only, so a failed removal cannot resurrect a stale `true`. That is why a failed
 * removal is swallowed here rather than surfaced — there is no correct thing for the user to do
 * about it, and no state it can corrupt.
 */
export function onlyDetailedPreferenceOrDefault(
  storage: Pick<Storage, "getItem" | "removeItem"> = window.localStorage
): boolean {
  try {
    for (const retired of RETIRED_ONLY_DETAILED_KEYS) removeStorageValue(storage, retired);
    return readOnlyDetailedPreference(readStorageValue(storage, ONLY_DETAILED_STORAGE_KEY));
  } catch {
    return DEFAULT_HIDE_NO_CONDITION;
  }
}