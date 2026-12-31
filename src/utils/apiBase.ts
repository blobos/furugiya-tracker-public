/**
 * Base URL for every backend call.
 *
 * Two run modes have to coexist:
 * - `npm run dev`                -> Vite (:3000/3001), FastAPI on :8080: absolute URL.
 * - built `dist/` (Docker image) -> served by FastAPI itself on :8080: empty base, so
 *   every fetch is relative and the dashboard works on whatever host/port it is
 *   reached through (SSH tunnel, port forward, another machine).
 *
 * `VITE_API_BASE` overrides both when the UI is hosted away from the API.
 */
const DEV_FALLBACK = "http://127.0.0.1:8080";

export const API_BASE = (
  import.meta.env.VITE_API_BASE ?? (import.meta.env.DEV ? DEV_FALLBACK : "")
).replace(/\/$/, "");

/** Absolute-or-relative URL for a backend path (`/api/...`). */
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}