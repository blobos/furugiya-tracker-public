#!/usr/bin/env python3
"""§T192 -- create (or re-key) the ONE dashboard user. There is no register route.

The owner's decision 1 (2026-12-26): **no `POST /api/auth/register`**; a user comes into
existence through a one-off CLI script. This is that script, and it is deliberately the
only door: `auth.upsert_user()` is the implementation and this file is a thin CLI over it,
so there is one hash-and-write path rather than two that could disagree.

Why a CLI and not `BOOTSTRAP_USER`/`BOOTSTRAP_PASSWORD` env vars on startup: the password
would live in `.env` (published in `docker compose config`, in `docker inspect`, and in
every process environment) and the app would keep re-writing the row on every boot. A
one-off command takes the password from a prompt (or stdin) and writes a hash once.

**Idempotent.** Run it twice with the same username and it rewrites that row's hash in
place (`created: false`) instead of failing on the UNIQUE index or creating a second
account; run it with a new password and that is how a password is changed, because there
is no reset-email route either.

Usage (inside the image, against the mounted `tracker_data` volume):

    docker compose run --rm --entrypoint python worker tools/seed_user.py alice
    docker compose run --rm --entrypoint python worker tools/seed_user.py alice --email a@example.test
    printf 'the-password\n' | docker compose run --rm --entrypoint python worker \\
        tools/seed_user.py alice --password-stdin

With no `--password` and no `--password-stdin` the password is prompted for twice with
`getpass` (nothing echoed, nothing in the shell history) and the two entries must match.
The username is stored case-folded (`auth.normalise_username`), so `Alice` and `alice`
are the same account.

Exit code: 0 written (created or updated), 1 refused (blank username/password, mismatched
prompt, bad usage).
"""
import argparse
import getpass
import sys
from pathlib import Path
from typing import List, Optional

# `python tools/seed_user.py` puts `tools/` on sys.path, not the app directory; bootstrap
# it first (the same trick `purge_mercari_padding.py` and `probe_mercari_gate.py` use).
PYTHON_APP_DIR = Path(__file__).resolve().parent.parent
if str(PYTHON_APP_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_APP_DIR))

import auth  # noqa: E402  (after the sys.path bootstrap above)
import database  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="seed_user.py",
        description="Create or re-key the single dashboard user (§T192). Idempotent.",
    )
    parser.add_argument("username", nargs="?", help="the login name (stored case-folded)")
    parser.add_argument("--username", dest="username_opt", default=None,
                        help="the login name, as a flag")
    parser.add_argument("--email", default=None, help="optional contact address")
    parser.add_argument("--password", default=None,
                        help="the password (prefer the prompt: this one is in the shell history)")
    parser.add_argument("--password-stdin", action="store_true",
                        help="read the password from the first line of stdin")
    parser.add_argument("--inactive", action="store_true",
                        help="write the row with is_active = 0 (a disabled account)")
    return parser


def read_password(args: argparse.Namespace) -> Optional[str]:
    """The password from the flag, stdin, or a confirmation prompt — `None` on mismatch."""
    if args.password is not None:
        return args.password
    if args.password_stdin:
        return sys.stdin.readline().rstrip("\n").rstrip("\r")
    first = getpass.getpass("password: ")
    second = getpass.getpass("repeat password: ")
    if first != second:
        print("refused: the two password entries do not match", file=sys.stderr)
        return None
    return first


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    username = args.username_opt if args.username_opt is not None else args.username
    if not username or not username.strip():
        parser.print_usage(sys.stderr)
        print("refused: a username is required", file=sys.stderr)
        return 1
    password = read_password(args)
    if password is None:
        return 1
    if not password:
        print("refused: the password must not be blank", file=sys.stderr)
        return 1

    # `init_db()` first so the script works against a volume that has never booted: the
    # tables it needs are the same `CREATE TABLE IF NOT EXISTS` the app runs at startup.
    database.init_db()
    try:
        result = auth.upsert_user(
            username, password, email=args.email, active=not args.inactive
        )
    except ValueError as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 1

    verb = "created" if result["created"] else "updated"
    print(
        f"user {verb}: id={result['id']} username={result['username']!r} "
        f"email={result['email'] or '(none)'}"
    )
    print("the password hash is stored; it is never printed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
