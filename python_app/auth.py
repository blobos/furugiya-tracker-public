"""Identity for the dashboard: one user, argon2id passwords, opaque sessions (§T192).

**The defect this module is written against.** `viewed_items` (§T96) and `watchlist`
(§T82) are already server-side, so they survive a reinstall — but the app has no identity
at all, so every device shares **one** global row-set and the two tables cannot tell one
user's "seen" from another's. On `main` @ `cf106f8`:

    grep -rniE 'auth|login|password|user_id' python_app/app.py   ->  0 hits

This is step 1 of a 3-card chain (**T192 → T193 → T194**), and the split is deliberate:

- **§T192 (this module):** `users` + `sessions`, the four `/api/auth/*` routes, the
  `require_user` gate over every `/api/*` route, and the CORS fix. It does **not** touch
  `viewed_items`, `watchlist`, or any helper signature — that is §T193.
- **§T193:** `user_id` on the two data tables, the backfill, and the scoped queries.
- **§T194:** the frontend login UI and 401 handling.

So between §T192 and §T193 a logged-in user still sees the shared global row-set. That is
the intended order (gate first, scope second), not a bug — an unscoped table behind a
login is a smaller hole than an unscoped table open to anonymous callers.

## The four owner decisions this module implements

1. **No `/api/auth/register`.** A user comes into existence only through
   `tools/seed_user.py` (idempotent), documented in `RUNNING.md`. There is no second path.
2. **Login key is `username`**, stored case-folded (`normalise_username`), so `Alice` and
   `alice` are one account and collide on the UNIQUE index instead of being two rows
   nobody can tell apart.
3. **`argon2-cffi` directly, never `passlib`.** `argon2id` via `argon2.PasswordHasher()`;
   no crypto is implemented here. `verify_password` answers `False` on a malformed stored
   hash as well as on a wrong password, because a corrupt row must read as "cannot log
   in", never as a 500 that names the hash format.
4. **Sessions are 30-day sliding, opaque.** `secrets.token_urlsafe(32)` stored as
   `sessions.id` — not a JWT. The cookie is `HttpOnly; Secure; SameSite=Lax; Path=/`
   (`Secure` is correct because access is over Tailscale Funnel / HTTPS).

## Sliding expiry: the choice, stated

`verify_session()` **validates** on every request but only **writes** when the session is
due: `SLIDE_INTERVAL_SECONDS` (1 hour) has passed since `last_used_at`, or `last_used_at`
is NULL. So the window really is 30 days from the last use, and an active session costs
about one `UPDATE` per hour rather than one per request — which matters because one feed
load makes several `/api/*` calls, each of which would otherwise be a write.

The refreshed `expires_at` only reaches the browser if the response carries the cookie
again, so the gate stashes the token on `request.state.session_token` and
`SLIDING_EXPIRY_MIDDLEWARE` re-issues the `Set-Cookie` on the way out. A dependency's
`Response.set_cookie()` is **dropped when the route returns a raw `JSONResponse`** (the
whole `/api/*` surface does, for its 400/404/409s), so relying on the injected response
alone would have slid the row and let the browser's cookie lapse anyway.

## Rate limiting: the choice, stated

`POST /api/auth/login` counts **failures only** — a working session is never throttled,
which is the property the owner asked for. The counter is one in-memory dict keyed by
client IP holding a `deque` of failure timestamps inside a 60-second window; it is pruned
on every call (expired entries are popped), so it cannot grow without bound, and a sixth
failure inside the minute answers **429 with `Retry-After`**. Memory-only is a deliberate
limit: a restart clears the counters, and this is one process with no reverse proxy in
front (`request.client.host` is the real peer).
"""
from __future__ import annotations

import collections
import secrets
import sqlite3
import threading
import time
from datetime import UTC, datetime, timedelta
from typing import Any, Deque, Dict, List, Optional

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

import database

# ---------------------------------------------------------------------------
# Passwords — argon2id, via argon2-cffi directly (the owner's call: not passlib)
# ---------------------------------------------------------------------------

# One hasher for the process. `PasswordHasher()`'s defaults are argon2id with the
# library's current parameters, and the PHC string it returns carries them, so a later
# parameter bump verifies old hashes without a migration (`check_needs_rehash` says when
# a row should be rewritten on next login).
_hasher = PasswordHasher()


def hash_password(password: str) -> str:
    """The argon2id PHC string for `password`. Never returns the plaintext."""
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    """True only when `password` matches `password_hash`; False for any other input.

    A malformed or truncated stored hash answers **False**, not an exception: a corrupt
    row must read as "this account cannot log in", never as a 500 whose body names the
    hash format. `VerifyMismatchError` is the ordinary wrong-password case.
    """
    if not password_hash or not isinstance(password_hash, str):
        return False
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    """True when `password_hash` was made with weaker parameters than today's."""
    try:
        return _hasher.check_needs_rehash(password_hash)
    except (InvalidHashError, VerificationError):
        return False


# ---------------------------------------------------------------------------
# Usernames
# ---------------------------------------------------------------------------

def normalise_username(username: Optional[str]) -> str:
    """The stored spelling of a username: trimmed and case-folded.

    `Alice` and `alice` are one account (the owner's decision 2), so the fold happens
    here — the single place — and `users.username`'s UNIQUE index is what makes the
    collision a constraint rather than a convention.
    """
    return (username or "").strip().casefold()


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------

SESSION_COOKIE = "fi_session"
SESSION_TTL_DAYS = 30
SESSION_TTL_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60
# The sliding window writes at most this often. One feed load makes several `/api/*`
# calls; without a gate each of them would be an `UPDATE` on `sessions`.
SLIDE_INTERVAL_SECONDS = 60 * 60


def _utc_stamp(moment: Optional[datetime] = None) -> str:
    """`now` in the format the timestamp columns store: naive UTC 'YYYY-MM-DD HH:MM:SS'.

    The same shape `database._utc_stamp()` writes (and the reason is the same: retention
    and the SQL comparisons in this module read these columns as UTC without an offset).
    """
    return (moment or datetime.now(UTC)).strftime("%Y-%m-%d %H:%M:%S")


def new_session_token() -> str:
    """An opaque session token — `secrets.token_urlsafe(32)`, 256 bits of entropy."""
    return secrets.token_urlsafe(32)


def create_session(
    user_id: int,
    *,
    user_agent: Optional[str] = None,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Insert a session row and return it (`id` is the token, `expires_at` the deadline).

    The token is generated here, not by the caller: there is one generator, and a caller
    that passed a small one would weaken every session that followed.
    """
    moment = now or datetime.now(UTC)
    token = new_session_token()
    expires = _utc_stamp(moment + timedelta(days=SESSION_TTL_DAYS))
    stamp = _utc_stamp(moment)
    with database.get_connection() as conn:
        conn.execute(
            "INSERT INTO sessions (id, user_id, created_at, expires_at, last_used_at, user_agent) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (token, int(user_id), stamp, expires, stamp, (user_agent or "")[:500] or None),
        )
    return {
        "id": token,
        "user_id": int(user_id),
        "created_at": stamp,
        "expires_at": expires,
        "last_used_at": stamp,
    }


def _parse_stamp(value: Any) -> Optional[datetime]:
    """A stored timestamp as an aware UTC datetime, or None when it cannot be read.

    An unparseable `expires_at` is **not** a licence to authenticate: returning None
    makes the caller treat the row as invalid.
    """
    if value is None:
        return None
    if isinstance(value, datetime):
        moment = value
    else:
        text = str(value).strip()
        if not text:
            return None
        try:
            moment = datetime.fromisoformat(text.replace(" ", "T"))
        except ValueError:
            return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment


def _slide_due(last_used: Optional[datetime], now: datetime) -> bool:
    """True when this session's sliding window should be written again.

    A session that has never been used since it was created is not extended here (it was
    stamped at creation), and one used within the last hour is not either — that is the
    `SLIDE_INTERVAL_SECONDS` budget stated in the module docstring.
    """
    if last_used is None:
        return True
    return (now - last_used) >= timedelta(seconds=SLIDE_INTERVAL_SECONDS)


def verify_session(token: Optional[str], *, now: Optional[datetime] = None) -> Optional[Dict[str, Any]]:
    """The user a token authenticates, or None — and slide the window when the session is due.

    Three things it will not do, each of which is a way this goes wrong elsewhere:

    * **an expired session answers None**, not "expired but you may try again" — the token
      is dead; a fresh one comes only from `/api/auth/login`;
    * **an inactive user (`is_active = 0`) answers None**, because deactivating an account
      must stop its live sessions too, not only its next login;
    * **the window is extended on use, not on creation**, and only once an hour, so the
      session is "30 days from when you last used it" without a write per request.

    The caller that wants the refreshed cookie re-issued reads the token back off
    `request.state.session_token` (set by the gate in `app.py`).
    """
    if not token or not isinstance(token, str):
        return None
    moment = now or datetime.now(UTC)
    with database.get_connection() as conn:
        row = conn.execute(
            "SELECT s.id, s.user_id, s.created_at, s.expires_at, s.last_used_at, "
            "       u.username, u.email, u.is_active "
            "  FROM sessions s JOIN users u ON u.id = s.user_id "
            " WHERE s.id = ?",
            (token,),
        ).fetchone()
    if row is None:
        return None
    if not int(row["is_active"] or 0):
        return None
    expires = _parse_stamp(row["expires_at"])
    if expires is None or expires <= moment:
        return None
    last_used = _parse_stamp(row["last_used_at"])
    slid = _slide_due(last_used, moment)
    if slid:
        new_expiry = _utc_stamp(moment + timedelta(days=SESSION_TTL_DAYS))
        with database.get_connection() as conn:
            conn.execute(
                "UPDATE sessions SET expires_at = ?, last_used_at = ? WHERE id = ?",
                (new_expiry, _utc_stamp(moment), token),
            )
        expires_text = new_expiry
    else:
        expires_text = row["expires_at"]
    return {
        "id": row["id"],
        "user_id": int(row["user_id"]),
        "username": row["username"],
        "email": row["email"],
        "expires_at": expires_text,
        # True when this call wrote the sliding window. The gate re-issues the cookie
        # only then; a request inside the hour writes and sets nothing.
        "slid": slid,
    }


def delete_session(token: Optional[str]) -> bool:
    """Drop exactly this session. True when a row was removed.

    `logout`'s whole write: one row, keyed by the token the caller presented — so signing
    out of a phone cannot sign you out of the laptop.
    """
    if not token:
        return False
    with database.get_connection() as conn:
        cursor = conn.execute("DELETE FROM sessions WHERE id = ?", (token,))
        return cursor.rowcount > 0


def delete_sessions_for_user(user_id: int) -> int:
    """Drop every session this user has — `logout-all` — and return how many went."""
    with database.get_connection() as conn:
        cursor = conn.execute("DELETE FROM sessions WHERE user_id = ?", (int(user_id),))
        return cursor.rowcount


def purge_expired_sessions(now: Optional[datetime] = None) -> int:
    """Delete sessions that have already expired — housekeeping, not a gate.

    Not wired into boot in this card (a stale row authenticates nobody either way, so it
    is only disk). It exists so `tools/seed_user.py` and a future retention pass can call
    one function rather than spelling the predicate again.
    """
    moment = _utc_stamp(now)
    with database.get_connection() as conn:
        cursor = conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (moment,))
        return cursor.rowcount


# ---------------------------------------------------------------------------
# Users
# ---------------------------------------------------------------------------

def get_user_by_username(username: Optional[str]) -> Optional[Dict[str, Any]]:
    """The user row for a username, case-folded first — `None` when there is no such user."""
    key = normalise_username(username)
    if not key:
        return None
    with database.get_connection() as conn:
        row = conn.execute(
            "SELECT id, username, email, password_hash, created_at, is_active "
            "  FROM users WHERE username = ?",
            (key,),
        ).fetchone()
    return dict(row) if row is not None else None


def get_user(user_id: int) -> Optional[Dict[str, Any]]:
    """The public shape of one user: `{id, username, email}` — never the hash."""
    with database.get_connection() as conn:
        row = conn.execute(
            "SELECT id, username, email, is_active, created_at FROM users WHERE id = ?",
            (int(user_id),),
        ).fetchone()
    if row is None:
        return None
    return {
        "id": int(row["id"]),
        "username": row["username"],
        "email": row["email"],
    }


def public_user(user: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """`{id, username, email}` from any user-shaped dict, or None — the one /me shape."""
    if not user:
        return None
    return {
        "id": int(user["id"]),
        "username": user.get("username"),
        "email": user.get("email"),
    }


def upsert_user(
    username: str,
    password: str,
    *,
    email: Optional[str] = None,
    active: bool = True,
) -> Dict[str, Any]:
    """Create a user, or update the one already on file — **idempotent**, by username.

    This is the ONLY way a user comes into existence (the owner banned a register route),
    so `tools/seed_user.py` is a thin CLI over this function rather than a second
    implementation. Running it twice is the normal case — a re-seed after a typo'd
    password must not fail and must not create a second row.

    Returns `{id, username, email, created}`, where `created` says whether this call
    inserted or rewrote. The password hash is **not** in the answer: a caller that wanted
    to log it would be logging the one value that must never be logged.
    """
    key = normalise_username(username)
    if not key:
        raise ValueError("username must not be blank")
    if not password:
        raise ValueError("password must not be blank")
    password_hash = hash_password(password)
    with database.get_connection() as conn:
        row = conn.execute("SELECT id FROM users WHERE username = ?", (key,)).fetchone()
        if row is None:
            cursor = conn.execute(
                "INSERT INTO users (username, email, password_hash, is_active) "
                "VALUES (?, ?, ?, ?)",
                (key, email or None, password_hash, 1 if active else 0),
            )
            return {"id": int(cursor.lastrowid), "username": key, "email": email or None,
                    "created": True}
        conn.execute(
            "UPDATE users SET password_hash = ?, email = COALESCE(?, email), is_active = ? "
            " WHERE id = ?",
            (password_hash, email or None, 1 if active else 0, int(row["id"])),
        )
        return {"id": int(row["id"]), "username": key, "email": email or None, "created": False}


# ---------------------------------------------------------------------------
# Login rate limiting — in memory, failures only, per client IP
# ---------------------------------------------------------------------------

#: Failures allowed inside `RATE_LIMIT_WINDOW_SECONDS` before a 429.
RATE_LIMIT_MAX_FAILURES = 5
RATE_LIMIT_WINDOW_SECONDS = 60

# One dict, one lock. `_failures[ip]` is a deque of failure timestamps inside the window,
# and it is the *only* state kept. Every call prunes: entries older than
# `RATE_LIMIT_WINDOW_SECONDS` are dropped and an empty bucket is removed from the dict, so
# a burst of one-off client addresses cannot leave rows behind after its minute passes.
_failures: Dict[str, Deque[float]] = {}
_failures_lock = threading.Lock()


def _prune_failures(ip: str, now: float) -> Deque[float]:
    """The existing in-window failure bucket for `ip` (possibly empty) — pruned in place."""
    cutoff = now - RATE_LIMIT_WINDOW_SECONDS
    bucket = _failures.get(ip)
    if bucket is None:
        return collections.deque()
    while bucket and bucket[0] <= cutoff:
        bucket.popleft()
    if not bucket:
        _failures.pop(ip, None)
    return bucket


def record_login_failure(ip: str, *, now: Optional[float] = None) -> int:
    """Count one failed login for `ip` and return the failures now inside the window."""
    moment = time.time() if now is None else now
    with _failures_lock:
        bucket = _prune_failures(ip, moment)
        bucket.append(moment)
        _failures[ip] = bucket
        return len(bucket)


def login_retry_after(ip: str, *, now: Optional[float] = None) -> int:
    """Seconds until `ip` may try again — **0 when it is not limited**.

    Throttling only READS the count; only a failed login writes it. So a successful login
    never extends its own window and a working session is never throttled (the owner's
    requirement), while a client guessing passwords hits 429 on the sixth attempt inside
    the minute. The answer is the time left until the oldest counted failure falls out of
    the window, which is exactly when the next attempt would be allowed.
    """
    moment = time.time() if now is None else now
    with _failures_lock:
        bucket = _prune_failures(ip, moment)
        if len(bucket) < RATE_LIMIT_MAX_FAILURES:
            return 0
        oldest = bucket[0]
        return max(1, int(round(RATE_LIMIT_WINDOW_SECONDS - (moment - oldest))))


def reset_login_rate_limit() -> None:
    """Clear every counter — test isolation, and a manual unthrottle after a lockout."""
    with _failures_lock:
        _failures.clear()


def client_ip(request: Any) -> str:
    """`request.client.host`, or a stable sentinel when the transport has no peer.

    There is **no reverse proxy in front** (the owner's own note), so the peer address is
    the client's and `X-Forwarded-For` is not read: trusting a header nobody validates
    would let any caller rotate its own key with one header.
    """
    client = getattr(request, "client", None)
    host = getattr(client, "host", None) if client is not None else None
    return host or "unknown"


# ---------------------------------------------------------------------------
# The cookie and the FastAPI gate
# ---------------------------------------------------------------------------

def set_session_cookie(response: Any, token: str) -> None:
    """Attach the session cookie to `response`.

    `HttpOnly` so no script reads the token, `Secure` because access is over HTTPS
    (Tailscale Funnel — the owner's own note), `SameSite=Lax` so a top-level navigation
    keeps the session while a cross-site POST does not, and `Path=/` so every `/api/*`
    call carries it. `Max-Age` is the 30-day window: a session that stops being used
    expires in the browser at the same time as the row expires in SQLite.

    One place builds the cookie — the login route, the sliding refresh and the logout's
    clearing all go through here or `clear_session_cookie`, so the flags cannot drift
    apart between the three.
    """
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        secure=True,
        samesite="lax",
        path="/",
    )


def clear_session_cookie(response: Any) -> None:
    """Expire the cookie — the same flags, `max_age=0` and an empty value."""
    response.set_cookie(
        SESSION_COOKIE,
        "",
        max_age=0,
        httponly=True,
        secure=True,
        samesite="lax",
        path="/",
    )


def session_token_from_cookies(cookies: Any) -> Optional[str]:
    """The session token a request's cookies carry, or None.

    A tiny shim so the gate reads cookies through a mapping in a test as easily as from a
    Starlette `Request`. An empty value is None: a cleared cookie is not a token.
    """
    if cookies is None:
        return None
    try:
        value = cookies.get(SESSION_COOKIE)
    except AttributeError:
        return None
    text = (value or "").strip()
    return text or None


def authenticate_request(request: Any) -> Optional[Dict[str, Any]]:
    """The session a request authenticates (sliding it when due), or None.

    Reads the cookie off the request and delegates to `verify_session` — one verify
    implementation for the gate, `/api/auth/me` and any test will use it.
    """
    cookies = getattr(request, "cookies", None)
    return verify_session(session_token_from_cookies(cookies))
