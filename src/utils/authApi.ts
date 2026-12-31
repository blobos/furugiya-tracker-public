/**
 * The four `/api/auth/*` calls (TASKS.md §T192's routes, §T194's client).
 *
 *   GET  /api/auth/me          -> {user} when signed in, 401 when anonymous (gated on purpose)
 *   POST /api/auth/login       -> {user} + Set-Cookie, 401 wrong credentials, 429 + Retry-After
 *   POST /api/auth/logout      -> drops THIS session and expires the cookie (public)
 *   POST /api/auth/logout-all  -> drops EVERY session for the user (gated)
 *
 * These go through `apiFetch` like every other call, but the `/api/auth/*` paths are excluded
 * from the unauthorized notification by `isAuthPath()` — a 401 here is the ANSWER the sign-in
 * screen and the boot read are written to interpret, not an expired session to react to.
 *
 * Every helper answers a tag instead of throwing (`{status, body, retryAfter}`): the same
 * "network edge is total" rule `scanRequest.ts` states (§T84) — a failed sign-in is a sentence
 * on the screen, never an unhandled rejection.
 */
import { apiFetch } from "./apiFetch";

export interface AuthAnswer<T> {
  /** Parsed body, or `null` when the response had none / was not JSON. */
  data: T | null;
  /** HTTP status, or `null` when the request never got an answer (DNS, refused, CORS). */
  status: number | null;
  /** The `Retry-After` header on a 429, verbatim; `null` when absent. */
  retryAfter: string | null;
  /** The transport error's message when `status === null`, else `""`. */
  networkError: string;
}

const parseBody = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return null; // 204 / empty body / non-JSON: the status is the whole answer
  }
};

const call = async <T>(path: string, init?: RequestInit): Promise<AuthAnswer<T>> => {
  try {
    const response = await apiFetch(path, init);
    return {
      data: (await parseBody(response)) as T | null,
      status: response.status,
      retryAfter: response.headers?.get?.("Retry-After") ?? null,
      networkError: "",
    };
  } catch (err) {
    return {
      data: null,
      status: null,
      retryAfter: null,
      networkError: err instanceof Error ? err.message : "request failed",
    };
  }
};

/** `GET /api/auth/me` — the boot read. 401 is the deterministic "not signed in". */
export const getMe = () => call<{ user?: unknown }>("/api/auth/me");

/** `POST /api/auth/login` — `{username, password}` in; the cookie is set by the response. */
export const login = (username: string, password: string) =>
  call<{ user?: unknown; error?: unknown; retry_after?: unknown }>("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });

/** `POST /api/auth/logout` — drop THIS session; the cookie is expired by the response. */
export const logout = () => call<{ status?: string }>("/api/auth/logout", { method: "POST" });

/** `POST /api/auth/logout-all` — drop EVERY session for this user. */
export const logoutAll = () => call<{ status?: string; sessions_deleted?: number }>(
  "/api/auth/logout-all",
  { method: "POST" }
);