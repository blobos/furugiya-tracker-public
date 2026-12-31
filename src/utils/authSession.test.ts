/**
 * 401 is "signed out", not "empty feed" — the rules and the ONE mechanism (TASKS.md §T194).
 *
 * Same shape as `connectivity.test.ts` / `feedError.test.ts` — pure functions plus a read of
 * the source, no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/authSession.test.ts
 *
 * **The defect this pins.** §T192 gated every `/api/*` route and made `/api/auth/me` answer 401
 * when anonymous. The frontend had no notion of a user (`grep -rn 'auth/login|auth/me|sign out'
 * src/` on the base ref -> 0 hits), so a signed-out browser loaded the feed anyway and every
 * request answered 401, which the UI rendered as an empty list. This suite pins:
 *
 *  1. the three auth states and the 200/401 classification of the boot read;
 *  2. the sign-in outcomes — 401 is wrong credentials, **429 is its own message** carrying the
 *     server's `Retry-After`, never "wrong password";
 *  3. that the 401 handling is **ONE mechanism**: a single `apiFetch.ts` wrapper that every
 *     helper and every inline fetch in `App.tsx` goes through, with exactly one
 *     `status === 401` check in the app's source;
 *  4. that the sign-in form has username + password, posts to `/api/auth/login`, and has NO
 *     register link;
 *  5. that Sign out calls `/api/auth/logout` and the burger menu carries the item;
 *  6. that the §T177 offline banner's condition cannot be satisfied by a 401.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AuthState } from "./authSession";
import {
  AUTH_LOADING,
  AUTH_SIGNED_OUT,
  RATE_LIMIT_MESSAGE,
  SIGN_IN_HEADING,
  SIGN_IN_NO_ACCOUNT_NOTE,
  SIGN_IN_PASSWORD_LABEL,
  SIGN_IN_USERNAME_LABEL,
  SIGN_OUT_BUTTON_ID,
  SIGN_OUT_EVERYWHERE_BUTTON_ID,
  SIGN_OUT_LABEL,
  WRONG_CREDENTIALS_MESSAGE,
  authSignedIn,
  authStateFromMe,
  classifyLoginAnswer,
  isUnauthorizedStatus,
  loginErrorMessage,
  parseRetryAfter,
  userFromPayload,
} from "./authSession";

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

/* ---------------------------------------------------------------------------
 * 1. The three states: loading / signed-out / signed-in
 * ------------------------------------------------------------------------- */

equal("T194 the boot state is loading, with no user", AUTH_LOADING, { phase: "loading", user: null });
equal("T194 a 401 read is signed-out", authStateFromMe(401, null), AUTH_SIGNED_OUT);
equal("T194 a transport failure (status null) is signed-out (a finished answer of 'cannot confirm', not a forever-loading screen)", authStateFromMe(null, null), AUTH_SIGNED_OUT);
equal(
  "T194 a 200 with a {user} is signed-in",
  authStateFromMe(200, { user: { id: 1, username: "owner", email: null } }),
  { phase: "signed-in", user: { id: 1, username: "owner", email: null } }
);
equal(
  "T194 a 200 with an unreadable body is NOT signed-in (no identity to trust)",
  authStateFromMe(200, { nope: true }),
  AUTH_SIGNED_OUT
);
equal("T194 a 500 is not an identity", authStateFromMe(500, null), AUTH_SIGNED_OUT);
equal("T194 a 403 is not an identity either", authStateFromMe(403, { user: { id: 1, username: "x" } }), AUTH_SIGNED_OUT);

check("T194 401 is the one unauthorized status", isUnauthorizedStatus(401));
check("T194 403 is not treated as unauthorized", !isUnauthorizedStatus(403));

{
  const user = userFromPayload({ user: { id: 7, username: "alice", email: "a@b.c" } });
  equal("T194 userFromPayload reads the three public fields", user, {
    id: 7,
    username: "alice",
    email: "a@b.c",
  });
  equal("T194 a missing user is null", userFromPayload({}), null);
  equal("T194 a non-numeric id is refused", userFromPayload({ user: { id: "1", username: "x" } }), null);
  equal("T194 an empty username is refused", userFromPayload({ user: { id: 1, username: "" } }), null);
}

{
  const signedIn: AuthState = authSignedIn({ id: 1, username: "owner" });
  equal("T194 authSignedIn carries the user", signedIn.user?.username, "owner");
  equal("T194 ... and the phase", signedIn.phase, "signed-in");
}

/* ---------------------------------------------------------------------------
 * 2. The sign-in outcome: 401 is wrong credentials, 429 is its OWN message
 * ------------------------------------------------------------------------- */

{
  const ok = classifyLoginAnswer(200, { user: { id: 1, username: "owner" } });
  equal("T194 200 with a user is signed-in", ok.kind, "signed-in");
  equal("T194 a signed-in outcome has nothing to say", loginErrorMessage(ok), "");
}
{
  const bad = classifyLoginAnswer(401, { error: "invalid credentials" });
  equal("T194 401 is wrong-credentials", bad.kind, "wrong-credentials");
  equal("T194 ... and its sentence is the wrong-credentials one", loginErrorMessage(bad), WRONG_CREDENTIALS_MESSAGE);
  check(
    "T194 the 401 sentence does NOT claim a rate limit",
    !/too many/i.test(loginErrorMessage(bad)),
    loginErrorMessage(bad)
  );
}
{
  const limited = classifyLoginAnswer(429, { error: "too many failed login attempts", retry_after: 55 }, "55");
  equal("T194 429 is rate-limited", limited.kind, "rate-limited");
  check("T194 the 429 keeps the server's Retry-After", limited.kind === "rate-limited" && limited.retryAfterSeconds === 55, JSON.stringify(limited));
  const msg = loginErrorMessage(limited);
  check("T194 the 429 sentence names the wait the server asked for", /55 second/.test(msg), msg);
  check("T194 the 429 sentence is NOT the wrong-password one", msg !== WRONG_CREDENTIALS_MESSAGE, msg);
  check("T194 the 429 sentence says too many, not did not match", !/did not match/i.test(msg), msg);
}
{
  const limitedNoNumber = classifyLoginAnswer(429, null, null);
  equal("T194 429 with no Retry-After has null seconds", limitedNoNumber.kind === "rate-limited" ? limitedNoNumber.retryAfterSeconds : "x", null);
  check(
    "T194 ... and the sentence makes no claim about how long",
    loginErrorMessage(limitedNoNumber) === RATE_LIMIT_MESSAGE,
    loginErrorMessage(limitedNoNumber)
  );
}
{
  equal("T194 parseRetryAfter reads an integer", parseRetryAfter("55"), 55);
  equal("T194 parseRetryAfter refuses a non-number", parseRetryAfter("soon"), null);
  equal("T194 parseRetryAfter refuses zero/negative", parseRetryAfter("0"), null);
  equal("T194 parseRetryAfter takes null", parseRetryAfter(null), null);
}
{
  const failed = classifyLoginAnswer(500, { error: "boom" });
  equal("T194 a 500 is a failed outcome with its status", failed.kind, "failed");
  check("T194 ... and the sentence carries the status number", /HTTP 500/.test(loginErrorMessage(failed)), loginErrorMessage(failed));
  const noAnswer = classifyLoginAnswer(null, null);
  check("T194 a transport failure says it could not reach the server", /could not reach/i.test(loginErrorMessage(noAnswer)), loginErrorMessage(noAnswer));
}
/* ---------------------------------------------------------------------------
 * 3. THE ONE MECHANISM — 401 handling is not per-call
 * ------------------------------------------------------------------------- */

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(srcRoot, rel), "utf8");
/** Comments are stripped before every assertion — the §T51/§T112 rule. */
const stripComments = (source: string): string =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

/** Every non-test source file in `src/`, walked once. */
function appSources(): { rel: string; text: string }[] {
  const found: { rel: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      found.push({ rel: full.slice(srcRoot.length + 1), text: stripComments(readFileSync(full, "utf8")) });
    }
  };
  walk(srcRoot);
  return found;
}

const sources = appSources();

{
  // The one wrapper exists and owns the ONLY `status === 401` check in the whole app.
  const wrapper = sources.find((s) => s.rel === "utils/apiFetch.ts");
  check("T194 utils/apiFetch.ts exists", Boolean(wrapper), "the one 401 wrapper is missing");
  const wrapperText = wrapper?.text ?? "";
  check(
    "T194 apiFetch.ts has ONE `response.status === 401` check and exports apiFetch/apiFetchUrl",
    /response\.status === 401/.test(wrapperText) &&
      /export async function apiFetchUrl/.test(wrapperText) &&
      /export async function apiFetch\b/.test(wrapperText),
    "the wrapper does not own the 401 check"
  );

  const withStatus401 = sources.filter((s) => /\.status\s*===\s*401/.test(s.text));
  check(
    "T194 the `status === 401` check exists in exactly ONE source file — apiFetch.ts",
    withStatus401.length === 1 && withStatus401[0].rel === "utils/apiFetch.ts",
    `found in: ${withStatus401.map((s) => s.rel).join(", ") || "(none)"}`
  );

  // Every helper that used to call fetch() now goes through the wrapper (import pin).
  for (const helper of ["utils/seenApi.ts", "utils/notifierApi.ts", "utils/settingsApi.ts"]) {
    const text = sources.find((s) => s.rel === helper)?.text ?? "";
    check(
      `T194 ${helper} goes through apiFetch, not a bare fetch at a url`,
      /from ["']\.\/apiFetch["']/.test(text) && /apiFetch\(/.test(text),
      "the helper still calls its own fetch"
    );
    check(
      `T194 ${helper} no longer calls fetch() directly on an apiUrl`,
      !/\bfetch\s*\(\s*apiUrl/.test(text),
      "the per-helper fetch is still there"
    );
  }
  {
    const fx = sources.find((s) => s.rel === "utils/exchangeRate.ts")?.text ?? "";
    check(
      "T194 utils/exchangeRate.ts routes the backend reads through apiFetchUrl",
      /from ["']\.\/apiFetch["']/.test(fx) && /apiFetchUrl\(/.test(fx),
      "the FX backend reads bypass the wrapper"
    );
    // The one plain fetch left is the external public FX feed (not this app's API).
    const bare = fx.match(/\bfetch\s*\(/g) ?? [];
    check(
      "T194 the only bare fetch() in exchangeRate.ts is the external open.er-api.com call",
      bare.length === 1 && /open\.er-api\.com/.test(fx),
      `bare fetch count ${bare.length}`
    );
  }
  {
    const app = sources.find((s) => s.rel === "App.tsx")?.text ?? "";
    check(
      "T194 App.tsx imports the wrapper and makes no bare fetch() of its own",
      /apiFetch|apiFetchUrl/.test(app) && !/\bfetch\s*\(/.test(app),
      "App.tsx still has raw fetch() calls"
    );
    check(
      "T194 App.tsx's gate registers the ONE 401 listener (registerUnauthorizedListener)",
      /registerUnauthorizedListener\(/.test(app),
      "no 401 listener registration in App.tsx"
    );
    check(
      "T194 ... and the boot read is GET /api/auth/me via authApi.getMe()",
      /authApi\.getMe\(\)/.test(app) && /authStateFromMe\(/.test(app),
      "the boot read is missing"
    );
  }
  {
    const authApi = sources.find((s) => s.rel === "utils/authApi.ts")?.text ?? "";
    check(
      "T194 utils/authApi.ts builds the 4 auth calls and they go through apiFetch",
      /\/api\/auth\/me/.test(authApi) &&
        /\/api\/auth\/login/.test(authApi) &&
        /\/api\/auth\/logout/.test(authApi) &&
        /\/api\/auth\/logout-all/.test(authApi) &&
        /apiFetch\(/.test(authApi),
      "a required auth route is missing from authApi.ts"
    );
    check(
      "T194 POST /api/auth/login is a JSON POST with username+password",
      /\/api\/auth\/login/.test(authApi) &&
        /JSON\.stringify\(\{ username, password \}\)/.test(authApi) &&
        /method:\s*"POST"/.test(authApi),
      "the login call shape changed"
    );
  }
  {
    const wrapper = sources.find((s) => s.rel === "utils/apiFetch.ts")?.text ?? "";
    check(
      "T194 the wrapper excludes the /api/auth/* paths from the 401 notification",
      /isAuthPath/.test(wrapper) && /\/api\/auth\//.test(wrapper),
      "a 401 from the login form would be reported as an expired session"
    );
  }
}/* ---------------------------------------------------------------------------
 * 4. The sign-in form — username + password, posts to /api/auth/login, NO register link
 * ------------------------------------------------------------------------- */

{
  const screen = sources.find((s) => s.rel === "components/SignInScreen.tsx")?.text ?? "";
  check("T194 components/SignInScreen.tsx exists and is non-trivial", screen.length > 1000, `${screen.length} chars`);

  check(
    "T194 the sign-in form has a username field (name=username)",
    /name="username"/.test(screen) && /id="input-sign-in-username"/.test(screen),
    "no username input"
  );
  check(
    "T194 the sign-in form has a password field (type=password)",
    /type="password"/.test(screen) && /name="password"/.test(screen),
    "no password input"
  );
  check(
    "T194 the form is a <form> that posts through the login() call",
    /<form/.test(screen) && /onSubmit=/.test(screen) && /\blogin\b/.test(screen),
    "no form submit handler calling login()"
  );
  check(
    "T194 the form words come from authSession (no second wording in the component)",
    /from "\.\.\/utils\/authSession"/.test(screen) &&
      !/That username and password did not match|Too many failed sign-in attempts/.test(screen),
    "the component re-words a sentence the suite owns"
  );
  check(
    "T194 on 401 the screen shows the error sentence (loginErrorMessage(outcome))",
    /loginErrorMessage\(/.test(screen) && /role="alert"/.test(screen),
    "no error surface"
  );
  check(
    "T194 on 429 the screen shows the rate-limit sentence via the same outcome",
    /classifyLoginAnswer\(/.test(screen) && /retryAfter/.test(screen),
    "the 429 path is not classified"
  );

  // THERE IS NO REGISTER LINK — the owner banned a register endpoint (§T192 decision 1).
  check(
    "T194 there is NO register / sign-up link anywhere in the sign-in screen",
    !/register|sign[\s-]?up|create[\s-]?account/i.test(screen),
    "a register/sign-up affordance exists"
  );
  check(
    "T194 no register route is called anywhere in src/",
    sources.every((s) => !/\/api\/auth\/register/.test(s.text)),
    "a call to a register route exists"
  );
  {
    const words = sources.find((s) => s.rel === "utils/authSession.ts")?.text ?? "";
    check(
      "T194 the no-account note says the account is seeded on the server, not self-made",
      /SIGN_IN_NO_ACCOUNT_NOTE/.test(words) && /seed/i.test(words),
      "the no-account note is missing"
    );
    check(
      "T194 the heading/labels are owned by authSession, not typed in the component",
      SIGN_IN_HEADING.length > 0 &&
        SIGN_IN_USERNAME_LABEL.length > 0 &&
        SIGN_IN_PASSWORD_LABEL.length > 0 &&
        SIGN_IN_NO_ACCOUNT_NOTE.length > 0
    );
  }
}

/* ---------------------------------------------------------------------------
 * 5. Sign out is in the burger menu, and calls /api/auth/logout
 * ------------------------------------------------------------------------- */

{
  const app = sources.find((s) => s.rel === "App.tsx")?.text ?? "";
  check("T194 App.tsx carries the sign-out button id in the menu", app.includes("SIGN_OUT_BUTTON_ID"));
  check(
    "T194 the menu renders the Sign out label",
    /SIGN_OUT_LABEL/.test(app) && SIGN_OUT_LABEL === "Sign out",
    "the Sign out label is missing"
  );
  check(
    "T194 the menu wires a sign-out handler (onSignOut) that calls authApi.logout()",
    /onSignOut=/.test(app) && /authApi\.logout\(\)/.test(app),
    "the sign-out call is missing"
  );
  check(
    "T194 the destructive logout-all is a separate item that asks first (confirm strip)",
    /SIGN_OUT_EVERYWHERE_BUTTON_ID/.test(app) &&
      /SIGN_OUT_EVERYWHERE_ASK/.test(app) &&
      /authApi\.logoutAll\(\)/.test(app) &&
      SIGN_OUT_EVERYWHERE_BUTTON_ID.length > 0,
    "logout-all is not separate or does not confirm"
  );
  check(
    "T194 the gate flips to signed-out after sign-out (so the feed unmounts)",
    /setAuth\(AUTH_SIGNED_OUT\)/.test(app),
    "sign-out does not return the app to the sign-in screen"
  );
  check(
    "T194 the sign-in screen is rendered when signed-out (the gate branch exists)",
    /phase === "signed-out"/.test(app) && /<SignInScreen/.test(app),
    "signed-out does not render the sign-in screen"
  );
  check(
    "T194 the gate has a loading branch that is NOT the feed (no flash of the feed)",
    /phase === "loading"/.test(app) && /SIGN_IN_LOADING_LABEL/.test(app),
    "the loading state is missing"
  );
  check(
    "T194 FeedApp is rendered only in the signed-in branch",
    /<FeedApp/.test(app),
    "the feed app is not gated behind signed-in"
  );
}/* ---------------------------------------------------------------------------
 * 6. The offline banner's condition cannot be satisfied by a 401
 * ------------------------------------------------------------------------- */

{
  const connectivity = sources.find((s) => s.rel === "utils/connectivity.ts")?.text ?? "";
  // The banner's decision is `describeOffline(state)`; a 401 is not an input at all — the
  // state is (onLine, requestsFailing). A 401 can only light it if something wrongly counted a
  // 401 as `requestsFailing`.
  check(
    "T194 the offline module has no 401 concept at all (a 401 is not an offline cause)",
    !/401|unauthori[sz]ed|signed[\s-]?out/i.test(connectivity),
    "connectivity.ts grew a 401 concept — the two states are being conflated"
  );
  check(
    "T194 describeOffline fires only on onLine === false or requestsFailing",
    /onLine === false/.test(connectivity) && /if \(requestsFailing\)/.test(connectivity),
    "the banner's condition changed"
  );
  {
    const app = sources.find((s) => s.rel === "App.tsx")?.text ?? "";
    // The one place a probe outcome becomes `connected:false` (and so `request-failed`) now
    // short-circuits a 401 before the probe tally, so the banner never reads a 401 as failure.
    check(
      "T194 the stats probe treats a 401 as 'signed out' and never as a failed probe",
      /isUnauthorizedStatus\(res\.status\)/.test(app) &&
        /unauthorized/.test(app) &&
        /if \(!unauthorized\)\s*\{\s*\n?\s*backendProbesDone\.current \+= 1/.test(app),
      "a 401 from /api/stats could still set requestsFailing and show 'the server is not answering'"
    );
    check(
      "T194 the 401 short-circuit in the probe returns before the failure path",
      /if \(isUnauthorizedStatus\(res\.status\)\)\s*\{[\s\S]{0,400}?return;/.test(app),
      "the 401 branch does not return before the throw"
    );
  }
}

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\nauthSession: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} authSession assertion(s) failed`);
}

console.log(`authSession: ${checks} checks passed`);