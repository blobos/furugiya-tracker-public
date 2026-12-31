/**
 * Where the app is, in the URL — and what Back does (TASKS.md §T142).
 *
 * Measured on `main` @ `6ae1a9e`, before this card:
 *
 *   - `grep -rn 'pushState\|popstate\|replaceState' src/` → **0 hits**. The six destinations lived
 *     in one piece of React state (`selectedTab`, `App.tsx:1146`), so the address bar said `/` on
 *     every view, a reload always landed on the feed, and **Back from a standalone window left the
 *     app** — the browser's back button is not the app's, and the app never told it anything;
 *   - three overlays could be open at once and none of them had a history entry: the menu
 *     (`isMenuOpen`), the listing detail (`selectedItemForDetail`) and the toolbar's filter sheet
 *     (`FilterBar`'s own `categoryMenuOpen`). So even once a destination was in the URL, Back had
 *     no way to close a thing the user had opened.
 *
 * **Why a pure module.** There is no DOM test runner in this repo (`package.json` has no jsdom, no
 * vitest, no testing-library; `docker build --target check .` is `tsc --noEmit` plus a chain of
 * `tsx` suites over pure data). So every *decision* is made here — which path a destination has,
 * which destination a path names, whether a change deserves a history entry, and what a `popstate`
 * should do — and `App.tsx` only glues. Same shape as `reachNav.ts` (§T141), `brandPageNav.ts`
 * (§T115) and `toolbarLayout.ts` (§T81).
 *
 * **The URL's shape, and why it is a query parameter.** The destination is written as
 * `/?view=brands` rather than `/brands`, and that is a measured decision, not a style choice: the
 * dashboard is one FastAPI route (`python_app/app.py`'s `@app.get("/")`), so `GET /brands` answers
 * **404** and `GET /?view=brands` answers **200** (probed against the running container,
 * 2026-12-14). A path-style URL would therefore be a link that works until it is reloaded — the
 * exact "Back/reload leaves the app" defect this card exists to remove, reintroduced by the fix.
 * `destinationFromPath()` still *reads* a `/brands`-shaped path, so a hand-edited link is
 * understood instead of silently landing on the feed, but the app only ever writes the query form.
 *
 * **One entry per layer, which was the card's recommendation.** Back closes the tooltip-like
 * surfaces the user opened, in the order the card names — the detail sheet, the menu, the filter
 * sheet — and only then walks back through destinations. The alternative ("destinations only") was
 * rejected by the card because a user who opens a listing and presses Back still leaves the app,
 * which is the defect. `topmostLayer()` is the whole of that rule.
 *
 * **Nothing here touches `window`.** `currentPath()` is the one function that reads it, and it is
 * guarded, so the suites can import this module with no browser and no DOM harness.
 */

import { AppDestination, DEFAULT_DESTINATION } from "./navigation";

/* ---------------------------------------------------------------------------
 * 1. The destinations, as paths
 * -------------------------------------------------------------------------*/

/** The query parameter that carries the destination. `?view=brands`. */
export const DESTINATION_VIEW_PARAM = "view";

/** Whether an arbitrary string names one of the six destinations this app has. */
export const isDestination = (value: unknown): value is AppDestination => {
  if (typeof value !== "string") return false;
  const candidate = value.trim().toLowerCase();
  return (
    candidate === "feed" ||
    candidate === "catalog" ||
    candidate === "notifier" ||
    candidate === "brands" ||
    candidate === "track" ||
    candidate === "options"
  );
};

/**
 * The URL a destination is written as.
 *
 * The feed is `/` and not `/?view=feed`: a fresh tab has to stay clean, and §T51's
 * `DEFAULT_DESTINATION` is the one the app lands on when the URL says nothing
 * (`destinationFromPath("/")` and `destinationFromPath("")` both answer `feed`). Writing the
 * default explicitly would put a parameter in the URL that means nothing — the "a label that
 * restates the default" defect §T111/§T119 spent two cards deleting.
 */
export const pathForDestination = (destination: AppDestination): string =>
  destination === DEFAULT_DESTINATION ? "/" : `/?${DESTINATION_VIEW_PARAM}=${destination}`;

/**
 * The destination a path names, tolerantly.
 *
 * Accepted, in order: the written form (`/?view=brands`, letter case ignored), a bare query
 * (`?view=brands`), a path-shaped link (`/brands`, `/brands/`, `https://host/brands`), the root
 * (`/`), the empty string, `null` and `undefined`. **Anything unrecognised answers
 * `DEFAULT_DESTINATION`**, because the alternative is an error page for a URL a person typed —
 * and the feed is the one view the app promises to be able to show.
 *
 * The fragment is stripped first: a URL that carries `#something` is still about the path in front
 * of it, and this app writes no fragment of its own.
 */
export const destinationFromPath = (path: string | null | undefined): AppDestination => {
  if (!path) return DEFAULT_DESTINATION;
  const withoutFragment = String(path).split("#")[0];
  const queryAt = withoutFragment.indexOf("?");
  const pathname = queryAt === -1 ? withoutFragment : withoutFragment.slice(0, queryAt);
  const search = queryAt === -1 ? "" : withoutFragment.slice(queryAt + 1);

  const named = new URLSearchParams(search).get(DESTINATION_VIEW_PARAM);
  if (named !== null && named.trim() !== "") {
    // A named-but-unknown view is the feed, not a guess: `?view=builder` names a page §T103
    // deleted, and landing on a stale bookmark's nearest neighbour would be a lie.
    return isDestination(named)
      ? (named.trim().toLowerCase() as AppDestination)
      : DEFAULT_DESTINATION;
  }

  // The path form. The LAST non-empty segment is the name, so `/brands/` and `/brands` agree and
  // a full URL's host segment cannot be mistaken for the view (`https://host/brands` -> `brands`).
  const segments = pathname.split("/").filter((segment) => segment !== "");
  const last = segments.length > 0 ? segments[segments.length - 1] : "";
  return isDestination(last) ? (last.toLowerCase() as AppDestination) : DEFAULT_DESTINATION;
};

/**
 * The current `pathname` + `search`, with no `window`.
 *
 * `window`-guarded for the same reason `reachNav.ts`'s `prefersReducedMotion()` is: this module is
 * imported by a `tsx` suite, and a module that throws on import is a module nothing can pin. The
 * fallback `"/"` is the feed, i.e. the state a page with no address bar would be in.
 */
export const currentPath = (
  location?: { pathname?: string; search?: string } | null
): string => {
  const source = location ?? (typeof window !== "undefined" ? window.location : null);
  if (!source) return "/";
  return `${source.pathname ?? "/"}${source.search ?? ""}`;
};

/* ---------------------------------------------------------------------------
 * 2. Whether a destination change deserves a history entry
 * -------------------------------------------------------------------------*/

/**
 * `true` when a destination change is a *navigation* and therefore a new history entry.
 *
 * Two answers are `false`, and each is a defect if it were `true`:
 *
 *  - **the first render** (`previous === null`). Landing on `/?view=brands` must not push an entry
 *    on top of itself: a reload would then need two Backs to leave, and the card's own evidence row
 *    ("click Brands → URL / back → view + reload count") is about exactly that count;
 *  - **the same destination again**, which is what a re-render with an unchanged `selectedTab`
 *    looks like. Re-picking the view you are already on is not a place you went.
 */
export const shouldPush = (
  previous: AppDestination | null,
  next: AppDestination
): boolean => previous !== null && previous !== next;

/* ---------------------------------------------------------------------------
 * 3. The layers, and which one Back closes
 * -------------------------------------------------------------------------*/

/** The three overlays that are places a Back press can undo. */
export type NavLayer = "detail" | "menu" | "filters";

/** Which of them are open right now. Every field is optional because `{}` is "nothing open". */
export interface LayerOpenState {
  detail?: boolean;
  menu?: boolean;
  filters?: boolean;
}

/**
 * A history entry that stands for an open layer rather than for a destination.
 *
 * It carries the `view` it was opened OVER as well as the `layer`, and that is what makes the whole
 * sync idempotent: every entry this app writes records which destination it belongs to, so "is the
 * stack in step with the screen?" is ONE comparison (`entry.view === selectedTab`) whether the entry
 * on top is a destination or a layer.
 */
export interface LayerEntry {
  layer: NavLayer;
  view: AppDestination;
}

/** A history entry that stands for a destination. */
export interface DestinationEntry {
  view: AppDestination;
}

/** Everything this app ever puts in `history.state`. */
export type NavEntry = LayerEntry | DestinationEntry;

/**
 * The order Back closes them in — **the card's recommendation, and the reason for it**: the detail
 * sheet and the menu are the two layers that hide the view underneath (the modal is a `z-50`
 * scrim; the menu is a `z-40` scrim under a `z-50` panel), so they are the ones a user most needs
 * Back for. The filter sheet is last because below `sm` it is a bottom sheet with no scrim: the
 * view is still visible and reachable behind it.
 */
export const LAYER_PRIORITY: readonly NavLayer[] = ["detail", "menu", "filters"];

/** The layer Back should close, or `null` when nothing is open. */
export const topmostLayer = (open: LayerOpenState): NavLayer | null =>
  LAYER_PRIORITY.find((layer) => Boolean(open[layer])) ?? null;

/** Whether `layer` is one of the three. The `popstate` reader's guard. */
export const isNavLayer = (value: unknown): value is NavLayer =>
  typeof value === "string" && (LAYER_PRIORITY as readonly string[]).includes(value);

/**
 * The layer an `event.state` names, or `null`.
 *
 * `history.state` is whatever a previous page or a bookmark left there — `null` on a fresh load, a
 * string, an array, anything. Reading it without this guard is how a pop handler throws on a
 * hand-crafted entry, and a throwing handler is a Back press that does nothing at all.
 */
export const layerFromEntry = (state: unknown): NavLayer | null => {
  if (!state || typeof state !== "object") return null;
  const value = (state as { layer?: unknown }).layer;
  return isNavLayer(value) ? value : null;
};

/** The entry to push for a destination. */
export const destinationEntry = (view: AppDestination): DestinationEntry => ({ view });

/**
 * The entry to push for a layer.
 *
 * It records the view it was opened OVER: a layer does not move the destination, but the entry has
 * to carry it so the sync can tell "the stack is in step" from "the stack is one Back behind" with
 * one comparison, whichever kind of entry is on top.
 */
export const layerEntry = (layer: NavLayer, view: AppDestination): LayerEntry => ({ layer, view });

/**
 * The destination an entry belongs to, or `null` for a state this app did not write.
 *
 * `null` is the honest answer for a `null` state (a fresh load), a string, an array, or an object
 * with a `view` that is not one of the six — the sync treats every one of those as "not ours yet"
 * and writes `replaceState`, which is how a hand-crafted or inherited entry gets adopted instead of
 * being navigated away from.
 */
export const viewFromEntry = (state: unknown): AppDestination | null => {
  if (!state || typeof state !== "object") return null;
  const value = (state as { view?: unknown }).view;
  return isDestination(value) ? (value.trim().toLowerCase() as AppDestination) : null;
};

/** Whether `entry` is a layer entry (it names a layer this app knows). */
export const isLayerEntry = (state: unknown): boolean => layerFromEntry(state) !== null;

/* ---------------------------------------------------------------------------
 * 4. What a `popstate` means
 * -------------------------------------------------------------------------*/

export interface PopDecision {
  /** The open layer the press closes, if any. `null` when the press moved the destination. */
  closeLayer: NavLayer | null;
  /** The destination the URL now names. */
  destination: AppDestination;
}

export interface PopDecisionInput {
  /** `PopStateEvent.state` — untrusted. */
  entryState?: unknown;
  /** `currentPath()` at the moment the event fires; read from the URL, never from React state. */
  path?: string | null;
  /** The overlays open on screen at the moment the event fires. */
  open?: LayerOpenState;
}

/**
 * The pop handler's whole decision, as data.
 *
 * **The layer closes first and the destination follows**, which is the card's rule: closing a menu
 * must not also change the view. The two cannot fight, because of how the entries are written —
 * every layer entry is pushed *on top of* the destination entry it belongs to, so walking back out
 * of one lands on the same destination (`historyStep` never pushes a PREVIOUS destination back).
 *
 * **What is open on screen wins over what the entry claims.** `history.state` can be stale (a
 * Forward into a layer entry whose layer has since been closed by Escape), and the user is looking
 * at the screen, not at the stack. The entry's own layer is preferred when it is *still open* —
 * that keeps two layers closing in the order they were opened — and `topmostLayer()` is the
 * fallback.
 */
export const popDecision = (input: PopDecisionInput = {}): PopDecision => {
  const open = input.open ?? {};
  const named = layerFromEntry(input.entryState);
  const closeLayer = named && open[named] ? named : topmostLayer(open);
  return { closeLayer, destination: destinationFromPath(input.path ?? currentPath()) };
};

/* ---------------------------------------------------------------------------
 * 5. The sync: what to do, given the entry on top and the screen
 * -------------------------------------------------------------------------*/

/** What the sync wants done. The caller performs exactly one of these. */
export type SyncAction = "none" | "push" | "replace" | "back";

/** The sync's answer: the action, and the entry and URL it wants written. */
export interface SyncResult {
  action: SyncAction;
  /** What to write, for `push` and `replace`. `null` otherwise. */
  entry: NavEntry | null;
  /** The URL to write, for `push` and `replace`. `null` otherwise. */
  url: string | null;
}

export interface SyncInput {
  /** `history.state` — the entry on top of the stack, untrusted. */
  entryState: unknown;
  /** The destination the URL names right now. */
  path: string | null | undefined;
  /** The destination React is showing. */
  destination: AppDestination;
  /** The layers open on screen. */
  open: LayerOpenState;
  /**
   * True when the LAST thing that happened was a `popstate` — i.e. the stack moved, not the screen.
   * It is set by the pop handler and cleared by the next sync, whichever branch that sync takes.
   */
  afterPop: boolean;
}

/**
 * The whole of the app's history behaviour, as one pure function over *facts about the stack and
 * the screen* rather than over "what changed since the last render".
 *
 * **Why it is state-driven and not change-driven, which this card paid for.** The first version of
 * this wiring compared the previous commit with this one and wrote one entry per difference. The
 * browser probe found the flaw within one run: `history.back()` is ASYNCHRONOUS, so a close that
 * changed no React state (Escape on a menu opened and closed inside one commit) left a
 * "a pop is coming" flag set, the NEXT navigation was swallowed as if it had arrived by pop, and
 * the Back after it then walked off the app — the exact defect this card exists to remove,
 * reintroduced by its own bookkeeping. Comparing the stack with the screen instead is idempotent:
 * running it twice changes nothing, running it late still converges, and there is no flag to leak.
 *
 * The four answers, in the order they are decided:
 *
 *  - **`none` — the stack already says what the screen shows.** The entry on top is this app's
 *    (`view` is one of the six), it names the destination on screen, and it holds a layer exactly
 *    when a layer is open. Nothing to do, whichever coordinate changed.
 *  - **`back` — the stack is one entry too deep.** The entry on top is this app's, names the right
 *    destination, but is a layer entry when nothing is open. The close handlers reach here by
 *    setting state: this is the ONE caller of `history.back()`, and it never runs from a handler.
 *  - **`replace` — the entry on top is not this app's, or belongs to another destination.** A fresh
 *    load (`null`), a hand-edited URL, or a Forward into an older entry. Replacing adopts it, so
 *    reloading and Back both keep working instead of stacking a duplicate on a dead entry.
 *  - **`push` — this app's entry is on top, it names this destination, and a layer is open with no
 *    entry to show for it.** One entry per layer, on top of the destination's entry, which is what
 *    makes Back close the layer and leave the view alone.
 *
 * **`afterPop` suppresses exactly one thing: the `back`.** When the stack just moved, the screen is
 * about to catch up, and asking the cursor to move again is the double-pop loop the card names
 * ("a `history.back()` from a close handler plus a `popstate` close is the classic loop"). Every
 * other answer stands: a pop that lands on another destination must still be recorded, or the next
 * Back would take the user somewhere they were never shown.
 */
export const syncHistory = (input: SyncInput): SyncResult => {
  const onScreenView = input.destination;
  const urlView = destinationFromPath(input.path ?? currentPath());
  const stackView = viewFromEntry(input.entryState);
  const stackLayer = layerFromEntry(input.entryState);
  const screenLayer = topmostLayer(input.open);

  const write = (action: SyncAction, entry: NavEntry | null = null, url: string | null = null): SyncResult => ({
    action,
    entry,
    url,
  });

  // Not ours, or ours but about another destination: adopt the entry rather than stack on it.
  if (stackView === null || stackView !== onScreenView) {
    return write("replace", destinationEntry(onScreenView), pathForDestination(onScreenView));
  }

  // The URL and the entry disagree. The URL is what a reload will land on and what a share sends,
  // so it wins; the entry is replaced rather than a new one pushed, because the two are one fact.
  if (urlView !== onScreenView) {
    return write("replace", destinationEntry(onScreenView), pathForDestination(onScreenView));
  }

  if (stackLayer === null && screenLayer !== null) {
    return write("push", layerEntry(screenLayer, onScreenView), pathForDestination(onScreenView));
  }
  if (stackLayer !== null && screenLayer === null) {
    return write(input.afterPop ? "none" : "back");
  }
  return write("none");
};
