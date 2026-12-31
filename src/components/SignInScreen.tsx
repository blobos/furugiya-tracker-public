/**
 * The sign-in screen (TASKS.md §T194).
 *
 * **What the owner asked for, and what is deliberately missing.** The card: a simple username +
 * password form posting to `/api/auth/login`; on 401 show an error; on 429 show the rate-limit
 * message (the server sends `Retry-After`) — do not say "wrong password"; and **there is no
 * register link** (the owner banned a register endpoint; the account is seeded by CLI,
 * `python_app/tools/seed_user.py`). The card's own words: *"There is no register link."*
 *
 * **The words are not written here.** Every sentence comes from `utils/authSession.ts`
 * (`loginErrorMessage()`, the labels, the no-account note) — §T126's rule: a component places a
 * rule, it does not restate it. `authSession.test.ts` pins the sentences and reads this file to
 * assert there is no second wording and no register link.
 *
 * **What it does on submit.** `login(username, password)` (`utils/authApi.ts`); the answer is
 * classified by `classifyLoginAnswer()` (200 → signed in, 401 → wrong credentials, 429 → the
 * rate-limit message with `Retry-After`, anything else → an HTTP sentence). On `signed-in` it
 * calls `onSignedIn(user)` and `App`'s gate switches to the feed. While the request is in
 * flight the button is disabled and says so — a double submit is two attempts against the
 * 5-per-minute limit.
 */
import React, { useState } from "react";
import { AlertTriangle, Lock, User } from "lucide-react";
import {
  SIGN_IN_HEADING,
  SIGN_IN_NO_ACCOUNT_NOTE,
  SIGN_IN_PASSWORD_LABEL,
  SIGN_IN_SUBMIT_LABEL,
  SIGN_IN_SUBMITTING_LABEL,
  SIGN_IN_SUBTITLE,
  SIGN_IN_USERNAME_LABEL,
  classifyLoginAnswer,
  loginErrorMessage,
  type AuthUser,
} from "../utils/authSession";
import { login } from "../utils/authApi";

export interface SignInScreenProps {
  /** Called with the user once `/api/auth/login` answered 200. `App` then renders the feed. */
  onSignedIn: (user: AuthUser) => void;
}

export function SignInScreen({ onSignedIn }: SignInScreenProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    const answer = await login(username, password);
    const outcome =
      answer.status === null
        ? classifyLoginAnswer(null, null)
        : classifyLoginAnswer(answer.status, answer.data, answer.retryAfter);
    if (outcome.kind === "signed-in") {
      // The gate re-renders the feed; the password must not stay in this component's state
      // while that happens (it is a controlled input whose component unmounts next commit).
      setPassword("");
      onSignedIn(outcome.user);
      return;
    }
    setSubmitting(false);
    setError(loginErrorMessage(outcome));
    // A 401 here is this form's own answer; it must NOT reach the app's 401 listener — the
    // `/api/auth/*` paths are excluded in `utils/apiFetch.ts`'s `isAuthPath()`.
  };

  return (
    <div
      id="sign-in-screen"
      className="min-h-screen bg-[#0b0c10] text-[#f1f5f9] font-sans antialiased flex items-center justify-center px-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-xl border border-[#262f44] bg-[#11141d] p-5 shadow-2xl shadow-black/50"
      >
        <h1 className="text-lg font-bold text-slate-100">{SIGN_IN_HEADING}</h1>
        <p className="mt-1 text-xs text-slate-400">{SIGN_IN_SUBTITLE}</p>

        <label
          htmlFor="input-sign-in-username"
          className="mt-4 block text-[11px] uppercase tracking-wider font-mono text-slate-400"
        >
          {SIGN_IN_USERNAME_LABEL}
        </label>
        <div className="mt-1 flex items-center gap-2 rounded-lg border border-[#283247] bg-[#1c2231] px-2">
          <User className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
          <input
            id="input-sign-in-username"
            name="username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            className="w-full bg-transparent py-2 text-sm text-slate-100 focus:outline-none"
          />
        </div>

        <label
          htmlFor="input-sign-in-password"
          className="mt-3 block text-[11px] uppercase tracking-wider font-mono text-slate-400"
        >
          {SIGN_IN_PASSWORD_LABEL}
        </label>
        <div className="mt-1 flex items-center gap-2 rounded-lg border border-[#283247] bg-[#1c2231] px-2">
          <Lock className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
          <input
            id="input-sign-in-password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="w-full bg-transparent py-2 text-sm text-slate-100 focus:outline-none"
          />
        </div>

        {error && (
          <p
            id="sign-in-error"
            role="alert"
            className="mt-3 flex items-start gap-1.5 text-xs text-rose-300"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        <button
          type="submit"
          id="btn-sign-in"
          disabled={submitting}
          className="mt-4 w-full rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {submitting ? SIGN_IN_SUBMITTING_LABEL : SIGN_IN_SUBMIT_LABEL}
        </button>

        {/* No register link, on purpose: the owner banned a register endpoint (§T192 decision 1),
            and the account is created by `python_app/tools/seed_user.py`. The sentence says so —
            a bare missing link would read as a bug. */}
        <p className="mt-3 text-[11px] text-slate-500">{SIGN_IN_NO_ACCOUNT_NOTE}</p>
      </form>
    </div>
  );
}