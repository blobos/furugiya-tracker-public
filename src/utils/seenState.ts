/**
 * The seen set, client-side: **the server's list**, keyed by `item_key` (TASKS.md §T96).
 *
 * The user report, verbatim (2026-11-25):
 *
 *     "is viewed stored in browser cache? can we store it db and purge every 6 months instead
 *      if this is true? switching browser/reinstalling it seems to have lost my viewed flag"
 *
 * It was, and that is why the flag was lost. Before this card:
 *
 * - `App.tsx`'s `seenIds` was `useState` seeded from `localStorage['fi_seen_items']` and
 *   written back on every change — an array of **row ids** (`be-12`, as
 *   `syncListingsFromBackend()` maps them), so a new browser, a reinstall or a cleared cache
 *   started with an empty seen set.
 * - `handleToggleSeen()` posted `POST /api/items/${id}/view` with that **row id**, which is not
 *   the `item_key` the table stores — so even the write that did reach the server wrote rows no
 *   listing could ever match. Nothing *read* `GET /api/items/viewed` at all.
 *
 * This module is the part of the fix that must be testable **without a DOM**, so
 * `seenState.test.ts` can pin it with `tsx` inside `docker build --target check .` — the same
 * reason `watchlist.ts` and `soldState.ts` live here. The parts that are **browser-only** and
 * therefore not pinned here are named at the bottom of this comment.
 *
 * What lives here, and the one defect each one answers:
 *
 * - `isSeen()` — the flag is answered off `itemKey`, never `id`. The old `seenIds.includes(item.id)`
 *   compared a browser row id to a server identity; after a rescan the same listing got a new
 *   row id and the flag was gone even in the same browser.
 * - `seenWriteFor()` — the request for one card's click, an explicit mark or unmark rather than
 *   a toggle: a toggle's server state and the client's optimistic state can drift (a double
 *   click flips twice), and there is no way to say which one won.
 * - `withSeenSet()` — §T22: an **empty successful answer is the answer**, a failed read leaves
 *   the previous set alone. This is what makes a second browser show the same flags.
 * - `planSeenMigration()` / `seenMigrationSucceeded()` / `clearLegacySeen()` — the one-shot
 *   migration of the old browser key, deleted only when the server says every write landed.
 * - `seenToMarkFromPage()` — the exact rows a Mark-all-seen press marks. **The scope is §T93's
 *   and is not re-decided here**: it is this page, and this function only filters out rows that
 *   carry no `itemKey` (which cannot be written) so the count the button prints and the set it
 *   writes stay one set.
 *
 * **Browser-only, and therefore stated rather than pinned:** the `fetch()` calls themselves
 * (`utils/seenApi.ts`), reading and deleting `localStorage['fi_seen_items']`, and the React
 * state wiring in `App.tsx`. This repo's harness has no DOM and no browser; the backend half is
 * pinned by `python_app/tests/test_seen_state.py`, and the wiring by the card's own probes.
 */

/** The old, browser-local key. Read **once**, migrated, then deleted (§T22's rule). */
import { readStorageValue, removeStorageValue } from "./storageMigration";

export const SEEN_LOCAL_KEY = "fi_seen_items";

/**
 * The demo seed's ids — `lst-01` … `lst-10` — which no stored listing ever had.
 *
 * `data/seedListings.ts` is the offline first-paint feed, and `App`'s `listings` starts there on a
 * cold cache. A legacy seen list made only of these is provably **not** a user's history, so it is
 * the one legacy shape that can be forgotten without the server's agreement. Kept as data rather
 * than inferred, so `legacySeenReady()` can name the exception instead of guessing at it.
 */
export const LEGACY_SEEN_PLACEHOLDERS: readonly string[] = [
  "lst-01",
  "lst-02",
  "lst-03",
  "lst-04",
  "lst-05",
  "lst-06",
  "lst-07",
  "lst-08",
  "lst-09",
  "lst-10",
];

/**
 * `GET /api/items/viewed` — the whole seen set.
 *
 * `viewed_keys` is optional in the type because a 2xx without it is not an answer we can act
 * on: `withSeenSet()` treats a missing field as a failed read rather than as "nothing is seen",
 * which would silently blank the user's flags.
 */
export interface ViewedPayload {
  viewed_keys?: string[];
}

/**
 * Trimmed, de-duplicated, order-preserving — one spelling of the same set everywhere.
 *
 * An empty string is not an identity: a card whose `itemKey` never arrived must not become a
 * seen row called `""`, which would be a flag shared by every malformed row.
 */
export function normaliseKeys(values: Iterable<unknown>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const key = typeof value === "string" ? value.trim() : "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/**
 * Is this row seen? **Keyed by `itemKey`, never by `id`.**
 *
 * The old predicate was `seenIds.includes(item.id)` where `seenIds` held `be-<row id>` strings.
 * A row id is the browser's own handle on a page of results; `item_key` is the server's identity
 * for the listing and survives a rescan. Comparing the wrong one meant the flag was lost by a
 * rescan even in the same browser — a smaller version of the reported defect, same cause.
 */
export function isSeen(row: { itemKey?: string | null }, seenKeys: Iterable<string>): boolean {
  const key = (row.itemKey ?? "").trim();
  if (!key) return false;
  for (const seen of seenKeys) {
    if (seen === key) return true;
  }
  return false;
}

/**
 * `row.id` -> `itemKey`, for the rows a client has in hand.
 *
 * The migration needs it and nothing else can supply it: `localStorage['fi_seen_items']` held
 * `be-<listings.id>` strings, and only the fetched rows know which `item_key` each id became.
 */
export function seenKeyIndex(
  rows: Array<{ id: string; itemKey?: string | null }>
): Map<string, string> {
  const index = new Map<string, string>();
  for (const row of rows) {
    const id = (row.id ?? "").trim();
    const key = (row.itemKey ?? "").trim();
    if (id && key) index.set(id, key);
  }
  return index;
}

/**
 * The set after a server read. §T22: an **empty successful answer is the answer**.
 *
 * Two distinct failures are handled differently, and the difference is the point:
 *
 * - `ok: false` (a transport failure, a non-2xx) — keep what we had. Blanking the user's flags
 *   because a request failed is the one outcome worse than showing a stale set.
 * - `ok: true` with no `viewed_keys` field — also keep what we had. A 2xx that does not carry
 *   the field is not an answer to *this* question; treating it as "none" would clear everything.
 */
export function withSeenSet(
  previous: string[],
  answer: { ok: boolean; payload: ViewedPayload | null }
): string[] {
  if (!answer.ok) return previous;
  const keys = answer.payload?.viewed_keys;
  if (!Array.isArray(keys)) return previous;
  return normaliseKeys(keys);
}

/* ---------------------------------------------------------------------------
 * One card's click: an explicit mark or unmark, never a toggle
 * ------------------------------------------------------------------------- */

/** What one click should send. */
export interface SeenWrite {
  /** `POST /api/items/{item_key}/view` (mark) or `.../unview` (unmark). */
  action: "mark" | "unmark";
  item_key: string;
}

/**
 * The write for one card's seen button. `null` when the row has no `itemKey` to send it about.
 *
 * **An explicit verb, not a toggle.** `POST .../toggle-view` still exists and this client no
 * longer uses it: a toggle is a request that means "the opposite of whatever you last heard",
 * and the client and the server can disagree about that — two clicks in flight, one lost, an
 * optimistic flip that was never sent. `mark` / `unmark` say what the user meant, so a retry is
 * safe and the server's answer (`viewed: true|false`) is checkable against the request.
 *
 * `currentSeen` is the flag the caller is rendering — the state the click is a change *from*.
 */
export function seenWriteFor(
  row: { itemKey?: string | null },
  currentSeen: boolean
): SeenWrite | null {
  const key = (row.itemKey ?? "").trim();
  if (!key) return null;
  return { action: currentSeen ? "unmark" : "mark", item_key: key };
}

/* ---------------------------------------------------------------------------
 * Mark all seen: the scope is §T93's, the storage is this card's
 * ------------------------------------------------------------------------- */

/**
 * The `item_key`s a Mark-all-seen press writes — **the rows it is showing, and no others**.
 *
 * §T93 part 2 decided the scope (option (a): this page) and this card does **not** re-open it.
 * What changes is where the ids go: they used to reach only `setSeenIds()`, and now they go to
 * `POST /api/items/viewed` in one request.
 *
 * Two filters, both of them honesty rather than scope:
 *
 * - a row with no `itemKey` is **skipped** — it cannot be written, so counting it would make the
 *   button's number larger than its write (the §T93 defect rebuilt in a new place);
 * - duplicates collapse, because the same listing cannot be seen twice and the server's answer
 *   would otherwise report a larger `marked` than the page held.
 *
 * Already-seen rows are **kept, not filtered out**: re-sending them is free (`INSERT OR IGNORE`
 * makes it a no-op) and dropping them would make the request's size depend on state the user
 * cannot see.
 */
export function seenToMarkFromPage(rows: Array<{ itemKey?: string | null }>): string[] {
  return normaliseKeys(rows.map((row) => row.itemKey ?? ""));
}

/* ---------------------------------------------------------------------------
 * The one-shot localStorage migration
 * ------------------------------------------------------------------------- */

/** The old key's contents, and which of them could be resolved to an `item_key`. */
export interface SeenLegacyList {
  /** The raw ids the old key held, in the user's order. */
  ids: string[];
  /** `{old row id -> item_key}` for the ids the rows in hand could resolve. */
  mapped: Record<string, string>;
  /** Ids nothing could resolve — reported, never silently dropped or invented. */
  unmapped: string[];
}

/** Read the old key. Junk (unparseable text, a non-array) is an **empty** list, not a crash. */
export function readLegacySeen(
  storage: { getItem(key: string): string | null } | null | undefined
): string[] {
  if (!storage) return [];
  try {
    const raw = readStorageValue(storage, SEEN_LOCAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normaliseKeys(parsed);
  } catch {
    return [];
  }
}

/**
 * Translate the old row ids into `item_key`s using the rows this client has in hand.
 *
 * An id that is not in hand (a page since changed, a purge) is reported **unmapped** — not
 * guessed and not dropped. This is the one place the transformation can happen: the ids were
 * `be-<listings.id>` strings, and only the rows know which `item_key` each one was. The demo
 * seed's `lst-01` is the measured case: no stored row ever had that id.
 */
export function planSeenMigration(
  ids: Iterable<string>,
  rows: Array<{ id: string; itemKey?: string | null }>
): SeenLegacyList {
  const byId = seenKeyIndex(rows);
  const mapped: Record<string, string> = {};
  const unmapped: string[] = [];
  const wanted = normaliseKeys(ids);
  for (const id of wanted) {
    const key = byId.get(id);
    if (key) mapped[id] = key;
    else unmapped.push(id);
  }
  return { ids: wanted, mapped, unmapped };
}

/**
 * Is the legacy list **resolvable, and fully so**? Decides whether this load may touch the key.
 *
 * This exists because of a defect this card shipped and then caught: `syncSeenFromBackend()` runs
 * from a mount effect, so on a **cold** cache it sees `INITIAL_LISTINGS` — the demo seed, whose
 * rows are `lst-01`…`lst-10` — and `planSeenMigration()` maps nothing. The first version then read
 * "nothing mapped, something unmapped" as "these are junk placeholders, drop the key", and a user
 * whose real ids simply had not been fetched yet** lost the only copy of their history**. The
 * key's contents cannot tell the two cases apart: a real `be-1` and the seed's `lst-01` both look
 * like "an id with no row in hand".
 *
 * So the rule is the cautious one, and it is stated once, here:
 *
 * - **every** id must resolve to an `itemKey`, and there must be at least one → the migration may
 *   run and, if the server confirms, the key may be deleted;
 * - anything unresolved → **keep the key untouched and retry on the next load**. A leftover key is
 *   harmless (`INSERT OR IGNORE` makes a replay a no-op); a lost key is not.
 *
 * The only case that is dropped without a server write is a legacy list made **entirely** of the
 * pre-§T82 demo placeholders (`LEGACY_SEED_IDS`), which no table ever held — those are provably
 * not a user's history, so they are the one thing it is safe to forget.
 */
export function legacySeenReady(
  plan: SeenLegacyList,
  placeholders: readonly string[] = LEGACY_SEEN_PLACEHOLDERS
): { migrate: boolean; dropKey: boolean; keep: boolean } {
  const all = plan.ids.length;
  const resolved = Object.keys(plan.mapped).length;
  const onlyPlaceholders = all > 0 && plan.ids.every((id) => placeholders.includes(id));
  if (onlyPlaceholders) return { migrate: false, dropKey: true, keep: false };
  if (all > 0 && resolved === all) return { migrate: true, dropKey: false, keep: false };
  return { migrate: false, dropKey: false, keep: true };
}

/**
 * Should the old key be deleted now? Only when the server said **every** write landed.
 *
 * `clear_local_key` is the server's own verdict (`/api/items/viewed/migrate` answers `false` on
 * any failure), so a migration that half-worked leaves the key in place and the next load
 * retries. Losing a user's seen history to a transient 500 is worse than a stale key — that is
 * the whole reason this is a field the client reads rather than something it infers from a 200.
 */
export function seenMigrationSucceeded(answer: { ok: boolean; clear?: boolean }): boolean {
  return Boolean(answer.ok && answer.clear);
}

/**
 * Delete the old key — **only after `seenMigrationSucceeded()` said yes**.
 *
 * A storage that refuses (private mode, quota) leaves the key, and the next load re-reads an
 * already-migrated list, which the server reports entirely as `already` — harmless.
 */
export function clearLegacySeen(
  storage: { removeItem(key: string): void } | null | undefined
): void {
  if (!storage) return;
  try {
    removeStorageValue(storage, SEEN_LOCAL_KEY);
  } catch {
    // Private mode / quota: the key stays and the next load re-reads an already-migrated list.
  }
}

/* ---------------------------------------------------------------------------
 * Words
 * ------------------------------------------------------------------------- */

/**
 * The one sentence a user needs when they ask where the flag lives.
 *
 * Rendered beside the Hide Seen chip and quoted in the card. It says **where** (the server),
 * **how long** (the listing's retention window — six months by default) and **what does not
 * happen** (a new browser does not lose it). Every clause is a fact this card made true, which
 * is why it is a function and not a literal: the window comes from the server's own number.
 */
export function seenPersistenceLine(retentionDays: number | null): string {
  const window =
    retentionDays !== null && Number.isFinite(retentionDays) && retentionDays > 0
      ? `${Math.round(retentionDays / 30)} months`
      : "the listing window";
  return (
    `Seen flags are saved on the server, so they survive a new browser or a reinstall. ` +
    `A flag is removed with its listing, after ${window}.`
  );
}