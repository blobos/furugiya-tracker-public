/**
 * The signed-in state and the sign-in sentence's rules (TASKS.md §T194).
 *
 * **Why this module exists at all, and why it is only rules.** §T194 is the last card of the
 * 3-card auth chain (`T192 → T193 → T194`). T192 put the gate on `/api/*` and made `/api/auth/me`
 * answer **401** when anonymous; T193 scoped `viewed_items` and `watchlist` per user. The
 * frontend still had **no notion of a user** — on the base ref
 * `grep -rn 'auth/login\|auth/me\|sign out' src/` returns 0 hits — so every `/api/*` call now
 * answers 401 to an anonymous browser and the feed simply looks **empty** (a 401 is an answer
 * with no rows in it, and an empty page is a legitimate answer; the two cannot be told apart on
 * screen). This module is the pure half of telling them apart:
 *
 *  1. **the three auth states** (`loading` / `signed-out` / `signed-in`) and the one decision
 *     that moves between them from a `GET /api/auth/me` answer;
 *  2. **the sign-in outcome**, including the **429** that the owner asked not to be reported as
 *     "wrong password" — the server sends `Retry-After` and the sentence names the number;
 *  3. **the words** on the sign-in screen.
 *
 * **It does not fetch.** The HTTP wrapper is `utils/apiFetch.ts`, the auth calls are
 * `utils/authApi.ts`, and the screen that draws these words is `components/SignInScreen.tsx`.
 * This file is importable by plain `tsx` (no `import.meta.env`, no `window`, no `document`), so
 * `authSession.test.ts` can pin every rule with no bundler and no DOM (§T53's split rule).
 */

/** Who is signed in, as `GET /api/auth/me` reports it. Only these three fields exist. */
export interface AuthUser {
  id: number;
  username: string;
  email?: string | null;
}

/**
 * The **three** states of the app's knowledge about auth. The names are the card's, in order:
 * `loading` → the boot `GET /api/auth/me` has not answered; `signed-out` → it answered 401 (or
 * a mid-session call did); `signed-in` → it answered a user.
 *
 * `loading` is a STATE and not "signed-out until told otherwise", because the alternative flashes
 * the sign-in screen on every reload of a signed-in browser — and rendering the feed while the
 * answer is unknown is what the card forbids: **a 401 must not look like an empty feed**.
 */
export type AuthPhase = "loading" | "signed-out" | "signed-in";

export interface AuthState {
  phase: AuthPhase;
  /** The signed-in user; `null` in the other two phases. */
  user: AuthUser | null;
}

/** Before the first `GET /api/auth/me` answer. */
export const AUTH_LOADING: AuthState = { phase: "loading", user: null };
/** After a 401 — from the boot read or from any mid-session call (cookie expired / revoked). */
export const AUTH_SIGNED_OUT: AuthState = { phase: "signed-out", user: null };
/** After a 200 with a user. */
export const authSignedIn = (user: AuthUser): AuthState => ({ phase: "signed-in", user });

/** A 401 is "you are not signed in", and it is the gate's one deterministic answer. */
export const isUnauthorizedStatus = (status: number): boolean => status === 401;

/**
 * What `GET /api/auth/me` answered → the next auth state.
 *
 * Only the status decides; the parsed body is used only when the status says 200 and it carries
 * a `{user}` that looks like one. A 200 with an unreadable body is **not** signed-in (there is no
 * username to show and no session we can trust), so it falls back to `signed-out` rather than to
 * a truthy-looking object — the same honesty rule §T57 keeps for numbers.
 */
export function authStateFromMe(status: number | null, body: unknown): AuthState {
  // A transport failure (status `null`) is NOT the still-loading state: the request finished,
  // and the answer is "we could not confirm a session". Stay on the loading screen forever and
  // the reader is stuck on a spinner; the sign-in screen is actionable (and a sign-in attempt
  // against a dead server says "Could not reach the server" — `loginErrorMessage()`).
  if (status === null) return AUTH_SIGNED_OUT;
  if (isUnauthorizedStatus(status)) return AUTH_SIGNED_OUT;
  if (status !== 200) return AUTH_SIGNED_OUT; // any other status is not an identity
  const user = userFromPayload(body);
  return user ? authSignedIn(user) : AUTH_SIGNED_OUT;
}

/** The `{user: {...}}` shape `/api/auth/me` and `/api/auth/login` answer — one reader, both. */
export function userFromPayload(body: unknown): AuthUser | null {
  if (typeof body !== "object" || body === null) return null;
  const candidate = (body as { user?: unknown }).user;
  if (typeof candidate !== "object" || candidate === null) return null;
  const { id, username, email } = candidate as { id?: unknown; username?: unknown; email?: unknown };
  if (typeof id !== "number" || typeof username !== "string" || !username) return null;
  return { id, username, email: typeof email === "string" ? email : null };
}

/* ---------------------------------------------------------------------------
 * The sign-in outcome — 200 / 401 / 429 / something else, each its own answer
 * ------------------------------------------------------------------------- */

/**
 * The four answers `POST /api/auth/login` can give and what each MEANS. Kept as a union rather
 * than as a status + an ad-hoc string, so the screen cannot word a 429 as a wrong password — the
 * one thing the card says explicitly not to do.
 */
export type LoginOutcome =
  | { kind: "signed-in"; user: AuthUser }
  | { kind: "wrong-credentials" }
  | { kind: "rate-limited"; retryAfterSeconds: number | null }
  | { kind: "failed"; status: number | null; error: string };

/** What `Retry-After` asked for, in whole seconds; `null` when the header is absent or unusable. */
export function parseRetryAfter(header: string | null | undefined): number | null {
  if (typeof header !== "string") return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds;
}

/**
 * Classify the login answer.
 *
 *  - **200** with a `{user}` → `signed-in` (the cookie was set by the response);
 *  - **401** → `wrong-credentials` (the server answers ONE 401 for unknown user, inactive user and
 *    wrong password — `python_app/app.py:api_auth_login` — so the screen must not guess which);
 *  - **429** → `rate-limited` with the server's `Retry-After` (5 failed attempts per minute per IP);
 *  - anything else → `failed` with the server's own `error` sentence when it sent one.
 */
export function classifyLoginAnswer(
  status: number | null,
  body: unknown,
  retryAfterHeader?: string | null
): LoginOutcome {
  if (status === null) return { kind: "failed", status: null, error: "" };
  if (status === 200) {
    const user = userFromPayload(body);
    return user ? { kind: "signed-in", user } : { kind: "failed", status, error: "" };
  }
  if (isUnauthorizedStatus(status)) return { kind: "wrong-credentials" };
  if (status === 429) {
    const fromBody =
      typeof body === "object" &&
      body !== null &&
      typeof (body as { retry_after?: unknown }).retry_after === "number"
        ? Math.max(0, Math.round((body as { retry_after: number }).retry_after))
        : null;
    return {
      kind: "rate-limited",
      retryAfterSeconds: parseRetryAfter(retryAfterHeader) ?? fromBody,
    };
  }
  const message =
    typeof body === "object" &&
    body !== null &&
    typeof (body as { error?: unknown }).error === "string"
      ? String((body as { error: unknown }).error)
      : "";
  return { kind: "failed", status, error: message };
}

/* ---------------------------------------------------------------------------
 * The words — owned here so the screen and the suite cannot drift
 * ------------------------------------------------------------------------- */

export const SIGN_IN_HEADING = "Sign in";
export const SIGN_IN_SUBTITLE = "The listings dashboard is private. Enter your account to continue.";
export const SIGN_IN_USERNAME_LABEL = "Username";
export const SIGN_IN_PASSWORD_LABEL = "Password";
export const SIGN_IN_SUBMIT_LABEL = "Sign in";
export const SIGN_IN_SUBMITTING_LABEL = "Signing in…";
export const SIGN_IN_NO_ACCOUNT_NOTE =
  "There is no sign-up here: an account is created on the server with the seed-user command (see RUNNING.md).";
export const SIGN_IN_LOADING_LABEL = "Checking your session…";

/** The 401 sentence. One sentence for all three server causes — the server told us nothing more. */
export const WRONG_CREDENTIALS_MESSAGE =
  "That username and password did not match. Check both and try again.";

/** The 429 sentence's fixed part; the wait is appended by `loginErrorMessage()`. */
export const RATE_LIMIT_MESSAGE =
  "Too many failed sign-in attempts. Wait a minute and try again.";

/**
 * The sentence for a login outcome — or `""` when the outcome is `signed-in` (nothing to say).
 *
 * The 429's number is the server's `Retry-After`: when it sent one the sentence names it
 * ("try again in 55 seconds"), and when it did not the sentence makes no claim about how long.
 * That is the same rule §T57 keeps for numbers elsewhere: never print a number you did not get.
 */
export function loginErrorMessage(outcome: LoginOutcome): string {
  switch (outcome.kind) {
    case "signed-in":
      return "";
    case "wrong-credentials":
      return WRONG_CREDENTIALS_MESSAGE;
    case "rate-limited":
      return outcome.retryAfterSeconds === null
        ? RATE_LIMIT_MESSAGE
        : `Too many failed sign-in attempts. Try again in ${outcome.retryAfterSeconds} second${
            outcome.retryAfterSeconds === 1 ? "" : "s"
          }.`;
    case "failed":
      return outcome.status === null
        ? "Could not reach the server. Check your connection and try again."
        : `Sign-in failed (HTTP ${outcome.status})${
            outcome.error ? `: ${outcome.error}` : "."
          }`;
    default:
      return "";
  }
}

/* ---------------------------------------------------------------------------
 * Sign-out — this session, and every session
 * ------------------------------------------------------------------------- */

/** The button that drops THIS session's cookie and session row (`POST /api/auth/logout`). */
export const SIGN_OUT_LABEL = "Sign out";
export const SIGN_OUT_TITLE = "Sign out on this device";
/** The destructive one: every device (`POST /api/auth/logout-all`). */
export const SIGN_OUT_EVERYWHERE_LABEL = "Sign out everywhere";
export const SIGN_OUT_EVERYWHERE_TITLE =
  "Sign out on every device — this ends every session for this account";
/** Its confirmation. A destructive action gets a second, named decision (§T183's precedent). */
export const SIGN_OUT_EVERYWHERE_CONFIRM = "Sign out every device";
export const SIGN_OUT_EVERYWHERE_CANCEL = "Cancel";
export const SIGN_OUT_EVERYWHERE_ASK =
  "Sign out on every device? Every browser signed in to this account will be signed out, including this one.";

/** The ids the menu items and the confirm strip carry, owned here so tests can name them. */
export const SIGN_OUT_BUTTON_ID = "btn-sign-out";
export const SIGN_OUT_EVERYWHERE_BUTTON_ID = "btn-sign-out-everywhere";
export const SIGN_OUT_EVERYWHERE_CONFIRM_ID = "btn-sign-out-everywhere-confirm";
export const SIGN_OUT_EVERYWHERE_CANCEL_ID = "btn-sign-out-everywhere-cancel";