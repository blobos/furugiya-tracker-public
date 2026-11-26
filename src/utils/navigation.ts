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
  | "builder"
  | "targets"
  | "notifier"
  | "brands"
  | "python"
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
 * The counts in the labels are the ones the tabs printed (§T47 does not move
 * them; §T51 is layout only). `Target Bookmarks (221)` is a literal because the
 * bookmark partition is not in the bundle — it is the number the backend's
 * `/api/targets` returns, and the tab printed it hard-coded.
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
    label: "Brand Direct Links",
    hint: "Mercari Newest + Rakuten Used, one card per brand",
    group: "work",
    buttonId: "tab-btn-catalog",
  },
  {
    id: "builder",
    label: "Query Builder",
    hint: "Assemble a compliant search URL",
    group: "work",
    buttonId: "tab-btn-builder",
  },
  {
    id: "targets",
    label: "Target Bookmarks (221)",
    hint: "Every search the scanner walks",
    group: "work",
    buttonId: "tab-btn-targets",
  },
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
    id: "python",
    label: "Playwright Crawler Suite",
    hint: "Backend architecture and the local venv walkthrough",
    group: "admin",
    buttonId: "tab-btn-python",
  },
  {
    id: "options",
    label: "Options",
    hint: "Backend status, connection check, local setup",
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