/**
 * Offline assertions for the scan path's error handling (TASKS.md §T84).
 *
 * Same shape as `scanStatus.test.ts` / `seenAction.test.ts` — pure data in, pure data out,
 * no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/scanRequest.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as the card's gate.
 *
 * **The failing-first proof.** `scanRequest.ts` does not exist on the parent commit, so this
 * suite cannot even be imported (`Cannot find module './scanRequest'`) — that is the red state.
 * What it pins, in one sentence each:
 *
 * 1. Every network read in the scan path yields a **tag** and never throws. The symptom it
 *    answers is the 2026-11-20 report *"Pressing scan made the page white and i had to refresh
 *    it to see the ui again"*: a body that is not JSON (a proxy's HTML error page, a 502 with
 *    no body, a container restarting mid-poll) reached `await res.json()` and threw.
 * 2. Nothing the backend can send during a scan can reach a render-phase throw. The real blank
 *    page is a **render** exception with no error boundary, so the defensive parse is only half
 *    the fix: `sanitiseScanStatusPayload()` must hand the mapper a shape that cannot make
 *    `mapScanStatus()` / `ScanBanner` throw on it.
 * 3. A failed scan request **says which** thing failed (unreachable / busy / bad response /
 *    refused), and a poll that ran out of time says so out loud instead of reporting
 *    "Completed".
 */
import {
  describeFailedCheck,
  describeScanStart,
  isScanStatusPayload,
  isTrustworthyStatus,
  parseJsonResponse,
  parseScanResponse,
  SANITISED_STATUS,
  SCAN_POLL_INTERVAL_MS,
  SCAN_START_BAD_RESPONSE,
  SCAN_START_REFUSED,
  SCAN_START_UNREACHABLE,
  SCAN_STATUS_UNREACHABLE,
  sanitiseScanStatusPayload,
  scanApiUrl,
  scanPollBackoffMs,
  scanPollGivenUp,
} from "./scanRequest";
import { mapScanStatus } from "./scanStatus";

let checks = 0;
const failuresLabel: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failuresLabel.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

/** A `Response`-like object. The module only reads `ok`, `status` and `text()`. */
const reply = (status: number, text: string, ok = status >= 200 && status < 300) => ({
  ok,
  status,
  text: async () => text,
});

/** A body whose `text()` rejects — a connection dropped mid-read. */
const brokenBody = (status = 200) => ({
  ok: true,
  status,
  text: async () => {
    throw new TypeError("network error");
  },
});

/** A `fetch` that rejects — the backend is not running at all. */
const offlineFetch = async (): Promise<never> => {
  throw new TypeError("Failed to fetch");
};

// ---------------------------------------------------------------------------
// (1) Every answer is a tag. Nothing throws out of the parse.
// ---------------------------------------------------------------------------

{
  // An HTML error page (a proxy, a reverse proxy in front of a stopped container).
  const html = await parseJsonResponse(
    reply(200, "<!doctype html><html><body>502 Bad Gateway</body></html>")
  );
  equal("an HTML body is unparseable, not an exception", html.kind, "unparseable");
  check("...and it keeps the status it arrived with", html.kind === "unparseable" && html.status === 200);
  check(
    "...and says what it saw, so a log line is diagnosable",
    html.kind === "unparseable" && /doctype html/i.test(html.excerpt),
    html.kind === "unparseable" ? html.excerpt : ""
  );

  // A 500 that DOES carry JSON: readable, HTTP failure.
  const failed = await parseJsonResponse(reply(500, JSON.stringify({ detail: "boom" })));
  equal("a 500 with JSON is http-error", failed.kind, "http-error");
  equal(
    "...and the body is available to say why",
    failed.kind === "http-error" ? failed.body : null,
    { detail: "boom" }
  );

  // A 502 with an empty body (the container was restarting).
  const empty = await parseJsonResponse(reply(502, ""));
  equal("a 502 with no body is http-error, never a throw", empty.kind, "http-error");

  // 204: `ok`, but there is no body to parse at all. It is `unparseable` (nothing was read),
  // not `ok`, because the scan path always needs a body and `null` is not one.
  const noContent = await parseJsonResponse(reply(204, ""));
  equal("a 204 is unparseable, because no body was read", noContent.kind, "unparseable");

  // A dropped connection while reading the body.
  const broken = await parseJsonResponse(brokenBody());
  equal("a body read that rejects is unparseable", broken.kind, "unparseable");

  // The happy path.
  const ok = await parseJsonResponse(reply(200, JSON.stringify({ status: "started" })));
  equal("a 200 with JSON is ok", ok.kind, "ok");
  equal("...and the body is parsed", ok.kind === "ok" ? ok.body : null, { status: "started" });

  // JSON that is not an object (`null`) is still `ok` — the caller decides whether that
  // shape is acceptable for its endpoint.
  const nullBody = await parseJsonResponse(reply(200, "null"));
  equal("a JSON null body is ok (the caller validates the shape)", nullBody.kind, "ok");
}

// ---------------------------------------------------------------------------
// (2) The start request: one tagged result per outcome, never a throw
// ---------------------------------------------------------------------------

{
  // `fetch` itself rejecting: the backend is not running.
  const unreachable = await parseScanResponse(() => offlineFetch());
  equal("fetch rejecting is `unreachable`", unreachable.kind, "unreachable");
  check(
    "...and the message names the backend, keeping the existing wording",
    /Backend not reachable \(start python_app\)/.test(unreachable.message),
    unreachable.message
  );
  const unreachableDetail = unreachable.kind === "unreachable" ? unreachable.detail : "";
  check("...and carries the real cause", /Failed to fetch/.test(unreachableDetail), unreachableDetail);

  // 200 / started — the only shape that may fall through to polling.
  const started = await parseScanResponse(async () =>
    reply(200, JSON.stringify({ status: "started" }))
  );
  equal("200 + {status:started} is `started`", started.kind, "started");

  // 409 / busy — an expected, non-error answer.
  const conflict = await parseScanResponse(async () =>
    reply(409, JSON.stringify({ status: "busy", message: "a scan is running" }))
  );
  equal("409 is `busy`", conflict.kind, "busy");
  const busyBody = await parseScanResponse(async () =>
    reply(200, JSON.stringify({ status: "busy" }))
  );
  equal("200 + {status:busy} is also `busy`", busyBody.kind, "busy");

  // Everything else that is readable but not "started" — say what the backend said.
  const refused = await parseScanResponse(async () =>
    reply(503, JSON.stringify({ message: "no chromium display" }))
  );
  equal("another readable answer is `refused`", refused.kind, "refused");
  equal("...and the backend's own sentence is the message", refused.message, "no chromium display");

  const refusedNoMessage = await parseScanResponse(async () => reply(500, JSON.stringify({})));
  check(
    "...and with no message it still names the HTTP status",
    /HTTP 500/.test(refusedNoMessage.message),
    refusedNoMessage.message
  );

  // The three the card names explicitly: an HTML body, a 500 with JSON, a 502 empty.
  const html = await parseScanResponse(async () =>
    reply(200, "<html><body>Gateway</body></html>")
  );
  equal("an HTML 200 is `bad-response`", html.kind, "bad-response");
  check(
    "...and the message says the answer was unreadable, not that the backend is down",
    /could not be read/.test(html.message) && /html/i.test(html.message),
    html.message
  );

  const empty502 = await parseScanResponse(async () => reply(502, ""));
  equal("a 502 with an empty body is `bad-response`", empty502.kind, "bad-response");
  check("...and names the status", /502/.test(empty502.message), empty502.message);

  // A 200 with an unexpected status word is readable but not a start.
  const weird = await parseScanResponse(async () =>
    reply(200, JSON.stringify({ status: "queued" }))
  );
  equal("200 with an unknown status is `refused`", weird.kind, "refused");
  check("...naming the status word", /queued/.test(weird.message), weird.message);
}

// ---------------------------------------------------------------------------
// (3) The start messages name what failed, and the strings are distinct
// ---------------------------------------------------------------------------

{
  check(
    "unreachable keeps the existing specific string",
    /start python_app/.test(SCAN_START_UNREACHABLE),
    SCAN_START_UNREACHABLE
  );
  check(
    "busy says the scan is already running",
    /already running/i.test(SCAN_START_REFUSED.busy),
    SCAN_START_REFUSED.busy
  );
  check(
    "bad-response says the answer could not be read",
    /could not be read/i.test(SCAN_START_BAD_RESPONSE),
    SCAN_START_BAD_RESPONSE
  );
  check(
    "refused says the backend refused it",
    /refused/i.test(SCAN_START_REFUSED.refused),
    SCAN_START_REFUSED.refused
  );

  const all = new Set([
    SCAN_START_UNREACHABLE,
    SCAN_START_REFUSED.busy,
    SCAN_START_REFUSED.refused,
    SCAN_START_BAD_RESPONSE,
  ]);
  equal("the four failure sentences are all different", all.size, 4);

  equal(
    "a busy answer gets the busy sentence",
    describeScanStart({ kind: "busy", message: SCAN_START_REFUSED.busy, }),
    SCAN_START_REFUSED.busy
  );
  equal(
    "a started answer asks for no message",
    describeScanStart({ kind: "started", message: "" }),
    ""
  );
  const unreachableText = describeScanStart({
    kind: "unreachable",
    message: SCAN_START_UNREACHABLE,
    detail: "Failed to fetch",
  });
  check("an unreachable answer carries the cause", /Failed to fetch/.test(unreachableText), unreachableText);
  check("...and the specific sentence", /start python_app/.test(unreachableText), unreachableText);
}

// ---------------------------------------------------------------------------
// (4) The poll: the same reader, and one of its outcomes is "status unknown"
// ---------------------------------------------------------------------------

{
  const running = await parseJsonResponse(
    reply(200, JSON.stringify({ is_running: true, progress: { status: "running" } }))
  );
  equal("a running status is `ok`", running.kind, "ok");
  check("...and is a usable payload", running.kind === "ok" && isScanStatusPayload(running.body));

  // THE 2026-11-20 report: the container restarts mid-poll and the next read is HTML. On the
  // parent commit this threw from `res.json()`; here it is a tag the loop can act on.
  const htmlTick = await parseJsonResponse(reply(200, "<html>upstream connect error</html>"));
  equal("an HTML tick is `unparseable` (not an exception)", htmlTick.kind, "unparseable");
  check(
    "the sentence the banner shows for that tick says it is still polling",
    /still polling/i.test(SCAN_STATUS_UNREACHABLE),
    SCAN_STATUS_UNREACHABLE
  );

  const array = await parseJsonResponse(reply(200, "[1,2,3]"));
  check(
    "an array body is not a status payload",
    !isScanStatusPayload(array.kind === "ok" ? array.body : null)
  );
  check("a string body is not a status payload", !isScanStatusPayload("nope"));
  check("a null body is not a status payload", !isScanStatusPayload(null));
  check("code=404 is not a real answer", !isTrustworthyStatus({ code: 404 }));
  check("code=0 from a fetch rejection is not a real answer", !isTrustworthyStatus({ code: 0 }));
  check("code=undefined is not a real answer", !isTrustworthyStatus(undefined));
  check("code=200 is a real answer", isTrustworthyStatus({ code: 200 }));
}

// ---------------------------------------------------------------------------
// (5) Sanitising: nothing the backend sends can make the banner throw
// ---------------------------------------------------------------------------

{
  // The measured crash: `progress: null` + `platforms: [{platform: "mercari"}]` reaches
  // `resolvePlatformScanStates`, whose `.filter()` on a non-array throws inside the *state
  // updater* — during render — with no boundary above it, so React unmounts the tree and the
  // page goes white. This is the reported symptom, reproduced through the real mapper.
  const sanitised = sanitiseScanStatusPayload({
    is_running: false,
    progress: null,
    platforms: [{ platform: "mercari" }],
    last_pull: null,
  });
  let threw = false;
  try {
    mapScanStatus(sanitised, 0, []);
  } catch {
    threw = true;
  }
  check("a status payload with progress:null does not throw through mapScanStatus", !threw);

  // A `platforms` entry that is `null`/a string/number, not an object.
  const junkPlatforms = sanitiseScanStatusPayload({
    platforms: [null, "mercari", 7, { platform: "kindal", listings: "lots" }],
  });
  let junkThrew = false;
  try {
    mapScanStatus(junkPlatforms, 0, []);
  } catch {
    junkThrew = true;
  }
  check("junk entries in `platforms` do not throw through mapScanStatus", !junkThrew);
  equal("...and every non-object entry is dropped", junkPlatforms.platforms?.length, 1);
  equal("...and the one real row survives", junkPlatforms.platforms?.[0]?.platform, "kindal");
}

{
  // `progress` as a string / array / number / boolean.
  (["running", [1, 2], 42, true] as unknown[]).forEach((value) => {
    const safe = sanitiseScanStatusPayload({ progress: value, platforms: [] });
    equal(`progress:${JSON.stringify(value)} becomes no progress`, safe.progress, null);
  });

  // `progress` as an object but with junk inside: the strings that reach the banner.
  const inside = sanitiseScanStatusPayload({
    progress: {
      status: 42 as unknown as string,
      scanned: "many" as unknown as number,
      total: "lots" as unknown as number,
      new: null,
      drops: {} as unknown as number,
      blocked: "3" as unknown as number,
      awaiting_captcha: "solve me" as unknown as null,
      blocked_targets: "none" as unknown as [],
    },
  });
  check("a numeric `status` is not a string", typeof inside.progress?.status === "string");
  check("a non-numeric `scanned` is dropped", inside.progress?.scanned === undefined);
  check("a non-numeric `blocked` is dropped", inside.progress?.blocked === undefined);
  equal("a string `awaiting_captcha` becomes null", inside.progress?.awaiting_captcha, null);
  equal(
    "a string `blocked_targets` becomes an array",
    Array.isArray(inside.progress?.blocked_targets),
    true
  );
  let insideThrew = false;
  try {
    mapScanStatus(inside, 0, []);
  } catch {
    insideThrew = true;
  }
  check("junk inside `progress` does not throw through mapScanStatus", !insideThrew);
}

{
  // `is_running` must stay a boolean: the mapper mirrors it into `isScanning`, which gates the
  // Scan button. A truthy non-boolean would leave the button disabled for ever.
  equal(
    "a string is_running becomes false",
    sanitiseScanStatusPayload({ is_running: "yes" }).is_running,
    false
  );
  equal("a numeric is_running becomes false", sanitiseScanStatusPayload({ is_running: 1 }).is_running, false);
  equal("a real is_running survives", sanitiseScanStatusPayload({ is_running: true }).is_running, true);
  equal(
    "a missing is_running is false, which resets the Scan button",
    sanitiseScanStatusPayload({}).is_running,
    false
  );

  // Non-objects at the top level.
  equal("null sanitises to the unknown payload", sanitiseScanStatusPayload(null), SANITISED_STATUS);
  equal("a string sanitises to the unknown payload", sanitiseScanStatusPayload("html"), SANITISED_STATUS);
  equal("an array sanitises to the unknown payload", sanitiseScanStatusPayload([1]), SANITISED_STATUS);

  // The unknown payload must be safe to map, and must NOT claim a scan is running.
  let unknownThrew = false;
  try {
    mapScanStatus(SANITISED_STATUS, 0, []);
  } catch {
    unknownThrew = true;
  }
  check("the unknown payload maps without throwing", !unknownThrew);
  equal(
    "the unknown payload does not claim a running scan",
    mapScanStatus(SANITISED_STATUS, 0, []).isScanning,
    false
  );
}

{
  // `last_pull` junk: the banner reads `by_platform` per platform and `server_now` as text.
  const pull = sanitiseScanStatusPayload({
    last_pull: {
      server_now: 12 as unknown as string,
      source: "scan_runs",
      global: "nope",
      by_platform: { mercari: { age_seconds: "old", stale: "yes", finished_at: 5 } },
    },
  });
  check("a numeric server_now is dropped", typeof pull.last_pull?.server_now !== "number");
  equal("a string global entry becomes null", pull.last_pull?.global, null);
  equal(
    "a non-numeric age_seconds is null, not a fake number",
    pull.last_pull?.by_platform?.mercari?.age_seconds,
    null
  );
  equal("a string stale flag is false, not truthy", pull.last_pull?.by_platform?.mercari?.stale, false);
  equal("a numeric finished_at is dropped", pull.last_pull?.by_platform?.mercari?.finished_at, "");
  let pullThrew = false;
  try {
    mapScanStatus(pull, 0, []);
  } catch {
    pullThrew = true;
  }
  check("a junk last_pull does not throw through mapScanStatus", !pullThrew);
}

// ---------------------------------------------------------------------------
// (6) The poll's deadline is visible, and the backoff is bounded
// ---------------------------------------------------------------------------

{
  equal("the poll interval is still 1.5 s", SCAN_POLL_INTERVAL_MS, 1500);
  equal("no failures -> no backoff", scanPollBackoffMs(0), SCAN_POLL_INTERVAL_MS);
  equal("one failure -> the base interval", scanPollBackoffMs(1), SCAN_POLL_INTERVAL_MS);
  equal("two failures -> double", scanPollBackoffMs(2), SCAN_POLL_INTERVAL_MS * 2);
  equal("many failures are capped at 8 ticks", scanPollBackoffMs(99), SCAN_POLL_INTERVAL_MS * 8);
  check("a NaN failure count is not a negative wait", scanPollBackoffMs(Number.NaN) >= SCAN_POLL_INTERVAL_MS);

  const deadline = Date.now() - 1;
  const givenUp = scanPollGivenUp(deadline, Date.now());
  check("past the deadline the poll says it gave up, in words", /gave up/i.test(givenUp), givenUp);
  check("...and tells the user the scan may still be running", /may still be running/i.test(givenUp), givenUp);
  check("...and how to get back to it", /refresh/i.test(givenUp), givenUp);
  equal("before the deadline it says nothing", scanPollGivenUp(deadline + 1_000_000, Date.now()), "");
}

// ---------------------------------------------------------------------------
// (7) The URLs the scan path reads
// ---------------------------------------------------------------------------

{
  equal("the base scan URL", scanApiUrl("", "/api/scan"), "/api/scan");
  equal(
    "a configured base is kept",
    scanApiUrl("http://localhost:8080", "/api/scan/status"),
    "http://localhost:8080/api/scan/status"
  );
}

// ---------------------------------------------------------------------------
// (8) Every failure surfaces something: no silent message
// ---------------------------------------------------------------------------

{
  const messages = [
    SCAN_START_UNREACHABLE,
    SCAN_START_REFUSED.busy,
    SCAN_START_REFUSED.refused,
    SCAN_START_BAD_RESPONSE,
    SCAN_STATUS_UNREACHABLE,
  ];
  const blank = messages.filter((m) => !m || !m.trim());
  equal("no user-facing scan message is blank", blank.length, 0);

  const failed = describeFailedCheck("POST /api/scan", "network error");
  check("a logged failure carries the request it failed", /POST \/api\/scan/.test(failed), failed);
  check("...and the cause", /network error/.test(failed), failed);
  equal("a non-Error rejection is still readable", describeFailedCheck("poll", 42), "[scan] poll failed: 42");
}

// ---------------------------------------------------------------------------

if (failuresLabel.length > 0) {
  console.error(`\nscanRequest: ${failuresLabel.length} of ${checks} checks FAILED`);
  failuresLabel.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failuresLabel.length} scanRequest assertion(s) failed`);
}

console.log(`scanRequest: ${checks} checks passed`);