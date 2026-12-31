/**
 * Everything in the scan path that can fail, as a **tag** instead of a throw (TASKS.md §T84).
 *
 * ## What actually blanked the page on 2026-11-20
 *
 * The report was *"Pressing scan made the page white and i had to refresh it to see the ui
 * again"*, and the first diagnosis blamed `await res.json()` on a non-JSON body. **That is not
 * the cause.** Every network read in `handleTriggerScan` already sits inside a `try/catch`, and
 * the poll's read is inside its own; a `SyntaxError` from `res.json()` was caught and swallowed.
 *
 * The blank page was a **render** error, measured in Chromium against the built bundle:
 *
 *   `src/App.tsx:1411` — `setScanProgress({ isScanning: true, currentPlatform: ..., })`
 *   replaces the whole object and **omits `platforms`**. So for the rest of the scan
 *   `progress.platforms` is `undefined`, and `ScanBanner` passes it to
 *   `ScanCoverageStrip` → `useMemo(() => sortPlatformScanStates(states), [states])`,
 *   where `[...states]` throws `TypeError: states is not iterable`.
 *
 * That throw happens *during render*, and React 19 has no error boundary in this app, so it
 * unmounts the whole tree: `#root` went from 2,221 characters of text to 0, and a page error
 * `n is not iterable` was the only trace. Pressing Scan is the only trigger, which is why the
 * symptom is attached to that button rather than to a backend response.
 *
 * ## So this module does three jobs
 *
 * 1. **Totality at the network edge** (§T84 acceptance a). `parseJsonResponse()` reads
 *    `res.ok` + a body that may not be JSON, and returns a tag. No reader in the scan path can
 *    throw, so an HTML error page, a 502 with no body and a dropped connection are *answers* —
 *    "status unknown" — rather than exceptions.
 * 2. **Totality at the render edge.** `sanitiseScanStatusPayload()` is the shape gate: whatever
 *    `/api/scan/status` says, what reaches `mapScanStatus()` is a well-formed payload, so no
 *    response the backend can produce turns into a render throw. `SANITISED_STATUS` is the
 *    "unknown" payload and is safe to map.
 * 3. **Words for every failure** (§T84 acceptance c, d, e). The four start failures say which
 *    thing failed; the poll's deadline exhaustion says it gave up and what to do. Nothing here
 *    is a silent `catch` — see `describeFailedCheck()` for the log prefix.
 *
 * No DOM, no `fetch` global, no dependency: the suite is `scanRequest.test.ts`.
 */
import type {
  BlockedTarget,
  LastPullPayload,
  PendingCaptcha,
  PlatformScanStatus,
  ScanStatusPayload,
  ScanStatusProgress,
} from "../types";

/* ===========================================================================
 * 1. Reading a response without throwing
 * =========================================================================*/

/** The subset of `Response` this module reads — so a test can pass a plain object. */
export interface ResponseLike {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}

/**
 * A `fetch` that may reject, as a thunk so it is *inside* the guarded call.
 *
 * `parseScanResponse(postScan)` rather than `parseScanResponse(fetch(...))`: an argument would
 * have already run (and already thrown) before the function was entered.
 */
export type FetchThunk = () => Promise<ResponseLike>;

/** Every answer the scan path can get, tagged. Nothing here is an exception. */
export type ParsedResponse =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "http-error"; status: number; body: unknown }
  | { kind: "unparseable"; status: number; excerpt: string };

/** How much of an unreadable body a log line keeps. Enough to recognise an HTML page. */
const EXCERPT_LIMIT = 160;

/** `"<html>…"` -> a one-line excerpt, so a log says *what* arrived, not just "bad". */
const excerptOf = (text: string): string =>
  text.replace(/\s+/g, " ").trim().slice(0, EXCERPT_LIMIT);

/** `err.message` for an `Error`, `String(err)` otherwise. Never throws on a weird rejection. */
export const messageOf = (err: unknown): string => {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Read a response: `ok` / `http-error` / `unparseable`, always.
 *
 * - `res.ok === false` → `http-error`, keeping the parsed body when there is one (the backend's
 *   `{"message": …}` is the useful part) or `null` when there is not (a 502 from a proxy).
 * - `res.ok === true` but the body is not JSON (an HTML page, an empty 204, a truncated
 *   stream) → `unparseable`, with an excerpt for the log.
 * - `text()` itself rejecting (the connection dropped mid-read) → `unparseable`.
 *
 * A `200` carrying the JSON literal `null` is `ok`. The *endpoint* decides whether that shape
 * is acceptable; this function only claims to have read it.
 */
export async function parseJsonResponse(res: ResponseLike): Promise<ParsedResponse> {
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    // A dropped connection is not "wrong JSON", but it is the same answer for the caller:
    // nothing usable arrived.
    return {
      kind: "unparseable",
      status: res.status,
      excerpt: `(body read failed: ${messageOf(err)})`,
    };
  }

  let body: unknown = null;
  let parsed = false;
  if (text.trim() !== "") {
    try {
      body = JSON.parse(text);
      parsed = true;
    } catch {
      // Not JSON. Deliberately not an exception — see the module docstring.
      parsed = false;
    }
  }

  if (!res.ok) {
    // A body-less failure (502, 504, an empty 500) still has to be an answer.
    return { kind: "http-error", status: res.status, body: parsed ? body : null };
  }
  if (!parsed) {
    return {
      kind: "unparseable",
      status: res.status,
      excerpt: excerptOf(text) || "(empty body)",
    };
  }
  return { kind: "ok", status: res.status, body };
}

/* ===========================================================================
 * 2. POST /api/scan — the four outcomes, one of which may start a poll
 * =========================================================================*/

/** `started` is the *only* outcome that may fall through to polling. */
export type ScanStartResult =
  | { kind: "started"; message: "" }
  | { kind: "busy"; message: string }
  | { kind: "refused"; message: string }
  | { kind: "bad-response"; message: string }
  | { kind: "unreachable"; message: string; detail: string };

/**
 * `Backend not reachable (start python_app)` is kept verbatim from the pre-§T84 code: it is the
 * one sentence a user of this app already knows, and it names the remedy.
 */
export const SCAN_START_UNREACHABLE = "Backend not reachable (start python_app)";

/** The ways a *reachable* backend can decline to start a scan, in words. */
export const SCAN_START_REFUSED = {
  busy: "Backend: scan already running.",
  refused: "Backend refused the scan.",
} as const;

/** The answer arrived but could not be read — an HTML proxy page, a 502, a truncated body. */
export const SCAN_START_BAD_RESPONSE = "Backend answered, but the reply could not be read";

/**
 * Start a scan, tagged, with `fetch` running *inside* the guarded call.
 *
 * A `TypeError: Failed to fetch` (the backend is not running) is the `unreachable` tag, not a
 * rejection the caller has to remember to catch.
 *
 * The mapping is the one the pre-§T84 code implied but never stated:
 * 409 **or** `{status:"busy"}` → `busy`; `200` **and** `{status:"started"}` → `started`; any
 * other readable answer → `refused` (carrying the backend's own `message` when it sent one,
 * else the status); an unreadable or failed answer → `bad-response`.
 */
export async function parseScanResponse(fetchScan: FetchThunk): Promise<ScanStartResult> {
  let res: ResponseLike;
  try {
    res = await fetchScan();
  } catch (err) {
    return { kind: "unreachable", message: SCAN_START_UNREACHABLE, detail: messageOf(err) };
  }

  const parsed = await parseJsonResponse(res);

  // Nothing usable arrived: an HTML proxy page, a dropped stream, or a failed status with no
  // body at all (a 502 from a restarting container). All three are the same answer to the user.
  const unreadable =
    parsed.kind === "unparseable" || (parsed.kind === "http-error" && parsed.body === null);
  if (unreadable) {
    const detail = parsed.kind === "unparseable" ? `: ${parsed.excerpt}` : " with no body";
    return {
      kind: "bad-response",
      message: `${SCAN_START_BAD_RESPONSE} (HTTP ${parsed.status}${detail})`,
    };
  }

  const body = isRecord(parsed.body) ? parsed.body : null;
  const status = typeof body?.status === "string" ? body.status : "";
  const backendMessage = typeof body?.message === "string" ? body.message.trim() : "";

  // Busy is a *successful* answer to "is a scan already going?", and it arrives as 409 or as a
  // 200 body. Both mean the same thing to the user.
  if (parsed.status === 409 || status === "busy") {
    return { kind: "busy", message: SCAN_START_REFUSED.busy };
  }
  if (parsed.status === 200 && status === "started") {
    return { kind: "started", message: "" };
  }

  // Readable, but not a start. Say what the backend said; when it said nothing usable, name
  // the status *word* it sent (a `queued` is a different surprise from a bare HTTP 500).
  const reason =
    backendMessage ||
    (status
      ? `${SCAN_START_REFUSED.refused} (status "${status}")`
      : `${SCAN_START_REFUSED.refused} (HTTP ${parsed.status})`);
  return { kind: "refused", message: reason };
}

/**
 * The single sentence for a start outcome; `started` asks for none.
 *
 * `unreachable` appends the underlying cause, because "Backend not reachable" plus
 * `Failed to fetch` and that plus `net::ERR_NAME_NOT_RESOLVED` are different problems.
 */
export function describeScanStart(result: ScanStartResult): string {
  if (result.kind === "started") return "";
  if (result.kind === "unreachable") {
    return result.detail ? `${result.message} — ${result.detail}` : result.message;
  }
  return result.message;
}

/**
 * The one log line for a scan-path failure — never a bare `catch {}`.
 *
 * Every prefix is `[scan]`, so one `grep` in the browser console finds the scan's story among
 * the feed's. Returning the string (rather than logging here) is what lets a test assert the
 * wording; the call sites pass it to `console.warn`.
 */
export function describeFailedCheck(what: string, cause: unknown): string {
  return `[scan] ${what} failed: ${messageOf(cause)}`;
}

/* ===========================================================================
 * 3. The polling loop
 * =========================================================================*/

/** The 1.5 s tick the loop has always used, unchanged (§T84 is error handling only). */
export const SCAN_POLL_INTERVAL_MS = 1500;

/** What the banner says while a poll tick could not be read. A state, not a crash. */
export const SCAN_STATUS_UNREACHABLE =
  "Backend not reachable — still polling (the scan may still be running)";

/** Is this a payload the banner can be fed at all? An object, not an array or a scalar. */
export function isScanStatusPayload(value: unknown): value is ScanStatusPayload {
  return isRecord(value);
}

/** A status read that arrived, rather than a tick that failed. */
export interface StatusObservation {
  code?: number;
}

/**
 * Did the status read actually answer?
 *
 * `code 0` is what a rejected `fetch` turns into when a caller reads `res.status` off a failed
 * response; `undefined` is a tick that never happened. Neither may be treated as "the backend
 * said the scan is idle", which would end the poll and re-enable the button while the backend
 * is still sweeping.
 */
export function isTrustworthyStatus(observation: StatusObservation | undefined): boolean {
  const code = observation?.code;
  return typeof code === "number" && code >= 200 && code < 300;
}

/**
 * How long to wait before the next tick, given how many reads in a row have failed.
 *
 * A backend that is down for a minute should not be asked 40 times: the wait doubles per
 * consecutive failure and stops at 8 ticks (12 s). The *first* tick after a success is always
 * the plain 1.5 s, so a healthy scan's progress bar moves exactly as fast as before.
 */
export function scanPollBackoffMs(consecutiveFailures: number): number {
  const failures =
    typeof consecutiveFailures === "number" && Number.isFinite(consecutiveFailures)
      ? Math.max(0, Math.floor(consecutiveFailures))
      : 0;
  const doublings = Math.min(Math.max(failures - 1, 0), 3);
  return SCAN_POLL_INTERVAL_MS * Math.pow(2, doublings);
}

/**
 * What the banner says when the poll ran out of time — and it must say **something**
 * (§T84 acceptance d). The old loop answered `"Completed"` unconditionally, so a scan that had
 * not finished was reported as finished.
 *
 * Empty string means "the deadline has not passed"; the caller only has to check one thing.
 */
export function scanPollGivenUp(deadlineMs: number, nowMs: number): string {
  if (nowMs < deadlineMs) return "";
  return (
    "Scan poll gave up after 3 h — the scan may still be running on the backend. " +
    "Press Refresh to pull whatever it has stored so far."
  );
}

/* ===========================================================================
 * 4. The shape gate — what /api/scan/status is allowed to reach the banner as
 * =========================================================================*/

/**
 * The payload the banner is fed when the backend said nothing usable.
 *
 * `is_running: false` is deliberate: "we do not know" must never leave the Scan button
 * disabled forever (§T84 acceptance c). Every array is present and `progress` is `null`, which
 * is the shape `mapScanStatus()` already handles, so this payload maps without throwing.
 */
export const SANITISED_STATUS: ScanStatusPayload = deepFreeze({
  is_running: false,
  progress: null,
  platforms: [],
  last_pull: null,
  disabled_platforms: [],
});

/** A shallow-freeze deep enough for a constant payload nobody may mutate. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value as Record<string, unknown>).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** A finite number, or `undefined`. Rejects `"3"`, `NaN`, `Infinity`. */
const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** A string, or `undefined`. */
const asText = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/**
 * Keep only the rows of `value` that look like a `PlatformScanStatus`.
 *
 * **This is the function that would have prevented the 2026-11-20 blank page**: the banner
 * sorts and iterates this array during render, so a non-array (`"mercari"`, `{}`) or an array
 * of `null`s is a render throw. Here they are dropped, and a missing/non-array `platforms`
 * becomes `undefined`, which `resolvePlatformScanStates()` already reads as "the server does
 * not report this" — the §T22 rule — rather than as `[]`, which would *empty* the coverage
 * strip and claim the server looked and found nothing.
 */
function platformRows(value: unknown): PlatformScanStatus[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((row): row is PlatformScanStatus => {
    if (!isRecord(row)) return false;
    // A row with no usable id is dropped: `resolvePlatformScanStates()` filters these anyway,
    // and `sortPlatformScanStates()` would call `.localeCompare()` on `undefined`.
    return typeof row.platform === "string" && row.platform.trim() !== "";
  }) as PlatformScanStatus[];
}

/** A skippable target, or `undefined` if it has no platform/url to name. */
function blockedTarget(value: unknown): BlockedTarget | undefined {
  if (!isRecord(value)) return undefined;
  const platform = asText(value.platform);
  const url = asText(value.url);
  if (!platform || platform.trim() === "") return undefined;
  return {
    platform,
    url: url ?? "",
    reason: asText(value.reason),
  } as BlockedTarget;
}

/** A pending CAPTCHA, or `null` when the shape cannot be rendered. */
function pendingCaptcha(value: unknown): PendingCaptcha | null {
  if (!isRecord(value)) return null;
  const token = asText(value.token);
  if (!token) return null;
  return {
    token,
    platform: asText(value.platform) ?? "",
    url: asText(value.url) ?? "",
    // The banner renders an `<a href>` from `challenge_url || url`; a non-string here would
    // be a React prop-type surprise, not a crash, but there is no reason to pass it on.
    challenge_url: asText(value.challenge_url) ?? "",
    created_at: asText(value.created_at) ?? "",
  };
}

/** One `progress` object, or `null`. Only `status` is load-bearing for the banner's words. */
function statusProgress(value: unknown): ScanStatusProgress | null {
  if (!isRecord(value)) return null;
  // Always an array: `countBlockedByPlatform()` does `(blockedTargets ?? []).forEach`, so a
  // non-array here is the other way the mapper throws (measured: `blocked_targets` as an
  // object raised `forEach is not a function`).
  const blockedTargets = Array.isArray(value.blocked_targets)
    ? value.blocked_targets.map(blockedTarget).filter((t): t is BlockedTarget => !!t)
    : [];
  return {
    // `mapScanStatus()` compares `prog.status === "running"` and friends; a non-string there
    // reads as "idle" and would print the raw value in the banner line.
    status: asText(value.status) ?? "unknown",
    scanned: finiteNumber(value.scanned),
    total: finiteNumber(value.total),
    new: finiteNumber(value.new),
    drops: finiteNumber(value.drops),
    blocked: finiteNumber(value.blocked),
    awaiting_captcha: pendingCaptcha(value.awaiting_captcha),
    blocked_targets: blockedTargets,
    started_at: asText(value.started_at),
  };
}

/** One `scan_runs` row as the banner reads it. `age_seconds: null` is "we do not know". */
function lastPullEntry(value: unknown): LastPullPayload["global"] {
  if (!isRecord(value)) return null;
  return {
    finished_at: asText(value.finished_at) ?? "",
    started_at: asText(value.started_at) ?? null,
    platform: asText(value.platform) ?? null,
    status: asText(value.status) ?? null,
    total_found: finiteNumber(value.total_found) ?? 0,
    new_items: finiteNumber(value.new_items) ?? 0,
    // `null`, never `0`: the age label must not print "just now" for an unreadable stamp.
    age_seconds: finiteNumber(value.age_seconds) ?? null,
    // A non-boolean must not be truthy, or a stale pull would flag itself at random.
    stale: value.stale === true,
  };
}

/** The `last_pull` object, or `null`. `by_platform` is rebuilt entry by entry. */
function lastPull(value: unknown): LastPullPayload | null {
  if (!isRecord(value)) return null;
  const byPlatform: Record<string, NonNullable<LastPullPayload["global"]>> = {};
  if (isRecord(value.by_platform)) {
    Object.entries(value.by_platform).forEach(([platform, entry]) => {
      const safe = lastPullEntry(entry);
      if (safe && platform.trim() !== "") byPlatform[platform] = safe;
    });
  }
  return {
    server_now: asText(value.server_now) ?? "",
    source: asText(value.source) ?? "unknown",
    stale_after_seconds: finiteNumber(value.stale_after_seconds),
    global: lastPullEntry(value.global),
    by_platform: byPlatform,
    error: asText(value.error),
  };
}

/**
 * The shape gate for `GET /api/scan/status`: **always** returns something the banner can
 * render, whatever arrived.
 *
 * This is the render-side half of §T84. The network-side half (`parseJsonResponse`) stops a
 * non-JSON body from throwing; this stops a *well-formed JSON body with a wrong shape* from
 * doing the same, and it is the class the measured blank page came from: `progress.platforms`
 * was `undefined` for a whole scan, and the coverage strip's `useMemo` did `[...states]`.
 *
 * Rules, all deliberately conservative:
 * - a non-object (null, a string, an array) → `SANITISED_STATUS`, which claims nothing;
 * - `platforms` non-array → `undefined` (§T22: absent means "not reported", and `[]` would
 *   mean "reported, and empty");
 * - `progress` non-object → `null`, the shape `mapScanStatus()` already handles;
 * - `is_running` → a real boolean, and a non-boolean is `false`, so the Scan button can never
 *   be stuck (§T84 acceptance c);
 * - `last_pull` is rebuilt so `age_seconds: null`/`stale: false` hold for junk input.
 */
export function sanitiseScanStatusPayload(raw: unknown): ScanStatusPayload {
  if (!isRecord(raw)) return SANITISED_STATUS;
  return {
    is_running: raw.is_running === true,
    progress: statusProgress(raw.progress),
    platforms: platformRows(raw.platforms),
    last_pull: lastPull(raw.last_pull),
    captcha_policy: typeof raw.captcha_policy === "boolean" ? raw.captcha_policy : undefined,
    vnc_url: asText(raw.vnc_url),
    display: asText(raw.display),
    disabled_platforms: Array.isArray(raw.disabled_platforms)
      ? raw.disabled_platforms.filter((p): p is string => typeof p === "string")
      : undefined,
  };
}

/* ===========================================================================
 * 5. The URLs the scan path reads
 * =========================================================================*/

/**
 * `API_BASE + path`, with the empty-base case kept honest.
 *
 * `VITE_API_BASE` is empty in the image on purpose (every call is relative), and the scan path
 * used to spell `${BASE}/api/scan` by hand in three places.
 */
export function scanApiUrl(base: string, path: string): string {
  return `${base ?? ""}${path}`;
}