/**
 * Where the app can be, and how each place is named (§T51).
 *
 * Before §T51 the six destinations were six inline tab buttons in `App.tsx`'s
 * `<nav>`, and the only record of "a tab is a place" was that union type plus
 * six copies of the same markup. That is fine until somebody asks *"which
 * entry point is missing?"* — the tab bar can be out of sync with the panels
 * without anything noticing, because the list and the buttons are two
 * different things that only happen to be adjacent.
 *
 * Here the list is one array. The burger menu renders it, the header title
 * reads it, and `navigation.test.ts` asserts that every destination has an
 * entry point and every `selectedTab` value has an entry in the list. Adding a
 * place is adding a row; forgetting to render it is a failing assertion.
 *
 * **`DESTINATIONS` is the whole app, not the whole menu.** `feed` is in it
 * because the header title needs its label, but §T51 keeps the feed as the
 * default landing view and the menu header links back to it rather than
 * offering it as a peer of the other five — so it carries `group: "primary"`
 * and no section heading.
 */

/** Every place the app can be. The union is the compile-time half of the rule. */
export type AppDestination =
  | "feed"
  | "catalog"
  // §T103 removed `"builder"`: the Query Builder was a second, hand-written URL
  // builder in TypeScript, and the capability it had (copy a derived URL) now lives
  // on the Brands page. §T73 acceptance (c) forbids a client-side derivation rule.
  | "notifier"
  | "brands"
  | "track"
  | "options";

/**
 * Which section a destination belongs to in the menu. Purely presentational
 * (§T51's green/pink boxes were three unrelated kinds of control in one row,
 * so the menu separates them the same way): the primary view, the working
 * views, and the diagnostics/occasional-actions area.
 */
export type DestinationGroup = "primary" | "work" | "admin";

export interface DestinationSpec {
  /** The `selectedTab` value this entry selects. */
  id: AppDestination;
  /** Menu label. The one place a destination is named. */
  label: string;
  /** One line under the label, for a destination whose label is terse. */
  hint?: string;
  group: DestinationGroup;
  /**
   * The DOM id the entry point carries. Kept byte-identical to the pre-§T51
   * `tab-btn-*` ids so anything (a bookmarklet, a saved browser script, a
   * future test) that reached a tab by id still reaches the same place.
   */
  buttonId: string;
}

/**
 * The destinations, in menu order.
 *
 * **No label carries a count (§T102).** The last one that did was
 * `Target Bookmarks (221)`: the bookmark partition is not in the bundle, so the
 * tab printed the number `/api/targets` returns as a hard-coded literal, and the
 * page behind it restated the figure a third time. Both are gone, and the route
 * keeps its live reader (`App.tsx`'s scan-coverage read). §T47 moved the other
 * counts out of the labels; §T51 was layout only.
 */
export const DESTINATIONS: readonly DestinationSpec[] = [
  {
    id: "feed",
    label: "Unified Listings Feed",
    group: "primary",
    buttonId: "tab-btn-feed",
  },
  {
    id: "catalog",
    // §T106: the label was "Brand Direct Links" — the name of the page's old life as a grid
    // of TWO hand-built links per brand. §T100 rebuilt the page (six platform rows per brand,
    // a PULL on each row, the brand list live from `GET /api/brands`) and left the label
    // alone on purpose, because `navigation.test.ts` pinned it twice. The user chose this
    // name on 2026-11-27, over the source card's own recommendation (`Brand Pulls`): it keeps
    // both halves of the page — the links AND the pulls. Only the label moved; `id` and
    // `buttonId` are §T51's deep-link/bookmarklet contract and are unchanged.
    label: "Brand Links & Pulls",
    // §T100: the hint used to say "Mercari Newest + Rakuten Used", which described the two
    // hand-built buttons this page no longer has. The hint now says what it does, and it is
    // what carries "all six platforms" now that the label (§T106) no longer tries to.
    hint: "All six platforms per brand: the server's link, and a Pull scoped to that platform",
    group: "work",
    buttonId: "tab-btn-catalog",
  },
  // §T103 removed the `builder` row that sat here. The Query Builder assembled a search
  // URL with `generateBuilderUrl()` — a hand-written copy of a rule the backend already
  // owns (`derived-targets`), which §T73 acceptance (c) forbids. The one thing it could
  // do that Brands could not — copy a URL to the clipboard — is now a control on each
  // Brands platform row (and in the add form's preview).
  {
    id: "notifier",
    label: "Notifier",
    hint: "Channels, trigger rules and the dispatch log",
    group: "work",
    buttonId: "tab-btn-notifier",
  },
  {
    // §T74. Placed after Notifier in the Views section: it is a working view (you
    // do something there), not a diagnostic, so it belongs beside the other four
    // rather than under System. Appended at the end of the group so no existing
    // entry moves — `navigation.test.ts` pins that order.
    id: "brands",
    label: "Brands",
    hint: "Add or remove a brand, and see what each platform will search",
    group: "work",
    buttonId: "tab-btn-brands",
  },
  {
    // §T99. The add-a-listing form used to be a modal behind a header button
    // (`#btn-add-custom-listing`); the user asked for it to be a **page you reach
    // from the menu** instead. It sits after Brands in the Views section because it
    // is a working view (you add something there), and it is appended at the end of
    // the group so no existing entry moves — `navigation.test.ts` pins that order.
    id: "track",
    label: "Track Item URL",
    hint: "Add a single listing to the feed by pasting its URL",
    group: "work",
    buttonId: "tab-btn-track",
  },
  {
    id: "options",
    label: "Options",
    // §T102: the hint said "…, local setup", naming the walkthrough page this card
    // deleted. A menu line that advertises a page which does not exist is the same
    // defect as the page was, one click earlier.
    hint: "Backend status, connection check, retention and scan schedule",
    group: "admin",
    buttonId: "menu-btn-options",
  },
];

/**
 * The default view. §T51 acceptance (b) keeps the feed as where a fresh tab
 * lands, and the menu's "Back to the feed" header is where a user who opened
 * the menu from a working view returns.
 */
export const DEFAULT_DESTINATION: AppDestination = "feed";

const BY_ID: Record<AppDestination, DestinationSpec> = DESTINATIONS.reduce(
  (map, spec) => {
    map[spec.id] = spec;
    return map;
  },
  {} as Record<AppDestination, DestinationSpec>
);

/**
 * The spec for a `selectedTab` value. Total by construction: the union and the
 * array are checked against each other by `navigation.test.ts`, so this never
 * needs an `undefined` branch at a call site.
 */
export const destinationFor = (id: AppDestination): DestinationSpec => BY_ID[id];

/** The prettiest name for the current place — used by the header title. */
export const titleFor = (id: AppDestination): string => destinationFor(id).label;

/**
 * The menu entry that should look "current". `feed` is not a menu entry (it is
 * the header's back-link), so it maps to nothing selected — the caller renders
 * the header's `Back to the feed` as active instead.
 */
export const selectedMenuEntry = (id: AppDestination): AppDestination | null =>
  id === DEFAULT_DESTINATION ? null : id;

/** The menu sections, in order, each with its own heading in the panel. */
export const MENU_GROUPS: readonly { group: DestinationGroup; heading: string }[] = [
  { group: "work", heading: "Views" },
  { group: "admin", heading: "System" },
];

/** The destinations in one section, in declaration order. */
export const destinationsInGroup = (group: DestinationGroup): DestinationSpec[] =>
  DESTINATIONS.filter((spec) => spec.group === group);