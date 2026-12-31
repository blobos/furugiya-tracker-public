/**
 * The feed request fails visibly, and one button retries it — and there is still no offline mode
 * (TASKS.md §T179).
 *
 * Same shape as `connectivity.test.ts` / `fxFallbackNotice.test.ts` — pure functions plus a read of
 * the JSX, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/feedError.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate.
 *
 * **The defect this pins.** Measured on `main` @ `4dc6898`, three gaps, all silent:
 * `src/App.tsx`'s `syncListingsFromBackend()` caught a failed `/api/listings` and did nothing but
 * `console.error` (the reader's only symptom was that the previous page kept sitting there); the
 * `if (res.ok) { … }` had **no `else`**, so an HTTP 500 was skipped without a word; and the feed
 * fetch carried **no timeout** (`grep -n 'AbortSignal.timeout' src/App.tsx` returned exactly one
 * hit and that was `/api/stats`), so a stalled backend stalled the page forever with nothing on
 * screen saying why.
 *
 * **The refusal is tested too, not just documented.** One section asserts the *absence* of offline
 * capability — no service worker, no cache, no `indexedDB` store — and the absence of any
 * `setInterval`/`setTimeout` added to the feature, because a later "improvement" that added an
 * automatic retry would be the capability §T177 refused, wearing this card's name.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ConnectivityState } from "./connectivity";
import { describeOffline } from "./connectivity";
import type { FeedErrorState } from "./feedError";
import {
  FEED_ENDPOINT,
  FEED_REQUEST_TIMEOUT_MS,
  INITIAL_FEED_ERROR_STATE,
  classifyFeedFailure,
  clearFeedFailure,
  describeFeedFailure,
  dismissFeedFailure,
  feedTimeoutSeconds,
  recordFeedFailure,
} from "./feedError";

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

/** The connectivity states, written out once so every case reads from one place. */
const ONLINE: ConnectivityState = { onLine: true, requestsFailing: false };
const OFFLINE: ConnectivityState = { onLine: false, requestsFailing: false };
const SERVER_DOWN: ConnectivityState = { onLine: true, requestsFailing: true };

/** One failure of each cause, as the app records them. */
const NO_ANSWER: FeedErrorState = recordFeedFailure(INITIAL_FEED_ERROR_STATE, {
  cause: "no-answer",
  status: null,
});
const BAD_STATUS: FeedErrorState = recordFeedFailure(INITIAL_FEED_ERROR_STATE, {
  cause: "bad-status",
  status: 500,
});
const TIMED_OUT: FeedErrorState = recordFeedFailure(INITIAL_FEED_ERROR_STATE, {
  cause: "timed-out",
  status: null,
});

/* ---------------------------------------------------------------------------
 * 1. nothing failed -> nothing to say, and the quiet answer carries no text
 * ------------------------------------------------------------------------- */

{
  const quiet = describeFeedFailure(INITIAL_FEED_ERROR_STATE, ONLINE);
  equal("T179 nothing failed -> not visible", quiet.visible, false);
  equal("T179 ... and it names no cause", quiet.cause, null);
  equal(
    "T179 ... and carries empty strings, so a leftover sentence cannot render",
    [quiet.headline, quiet.detail, quiet.retryLabel],
    ["", "", ""]
  );
  equal("T179 ... and the initial state claims nothing", INITIAL_FEED_ERROR_STATE, {
    failure: null,
    attempt: 0,
    dismissedAt: null,
  });
}

/* ---------------------------------------------------------------------------
 * 2. the three causes are three facts, with three different sentences
 * ------------------------------------------------------------------------- */

{
  const noAnswer = describeFeedFailure(NO_ANSWER, ONLINE);
  const badStatus = describeFeedFailure(BAD_STATUS, ONLINE);
  const timedOut = describeFeedFailure(TIMED_OUT, ONLINE);

  for (const [label, notice] of [
    ["no-answer", noAnswer],
    ["bad-status", badStatus],
    ["timed-out", timedOut],
  ] as const) {
    equal(`T179 (${label}) the strip is visible`, notice.visible, true);
    equal(`T179 (${label}) the tone is caution, never an error`, notice.tone, "caution");
    check(
      `T179 (${label}) the retry label names what it does`,
      notice.retryLabel.length > 0,
      notice.retryLabel
    );
    check(
      `T179 (${label}) the headline is not the vague 'something went wrong'`,
      !/something went wrong|an error occurred|connection problem/i.test(
        `${notice.headline} ${notice.detail}`
      ),
      notice.headline
    );
  }

  equal("T179 the thrown-fetch cause is named", noAnswer.cause, "no-answer");
  equal("T179 the non-2xx cause is named", badStatus.cause, "bad-status");
  equal("T179 the aborted-by-us cause is named", timedOut.cause, "timed-out");

  /**
   * The card's requirement, as a set: three causes, three `detail`s. Two causes sharing one
   * sentence is how a banner starts lying — §T177's own lesson, reused.
   */
  equal(
    "T179 the three details are three different sentences",
    new Set([noAnswer.detail, badStatus.detail, timedOut.detail]).size,
    3
  );
  equal(
    "T179 ... and so are the three headlines",
    new Set([noAnswer.headline, badStatus.headline, timedOut.headline]).size,
    3
  );

  check(
    "T179 bad-status carries the NUMERIC status in its detail",
    /HTTP 500/.test(badStatus.detail),
    badStatus.detail
  );
  check(
    "T179 timed-out names the timeout's seconds, from the pinned constant",
    new RegExp(`within ${feedTimeoutSeconds()} seconds`).test(timedOut.detail),
    timedOut.detail
  );
  check(
    "T179 no-answer says no HTTP answer arrived, and prints no status",
    /no HTTP answer/i.test(noAnswer.detail) && !/HTTP \d/.test(noAnswer.detail),
    noAnswer.detail
  );
}

/* ---------------------------------------------------------------------------
 * 3. NEVER claim freshness — asserted as a NEGATIVE, and 'offline' belongs to §T177
 * ------------------------------------------------------------------------- */

{
  /**
   * Each of these would make a page that did not load read as a page that did, which is the defect
   * class of §T68/§T93/§T28. `offline` is here for a different reason: that sentence is §T177's,
   * and the two modules must never both claim the same cause.
   */
  const FORBIDDEN = [
    /up[ -]to[ -]date/i,
    /current (prices|listings|data)/i,
    /\bfresh\b/i,
    /\breal[ -]time\b/i,
    /\bsynced\b/i,
    /\boffline\b/i,
  ];
  for (const state of [NO_ANSWER, BAD_STATUS, TIMED_OUT]) {
    const notice = describeFeedFailure(state, ONLINE);
    const words = `${notice.headline} ${notice.detail}`;
    for (const pattern of FORBIDDEN) {
      check(`T179 (${notice.cause}) no forbidden phrase (${pattern})`, !pattern.test(words), words);
    }
    check(
      `T179 (${notice.cause}) says the OPPOSITE: the rows are the last ones fetched`,
      /last ones fetched/i.test(notice.detail),
      notice.detail
    );
    check(
      `T179 (${notice.cause}) and denies they are live prices, in those words`,
      /not live prices/i.test(notice.detail),
      notice.detail
    );
    check(
      `T179 (${notice.cause}) says the retry is manual, only on a press`,
      /only when you press it/i.test(notice.detail),
      notice.detail
    );
  }
}

/* ---------------------------------------------------------------------------
 * 4. it names the REQUEST — never a full URL, never a brand (§T57; §T97's gate)
 * ------------------------------------------------------------------------- */

{
  for (const state of [NO_ANSWER, BAD_STATUS, TIMED_OUT]) {
    const notice = describeFeedFailure(state, ONLINE);
    check(
      `T179 (${notice.cause}) names the endpoint`,
      notice.detail.includes(FEED_ENDPOINT),
      notice.detail
    );
    check(
      `T179 (${notice.cause}) names the query's shape, not a full URL`,
      /with the filters on screen/i.test(notice.detail) && !/https?:\/\//i.test(notice.detail),
      notice.detail
    );
    check(
      `T179 (${notice.cause}) says what still works — the rows stay`,
      /rows already on screen stay/i.test(notice.detail),
      notice.detail
    );
  }
  equal("T179 the endpoint is the route the feed actually calls", FEED_ENDPOINT, "/api/listings");
}

/* ---------------------------------------------------------------------------
 * 5. DEFERENCE — one failure is never two sentences
 * ------------------------------------------------------------------------- */

{
  /**
   * §T177 already owns *"You are offline"* and *"You are online, but the server is not
   * answering"*. When connectivity already explains the failure this strip must be **absent**, so
   * the two banners cannot describe one cause twice. The rule is in the pure module (not in the
   * component) precisely so it can be asserted here.
   */
  equal(
    "T179 the strip defers when the browser reports NO connection (§T177's browser-offline)",
    describeFeedFailure(BAD_STATUS, OFFLINE).visible,
    false
  );
  equal(
    "T179 ... and when a request was caught failing (§T177's requests-failed)",
    describeFeedFailure(BAD_STATUS, SERVER_DOWN).visible,
    false
  );
  equal(
    "T179 ... and a browser that does not report onLine is NOT treated as offline (never claim an",
    describeFeedFailure(BAD_STATUS, { onLine: null, requestsFailing: false }).visible,
    true
  );
  equal(
    "T179 ... so with connectivity fine and a failure recorded the strip IS visible",
    describeFeedFailure(BAD_STATUS, ONLINE).visible,
    true
  );
  /**
   * **The composed answer, end to end** — the card's *"assert the two modules never both claim the
   * same cause"*. Both halves are pure, so this is a fact about the code rather than a hope about
   * the render order: for each §T177 cause, its own banner speaks and this strip is silent.
   */
  for (const [label, connectivity] of [
    ["browser-offline", OFFLINE],
    ["requests-failed", SERVER_DOWN],
  ] as const) {
    const offline = describeOffline(connectivity);
    equal(`T179 (composition, ${label}) §T177's banner IS on screen`, offline.visible, true);
    equal(
      `T179 (composition, ${label}) ... and this strip says nothing, so there is one sentence`,
      describeFeedFailure(TIMED_OUT, connectivity).visible,
      false
    );
    check(
      `T179 (composition, ${label}) ... and only §T177's module uses the word that names it`,
      /offline|server/i.test(`${offline.headline} ${offline.detail}`),
      offline.headline
    );
  }
  /**
   * The inverse, which is the gap this card exists for: connectivity is fine and the feed request
   * failed, so §T177 is silent and this strip is the ONE thing on screen that says so.
   */
  equal("T179 (composition, healthy connectivity) §T177 says nothing", describeOffline(ONLINE).visible, false);
  equal(
    "T179 (composition, healthy connectivity) ... and this strip speaks, which is the measured gap",
    describeFeedFailure(BAD_STATUS, ONLINE).visible,
    true
  );
}

/* ---------------------------------------------------------------------------
 * 6. DISMISSAL — it must not hide a NEW failure, and it must not survive a success
 * ------------------------------------------------------------------------- */

{
  const first = recordFeedFailure(INITIAL_FEED_ERROR_STATE, { cause: "no-answer", status: null });
  equal("T179 a first failure counts as attempt 1", first.attempt, 1);
  equal("T179 ... and it is visible", describeFeedFailure(first, ONLINE).visible, true);

  const dismissed = dismissFeedFailure(first);
  equal("T179 dismissing records the attempt it dismissed", dismissed.dismissedAt, 1);
  equal("T179 ... so that attempt is hidden, for this session", describeFeedFailure(dismissed, ONLINE).visible, false);

  const second = recordFeedFailure(dismissed, { cause: "bad-status", status: 503 });
  equal("T179 a NEW failure rises past the dismissal", second.attempt, 2);
  equal(
    "T179 ... so a dismissed strip can never hide a new failure",
    describeFeedFailure(second, ONLINE).visible,
    true
  );
  check(
    "T179 ... and it is the new cause that is reported, not the old one",
    describeFeedFailure(second, ONLINE).cause === "bad-status",
    String(describeFeedFailure(second, ONLINE).cause)
  );

  const cleared = clearFeedFailure(second);
  equal("T179 a successful answer clears the report entirely", cleared.failure, null);
  equal("T179 ... so nothing is visible", describeFeedFailure(cleared, ONLINE).visible, false);
  equal(
    "T179 ... and the attempt counter does NOT reset, so an old dismissal cannot hide the next failure",
    cleared.attempt,
    2
  );
  equal("T179 ... and the dismissal is forgotten with the condition", cleared.dismissedAt, null);
  equal(
    "T179 ... so the failure after a success shows again from a dismissed state",
    describeFeedFailure(recordFeedFailure(cleared, { cause: "no-answer", status: null }), ONLINE).visible,
    true
  );
}

/* ---------------------------------------------------------------------------
 * 7. THE CLASSIFIER — TimeoutError is a different fact from "no answer"
 * ------------------------------------------------------------------------- */

{
  /**
   * `AbortSignal.timeout()` rejects with a `DOMException` named `TimeoutError`. The two causes must
   * never collapse into one, which is the one thing §T177's card is most explicit about.
   */
  const timeout = new DOMException("signal timed out", "TimeoutError");
  equal("T179 our own timeout is classified as timed-out, not as no-answer", classifyFeedFailure(timeout), "timed-out");
  equal(
    "T179 any other DOMException is no-answer",
    classifyFeedFailure(new DOMException("aborted", "AbortError")),
    "no-answer"
  );
  equal(
    "T179 a TypeError (DNS / refused / CORS) is no-answer",
    classifyFeedFailure(new TypeError("Failed to fetch")),
    "no-answer"
  );
  equal("T179 a thrown string does not crash the classifier", classifyFeedFailure("boom"), "no-answer");
  equal("T179 neither does null", classifyFeedFailure(null), "no-answer");
  check(
    "T179 the timeout is a named constant the suite can pin",
    typeof FEED_REQUEST_TIMEOUT_MS === "number" && FEED_REQUEST_TIMEOUT_MS > 0,
    String(FEED_REQUEST_TIMEOUT_MS)
  );
  equal(
    "T179 ... and its seconds are the same number the sentence prints",
    feedTimeoutSeconds(),
    FEED_REQUEST_TIMEOUT_MS / 1000
  );
}

/* ---------------------------------------------------------------------------
 * 8. The component: no wording of its own, one mount, in the right place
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
const stripRender = stripComments(read("components/FeedErrorStrip.tsx"));
const moduleRender = stripComments(read("utils/feedError.ts"));

check(
  "T179 the strip component exists and is non-trivial",
  stripRender.length > 500,
  `${stripRender.length} chars`
);
check(
  "T179 the component holds NO wording literal — every sentence is the module's",
  !/last ones fetched|not live prices|with the filters on screen|took too long|got no answer|Retry this page|Dismiss for this session/i.test(
    stripRender
  ),
  "the component holds a sentence the test suite does not own"
);
check(
  "T179 ... and it reads the pure rule rather than deciding show/hide itself",
  /describeFeedFailure\b/.test(stripRender) && /from "\.\.\/utils\/feedError"/.test(stripRender),
  "the component re-words the rule instead of importing it"
);
check(
  "T179 the state is one region with a live status, so a screen reader hears the change",
  (stripRender.match(/role="status"/g) ?? []).length === 1 &&
    (stripRender.match(/aria-live="polite"/g) ?? []).length === 1,
  "not exactly one live status region"
);
check(
  "T179 the state is stated in words, not colour alone (§T33)",
  /<p\b/.test(stripRender) && /notice\.headline/.test(stripRender) && /notice\.detail/.test(stripRender),
  "the strip paints a colour and no sentence"
);
check(
  "T179 the amber caution surface is the shared one (§T95/§T126/§T177), never rose",
  /bg-amber-950\/40/.test(stripRender) &&
    /border-amber-600\/40/.test(stripRender) &&
    !/rose-/.test(stripRender),
  "the strip does not use the caution surface the other three banners share"
);
/**
 * **`offline` is §T177's word, and this feature never prints it.** The two modules sit on the same
 * screen; if both said "offline" a reader would be told the same thing twice, and neither sentence
 * would be the one that names what actually failed. Comments are stripped first, because the
 * module's header *discusses* the word (it explains why it is not used) — the assertion is about
 * what reaches the screen, not about what a maintainer reads.
 */
check(
  "T179 neither new file PRINTS the word 'offline' — that sentence belongs to §T177",
  !/\boffline\b/i.test(moduleRender) && !/\boffline\b/i.test(stripRender),
  "one of the new files prints 'offline'"
);
check(
  "T179 App renders exactly one strip",
  (appRender.match(/<FeedErrorStrip\b/g) ?? []).length === 1,
  `${(appRender.match(/<FeedErrorStrip\b/g) ?? []).length} mount(s)`
);

/**
 * **The mount point, pinned by source order**, because that is what decides which branch a
 * component is inside: §T177's banner first (above every destination), then this strip, then the
 * feed toolbar.
 */
{
  const offline = appRender.indexOf("<OfflineBanner");
  const strip = appRender.indexOf("<FeedErrorStrip");
  const feedBranch = appRender.indexOf('{selectedTab === "feed" && (');
  const toolbar = appRender.indexOf("<FilterBar");
  check(
    "T179 the strip is mounted BELOW §T177's banner",
    offline >= 0 && strip > offline,
    `OfflineBanner @${offline}, FeedErrorStrip @${strip}`
  );
  check(
    "T179 ... INSIDE the feed branch, because it names a feed request",
    feedBranch >= 0 && strip > feedBranch,
    `feed branch @${feedBranch}, strip @${strip}`
  );
  check(
    "T179 ... and ABOVE the feed toolbar, so the greyed page-size select has its explanation above it",
    toolbar >= 0 && strip < toolbar,
    `strip @${strip}, FilterBar @${toolbar}`
  );
}

/**
 * **One call site, and it is the existing one.** The retry must re-issue the SAME request rather
 * than growing a second fetch, a second retry loop or a second `useEffect`.
 */
{
  const feedRequests = appRender.match(/`\$\{API_BASE\}\/api\/listings\?/g) ?? [];
  equal("T179 exactly ONE place builds the feed request", feedRequests.length, 1);
  check(
    "T179 the retry calls the existing syncListingsFromBackend with the page-turn arguments",
    /syncListingsFromBackend\(selectedBrand, \{ page: feedPage, append: false \}\)/.test(appRender),
    "the retry handler does not re-issue the same request"
  );
  check(
    "T179 the feed request carries AbortSignal.timeout, with the duration from the module",
    /signal: AbortSignal\.timeout\(FEED_REQUEST_TIMEOUT_MS\)/.test(appRender),
    "the feed request still has no timeout, or carries a second literal duration"
  );
  check(
    "T179 ... and the non-2xx answer now has an `else` that records bad-status with the number",
    /recordFeedFailure\(prev, \{ cause: "bad-status", status: res\.status \}\)/.test(appRender),
    "the `if (res.ok)` still has no `else`"
  );
  check(
    "T179 the catch records a classified cause instead of only console.error",
    /recordFeedFailure\(prev, \{ cause: classifyFeedFailure\(err\), status: null \}\)/.test(appRender),
    "a thrown request still reaches only the console"
  );
  check(
    "T179 a successful answer clears the report",
    /clearFeedFailure\(prev\)/.test(appRender),
    "the strip would stay on screen after a successful retry"
  );
  /**
   * **No timer, and that is the whole "nothing automatic" rule.** `App.tsx` already owns six timer
   * calls that predate this card (a search debounce, an age tick, an undo timeout, a scan poll and
   * its backoff sleeps) — measured **6 with comments stripped on `main` @ `f0cfe36`, and 6 here**,
   * so the number is pinned at the parent's value: a seventh would be an automatic retry.
   */
  check(
    "T179 the feature's own files add no timer of any kind",
    !/setInterval|setTimeout/.test(moduleRender) && !/setInterval|setTimeout/.test(stripRender),
    "the module or the strip schedules something"
  );
  equal(
    "T179 the number of timers in App.tsx is the six the parent already had, so nothing new is scheduled",
    (appRender.match(/setInterval|setTimeout/g) ?? []).length,
    6
  );
}

/* ---------------------------------------------------------------------------
 * 9. THE REFUSAL — no offline capability, and none sneaked in behind a retry
 * ------------------------------------------------------------------------- */

{
  /**
   * The card's hard boundary, asserted as absence. §T177 refused offline mode for two measured
   * reasons (37 current-on-arrival endpoints, cross-origin images) and this card does not reopen
   * it: a retry is a press, never a queue. A later edit that added a service worker, a cache or an
   * `indexedDB` store in either new file would be that capability wearing this card's name.
   */
  for (const [name, source] of [
    ["feedError.ts", moduleRender],
    ["FeedErrorStrip.tsx", stripRender],
  ] as const) {
    check(
      `T179 (refusal) ${name} mentions no service worker / cache / indexedDB`,
      !/serviceWorker|caches\.open\(|indexedDB\.open\(/i.test(source),
      `${name} reaches for a storage layer`
    );
    check(
      `T179 (refusal) ${name} schedules nothing, so nothing retries by itself`,
      !/setInterval|setTimeout|backoff/i.test(source),
      `${name} adds a timer or a backoff`
    );
    check(
      `T179 (refusal) ${name} persists nothing`,
      !/localStorage|sessionStorage|document\.cookie/.test(source),
      `${name} writes a storage key`
    );
  }
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nfeedError: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} feedError assertion(s) failed`);
}

console.log(`feedError: ${checks} checks passed`);