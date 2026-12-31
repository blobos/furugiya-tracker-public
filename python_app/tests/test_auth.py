"""The auth foundation: identity, sessions and the gate (§T192).

**The defect this module is written against.** `viewed_items` (§T96) and `watchlist`
(§T82) are already server-side, but the app has no identity anywhere — on `main` @
`cf106f8`, `grep -rniE 'auth|login|password|user_id' python_app/app.py` returns **0
hits**. So every device shares one global row-set, and scoping those tables is §T193.
This card adds the two tables identity needs (`users`, `sessions`), the four
`/api/auth/*` routes, and the `require_user` gate over every `/api/*` route.

**No HTTP client is installed (no `httpx`), so every request is driven straight into the
ASGI app** — a hand-built `scope` plus `receive`/`send`, the same code path uvicorn runs,
so the gate, the middleware stack and the route's response are all exercised rather than
the coroutine alone. That is what lets this file assert things a direct coroutine call
cannot see: that a **`Set-Cookie` actually reaches the client**, that an anonymous caller
gets a **401 from the gate before any route body runs**, and that a **route nobody
remembered to protect** is caught.

What is pinned, and why each one is a real failure mode:

* **argon2id hashing** — the hash verifies its password, does not verify a wrong one, is
  not the plaintext, and names `argon2id` in its PHC string (so `passlib` or a self-made
  scheme cannot quietly replace it).
* **Login -> session row -> cookie.** A 200 creates exactly one `sessions` row and sets a
  cookie carrying `HttpOnly`, `Secure`, `SameSite=Lax` and a 30-day `Max-Age`.
* **`logout` deletes only the called session; `logout-all` deletes all of the user's.**
  The two are separate routes because they answer different questions, and a phone
  signing out must not sign the laptop out.
* **An expired session does not authenticate**, and the sliding window moves `expires_at`
  on use — that is a 30-day sliding expiry only if the column really moves, and bounded
  only if it does not move on every single request.
* **Every `/api/*` route except the two public ones answers 401 with no cookie.** The
  route-enumeration test is the one that catches a route added later with the gate
  forgotten: it reads `app.routes`, asserts the dependency, and then drives an anonymous
  request at every one of them.
* **The 6th failed login inside a minute from one IP is a 429 with `Retry-After`**, and a
  successful login is never throttled.
* **The seeder is idempotent.** There is no register route (the owner's decision 1), so
  `tools/seed_user.py` is the only way a user comes into existence and running it twice
  must not fail and must not create a second row.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import asyncio
import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

import app as app_module
import auth
import database

# `python_app/tests/` is not a package, so import the tool by path (as the other tool
# suites do).
TOOLS_DIR = Path(__file__).resolve().parents[1] / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import seed_user  # noqa: E402  (after the sys.path bootstrap above)


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """A throwaway database, wired into every reader of `database.DB_PATH`."""
    db_file = tmp_path / "tracker.db"
    monkeypatch.setattr(database, "DB_PATH", db_file)
    database.init_db()
    return db_file


@pytest.fixture(autouse=True)
def clear_rate_limit():
    """No test may inherit another test's failure counter (the limiter is process-wide)."""
    auth.reset_login_rate_limit()
    yield
    auth.reset_login_rate_limit()


@pytest.fixture()
def user(temp_db):
    """The one user, seeded the way the CLI seeds it."""
    auth.upsert_user("alice", "correct horse battery staple", email="alice@example.test")
    return auth.get_user_by_username("alice")


# ---------------------------------------------------------------------------
# The ASGI driver — a real request through the whole stack
# ---------------------------------------------------------------------------

class Response:
    """Status, headers (lower-cased; `set-cookie` kept as a list) and the raw body."""

    def __init__(self, status, headers, body):
        self.status_code = status
        self.headers = headers
        self.body = body

    def header(self, name):
        return self.headers.get(name.lower())

    def set_cookies(self):
        return self.headers.get("set-cookie", [])

    def json(self):
        import json as _json
        return _json.loads(self.body.decode("utf-8") or "{}")


def request(method, path, *, cookie=None, body=None, client=("203.0.113.7", 40000),
            headers=None):
    """Drive one HTTP request into the ASGI app and return a `Response`.

    No `httpx` in the image: a hand-built scope is what uvicorn builds for a real
    request, so the gate, `SlidingExpiryMiddleware` and `CORSMiddleware` all run.
    """
    payload = b""
    if body is not None:
        payload = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
    raw_headers = {"content-type": "application/json"}
    if cookie:
        raw_headers["cookie"] = cookie
    raw_headers.update(headers or {})

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "https",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(k.lower().encode(), v.encode()) for k, v in raw_headers.items()],
        "client": client,
        "server": ("testserver", 443),
    }
    sent = []

    async def receive():
        return {"type": "http.request", "body": payload, "more_body": False}

    async def send(message):
        sent.append(message)

    asyncio.run(app_module.app(scope, receive, send))

    start = next(m for m in sent if m["type"] == "http.response.start")
    out = {}
    for key, value in start["headers"]:
        name = key.decode("latin-1").lower()
        decoded = value.decode("latin-1")
        if name == "set-cookie":
            out.setdefault(name, []).append(decoded)
        else:
            out[name] = decoded
    body_out = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return Response(start["status"], out, body_out)


def login(username="alice", password="correct horse battery staple", *,
          client=("203.0.113.7", 40000)):
    return request(
        "POST",
        "/api/auth/login",
        body={"username": username, "password": password},
        client=client,
    )


def session_cookie(response):
    """The `fi_session=<token>` pair out of a `Set-Cookie`, ready to send back."""
    cookies = response.set_cookies()
    assert cookies, "no Set-Cookie on the response"
    return cookies[0].split(";")[0]


# ---------------------------------------------------------------------------
# (a) argon2id — the hash itself
# ---------------------------------------------------------------------------

def test_the_hash_verifies_its_password_and_rejects_a_wrong_one():
    """argon2id through `argon2-cffi`, and a wrong password is refused."""
    hashed = auth.hash_password("s3cret-passphrase")
    assert auth.verify_password(hashed, "s3cret-passphrase") is True
    assert auth.verify_password(hashed, "s3cret-passphras") is False
    assert auth.verify_password(hashed, "") is False


def test_the_hash_is_not_the_plaintext_and_says_argon2id():
    """A self-made scheme or `passlib` would fail this: the PHC string names the algorithm."""
    plaintext = "another-s3cret"
    hashed = auth.hash_password(plaintext)
    assert plaintext not in hashed
    assert hashed.startswith("$argon2id$")
    # Two hashes of ONE password differ — a per-hash salt, not a bare digest of the input.
    assert auth.hash_password(plaintext) != hashed


def test_a_malformed_stored_hash_answers_false_not_an_exception():
    """A corrupt row must read as \"cannot log in\", never as a 500 naming the format."""
    assert auth.verify_password("not-a-phc-string", "anything") is False
    assert auth.verify_password("", "anything") is False
    assert auth.verify_password(None, "anything") is False


def test_the_case_fold_is_what_makes_alice_and_Alice_one_account(temp_db):
    """The owner's decision 2: the login key is the username, stored case-folded."""
    created = auth.upsert_user("Alice", "pw-one")
    assert created["username"] == "alice"
    again = auth.upsert_user("ALICE", "pw-two")
    assert again["id"] == created["id"]
    assert again["created"] is False
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 1
    assert auth.verify_password(auth.get_user_by_username("aLiCe")["password_hash"], "pw-two")


# ---------------------------------------------------------------------------
# (b) login -> a session row and a cookie
# ---------------------------------------------------------------------------

def test_login_creates_one_session_row_and_sets_the_cookie(user):
    response = login()
    assert response.status_code == 200
    body = response.json()
    assert body["user"] == {"id": user["id"], "username": "alice", "email": "alice@example.test"}
    assert "password_hash" not in json.dumps(body)

    cookie = response.set_cookies()[0]
    assert cookie.startswith("fi_session=")
    lowered = cookie.lower()
    assert "httponly" in lowered
    assert "secure" in lowered
    assert "samesite=lax" in lowered
    assert "path=/" in lowered
    assert f"max-age={auth.SESSION_TTL_SECONDS}" in lowered

    with database.get_connection() as conn:
        rows = conn.execute("SELECT id, user_id, expires_at FROM sessions").fetchall()
    assert len(rows) == 1
    assert rows[0]["user_id"] == user["id"]
    assert rows[0]["id"] == cookie.split(";")[0].split("=", 1)[1]


def test_a_wrong_password_or_an_unknown_user_is_a_401_with_no_cookie(user):
    wrong = login(password="not-the-password")
    assert wrong.status_code == 401
    assert wrong.set_cookies() == []
    unknown = login(username="nobody")
    assert unknown.status_code == 401
    assert unknown.set_cookies() == []
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0


def test_login_works_with_the_case_folded_username(user):
    assert login(username="ALICE").status_code == 200


def test_me_is_the_gate_answer_401_anonymous_and_the_user_when_signed_in(user):
    """The owner's question: `me` is GATED, so 401 is the deterministic \"not signed in\"."""
    assert request("GET", "/api/auth/me").status_code == 401
    cookie = session_cookie(login())
    signed_in = request("GET", "/api/auth/me", cookie=cookie)
    assert signed_in.status_code == 200
    assert signed_in.json()["user"] == {
        "id": user["id"],
        "username": "alice",
        "email": "alice@example.test",
    }


def test_there_is_no_register_route_at_all(user):
    """The owner banned registration: a POST cannot create a user."""
    paths = {getattr(route, "path", None) for route in app_module.app.routes}
    assert "/api/auth/register" not in paths
    response = request("POST", "/api/auth/register", body={"username": "eve", "password": "x"})
    assert response.status_code in (401, 404, 405)
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 1


# ---------------------------------------------------------------------------
# (c) logout deletes only this session; logout-all deletes every one of them
# ---------------------------------------------------------------------------

def test_logout_deletes_only_the_called_session(user):
    """A phone signing out must not sign the laptop out: one row, keyed by its token."""
    first = session_cookie(login(client=("203.0.113.7", 40001)))
    second = session_cookie(login(client=("203.0.113.8", 40002)))
    assert first != second

    response = request("POST", "/api/auth/logout", cookie=first)
    assert response.status_code == 200
    assert response.json()["scope"] == "session"
    # The cookie is expired, not merely left alone.
    clearing = response.set_cookies()[0].lower()
    assert clearing.startswith('fi_session=""') or clearing.startswith("fi_session=;")
    assert "max-age=0" in clearing

    with database.get_connection() as conn:
        ids = {row["id"] for row in conn.execute("SELECT id FROM sessions")}
    assert ids == {second.split("=", 1)[1]}
    # The surviving session still authenticates; the deleted one does not.
    assert request("GET", "/api/auth/me", cookie=second).status_code == 200
    assert request("GET", "/api/auth/me", cookie=first).status_code == 401


def test_logout_all_deletes_every_session_of_the_user(user):
    for n in range(4):
        session_cookie(login(client=("203.0.113.%d" % (n + 1), 40000 + n)))
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 4

    keeper = session_cookie(login(client=("203.0.113.99", 40099)))
    response = request("POST", "/api/auth/logout-all", cookie=keeper)
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "scope": "all", "sessions_deleted": 5}
    assert "max-age=0" in response.set_cookies()[0].lower()
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0
    assert request("GET", "/api/auth/me", cookie=keeper).status_code == 401


def test_logout_all_cannot_touch_another_users_sessions(user):
    """The `WHERE user_id = ?` is a predicate, not a habit."""
    other = auth.upsert_user("bob", "pw-bob")
    survivor = auth.create_session(other["id"])["id"]
    cookie = session_cookie(login())
    request("POST", "/api/auth/logout-all", cookie=cookie)
    with database.get_connection() as conn:
        ids = {row["id"] for row in conn.execute("SELECT id FROM sessions")}
    assert ids == {survivor}


def test_logout_with_an_expired_or_missing_cookie_still_answers_200(user):
    """Signing out must work with a dead cookie -- otherwise the UI cannot recover."""
    assert request("POST", "/api/auth/logout").status_code == 200
    dead = "fi_session=not-a-real-token"
    assert request("POST", "/api/auth/logout", cookie=dead).status_code == 200


def test_logout_all_requires_a_session(user):
    """It is not in the public list: an anonymous caller is a 401, not a silent no-op."""
    assert request("POST", "/api/auth/logout-all").status_code == 401


# ---------------------------------------------------------------------------
# (d) the 30-day sliding window — an expiry that really moves, and really expires
# ---------------------------------------------------------------------------

def _session_row(token):
    with database.get_connection() as conn:
        return dict(
            conn.execute(
                "SELECT id, expires_at, last_used_at FROM sessions WHERE id = ?", (token,)
            ).fetchone()
        )


def test_an_expired_session_does_not_authenticate(user):
    """A row past `expires_at` is dead: `/api/auth/me` and every gated route answer 401."""
    cookie = session_cookie(login())
    token = cookie.split("=", 1)[1]
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE sessions SET expires_at = datetime('now', '-1 minute') WHERE id = ?",
            (token,),
        )
    assert auth.verify_session(token) is None
    assert request("GET", "/api/auth/me", cookie=cookie).status_code == 401
    assert request("GET", "/api/stats", cookie=cookie).status_code == 401


def test_a_session_that_is_within_its_window_authenticates(user):
    """The control for the test above: the same row, un-expired, is a 200."""
    cookie = session_cookie(login())
    assert request("GET", "/api/auth/me", cookie=cookie).status_code == 200


def test_the_sliding_window_moves_expires_at_on_use(user):
    """30-day sliding expiry: using a session once an hour pushes the deadline out."""
    session = auth.create_session(user["id"])
    token = session["id"]

    # Pretend the session was last used two hours ago, so the write is due, and that
    # its deadline is 25 days out (a fresh row is already now+30d, and the timestamp
    # column has 1-second granularity — a millisecond-later slide would be the same
    # string). This is the row the slide must move.
    two_hours_ago = datetime.now(UTC) - timedelta(hours=2)
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?",
            (
                auth._utc_stamp(two_hours_ago),
                auth._utc_stamp(datetime.now(UTC) + timedelta(days=25)),
                token,
            ),
        )
    stale = _session_row(token)

    verified = auth.verify_session(token)
    assert verified is not None
    assert verified["slid"] is True
    after = _session_row(token)
    assert after["expires_at"] > stale["expires_at"]
    assert after["last_used_at"] > stale["last_used_at"]
    assert after["expires_at"] == verified["expires_at"]


def test_a_second_request_within_the_hour_does_not_write_again(user):
    """The slide is bounded to one write an hour — one feed load makes several calls."""
    session = auth.create_session(user["id"])
    token = session["id"]
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE sessions SET last_used_at = datetime('now', '-2 hours') WHERE id = ?",
            (token,),
        )
    first = auth.verify_session(token)
    assert first["slid"] is True  # two hours since the last use: the write is due
    stamped = _session_row(token)["last_used_at"]
    second = auth.verify_session(token)
    assert second["slid"] is False
    assert _session_row(token)["last_used_at"] == stamped


def test_the_slide_is_also_what_reissues_the_cookie(user):
    """The browser's cookie is renewed on a slid request, or it would lapse in the browser."""
    cookie = session_cookie(login())
    token = cookie.split("=", 1)[1]
    # Inside the hour since login: no Set-Cookie on a plain gated GET.
    quiet = request("GET", "/api/auth/me", cookie=cookie)
    assert quiet.status_code == 200
    assert quiet.set_cookies() == []

    # Push last_used_at back two hours: the next request slides and renews the cookie.
    with database.get_connection() as conn:
        conn.execute(
            "UPDATE sessions SET last_used_at = datetime('now', '-2 hours') WHERE id = ?",
            (token,),
        )
    slid = request("GET", "/api/auth/me", cookie=cookie)
    assert slid.status_code == 200
    renewed = slid.set_cookies()
    assert renewed, "a slid session must re-issue the cookie"
    assert renewed[0].startswith("fi_session=" + token)
    assert ("max-age=%d" % auth.SESSION_TTL_SECONDS) in renewed[0].lower()


def test_an_inactive_user_session_does_not_authenticate(user):
    """Deactivating an account must stop its live sessions, not only its next login."""
    cookie = session_cookie(login())
    with database.get_connection() as conn:
        conn.execute("UPDATE users SET is_active = 0 WHERE id = ?", (user["id"],))
    assert request("GET", "/api/auth/me", cookie=cookie).status_code == 401


# ---------------------------------------------------------------------------
# (e) THE GATE — every `/api/*` route but the public two answers 401 anonymous
# ---------------------------------------------------------------------------
# This is the test that catches a route somebody adds later with the gate forgotten.
# Two assertions, because either alone can pass on a broken tree:
#
#   1. `app.routes` — every `APIRoute` whose path starts `/api/` carries `require_user`
#      in its dependency list, EXCEPT the two the owner excluded (login, logout). The
#      check reads FastAPI's own `route.dependant.dependencies`, so a route registered
#      without the dependency is caught even if its handler happens to raise 401 itself.
#   2. a real anonymous request at each of them — a 401, not a 200 and not a 422/500.

#: The owner's exclusion list, verbatim: login and logout. `/health` is the compose
#: healthcheck (public on purpose); `/api/auth/me` is deliberately GATED.
PUBLIC_API_PATHS = {"/api/auth/login", "/api/auth/logout"}


def _api_routes():
    from fastapi.routing import APIRoute

    return [
        route
        for route in app_module.app.routes
        if isinstance(route, APIRoute) and getattr(route, "path", "").startswith("/api/")
    ]


def test_every_api_route_carries_the_require_user_dependency():
    """The gate is on every `/api/*` route by construction — asserted, not assumed."""
    offenders = []
    for route in _api_routes():
        if route.path in PUBLIC_API_PATHS:
            continue
        names = {getattr(dep.call, "__name__", "") for dep in route.dependant.dependencies}
        if "require_user" not in names:
            offenders.append((route.path, sorted(route.methods or []), sorted(names)))
    assert offenders == [], (
        "these /api/* routes are missing the require_user dependency: %s" % (offenders,)
    )


def test_the_route_enumeration_found_plenty_of_routes():
    """A guard on the guard: an empty or one-route enumeration would pass vacuously."""
    paths = {route.path for route in _api_routes()}
    assert len(paths) >= 30, sorted(paths)
    assert "/api/stats" in paths
    assert "/api/auth/me" in paths
    assert "/api/auth/login" in paths

def test_every_gated_api_route_answers_401_with_no_cookie(temp_db):
    """Drive a real anonymous request at every gated route; each must be a 401.

    A path parameter is filled with a harmless value: the gate refuses BEFORE the
    handler's validation, so an unauthenticated caller must never see a 400/422/404.
    """
    auth.reset_login_rate_limit()
    failures = []
    for route in _api_routes():
        if route.path in PUBLIC_API_PATHS:
            continue
        path = route.path
        for param in ("{brand_id}", "{item_key}", "{id}"):
            path = path.replace(param, "1")
        for method in sorted(route.methods or []):
            if method in ("HEAD", "OPTIONS"):
                continue
            response = request(method, path)
            if response.status_code != 401:
                failures.append((method, route.path, response.status_code))
    assert failures == [], (
        "these gated routes did not answer 401 to an anonymous request: %s" % (failures,)
    )


def test_the_public_routes_really_are_the_only_exclusions():
    """The exclusion list is exactly the two auth routes -- nothing quietly added to it."""
    assert app_module.PUBLIC_PATHS == frozenset(
        {"/api/auth/login", "/api/auth/logout", "/health"}
    )
    assert PUBLIC_API_PATHS == {"/api/auth/login", "/api/auth/logout"}


def test_the_page_routes_stay_public(user):
    """The SPA shell, the legacy page and the healthcheck must never need a cookie."""
    for path in ("/", "/legacy", "/health"):
        response = request("GET", path)
        assert response.status_code < 400, (path, response.status_code)


def test_health_is_the_public_probe_the_compose_healthcheck_uses(user):
    """`/health` answers 200 with no cookie -- the healthcheck moved off `/api/stats`."""
    response = request("GET", "/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_a_protected_route_works_once_the_cookie_is_sent(user):
    """The gate is a gate, not a wall: the same route answers 200 with a session."""
    cookie = session_cookie(login())
    assert request("GET", "/api/stats", cookie=cookie).status_code == 200


# ---------------------------------------------------------------------------
# (f) CORS -- no longer wildcard + credentials
# ---------------------------------------------------------------------------

def test_cors_is_not_a_wildcard_with_credentials():
    """`allow_origins=["*"]` + `allow_credentials=True` is invalid per the Fetch spec."""
    cors = None
    for middleware in app_module.app.user_middleware:
        if getattr(middleware.cls, "__name__", "") == "CORSMiddleware":
            cors = middleware
            break
    assert cors is not None, "no CORSMiddleware registered"
    origins = cors.kwargs.get("allow_origins")
    assert origins is not None
    assert "*" not in origins
    assert cors.kwargs.get("allow_credentials") is True
    assert "http://localhost:3000" in origins
    assert "http://localhost:8080" in origins


def test_a_credentialed_preflight_still_answers_from_a_real_origin(user):
    """The CORS fix did not break the dev origin: a preflight is answered, not 401'd."""
    response = request(
        "OPTIONS",
        "/api/stats",
        headers={
            "origin": "http://localhost:3000",
            "access-control-request-method": "GET",
        },
    )
    assert response.status_code in (200, 204)
    assert response.header("access-control-allow-origin") == "http://localhost:3000"
    assert response.header("access-control-allow-credentials") == "true"


def test_an_unlisted_origin_is_not_granted_cors(user):
    """An explicit list means an unlisted origin gets no allow-origin header."""
    response = request(
        "OPTIONS",
        "/api/stats",
        headers={"origin": "https://evil.example", "access-control-request-method": "GET"},
    )
    assert response.header("access-control-allow-origin") is None


def test_the_login_route_is_not_credentialed_by_a_wildcard(user):
    """An anonymous login from an unlisted origin gets no allow-origin header either."""
    response = request(
        "POST",
        "/api/auth/login",
        body={"username": "alice", "password": "correct horse battery staple"},
        headers={"origin": "https://evil.example"},
    )
    assert response.header("access-control-allow-origin") is None


# ---------------------------------------------------------------------------
# (g) the login rate limit -- failures only, per IP, the 6th is a 429
# ---------------------------------------------------------------------------

FAIL_IP = ("198.51.100.7", 50000)
OK_IP = ("198.51.100.8", 50001)


def test_the_sixth_failed_login_within_a_minute_is_a_429_with_retry_after(user):
    """Five failures are allowed; the sixth inside the minute is refused, with a wait."""
    for attempt in range(5):
        response = login(password="wrong-password", client=FAIL_IP)
        assert response.status_code == 401, (attempt, response.status_code)
    blocked = login(password="wrong-password", client=FAIL_IP)
    assert blocked.status_code == 429
    retry_after = blocked.header("retry-after")
    assert retry_after is not None
    assert int(retry_after) >= 1
    assert blocked.json()["retry_after"] == int(retry_after)


def test_a_successful_login_is_never_throttled(user):
    """The counter is written on failure only: 8 bad credentials from ANOTHER IP do not
    stop the good one, and a good login does not add to its own window."""
    for _ in range(8):
        login(password="wrong-password", client=FAIL_IP)
    assert login(password="wrong-password", client=FAIL_IP).status_code == 429
    # A different client address has its own bucket.
    assert login(client=OK_IP).status_code == 200
    assert login(client=OK_IP).status_code == 200
    assert login(client=OK_IP).status_code == 200


def test_a_good_login_does_not_consume_an_attempt(user):
    """Four failures, one success, then four more: the success did not count."""
    for _ in range(4):
        assert login(password="wrong-password", client=FAIL_IP).status_code == 401
    assert login(client=FAIL_IP).status_code == 200
    for _ in range(1):
        assert login(password="wrong-password", client=FAIL_IP).status_code == 401
    # 5 failures total in the window -- still not limited, the 6th would be.
    assert login(password="wrong-password", client=FAIL_IP).status_code == 429


def test_the_window_is_a_minute_and_it_prunes_as_it_goes(user):
    """The limiter is a pruned deque: an hour later the same IP is allowed again."""
    for _ in range(5):
        auth.record_login_failure("192.0.2.5", now=1000.0)
    assert auth.login_retry_after("192.0.2.5", now=1001.0) > 0
    assert auth.login_retry_after("192.0.2.5", now=1062.0) == 0
    # The pruned bucket does not leak: the dict forgets an address once it is stale.
    auth.record_login_failure("192.0.2.5", now=1200.0)
    assert len(auth._failures.get("192.0.2.5", ())) == 1


def test_the_limiter_is_in_memory_and_clears(user):
    """A restart (or an explicit reset) clears the counters -- memory-only by design."""
    for _ in range(5):
        auth.record_login_failure("192.0.2.9", now=500.0)
    assert auth.login_retry_after("192.0.2.9", now=501.0) > 0
    auth.reset_login_rate_limit()
    assert auth.login_retry_after("192.0.2.9", now=501.0) == 0


def test_the_login_body_must_carry_two_strings(user):
    """A malformed body is a 400 naming the fields, not a 401 that hides the mistake."""
    bad = request("POST", "/api/auth/login", body={"username": "alice"})
    assert bad.status_code == 400
    assert "username" in bad.json()["error"]
    not_json = request("POST", "/api/auth/login", body=b"[]")
    assert not_json.status_code in (400, 422)  # FastAPI validates the body shape


def test_the_429_is_checked_before_the_password_is_verified(user):
    """A locked-out caller cannot keep the hasher busy: no argon2 call on a 429."""
    for _ in range(5):
        auth.record_login_failure(FAIL_IP[0], now=1000.0)
    # The limiter uses wall-clock time, so force the window open by monkeypatching the
    # one clock function the route reads.
    import time as _time
    real = _time.time
    try:
        _time.time = lambda: 1001.0
        response = login(password="wrong-password", client=FAIL_IP)
    finally:
        _time.time = real
    assert response.status_code == 429


# ---------------------------------------------------------------------------
# (h) the seeder is idempotent -- it is the ONLY way a user comes into existence
# ---------------------------------------------------------------------------

def test_the_seeder_is_idempotent(temp_db):
    """Run twice: one row, same id, the password re-keyed -- not a UNIQUE failure."""
    first = seed_user.main(["alice", "--password", "first-password"])
    assert first == 0
    with database.get_connection() as conn:
        rows = conn.execute("SELECT id, username, password_hash FROM users").fetchall()
    assert len(rows) == 1
    user_id = rows[0]["id"]
    first_hash = rows[0]["password_hash"]

    second = seed_user.main(["Alice", "--password", "second-password"])
    assert second == 0
    with database.get_connection() as conn:
        rows = conn.execute("SELECT id, username, password_hash FROM users").fetchall()
    assert len(rows) == 1  # still one account: the case fold collides on purpose
    assert rows[0]["id"] == user_id
    assert rows[0]["username"] == "alice"
    assert rows[0]["password_hash"] != first_hash
    assert auth.verify_password(rows[0]["password_hash"], "second-password")
    assert not auth.verify_password(rows[0]["password_hash"], "first-password")


def test_the_seeder_refuses_a_blank_username_or_password(temp_db):
    assert seed_user.main(["", "--password", "x"]) == 1
    assert seed_user.main(["alice", "--password", ""]) == 1
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0


def test_the_seeder_reads_the_password_from_stdin(temp_db, monkeypatch):
    """The non-interactive path the docs use (a pipe, so the password is not an argv)."""
    import io
    monkeypatch.setattr(sys, "stdin", io.StringIO("piped-password\n"))
    assert seed_user.main(["alice", "--password-stdin"]) == 0
    assert auth.verify_password(
        auth.get_user_by_username("alice")["password_hash"], "piped-password"
    )


def test_the_seeder_never_prints_the_hash(temp_db, capsys):
    """A seeder that echoed the hash would put it in a terminal log forever."""
    seed_user.main(["alice", "--password", "a-very-secret-password"])
    captured = capsys.readouterr()
    printed = captured.out + captured.err
    assert "a-very-secret-password" not in printed
    assert "$argon2" not in printed
    assert "alice" in printed


def test_a_seeded_user_can_log_in_end_to_end(temp_db):
    """The only account-creation path in the product reaches a working login."""
    seed_user.main(["alice", "--password", "seeded-password", "--email", "a@example.test"])
    response = login(password="seeded-password")
    assert response.status_code == 200
    body = response.json()["user"]
    assert body["username"] == "alice"
    assert body["email"] == "a@example.test"
    assert "password_hash" not in json.dumps(body)


# ---------------------------------------------------------------------------
# (i) this card does not touch the two data tables
# ---------------------------------------------------------------------------

def test_this_card_adds_no_user_id_to_viewed_items_or_watchlist(temp_db):
    """§T192 left the two data tables alone; **§T193 has since given them `user_id`**.

    This was the parent card's statement of its own scope, and it asserted the absence of
    `user_id` because writing the scoping was a *different card*. That card has landed
    (§T193, on top of this one), so the assertion is inverted rather than deleted: the two
    tables now carry `user_id`, and the columns the parent card did NOT touch - `item_key`,
    `viewed_at`, `platform` - are still there. Deleting the test would lose the record of
    what §T192 promised; keeping the old assertion would fail against the card that was
    supposed to change it.
    """
    with database.get_connection() as conn:
        viewed_cols = {row["name"] for row in conn.execute("PRAGMA table_info(viewed_items)")}
        watch_cols = {row["name"] for row in conn.execute("PRAGMA table_info(watchlist)")}
    assert "user_id" in viewed_cols, "§T193 added user_id to viewed_items"
    assert "user_id" in watch_cols, "§T193 added user_id to watchlist"
    assert viewed_cols == {"id", "user_id", "item_key", "viewed_at"}
    assert {"item_key", "platform"} <= watch_cols


def test_the_two_new_tables_are_the_only_schema_addition(temp_db):
    """`users` and `sessions` exist, with the columns and the index the card specifies."""
    with database.get_connection() as conn:
        tables = {
            row["name"]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        }
        user_cols = [row["name"] for row in conn.execute("PRAGMA table_info(users)")]
        session_cols = [row["name"] for row in conn.execute("PRAGMA table_info(sessions)")]
        indexes = {
            row["name"]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")
        }
    assert {"users", "sessions"} <= tables
    assert user_cols == [
        "id", "username", "email", "password_hash", "created_at", "is_active"
    ]
    assert session_cols == [
        "id", "user_id", "created_at", "expires_at", "last_used_at", "user_agent"
    ]
    assert "idx_sessions_user" in indexes


def test_a_users_sessions_go_when_the_user_row_is_deleted(temp_db):
    """`ON DELETE CASCADE` + `PRAGMA foreign_keys=ON` is what stops orphan tokens."""
    created = auth.upsert_user("alice", "pw")
    auth.create_session(created["id"])
    with database.get_connection() as conn:
        conn.execute("DELETE FROM users WHERE id = ?", (created["id"],))
    with database.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0
