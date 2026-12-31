/**
 * The words for *"you are offline"* (TASKS.md §T177).
 *
 * **Why this module exists at all, and why it is only words.** The owner, 2026-12-25:
 * *"yea, don't do offline mode, just have warning say it's offline?"* So this card adds a
 * **warning** and deliberately adds NO offline capability: there is no service worker, no cache,
 * no stored response and no queued write anywhere in this repo. Every request still goes to the
 * server and every failure is still a failure — the app only stops being *silent* about it.
 *
 * That refusal is the substance of the card, so it is recorded here where the next reader will
 * meet it rather than only in the backlog:
 *
 *  - **37 API endpoints, all current-on-arrival.** This repo's recent history is cards that fixed
 *    a plausible-but-wrong number (§T68 an age read as local time, §T93 a count naming a different
 *    set than it wrote, §T28 a denominator that did not divide the rows served). A cached listing
 *    served as current is that same defect class — an offline feed would print stale prices as
 *    today's, which is exactly what §T57 forbids in words.
 *  - **The images are cross-origin** (`static.mercdn.net`, `cdn2.2ndstreet.jp`,
 *    `ec.bazzstore.com`, `searchanise-ef84.kxcdn.com`, `cdn.shopify.com`), so a service worker
 *    could not cache them without CORS: "offline mode" would paint a grid of broken tiles. An app
 *    that looks broken is worse than one that says "you are offline".
 *  - **A warning cannot lie.** `navigator.onLine` is a real browser signal; it is also famously
 *    approximate (it reports the interface, not reachability), which is why there are **two**
 *    causes below and not one.
 *
 * **Why the sentence lives here and not in the component.** §T126's rule, reused: a banner is a
 * placing component over a pure rule, so the rule and the thing on screen cannot drift. The words
 * are pinned by `connectivity.test.ts` in the `check` gate; `OfflineBanner.tsx` only places them.
 *
 * **What this module reads, and what it deliberately does not.** It takes booleans and returns
 * prose. It never touches `navigator`, `window`, `fetch`, `localStorage` or a clock — the `check`
 * gate runs it under plain `tsx`, where those do not exist (§T53's split rule).
 */

/**
 * The **two distinct causes**, kept distinct because they are different facts.
 *
 * - `browser-offline` — `navigator.onLine === false`. The browser reports the *interface* is down.
 * - `requests-failed` — the browser says it is online, but a request was caught failing. The
 *   interface is up and something past it is not answering (a dead backend, a DNS failure, a
 *   proxy); `navigator.onLine` would say "online" for anyone in that state.
 *
 * Conflating them is how a banner starts lying: telling a reader with a live network that they are
 * "offline" sends them to their Wi-Fi settings, and telling a reader with no network that "the
 * server is down" sends them to the server. Two facts, two sentences.
 */
export type ConnectivityCause = "browser-offline" | "requests-failed";

/**
 * How loud the banner is. `caution` is the only tone this card has, and it is amber on screen —
 * never rose — because nothing is broken: the app is working, it just cannot reach the server, and
 * it says so. The type exists so the component reads the tone from here rather than deciding it a
 * second time.
 */
export type ConnectivityTone = "caution";

export interface ConnectivityNotice {
  /** On screen or not. The component renders nothing when this is false. */
  visible: boolean;
  /** Which fact produced the sentence; `null` when there is nothing to say. */
  cause: ConnectivityCause | null;
  /** One line, plain: it says *offline*, or it says the browser is online and requests fail. */
  headline: string;
  /** What still works, what does not, and no claim of freshness anywhere. */
  detail: string;
  /** The module's tone decision, read by the component. */
  tone: ConnectivityTone;
}

/**
 * What the app knows at the moment it asks.
 *
 * `onLine` is `boolean | null` on purpose: `null` is *"the browser did not say"*, and a browser
 * that did not say must not be reported as offline. Claiming a state you did not observe is the
 * defect class this whole card is about.
 */
export interface ConnectivityState {
  /** `navigator.onLine`, or `null` when the browser does not expose it. */
  onLine: boolean | null;
  /** A request that had been started ended in a caught failure, and none has succeeded since. */
  requestsFailing: boolean;
}

/** Before the initial read: nothing observed, nothing claimed. */
export const INITIAL_CONNECTIVITY: ConnectivityState = { onLine: null, requestsFailing: false };

/**
 * The four facts the app can observe. **Events, not a timer** — the card's rule.
 *
 * - `offline` / `online` — the browser's own `online`/`offline` events.
 * - `request-failed` / `request-succeeded` — a request the app had *started* has finished, and the
 *   outcome was a caught error / a successful answer. App supplies these from state it already
 *   holds (`backendStatus`), so this card observes the request path without editing it: no retry,
 *   no queue, no "sync when back online" anywhere.
 */
export type ConnectivityEvent = "offline" | "online" | "request-failed" | "request-succeeded";

/**
 * Fold one observation into the state.
 *
 * Two rules, each of them a sentence in the banner:
 *
 * 1. **`offline` is the browser's report and it wins.** `request-failed` while already offline is
 *    the expected consequence of being offline, not a second problem, so the flag is left as it is
 *    and the *offline* sentence is chosen by `describeOffline()`.
 * 2. **`online` invalidates the failure inference.** The browser now reports a connection, and the
 *    failure we recorded may well have been that very outage. The app does not retry on its own
 *    (deliberately), so nothing here can re-derive the outcome; keeping a stale "requests are
 *    failing" after the network came back would be the banner telling the reader about a state
 *    nobody has observed since. The flag returns the moment a request actually fails again.
 *
 * `request-succeeded` is the app's own clear: a reply from the server is direct evidence that the
 * server is reachable, so a warning about it must go.
 */
export function nextConnectivity(
  state: ConnectivityState,
  event: ConnectivityEvent
): ConnectivityState {
  switch (event) {
    case "offline":
      return { onLine: false, requestsFailing: state.requestsFailing };
    case "online":
      return { onLine: true, requestsFailing: false };
    case "request-failed":
      // Never turn "the browser did not answer" into "you are online": only the `online` event
      // moves `onLine` to true.
      return { onLine: state.onLine, requestsFailing: true };
    case "request-succeeded":
      return { onLine: state.onLine, requestsFailing: false };
    default:
      return state;
  }
}

/**
 * The **request half**, as one pure decision — and the one rule this card got wrong first.
 *
 * The app already maintains `backendStatus.connected` from its own `/api/stats` probe, so the
 * honest second cause is readable from state the app has. But reading `connected` alone cannot
 * tell two very different situations apart:
 *
 *  - **nothing has been asked yet** (the initialiser's `connected: false`), where a warning would
 *    fire on every single page load; and
 *  - **a probe ran and failed** — the browser may still say "online" while DNS, a proxy or a dead
 *    backend is the problem, and this is exactly the reader the second sentence is for.
 *
 * Both end at `connected: false`, so the caller must pass how many probes have **completed**. The
 * first cut of this card watched `backendStatus.checking` as "a probe is in flight" instead, and a
 * measured browser run found the hole: when the server is gone, `checking: true` and the failure
 * land in the SAME React batch, so the intermediate state never renders and the warning never
 * appears — the one case it exists for. A counter cannot be swallowed by a batch, which is why the
 * decision now takes it as an input and is pinned by the suite.
 *
 * @returns the event to fold in, or `null` when there is nothing to infer yet / a newer probe is
 *          still running (the previous answer stands rather than flapping).
 */
export function inferRequestOutcome(input: {
  completedProbes: number;
  checking: boolean;
  connected: boolean;
}): ConnectivityEvent | null {
  if (input.completedProbes <= 0) return null; // nothing observed: a load is not a failure
  if (input.checking) return null; // a newer probe is in flight; its answer supersedes this one
  return input.connected ? "request-succeeded" : "request-failed";
}

/**
 * The browser surface this module subscribes to, **passed in rather than reached for**.
 *
 * That is what keeps the module runnable under plain `tsx` (§T53's split rule) and what lets the
 * suite drive a real offline→online transition with a fake, instead of grepping for the word
 * `addEventListener` in a component.
 */
export interface ConnectivityTarget {
  navigator?: { onLine?: boolean };
  addEventListener: (type: "online" | "offline", listener: () => void) => void;
  removeEventListener: (type: "online" | "offline", listener: () => void) => void;
}

/**
 * Watch the browser's connectivity signal. Returns the unsubscribe.
 *
 * Fires `onChange` **once immediately** with the initial `navigator.onLine` read — that read is the
 * reason a reader who was already offline when the page loaded sees the banner without an event
 * ever firing — and then once per `online`/`offline` event. No timer: the events are the signal,
 * and a poll would be a second, disagreeing source (the card's rule).
 */
export function subscribeConnectivity(
  target: ConnectivityTarget,
  onChange: (state: ConnectivityState) => void
): () => void {
  // `current` is the module's own copy, so the two listeners cannot drift apart when React
  // batches an update and the caller's state has not re-rendered yet.
  let current: ConnectivityState = {
    onLine: typeof target.navigator?.onLine === "boolean" ? target.navigator.onLine : null,
    requestsFailing: false,
  };
  const publish = (next: ConnectivityState) => {
    current = next;
    onChange(next);
  };
  // The immediate read, as one publication rather than a second code path.
  publish(current);

  const onOffline = () => publish(nextConnectivity(current, "offline"));
  const onOnline = () => publish(nextConnectivity(current, "online"));
  target.addEventListener("offline", onOffline);
  target.addEventListener("online", onOnline);

  return () => {
    target.removeEventListener("offline", onOffline);
    target.removeEventListener("online", onOnline);
  };
}

/** The nothing-to-say answer, so `visible: false` always arrives with empty strings. */
const QUIET: ConnectivityNotice = {
  visible: false,
  cause: null,
  headline: "",
  detail: "",
  tone: "caution",
};

/**
 * The sentence that is true in **both** causes, kept as one constant so the two cannot drift into
 * one claiming more than the other. It is the answer to the reader's next question — *"can I still
 * browse?"* — and its last clause is the card's hardest requirement: **never claim freshness.**
 * The rows on screen are the last ones fetched, and it says so in those words.
 */
const STILL_ON_SCREEN =
  "The rows already on screen stay visible, but they are the last ones fetched — not live prices.";

/** What a request cannot do while the server is unreachable, said once for both causes. */
const WRITES_WAIT =
  "New pages, a scan, and anything that writes (seen, watchlist, notifier settings) are not " +
  "reaching the server.";

/**
 * Decide what the banner says, or that it says nothing.
 *
 * The order is the card's: **the browser's own report wins**, because it is a fact about this
 * machine, while a failed request is an inference about something past it. A reader who is offline
 * *and* whose last request failed gets the offline sentence — it is the one that tells them what to
 * check, and the failed request is the expected consequence of it rather than a second problem.
 */
export function describeOffline(input: ConnectivityState): ConnectivityNotice {
  const { onLine, requestsFailing } = input;

  // Only an explicit `false` is evidence. `null`/`undefined` is "not reported", never "offline" —
  // a banner that claims a state the browser never reported is the defect this card exists for.
  if (onLine === false) {
    return {
      visible: true,
      cause: "browser-offline",
      headline: "You are offline",
      detail: `${STILL_ON_SCREEN} ${WRITES_WAIT} The browser reports no connection.`,
      tone: "caution",
    };
  }

  if (requestsFailing) {
    return {
      visible: true,
      cause: "requests-failed",
      headline: "You are online, but the server is not answering",
      detail:
        `${STILL_ON_SCREEN} The last request was caught failing, so the server is unreachable ` +
        `even though the browser reports a connection. ${WRITES_WAIT}`,
      tone: "caution",
    };
  }

  return QUIET;
}