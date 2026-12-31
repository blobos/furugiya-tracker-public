/**
 * Which destinations are loaded **on demand**, and the surface the wait is drawn on
 * (`perf/t178-bundle-split`, 2026-12-25).
 *
 * ## The measurement this card started from
 *
 * `main` @ `1c8505c` shipped ONE JavaScript chunk — `dist/assets/index-4YCLMs5F.js`,
 * **574,983 bytes / 171.02 kB gzip**, 1,748 modules — and every destination was inside it.
 * The four a reader rarely opens (**Brands**, **Notifier**, **Options**, **Track**) were as
 * eagerly loaded as the feed, which is the default route and therefore the one view whose
 * delay would be paid on every visit.
 *
 * §T51/§T142 had already made the *routing* seam honest: `utils/navigation.ts` names every
 * destination (`DESTINATIONS`, `titleFor`) and `App.tsx` switches on `selectedTab`. What did
 * not exist was a *loading* seam. This module is that seam's data half — the rule for **which**
 * destinations may be deferred, kept out of `App.tsx` so a suite can assert it without a DOM.
 *
 * ## The rule this module encodes
 *
 * **The default route is never deferred.** `feed` is where a fresh tab lands (§T51), so making
 * it lazy would trade the common case for the rare one — the wait would move from four rarely
 * opened pages onto every load. `catalog` stays eager with it: it is the second destination in
 * the menu, it is one long scrolling read rather than a form, and §T100 built it on the same
 * per-platform rows the feed's brand dropdown already has in the initial bundle, so deferring
 * it buys little and adds a visible gap to a page a reader reloads. That decision is
 * `EAGER_DESTINATIONS`, and `lazyPages.test.ts` asserts the two lists together are exactly
 * `AppDestination` — so a destination added later cannot silently land in neither.
 *
 * ## What a lazy page may NOT change (§T178 acceptance 2)
 *
 * Deferring a page moves **when its code arrives**, never what the app says about it:
 * `titleFor()` is the same, `DESTINATIONS` is the same, the menu's current tag is the same, the
 * §T142 history entries are the same, and every `#btn-*` / `#select-*` the page owns exists once
 * it has loaded. Nothing in this module renames an id or adds a second routing table.
 */

import type { AppDestination } from "./navigation";

/**
 * The destinations rendered through `React.lazy`.
 *
 * Order is the menu's order (`DESTINATIONS`), so this reads as a subset of that list rather
 * than a second one. `lazyPages.test.ts` asserts the subset relation and the total.
 */
export const LAZY_DESTINATIONS: readonly AppDestination[] = [
  "notifier",
  "brands",
  "track",
  "options",
];

/**
 * The destinations that stay in the initial bundle, with the reason taken from the module
 * header above: the default route, and the one long read beside it.
 */
export const EAGER_DESTINATIONS: readonly AppDestination[] = ["feed", "catalog"];

/** Whether a destination's page is fetched on demand. Total; no `undefined` arm at a call site. */
export const isLazyDestination = (id: AppDestination): boolean => LAZY_DESTINATIONS.includes(id);

/**
 * The surface the Suspense fallback is drawn on — **copied, not invented**.
 *
 * This is byte-identical to the card surface the Options page and `RetentionSettings` already
 * use for their panels (`p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3`), which
 * is why the wait reads as "this page is arriving" rather than as a stray box or a spinner
 * nobody else in the app has. §T127's rule applies: a colour is a class that already exists in
 * the tree, never a new hex, so every one of these tokens is already overridden for the light
 * and OLED themes in `index.css`.
 *
 * It lives here rather than in `App.tsx` so the suite can assert the *same string* is the one
 * the fallback renders and the one a real card uses — a fallback that drifted into its own
 * surface would be the "a spinner style invented for one screen" defect the card forbids.
 */
export const PAGE_PANEL_CLASSES = "p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3";

/**
 * The id the fallback carries, so a probe (and a reader with a screen reader) can tell the
 * wait apart from the page. One id, exactly one mount at a time — the same shape
 * `#feed-results` and `#options-view` have.
 */
export const PAGE_FALLBACK_ID = "lazy-page-fallback";