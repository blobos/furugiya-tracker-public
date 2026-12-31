/**
 * The app says *"you are offline"* — and does **not** build offline mode (TASKS.md §T177).
 *
 * Same shape as `fxFallbackNotice.test.ts` / `scanRow.test.ts` — pure functions plus a read of the
 * JSX, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/connectivity.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The defect this pins.** Measured on `main` @ `1c8505c`:
 * `grep -rn 'navigator.onLine\|addEventListener(.online\|addEventListener(.offline\|isOnline' src/`
 * returned **0 hits** — the app had no notion of connectivity anywhere. A reader who lost their
 * connection saw the same screen as a reader whose server died: the page simply stopped responding,
 * and nothing on it said so. The card's finding: a failed `/api/listings` surfaced as *nothing
 * explicit* (`App.tsx` had `feedLoading` and no error state), so the honest cheap fix was a
 * sentence, not a cache.
 *
 * **The refusal is tested too, not just documented.** One section asserts the *absence* of offline
 * capability — no service worker, no cache, no queue — because a later "improvement" that added one
 * would be the §T57 defect (stale prices presented as live) with a nicer name. A test that only
 * proved the banner exists would let exactly that in.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ConnectivityState } from "./connectivity";
import {
  INITIAL_CONNECTIVITY,
  describeOffline,
  inferRequestOutcome,
  nextConnectivity,
  subscribeConnectivity,
} from "./connectivity";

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

/** The states the app can be in, written out once so every case reads from one place. */
const ONLINE: ConnectivityState = { onLine: true, requestsFailing: false };
const OFFLINE: ConnectivityState = { onLine: false, requestsFailing: false };
const SERVER_DOWN: ConnectivityState = { onLine: true, requestsFailing: true };
/** A browser that does not expose `navigator.onLine` at all. */
const NOT_REPORTED: ConnectivityState = { onLine: null, requestsFailing: false };

/* ---------------------------------------------------------------------------
 * 1. (a) offline is visible, online is not — the card's first acceptance
 * ------------------------------------------------------------------------- */

equal("T177 offline -> visible", describeOffline(OFFLINE).visible, true);
equal("T177 online -> not visible", describeOffline(ONLINE).visible, false);
equal(
  "T177 a browser that does not report onLine -> not visible (never claim an unobserved state)",
  describeOffline(NOT_REPORTED).visible,
  false
);
equal(
  "T177 the quiet answer carries empty strings, so nothing can render a leftover sentence",
  [describeOffline(ONLINE).headline, describeOffline(ONLINE).detail],
  ["", ""]
);
equal("T177 the quiet answer names no cause", describeOffline(ONLINE).cause, null);

/* ---------------------------------------------------------------------------
 * 2. (b) the headline says OFFLINE, plainly
 * ------------------------------------------------------------------------- */

{
  const notice = describeOffline(OFFLINE);
  equal("T177 the offline cause is named", notice.cause, "browser-offline");
  check(
    "T177 the headline contains the word 'offline'",
    /offline/i.test(notice.headline),
    notice.headline
  );
  check(
    "T177 ... and is not the vague 'connection problem' the card forbids",
    !/connection problem|something went wrong|an error occurred/i.test(
      `${notice.headline} ${notice.detail}`
    ),
    `${notice.headline} / ${notice.detail}`
  );
}

/* ---------------------------------------------------------------------------
 * 3. (c) NEVER claim freshness — asserted as a NEGATIVE, which is the whole point
 * ------------------------------------------------------------------------- */

{
  const notice = describeOffline(OFFLINE);
  const words = `${notice.headline} ${notice.detail}`;
  /**
   * The card's words: *"Never claim data is fresh. If anything, the opposite: the listings shown
   * are the last ones fetched."* So these are forbidden phrases, not preferences — each one would
   * make a stale page read as a live one, which is the defect class of §T68/§T93/§T28.
   */
  const FORBIDDEN = [
    /up[ -]to[ -]date/i,
    /\bcurrent (prices|listings|data)\b/i,
    // A *claim* of live prices is forbidden; the sentence's `not live prices` is the opposite and
    // must survive, so the negation is excluded by a lookbehind rather than dropped from the list.
    /(?<!not )\blive prices\b/i,
    /\bfresh\b/i,
    /\bjust (now|updated)\b/i,
    /\breal[ -]time\b/i,
    /\bsynced\b/i,
  ];
  for (const pattern of FORBIDDEN) {
    check(
      `T177 the offline sentence claims no freshness (${pattern})`,
      !pattern.test(words),
      words
    );
  }
  check(
    "T177 ... and says the OPPOSITE: the rows are the last ones fetched",
    /last ones fetched/i.test(notice.detail),
    notice.detail
  );
  check(
    "T177 ... and denies they are live prices, in those words",
    /not live prices/i.test(notice.detail),
    notice.detail
  );
}

/* ---------------------------------------------------------------------------
 * 4. (d) the two causes produce DIFFERENT sentences
 * ------------------------------------------------------------------------- */

{
  const offline = describeOffline(OFFLINE);
  const failing = describeOffline(SERVER_DOWN);
  check(
    "T177 the browser-offline headline is not the server-not-answering headline",
    offline.headline !== failing.headline,
    `${offline.headline} === ${failing.headline}`
  );
  check(
    "T177 ... nor is the detail — two facts, two sentences",
    offline.detail !== failing.detail,
    "the two causes share one detail string"
  );
  equal("T177 the failing cause has its own name", failing.cause, "requests-failed");
  check(
    "T177 the failing cause says the browser IS online, so nobody is sent to their Wi-Fi",
    /online/i.test(failing.headline) && !/^You are offline/i.test(failing.headline),
    failing.headline
  );
  check(
    "T177 ... and names the server as the failing half",
    /server/i.test(failing.headline) && /server/i.test(failing.detail),
    `${failing.headline} / ${failing.detail}`
  );
  // The shared sentences must be IDENTICAL in both, or one cause would claim more than the other.
  for (const shared of ["last ones fetched", "not live prices"]) {
    check(
      `T177 both causes state "${shared}" identically`,
      offline.detail.includes(shared) && failing.detail.includes(shared),
      `${offline.detail} // ${failing.detail}`
    );
  }
}

/* ---------------------------------------------------------------------------
 * 5. (e) both causes answer the reader's next question: what works, what does not
 * ------------------------------------------------------------------------- */

for (const [label, state] of [
  ["offline", OFFLINE],
  ["server-not-answering", SERVER_DOWN],
] as const) {
  const notice = describeOffline(state);
  check(
    `T177 (${label}) says the rows on screen stay visible`,
    /stay visible/i.test(notice.detail),
    notice.detail
  );
  check(
    `T177 (${label}) names new pages as something that cannot reach the server`,
    /new pages/i.test(notice.detail),
    notice.detail
  );
  check(
    `T177 (${label}) names a scan as something that cannot reach the server`,
    /\bscan\b/i.test(notice.detail),
    notice.detail
  );
  check(
    `T177 (${label}) names the writes — seen, watchlist, notifier settings`,
    /seen/i.test(notice.detail) &&
      /watchlist/i.test(notice.detail) &&
      /notifier/i.test(notice.detail),
    notice.detail
  );
  equal(`T177 (${label}) the tone is caution, never an error`, notice.tone, "caution");
}

/* ---------------------------------------------------------------------------
 * 6. The transition table, asserted as data — one row per event
 * ------------------------------------------------------------------------- */

{
  equal(
    "T177 offline turns the browser half false",
    nextConnectivity(ONLINE, "offline"),
    { onLine: false, requestsFailing: false }
  );
  equal(
    "T177 online turns it true AND clears the failure inference, which it may have caused",
    nextConnectivity({ onLine: false, requestsFailing: true }, "online"),
    { onLine: true, requestsFailing: false }
  );
  equal(
    "T177 a failed request sets the flag and does NOT touch onLine (only an event may say online)",
    nextConnectivity(OFFLINE, "request-failed"),
    { onLine: false, requestsFailing: true }
  );
  equal(
    "T177 a successful request clears the flag",
    nextConnectivity(SERVER_DOWN, "request-succeeded"),
    { onLine: true, requestsFailing: false }
  );
  equal(
    "T177 before anything is observed the initial state claims nothing",
    INITIAL_CONNECTIVITY,
    { onLine: null, requestsFailing: false }
  );
  equal(
    "T177 ... and it is not visible, so a load with no signal is silent",
    describeOffline(INITIAL_CONNECTIVITY).visible,
    false
  );
}

/* ---------------------------------------------------------------------------
 * 6b. The request half — the rule this card got WRONG FIRST, measured in a browser
 * ------------------------------------------------------------------------- */

/**
 * The first cut watched `backendStatus.checking` for "a probe is in flight". A browser run with
 * every `/api/*` request rejecting measured the hole: React batched `checking: true` and the
 * failure, so the intermediate render never happened and `#offline-banner` was **absent** — the one
 * case the second sentence exists for. A completed-probe COUNT cannot be swallowed by a batch.
 */
{
  const infer = inferRequestOutcome;
  equal(
    "T177 no probe finished yet -> nothing to infer (a bare load must not warn)",
    infer({ completedProbes: 0, checking: false, connected: false }),
    null
  );
  equal(
    "T177 ... and that state renders no banner",
    describeOffline(nextConnectivity(INITIAL_CONNECTIVITY, infer({
      completedProbes: 0, checking: false, connected: false,
    }) ?? "request-succeeded")).visible,
    false
  );
  equal(
    "T177 a probe finished and FAILED -> the request-failed cause (the measured hole)",
    infer({ completedProbes: 1, checking: false, connected: false }),
    "request-failed"
  );
  equal(
    "T177 a probe finished and SUCCEEDED -> request-succeeded",
    infer({ completedProbes: 1, checking: false, connected: true }),
    "request-succeeded"
  );
  equal(
    "T177 a newer probe in flight leaves the last answer standing (no flapping)",
    infer({ completedProbes: 1, checking: true, connected: false }),
    null
  );

  /**
   * The composition, end to end and with no DOM: a page that BOOTS against a dead server says so.
   * `connected: false` from the initialiser is indistinguishable from a failed probe, which is why
   * the count is the input — this walks the exact path `App` walks.
   */
  const bootedDead = nextConnectivity(
    INITIAL_CONNECTIVITY,
    infer({ completedProbes: 1, checking: false, connected: false }) ?? "request-succeeded"
  );
  equal(
    "T177 booted with the server down -> the banner is on, as the requests-failed cause",
    describeOffline(bootedDead).cause,
    "requests-failed"
  );
  const recovered = nextConnectivity(
    bootedDead,
    infer({ completedProbes: 2, checking: false, connected: true }) ?? "request-failed"
  );
  equal(
    "T177 ... and the next successful probe clears it",
    describeOffline(recovered).visible,
    false
  );
}

/* ---------------------------------------------------------------------------
 * 7. The browser wiring, driven through a FAKE target — the real transition, not a grep
 * ------------------------------------------------------------------------- */

{
  /** A `window`-shaped object with the two listeners and a scripted `navigator.onLine`. */
  const makeTarget = (onLine: boolean | undefined) => {
    const listeners: Record<string, Array<() => void>> = { online: [], offline: [] };
    return {
      navigator: { onLine },
      addEventListener: (type: "online" | "offline", fn: () => void) => {
        listeners[type].push(fn);
      },
      removeEventListener: (type: "online" | "offline", fn: () => void) => {
        listeners[type] = listeners[type].filter((other) => other !== fn);
      },
      /** Fire an event the way a browser would. */
      fire: (type: "online" | "offline") => listeners[type].forEach((fn) => fn()),
      count: (type: "online" | "offline") => listeners[type].length,
    };
  };

  // (a) the INITIAL read — a reader already offline sees the banner with no event firing.
  {
    const target = makeTarget(false);
    const seen: ConnectivityState[] = [];
    const unsubscribe = subscribeConnectivity(target, (state) => seen.push(state));
    equal("T177 subscribing publishes once immediately (the initial read)", seen.length, 1);
    equal("T177 ... and it carries navigator.onLine", seen[0]?.onLine, false);
    equal(
      "T177 ... so an already-offline page shows the banner before any event",
      describeOffline(seen[0]).cause,
      "browser-offline"
    );
    equal("T177 one listener per event type is registered", [target.count("online"), target.count("offline")], [1, 1]);
    unsubscribe();
    equal("T177 unsubscribing removes both listeners (the card's cleanup rule)", [target.count("online"), target.count("offline")], [0, 0]);
  }

  // (b) the real transition: online -> offline -> online, and the banner follows both ways.
  {
    const target = makeTarget(true);
    let latest: ConnectivityState = INITIAL_CONNECTIVITY;
    const unsubscribe = subscribeConnectivity(target, (state) => {
      latest = state;
    });
    equal("T177 a fresh online page shows no banner", describeOffline(latest).visible, false);

    target.fire("offline");
    equal("T177 the browser going offline turns the banner ON", describeOffline(latest).cause, "browser-offline");

    target.fire("online");
    equal("T177 the browser coming back online turns the banner OFF", describeOffline(latest).visible, false);
    unsubscribe();
  }

  // (c) a browser that does not expose `navigator.onLine` is never called offline.
  {
    const target = makeTarget(undefined);
    let latest: ConnectivityState = INITIAL_CONNECTIVITY;
    const unsubscribe = subscribeConnectivity(target, (state) => {
      latest = state;
    });
    equal("T177 an absent navigator.onLine reads as 'not reported', not 'offline'", latest.onLine, null);
    equal("T177 ... and shows no banner", describeOffline(latest).visible, false);
    unsubscribe();
  }
}

/* ---------------------------------------------------------------------------
 * 8. The browser half: the banner is rendered, reads the pure rule, is not dismissible
 * ------------------------------------------------------------------------- */

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(srcRoot, rel), "utf8");

/** Comments are stripped before every assertion — the §T51/§T112 rule. */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const appRender = stripComments(read("App.tsx"));
const bannerRender = stripComments(read("components/OfflineBanner.tsx"));
const moduleRender = stripComments(read("utils/connectivity.ts"));

check(
  "T177 the banner component exists and is non-trivial",
  bannerRender.length > 500,
  `${bannerRender.length} chars`
);
check(
  "T177 App renders exactly one banner",
  (appRender.match(/<OfflineBanner\b/g) ?? []).length === 1,
  `${(appRender.match(/<OfflineBanner\b/g) ?? []).length} mount(s)`
);
check(
  "T177 the banner's show/hide and sentences come from the pure module, not a second wording",
  /describeOffline\b/.test(bannerRender) && /from "\.\.\/utils\/connectivity"/.test(bannerRender),
  "the component re-words the rule instead of importing it"
);
check(
  "T177 App hands the banner the ONE connectivity state, not a re-derived boolean",
  /<OfflineBanner state=\{connectivity\}/.test(appRender),
  "the banner is not given `connectivity`"
);
check(
  "T177 the banner states the fact in words, not colour alone (§T33)",
  /<p\b/.test(bannerRender) &&
    /role="status"/.test(bannerRender) &&
    /aria-live="polite"/.test(bannerRender),
  "no textual sentence / no live status region"
);
check(
  "T177 no wording literal lives in the component — every sentence is the module's",
  !/You are offline|last ones fetched|not live prices|server is not answering|no connection/i.test(
    bannerRender
  ),
  "the component holds a sentence the test suite does not own"
);

/**
 * **The dismissibility decision, pinned as an ABSENCE.** §T95/§T126 are dismissible because each
 * describes a standing condition a reload must NOT hide. Offline is not a choice and ends by
 * itself, so a reader who dismissed it while still offline would have hidden the only explanation
 * on screen. `OfflineBanner.tsx`'s header argues it; this is the assertion that keeps a later
 * "add a ✕ for consistency" edit from quietly reversing it.
 */
check(
  "T177 the banner is NOT dismissible: no ✕, no dismiss prop, no dismissal state",
  !/<X\b/.test(bannerRender) &&
    !/onDismiss|dismissed/i.test(bannerRender) &&
    !/connectivityDismissed|setConnectivityDismissed|btn-dismiss-offline/.test(appRender),
  "a dismissal control or dismissal state exists — dismissing would hide the only explanation"
);

/**
 * **The mount point, pinned to the branch it is on.** Both sibling banners are feed-only. This one
 * is above the `selectedTab === "feed"` branch so it shows on EVERY destination: a failed write on
 * Options is a connectivity problem too. Source order is the assertion because that is what decides
 * which branch a component is inside.
 */
{
  const mount = appRender.indexOf("<OfflineBanner");
  const feedBranch = appRender.indexOf('{selectedTab === "feed" && (');
  check(
    "T177 the banner is mounted ABOVE the feed branch, so it is on every destination",
    mount >= 0 && feedBranch >= 0 && mount < feedBranch,
    `mount @${mount}, feed branch @${feedBranch}`
  );
}

/**
 * **"Do not touch any request path."** The card's hard boundary, asserted as text: nothing in this
 * feature may gain a retry, a queue or a "sync when back online". A later edit that added one would
 * be the offline capability this card refuses.
 */
for (const forbidden of ["retry", "queue", "serviceworker", "backgroundsync"]) {
  check(
    `T177 the feature does not add "${forbidden}"`,
    !new RegExp(forbidden, "i").test(moduleRender) && !new RegExp(forbidden, "i").test(bannerRender),
    "the module or banner mentions it — this card adds words, not capability"
  );
}
check(
  "T177 the detection is EVENT-driven, with no polling timer",
  /addEventListener\("online"/.test(moduleRender) &&
    /addEventListener\("offline"/.test(moduleRender) &&
    /removeEventListener\("online"/.test(moduleRender) &&
    /removeEventListener\("offline"/.test(moduleRender) &&
    !/setInterval|setTimeout/.test(moduleRender),
  "a listener or its cleanup is missing, or a timer was added"
);

/* ---------------------------------------------------------------------------
 * 9. THE REFUSAL — no offline mode anywhere in the app
 * ------------------------------------------------------------------------- */

/**
 * This is the half a banner-only test would miss. The card's decision is *"build a warning, do NOT
 * build offline mode"*, for two measured reasons carried in `connectivity.ts`'s header: the 37 API
 * endpoints are current-on-arrival (a cached listing served as current is the §T57 defect) and the
 * images are cross-origin (uncacheable without CORS, so "offline mode" would paint broken tiles).
 *
 * So the app's own modules must hold **no** service worker, **no** Cache API use and **no**
 * `indexedDB` store. Test files are skipped deliberately: they may NAME these to forbid them (the
 * tree already has one such negative assertion), which is the opposite of adding them.
 */
{
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      const text = stripComments(readFileSync(full, "utf8"));
      if (
        /navigator\.serviceWorker|serviceWorker\.register|caches\.open\("|indexedDB\.open\(/.test(text)
      ) {
        offenders.push(full.slice(srcRoot.length + 1));
      }
    }
  };
  walk(srcRoot);
  equal(
    "T177 (refusal) no service worker / Cache API / indexedDB store is added anywhere in src/",
    offenders,
    []
  );
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nconnectivity: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} connectivity assertion(s) failed`);
}

console.log(`connectivity: ${checks} checks passed`);