/**
 * Page-turn scrolling for the feed (TASKS.md §T160).
 *
 * The owner's words (verbatim, 2026-12-14):
 *
 * > "2 After moving to Next page, scroll to top of listings."
 * > "4 the header frame should not float/be persistent"
 *
 * Both were headed "Mobile" in his message and both ship at **every width**: a page turn is
 * not a phone behaviour, and a header that sticks on desktop but not on a phone would be a
 * second inconsistency of exactly the class this batch keeps producing.
 *
 * ## The scroll target
 *
 * `#feed-results` (§T132) — the wrapper rendered on EVERY feed state (loading, empty,
 * populated), `tabIndex={-1}`, `focus:outline-none`, and already the "Skip to the feed"
 * skip-link target. Scrolling to its top puts the reader at the first listing of the new
 * page. `window.scrollTo(0, 0)` would land above the header, on chrome that is not listings.
 * The id is spelled once, here, so the turn-to target and the skip-link target cannot drift.
 *
 * ## When it fires — and the §T191 reversal
 *
 * Only a page turn, wired to the page-turn **handler**, never to `feedPage` state: an effect
 * on the page state would also fire when a filter change resets the page to 0, which is a
 * different surprise.
 *
 * **§T160 said "scroll only after the sync has succeeded", and §T191 reverses the timing on the
 * owner's own instruction (2026-12-30):** *"is it possible to scroll up first and load. instead of
 * waiting for next page to load before scrolling?"* So `gotoFeedPage` scrolls on the press and
 * the rows then arrive under a reader who is already at the top of the listings. What that costs
 * and why it is safe is measured in the card: the target is the **wrapper** the grid is drawn in
 * (`#feed-results`), not the grid, so its document top is the same whatever the page holds —
 * 203 px on a 200-row page (10,874 px tall) and 203 px on a 37-row page (2,102 px tall) at
 * 375 px. The "old page's height" §T160 was protecting against is the grid's height, which is
 * below the target and moves nothing above it.
 *
 * **§T160's second rule survives as a verdict, not as a gate.** It said *never scroll on a
 * failed sync* because scrolling after a failure "would move a reader who is still looking at
 * the page they were on". The press has already moved them, so the obligation changes: a turn
 * that did not land must **say so where the reader now is**. That is `shouldRevealFailedTurn`,
 * and the anchor it scrolls to is `FEED_VIEW_ID` — the feed panel's top, where §T179's strip and
 * §T177's banner are painted. Their position is stable whether or not they are rendered (the
 * panel's top measured 61 px with the strip on screen and 69 px without it), so the reveal needs
 * no timer and no second render to wait for.
 *
 * The behaviour itself is not decided here: `scrollBehaviour()` + `REDUCED_MOTION_QUERY`
 * (`brandPageNav.ts`, §T115) stay the one reduced-motion rule, reused through
 * `scrollToBrandAnchor` in `App.tsx` — no second query.
 */
export const FEED_RESULTS_ID = "feed-results" as const;

/**
 * The feed panel's own id (§T132's `#unified-feed-view`) — the anchor a **failed** page turn
 * scrolls to.
 *
 * It is where the explanation is: §T179's strip and §T177's banner both mount at the top of this
 * panel. §T191 needs one stable anchor for "say what happened" that does not depend on whether
 * either banner is currently rendered, and this is it.
 */
export const FEED_VIEW_ID = "unified-feed-view" as const;

/**
 * Whether a page turn that did **not** land must reveal its explanation: the verdict §T160 used
 * to gate the scroll on, now gating the reveal instead (§T191).
 *
 * `true` only for a sync that failed. `syncSucceeded` is the boolean `syncListingsFromBackend`
 * reports (`true` only when the backend answered ok with a rows array), so this is asserted for
 * both inputs rather than left to the truthiness of a promise.
 */
export const shouldRevealFailedTurn = (syncSucceeded: boolean): boolean => syncSucceeded !== true;
