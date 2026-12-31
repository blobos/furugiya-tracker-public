/**
 * The words for *"this page of listings did not load"* (TASKS.md §T179).
 *
 * **Why this module exists at all, and why it is only words.** §T177 shipped a banner that says
 * *why* the page is not responding — "You are offline", or "You are online, but the server is not
 * answering" — and deliberately does **not** say *what* failed. Three measured gaps remained on
 * `main` @ `4dc6898`, and all three were silent:
 *
 *  1. a failed `/api/listings` reached `console.error` and nothing else
 *     (`syncListingsFromBackend()`'s `catch` returned `false`);
 *  2. a non-2xx answer never reached that `catch` at all, because `if (res.ok) { … }` had **no**
 *     `else`; and
 *  3. the feed fetch carried **no timeout**, so a backend that accepted the connection and then
 *     stalled left the reader waiting with nothing on screen saying anything.
 *
 * This card adds a **report and one manual retry** — and still **no offline capability**: no
 * service worker, no cache, no queue, no "sync when back online", no automatic retry. Every request
 * still goes to the server and a failure is still a failure; the page only stops being silent about
 * it. That refusal is §T177's and this card does not reopen it.
 *
 * **Why the sentence lives here and not in the component.** §T95/§T126/§T177's rule, reused: a
 * banner is a placing component over a pure rule, so the rule and the thing on screen cannot drift.
 * Every word below is pinned by `feedError.test.ts` in the `check` gate; `FeedErrorStrip.tsx` only
 * places it.
 *
 * **What this module reads, and what it deliberately does not.** It takes facts and returns prose.
 * It never touches `navigator`, `window`, `fetch`, `localStorage` or a clock — the `check` gate runs
 * it under plain `tsx`, where those do not exist (§T53's split rule).
 */

/** The request this card is about. Named in the sentence; never a full URL (§T57). */
export const FEED_ENDPOINT = "/api/listings";

/**
 * How long the feed request is given before it is aborted — **the one duration**, exported so the
 * suite can pin it and the sentence can name it instead of hardcoding a second number.
 *
 * 12 s, not §T177's 2 s probe budget: `/api/stats` is a cheap read whose answer only colours a
 * banner, while `/api/listings` serves up to 600 rows over a fair union, so a slow-but-working
 * backend is a normal thing here. A timeout shorter than a real page turn would invent failures;
 * one much longer would leave a reader staring at a greyed page-size select.
 */
export const FEED_REQUEST_TIMEOUT_MS = 12_000;

/** The same duration in seconds, for the sentence: `12`. */
export function feedTimeoutSeconds(): number {
  return Math.round(FEED_REQUEST_TIMEOUT_MS / 1000);
}

/**
 * The **three distinct causes**, kept distinct because they are different facts.
 *
 * - `no-answer` — the fetch threw (DNS, refused, CORS, a proxy). **No HTTP status exists.**
 * - `bad-status` — an answer arrived and it was not 2xx. The detail must carry the numeric status.
 * - `timed-out` — the request was aborted by *our own* `AbortSignal.timeout()`.
 *
 * `AbortSignal.timeout` raises a `DOMException` whose `name` is `TimeoutError`; §T177's card is
 * explicit that conflating two causes is how a banner starts lying, so `timed-out` is **not**
 * folded into `no-answer`: "the server never answered" and "we stopped waiting after 12 s" are
 * different facts, and only the second tells the reader the backend is probably still there.
 */
export type FeedFailureCause = "no-answer" | "bad-status" | "timed-out";

/** One failed attempt, as observed at the one place the request is built. */
export interface FeedFailure {
  cause: FeedFailureCause;
  /** The HTTP status for `bad-status`; `null` when no answer arrived at all. */
  status: number | null;
}

/**
 * Everything the strip needs, in one object, so `App` cannot half-update it: the failure, a
 * **monotonic attempt counter**, and the attempt the reader dismissed.
 *
 * The counter is the answer to the card's *"a dismissed strip must not hide a NEW failure"*. A
 * boolean `dismissed` would hide every later failure for the session — the class of defect that
 * makes a banner untrustworthy (§T57). A dismissal is therefore recorded **against one attempt**,
 * and `attempt` only ever rises, so dismiss-then-fail-again shows again while dismiss-and-nothing-
 * else stays quiet.
 */
export interface FeedErrorState {
  /** The last observed failure, or `null` after a successful answer. */
  failure: FeedFailure | null;
  /** How many failures have been recorded. Monotonic: it is never reset to 0. */
  attempt: number;
  /** The value of `attempt` at the moment the reader dismissed the strip, or `null`. */
  dismissedAt: number | null;
}

/** Before anything has failed: nothing observed, nothing claimed. */
export const INITIAL_FEED_ERROR_STATE: FeedErrorState = {
  failure: null,
  attempt: 0,
  dismissedAt: null,
};

/**
 * Record one failed attempt. The dismissal is **kept** and the counter rises past it, so the strip
 * appears again for a new failure without the reader having to reload.
 */
export function recordFeedFailure(state: FeedErrorState, failure: FeedFailure): FeedErrorState {
  return { failure, attempt: state.attempt + 1, dismissedAt: state.dismissedAt };
}

/**
 * A successful answer is authoritative: the condition is over, so the sentence goes **and** the
 * dismissal is forgotten (there is nothing left to dismiss). The counter deliberately does not
 * reset — restarting it would let a dismissal recorded before the success hide the next failure.
 */
export function clearFeedFailure(state: FeedErrorState): FeedErrorState {
  return { failure: null, attempt: state.attempt, dismissedAt: null };
}

/** Dismiss the CURRENT attempt only. A later failure has a higher `attempt`, so it still shows. */
export function dismissFeedFailure(state: FeedErrorState): FeedErrorState {
  return { ...state, dismissedAt: state.attempt };
}

/**
 * Classify a thrown error — **the one place** `TimeoutError` is told apart from everything else.
 *
 * `AbortSignal.timeout()` rejects with a `DOMException` named `TimeoutError`. Anything else (a
 * `TypeError` from DNS/CORS/refused, a proxy's reset) is `no-answer`: no HTTP status exists, so
 * claiming one would be an invented number (§T22).
 */
export function classifyFeedFailure(error: unknown): FeedFailureCause {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "TimeoutError" ? "timed-out" : "no-answer";
}

/**
 * How loud the strip is. `caution` is the only tone this card has, and it is amber on screen —
 * never rose — because nothing is broken: one page did not load, the app is fine, and it says so.
 */
export type FeedErrorTone = "caution";

export interface FeedErrorNotice {
  /** On screen or not. The component renders nothing when this is false. */
  visible: boolean;
  /** Which fact produced the sentence; `null` when there is nothing to say. */
  cause: FeedFailureCause | null;
  /** One line, plain: it names the failed request, not "something went wrong". */
  headline: string;
  /** What happened, what still works, and that the retry is manual. No claim of freshness. */
  detail: string;
  /** The module's tone decision, read by the component. */
  tone: FeedErrorTone;
  /** The retry button's own label, so the component holds no wording literal. */
  retryLabel: string;
}

/** The three labels and the four ids the component renders, owned here so nothing is worded twice. */
export const FEED_RETRY_LABEL = "Retry this page";
/** What the retry button says while a request is already in flight (it is disabled then). */
export const FEED_RETRYING_LABEL = "Retrying…";
export const FEED_DISMISS_LABEL = "Dismiss the feed warning for this session";
export const FEED_DISMISS_TITLE =
  "Dismiss for this session — it returns if this page fails again, and on reload";
export const FEED_STRIP_ID = "feed-error-strip";
export const FEED_STRIP_DETAIL_ID = "feed-error-strip-detail";
export const FEED_RETRY_ID = "btn-feed-error-retry";
export const FEED_DISMISS_ID = "btn-dismiss-feed-error";

/** The nothing-to-say answer, so `visible: false` always arrives with empty strings. */
const QUIET: FeedErrorNotice = {
  visible: false,
  cause: null,
  headline: "",
  detail: "",
  tone: "caution",
  retryLabel: "",
};

/**
 * The sentence that is true in **all three** causes, kept as one constant so they cannot drift into
 * one claiming more than another. Its job is the reader's next question — *"are the rows I am
 * looking at still any good?"* — and its last clause is the card's hardest requirement: **never
 * claim freshness.** The rows on screen are the last ones fetched, and it says so in those words.
 */
const ROWS_STAY =
  "The rows already on screen stay, but they are the last ones fetched — not live prices.";

/**
 * What the button does, said once for all three causes. The card's rule is *one manual retry and
 * nothing automatic*, so this is where a reader learns that nothing happens by itself.
 */
const RETRY_IS_MANUAL = "Retry sends the same request again, once, and only when you press it.";

/** The query's shape, in words — never a full URL, and never a brand name (§T97's gate). */
const REQUEST_IN_WORDS = `${FEED_ENDPOINT} for this page, with the filters on screen`;

/**
 * Decide what the strip says, or that it says nothing.
 *
 * **The deference rule, which is what keeps two banners from saying one thing twice.** §T177's
 * banner is already on screen on every destination and its two causes are *"the browser reports no
 * connection"* and *"a request was caught failing"*. This strip is about **one** failed request on
 * **one** page, so when connectivity already explains the failure the strip says nothing: the
 * reader gets §T177's sentence, not two. That is why `connectivity` is an input to this rule rather
 * than a condition inside the component — the composition is pinned by the suite.
 *
 * Dismissal is the second input-level rule: `dismissedAt === attempt` means *"this exact failure was
 * dismissed"*, and any later failure has a higher `attempt`, so it shows again.
 */
export function describeFeedFailure(
  state: FeedErrorState,
  connectivity: { onLine: boolean | null; requestsFailing: boolean }
): FeedErrorNotice {
  const { failure, attempt, dismissedAt } = state;
  if (failure === null) return QUIET;
  // §T177 already has a sentence for this: either the browser reports no connection, or a request
  // was caught failing. Two sentences about one cause is how a reader learns to ignore both.
  if (connectivity.onLine === false || connectivity.requestsFailing) return QUIET;
  if (dismissedAt === attempt) return QUIET;

  const retryLabel = FEED_RETRY_LABEL;
  const timeout = feedTimeoutSeconds();

  if (failure.cause === "bad-status") {
    const statusWords =
      typeof failure.status === "number" ? `HTTP ${failure.status}` : "an error status";
    return {
      visible: true,
      cause: "bad-status",
      headline: "The server answered this page of listings with an error",
      detail:
        `The request was ${REQUEST_IN_WORDS} and the answer was ${statusWords}, so this page was ` +
        `not loaded. ${ROWS_STAY} ${RETRY_IS_MANUAL}`,
      tone: "caution",
      retryLabel,
    };
  }

  if (failure.cause === "timed-out") {
    return {
      visible: true,
      cause: "timed-out",
      headline: "This page of listings took too long to answer",
      detail:
        `The request was ${REQUEST_IN_WORDS} and it had not answered within ${timeout} seconds, so ` +
        `it was stopped. ${ROWS_STAY} ${RETRY_IS_MANUAL}`,
      tone: "caution",
      retryLabel,
    };
  }

  return {
    visible: true,
    cause: "no-answer",
    headline: "This page of listings got no answer",
    detail:
      `The request was ${REQUEST_IN_WORDS} and nothing came back — no HTTP answer at all. ` +
      `${ROWS_STAY} ${RETRY_IS_MANUAL}`,
    tone: "caution",
    retryLabel,
  };
}