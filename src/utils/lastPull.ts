/**
 * "When did the last pull finish, and how long ago was that?" (TASKS.md §T68)
 *
 * The header used to answer this from the **browser**: `setLastPulledAt(new Date())` stamped
 * the moment the page noticed a UI-triggered scan had stopped, and the fallback parsed the
 * stored text `2026-11-10 09:34:00` with `new Date(...)` — a string with no timezone marker,
 * which the JS spec reads as **local**. On this box (UTC+08:00) that turned a two-hour-old
 * pull into a ten-hour-old one: a plausible, wrong number, which is worse than no number.
 *
 * So the server answers it (`database.get_last_pull()` in `python_app/database.py`) and this
 * module is the only thing allowed to word the answer. Three rules it enforces:
 *
 * 1. **The stamp is UTC, the label is local.** `parseStoredUtc()` tags the naive text `Z`
 *    before the browser ever sees a `Date`, so the offset is applied exactly once.
 * 2. **An unknown age says "age unknown"**, never "just now" — the same rule as §T57's rate
 *    age, because an unreadable timestamp is precisely the input a broken writer produces.
 * 3. **Staleness is the server's verdict, not ours.** `stale` arrives on the entry
 *    (26 h there); this module only renders it, so two tabs cannot disagree about one row.
 *
 * No DOM, no fetch, no dependency — `npm run test:utils` pins it (`lastPull.test.ts`).
 *
 * ## §T146 — the chip prints an AGE, and the exact time becomes its other face
 *
 * The owner, 2026-12-14: *"Reduce last pull to x hours ago instead of exact date."* … *"For
 * desktop resolution have the last pull time toggle between hours ago and exact time on click.
 * Make that button/pill inconspicuous."*
 *
 * So `chip` is the **age** (`2 hours ago`) — the stamp it used to print first is not deleted, it
 * is the *other* face: `lastPullChipText(sentence, true)` returns the exact `Tue 10 Nov, 09:34`,
 * and `lastPullChipFaces()` says whether there is a second face at all. **No new age formatter was
 * written**: `ageLabel` already carried exactly the words the owner asked for (§T68), and the
 * formatting still happens in one place — `formatPullAge()`.
 *
 * ## §T154 — the click-to-swap toggle is REPLACED by a stored preference
 *
 * §T146 shipped a press-to-swap toggle on the chip, desktop-only. The owner (2026-12-14):
 * *"combine the scan listing and last pulled and add to options whether it was last pulled
 * since time or actual time"* and *"Both mobile mode and desktop should be in the title to
 * the right side"*. So the choice is now a **stored preference in Options**
 * (`utils/lastPullDisplay.ts`, key `fi_last_pull_display`), applied at **both** widths, and
 * the time rides inside the Scan button's label (`scanButtonLabel(...)`). The chip press and
 * its width rule had ONE reader — the chip — so they are deleted here rather than left as
 * dead exports (§T126's rule). The two
 * faces themselves (`chip` = age, `stamp` = exact) are unchanged; only who picks between
 * them moved, from component state to the preference.
 */

/** One `scan_runs` row as `/api/scan/status` reports it (§T68). */
export interface LastPullEntry {
  /** Naive UTC text, `'YYYY-MM-DD HH:MM:SS'` — the column's storage shape (§T26). */
  finished_at: string;
  started_at: string | null;
  platform: string | null;
  status: string | null;
  total_found: number;
  new_items: number;
  /** Seconds since `finished_at`, measured by the **server**; `null` if unreadable. */
  age_seconds: number | null;
  /** `age_seconds` past the server's threshold (26 h). Unknown is never called stale. */
  stale: boolean;
}

/** The `last_pull` object of `GET /api/scan/status`. */
export interface LastPullPayload {
  /** The server's clock when it measured the age, same naive-UTC shape. */
  server_now: string;
  /** `scan_runs` normally; `unavailable` when the table could not be read. */
  source: string;
  stale_after_seconds?: number;
  global: LastPullEntry | null;
  by_platform: Record<string, LastPullEntry>;
  error?: string;
}

/**
 * Parse the stored naive-UTC text into a real instant, or `null`.
 *
 * `'2026-11-10 09:34:00'` has no offset, so `new Date()` would read it as local time. The
 * `Z` appended below is the whole fix; an ISO string that *does* carry an offset is left
 * alone, because re-tagging it would shift a correctly written row.
 */
export function parseStoredUtc(text: string | null | undefined): Date | null {
  const value = (text || "").trim();
  if (!value) return null;
  const iso = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
  const parsed = new Date(iso);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/** `1 second`, `2 minutes` — the unit word agrees with the number. */
function plural(count: number, unit: string): string {
  const rounded = Math.round(count);
  return `${rounded} ${unit}${rounded === 1 ? "" : "s"}`;
}

/**
 * The age in words: `just now`, `30 seconds ago`, `1 minute ago`, `2 hours ago`, `3 days ago`.
 *
 * `null`/`undefined`/negative/NaN means the age is **unknown**, and the label says so —
 * printing `just now` for a timestamp nobody could read is the defect this card removes.
 * The seconds tier exists because this label sits next to a *daily* pull: the first minute
 * after one is the only time "seconds" is the true answer, but rounding 30 s to "just now"
 * forever would hide a clock that has stopped.
 */
export function formatPullAge(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !isFinite(seconds) || seconds < 0) {
    return "age unknown";
  }
  const whole = Math.floor(seconds);
  if (whole < 10) return "just now";
  if (whole < 60) return `${plural(whole, "second")} ago`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  return `${plural(Math.floor(hours / 24), "day")} ago`;
}

/**
 * `'Tue 10 Nov, 09:34'` — the stored UTC instant, rendered in the viewer's timezone.
 *
 * `timeZone` is exposed so a test can prove the conversion with one example instead of
 * depending on the machine's zone (acceptance (d)): `'2026-11-10 09:34:00'` under
 * `Asia/Hong_Kong` must read `Tue 10 Nov, 17:34`, not `09:34`.
 *
 * Unreadable input returns `''` rather than a plausible-looking string — the caller decides
 * what "we do not know" looks like.
 */
export function formatPullStamp(
  text: string | null | undefined,
  options: { timeZone?: string } = {}
): string {
  const date = parseStoredUtc(text);
  if (!date) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: options.timeZone,
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}, ${part("hour")}:${part("minute")}`;
}

/**
 * The server's `age_seconds`, advanced to *now* by the client's own clock.
 *
 * The age in the payload is a snapshot; the banner ticks every 30 s. Advancing from
 * `server_now` keeps the browser's absolute clock out of the answer — only the *elapsed*
 * time between the fetch and this render is used, so a laptop whose clock is a day off still
 * shows a truthful `2 hours ago`.
 *
 * Returns `null` when either half is unreadable: unknown stays unknown.
 */
export function advanceAge(
  serverNow: string | null | undefined,
  ageSeconds: number | null | undefined,
  nowMs: number
): number | null {
  if (ageSeconds === null || ageSeconds === undefined || !isFinite(ageSeconds)) return null;
  const measured = parseStoredUtc(serverNow);
  if (!measured) return null;
  const elapsed = Math.floor((nowMs - measured.getTime()) / 1000);
  return Math.max(0, Math.floor(ageSeconds) + (isFinite(elapsed) ? elapsed : 0));
}

/** The one sentence the header prints, plus what it may claim about staleness. */
export interface LastPullSentence {
  /** `Last pull: Tue 10 Nov, 09:34 (2 days ago)` — or the honest absence of one. */
  text: string;
  /** The day and time alone (`Tue 10 Nov, 09:34`); `''` when the stamp is unreadable. */
  stamp: string;
  /** The age alone (`2 days ago`), for a chip that prints it separately; `''` if unknown. */
  ageLabel: string;
  /**
   * What a compact chip prints: **the age alone** (`2 hours ago`), or `never` / `unknown`.
   *
   * §T146 changed this from `Tue 10 Nov, 09:34 · 2 days ago` to the age on its own — the owner:
   * *"Reduce last pull to x hours ago instead of exact date."* The stamp is not lost: it is
   * `stamp` above, and on a desktop the chip toggles to it (`lastPullChipText()`). Wording lives
   * here, not in two components, so the banner and the header cannot drift apart.
   */
  chip: string;
  /** The server's verdict for this row — never re-derived here. */
  stale: boolean;
  /** Why it is flagged, in words; `''` when it is not. */
  staleNote: string;
  /** False when there is no finished pull or the history could not be read. */
  known: boolean;
}

/**
 * Word the `last_pull` payload for the feed header (acceptance (a) and (c)).
 *
 * Three states, said out loud rather than collapsed:
 *
 * - a finished pull → `Last pull: Tue 10 Nov, 09:34 (2 days ago)`;
 * - no finished pull ever → `Last pull: never — no pull has finished yet`;
 * - the table could not be read → `Last pull: unknown — scan history unreadable`.
 *
 * A stale pull adds `staleNote`, because §T33's rule applies here too: a state that matters
 * must be readable in words, not inferred from a colour.
 *
 * **The `chip` is the age, not the stamp** (§T146). `text` keeps both halves for the `title`, and
 * `stamp` keeps the exact time for the chip's second face at desktop width.
 */
export function describeLastPull(
  payload: LastPullPayload | null | undefined,
  options: { timeZone?: string; nowMs?: number } = {}
): LastPullSentence {
  const unknown: LastPullSentence = {
    text: "Last pull: unknown — scan history unreadable",
    stamp: "",
    ageLabel: "",
    chip: "unknown",
    stale: false,
    staleNote: "",
    known: false,
  };
  if (!payload) return unknown;
  if (payload.source !== "scan_runs") {
    return { ...unknown, text: "Last pull: unknown — scan history unavailable" };
  }
  const entry = payload.global;
  if (!entry) {
    return {
      text: "Last pull: never — no pull has finished yet",
      stamp: "",
      ageLabel: "",
      chip: "never",
      stale: false,
      staleNote: "",
      known: false,
    };
  }

  const stamp = formatPullStamp(entry.finished_at, options);
  const age = advanceAge(
    payload.server_now,
    entry.age_seconds,
    options.nowMs ?? Date.now()
  );
  const ageLabel = formatPullAge(age);
  const showAge = ageLabel !== "age unknown";

  const text = stamp
    ? `Last pull: ${stamp}${showAge ? ` (${ageLabel})` : ""}`
    : `Last pull: ${ageLabel}`;

  const threshold = payload.stale_after_seconds;
  const hours = threshold ? Math.round(threshold / 3600) : null;
  return {
    text,
    stamp,
    ageLabel: showAge ? ageLabel : "",
    // §T146: the AGE, not the stamp. `never`/`unknown` keep their words; a picture with no
    // readable stamp but a readable age still prints the age.
    chip: showAge ? ageLabel : "age unknown",
    stale: entry.stale,
    staleNote: entry.stale
      ? `no pull has finished in over ${hours ?? 26} h, and the daemon pulls daily`
      : "",
    known: true,
  };
}

/**
 * The two faces of the `Last pull` chip (§T146), in the order a press cycles them.
 *
 * `face` names which one is showing so a caller can put it in the chip's `title` and in its
 * `aria-label` without inventing a second vocabulary. Both strings come from
 * `describeLastPull()` — `chip` for the age and `stamp` for the exact time — so this function
 * formats nothing itself.
 *
 * When there is only ONE face (a pull that never finished, an unreadable history, or a stamp the
 * server sent that cannot be parsed *and* an age it could not measure) `stamp` is `""` and the
 * toggle has nothing to swap to: `lastPullChipFaces()` says so, and the caller keeps the chip as
 * plain text rather than offering a press that changes nothing.
 */
export interface LastPullChipFaces {
  /** The default face, printed first: the age alone. Never `""`. */
  age: string;
  /** The second face: the exact time (`Tue 10 Nov, 09:34`); `""` when there is not one. */
  exact: string;
}

export function lastPullChipFaces(sentence: LastPullSentence): LastPullChipFaces {
  return {
    age: sentence.chip,
    // A stamp that equals the age would be a press that changes nothing, so it does not count.
    exact: sentence.stamp && sentence.stamp !== sentence.chip ? sentence.stamp : "",
  };
}

/** Is there anything to toggle between? False keeps the chip static text, at every width. */
export function lastPullHasTwoFaces(sentence: LastPullSentence): boolean {
  return lastPullChipFaces(sentence).exact !== "";
}

/**
 * The chip's text: the age, or — when `showExact` is on and there is a second face — the stamp.
 *
 * `showExact` is ignored when there is nothing to show, so a stale local toggle state can never
 * print a blank chip.
 */
export function lastPullChipText(sentence: LastPullSentence, showExact: boolean): string {
  const faces = lastPullChipFaces(sentence);
  return showExact && faces.exact ? faces.exact : faces.age;
}

/**
 * The chip's `title`, whatever face is showing.
 *
 * It always carries BOTH halves — `describeLastPull()`'s `text` is exactly that sentence — so the
 * exact time stays reachable at **every** width, including below the toggle's breakpoint where the
 * chip is static text (§T146's "a reader must still be able to learn the exact time").
 */
export function lastPullChipTitle(sentence: LastPullSentence): string {
  return sentence.text;
}

/**
 * The chip's `aria-label` while it is a button: it names the face you are on and the one a press
 * takes you to. `aria-pressed` alone would only say "pressed", which is not the fact that matters.
 */
export function lastPullChipAriaLabel(sentence: LastPullSentence, showExact: boolean): string {
  const current = lastPullChipText(sentence, showExact);
  return `Last pull: ${current}. Activate for the ${showExact ? "time since" : "exact time"}.`;
}