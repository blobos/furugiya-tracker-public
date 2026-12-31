/**
 * The **ONE** place a 401 is noticed (TASKS.md §T194).
 *
 * **The defect this module exists to avoid.** §T192 put a `require_user` gate over every `/api/*`
 * route, so with an expired or revoked cookie **every** call answers 401. The client made its
 * requests from eight separate helpers — `seenApi.ts`, `notifierApi.ts`, `settingsApi.ts`,
 * `exchangeRate.ts` and the inline `fetch()`es in `App.tsx` — each of which parsed its own status
 * into its own `networkError`/`status` field and *none* of which knew what a 401 meant. The
 * result: the feed renders an empty page and the app looks like it has no listings (a 401 is an
 * answer with no rows in it, and an empty feed is a legitimate answer).
 *
 * **The mechanism, chosen once: a module-level listener + one wrapper.** Every request goes
 * through `apiFetch()` (paths, via `apiUrl()`) or `apiFetchUrl()` (an already-built URL — the FX
 * helpers build theirs from `API_BASE` themselves). Both:
 *
 *  1. call `fetch()` exactly as before — headers, body, signal, timeout, credentials untouched
 *     (the cookie rides along on the same origin by default);
 *  2. if the answer is **401** and the path is not one of the `/api/auth/*` routes, notify the
 *     listeners registered through `registerUnauthorizedListener()`.
 *
 * `App` registers **one** listener that flips its auth state to signed-out, and the gate then
 * unmounts the feed and shows the sign-in screen. So there is exactly **one** 401 behaviour for
 * every call site: no per-helper special case, no eight different "what to do about 401"s.
 *
 * **Why the `/api/auth/*` routes are excluded.** `/api/auth/me` answers 401 on purpose when
 * anonymous (`python_app/app.py:api_auth_me` — the "not signed in" answer the boot read
 * interprets). `/api/auth/login` answers 401 for wrong credentials, and the screen words that
 * itself. If those notified the listener too, a wrong password would be reported to the app as
 * "your session expired" instead of as the login error the card asks for.
 *
 * **This file imports nothing but `apiBase`.** `apiBase` reads `import.meta.env`, which is why
 * `authSession.ts` stays pure and the suite pins the RULES there; the presence of this wrapper in
 * each helper is a source-read assertion in `authSession.test.ts`.
 */
import { apiUrl } from "./apiBase";

/** What an unauthorized notification carries — the path is for a log line only, never for UI. */
export type UnauthorizedListener = (path: string) => void;

let listeners: UnauthorizedListener[] = [];

/**
 * Register the one reaction to a 401. Returns the unsubscribe (the effect's cleanup).
 *
 * A `Set`-like array with add/remove is deliberate: the callback is a stable function from
 * `App`, and StrictMode mounts effects twice in dev, so the unsubscribe has to remove *this*
 * callback rather than clear everything.
 */
export function registerUnauthorizedListener(listener: UnauthorizedListener): () => void {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((entry) => entry !== listener);
  };
}

/** Test seam: drop every listener (so one test file cannot leak into the next<|place_holder_mm_span_0442|>). */
export function resetUnauthorizedListeners(): void {
  listeners = [];
}

/** Notify every registered listener that `path`<|place_holder_mm_span_0442|>'d 401. Exported for the suite. */
export function reportUnauthorized(path: string): void {
  for (const listener of listeners) listener(path);
}

/**
 * The `/api/auth/*` routes whose 401 is an ANSWER, not an expired session.
 *
 * Prefix match on the path string rather than `URL` parsing: every caller passes either a path
 * (`/api/auth/me`) or `apiUrl(path)`, and `apiUrl` is `API_BASE + path` where `API_BASE` is `""`
 * in the image — so the suffix is the same either way.
 */
export const AUTH_PATH_PREFIX = "/api/auth/";

export function isAuthPath(pathOrUrl: string): boolean {
  return pathOrUrl.includes(AUTH_PATH_PREFIX);
}

/**
 * `fetch()` with the one 401 reaction attached. **Use this for every `/api/*` call.**
 *
 * Returns the raw `Response` unchanged — it does not throw on a non-2xx answer and does not
 * parse a body, so every caller keeps its existing `res.ok` / `response.json()` handling.
 */
export async function apiFetchUrl(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, init);
  if (response.status === 401 && !isAuthPath(url)) reportUnauthorized(url);
  return response;
}

/** `apiFetchUrl(apiUrl(path), init)` — the form every helper should use. */
export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return apiFetchUrl(apiUrl(path), init);
}