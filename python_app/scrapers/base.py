import asyncio
import json
import os
import random
import re
import secrets
import socket
import time
import unicodedata
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Optional, List, Dict, Any, Callable, Mapping, Sequence, Tuple, Union
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from config import (
    BROWSER_PROFILE_DIR, 
    DEFAULT_HEADLESS, 
    DEFAULT_PAGE_TIMEOUT_MS,
    MIN_REQUEST_DELAY_SEC,
    MAX_REQUEST_DELAY_SEC,
    MAX_PAGES_PER_TARGET,
    MAX_KEPT_PER_TARGET,
    PADDING_TAIL_RATIO,
    PADDING_TAIL_MIN_PAGES,
    max_pages_for,
    ALLOW_INTERACTIVE_CAPTCHA,
    CAPTCHA_WAIT_TIMEOUT_SEC,
    CAPTCHA_STATE_DIR,
)

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

# ---------------------------------------------------------------------------
# Anti-bot / CAPTCHA detection markers (PLAN.md section 9)
# ---------------------------------------------------------------------------
# Markers that mean a WAF (Akamai, etc.) served a HARD block with NO interactive
# challenge to solve. Nothing we can do from this box except skip + log clearly.
#
# `アクセスが集中しております` is Rakuten's "access is concentrated" overload page: it
# answers HTTP 503 with a full HTML error document and no item grid. It is a rate
# limit, not a challenge -- there is nothing for a human to solve, and retrying the
# same target a second later only extends the block (§T29).
HARD_BLOCK_MARKERS = (
    "access denied",
    "you don't have permission",
    "you do not have permission",
    "site owner may have set restrictions",
    "request denied",
    "アクセスが集中しております",
)

# URL fragments that indicate an interactive anti-bot challenge page has taken
# over navigation (Mercari "_sec/cp_challenge", Cloudflare challenge-platform).
CHALLENGE_URL_MARKERS = (
    "/_sec/cp_challenge",
    "/cdn-cgi/challenge-platform",
    "/cdn-cgi/bm/",
    "challenge-platform",
)

# Visible-text markers for an interactive challenge (reCAPTCHA / CF "Attention
# Required" / "verify you're a human" / Akamai sensor challenge).
CHALLENGE_TEXT_MARKERS = (
    "verify you're a human",
    "cf-browser-verification",
    "challenge-platform",
    "recaptcha",
    "g-recaptcha",
    "are you a human",
    "attention required",
)

# Page states a WAF can leave us in.
OK = "ok"
ACCESS_DENIED = "access_denied"
CHALLENGE = "challenge"

# Why a target was skipped/blocked, surfaced to the UI so it can tell a hard IP
# ban (unsolvable by any human) apart from a challenge the user gave up on.
REASON_ACCESS_DENIED = "access_denied"
REASON_CHALLENGE_NOT_ALLOWED = "challenge_not_allowed"
REASON_CHALLENGE_TIMEOUT = "challenge_timeout"
REASON_CANCELLED = "cancelled"
REASON_RECHALLENGED = "rechallenged_after_ack"

# Allow-human-solve policy for this process. Defaults to the env config value;
# worker.py can override it via --allow-captcha before a scan starts.
_CAPTCHA_ALLOWED: bool = ALLOW_INTERACTIVE_CAPTCHA


def set_captcha_allowed(allowed: bool):
    """Set whether interactive challenges may block and wait for a human ack."""
    global _CAPTCHA_ALLOWED
    _CAPTCHA_ALLOWED = bool(allowed)


def captcha_allowed() -> bool:
    return _CAPTCHA_ALLOWED


# ---------------------------------------------------------------------------
# Pending interactive-challenge state. The browser scan registers a pending
# challenge here, blocks waiting for a human, and /api/scan/ack resolves it.
# ---------------------------------------------------------------------------
_PENDING_CAPTCHA: Optional[Dict[str, Any]] = None

# A pending challenge older than this is assumed to belong to a scan that died
# without cleaning up, and is discarded on read.
STALE_PENDING_GRACE_SEC = 120

# Platform/URLs that were hard-blocked (or challenge-not-allowed) during the
# current scan, exposed to /api/scan/status so the UI can show it was skipped.
_WAF_BLOCKS: List[Dict[str, str]] = []


def _state_file() -> Path:
    return Path(CAPTCHA_STATE_DIR) / "pending_challenge.json"


def _cancel_file() -> Path:
    return Path(CAPTCHA_STATE_DIR) / "cancelled_challenge.json"


def _write_state(path: Path, payload: Dict[str, Any]) -> None:
    """Atomically write a small JSON state file (best effort; never raises)."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps(payload), encoding="utf-8")
        os.replace(tmp, path)
    except Exception as exc:
        print(f"[CAPTCHA] state write failed ({path}): {exc}")


def _read_state(path: Path) -> Optional[Dict[str, Any]]:
    """Read a small JSON state file; None when missing, empty or corrupt."""
    try:
        if not path.exists():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _delete_state(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except Exception as exc:
        print(f"[CAPTCHA] state cleanup failed ({path}): {exc}")


def _age_sec(state: Dict[str, Any]) -> float:
    try:
        # The state file stores a naive UTC stamp ('YYYY-MM-DD HH:MM:SS'). Tag it as
        # UTC before subtracting, or aware-minus-naive raises TypeError (TASKS.md §T26).
        created = datetime.strptime(
            str(state.get("created_at") or ""), "%Y-%m-%d %H:%M:%S"
        ).replace(tzinfo=UTC)
    except Exception:
        return 0.0
    return max(0.0, (datetime.now(UTC) - created).total_seconds())


def get_pending_captcha() -> Optional[Dict[str, Any]]:
    """Return a copy of the pending challenge state (or None).

    The shared file is authoritative so the API process and any separate
    `worker.py` run agree on the state; the in-memory mirror is only consulted
    when the file layer is unavailable.
    """
    state = _read_state(_state_file())
    if state is None:
        if _PENDING_CAPTCHA and _age_sec(_PENDING_CAPTCHA) > CAPTCHA_WAIT_TIMEOUT_SEC + STALE_PENDING_GRACE_SEC:
            force_clear_pending_captcha()
            return None
        return dict(_PENDING_CAPTCHA) if _PENDING_CAPTCHA else None
    if _age_sec(state) > CAPTCHA_WAIT_TIMEOUT_SEC + STALE_PENDING_GRACE_SEC:
        print("[CAPTCHA] discarding stale pending challenge (previous scan never cleaned up).")
        force_clear_pending_captcha()
        return None
    return dict(state)


def set_pending_captcha(platform: str, url: str, challenge_url: Optional[str] = None) -> str:
    """Register an interactive challenge and return a human-ack token."""
    global _PENDING_CAPTCHA
    _PENDING_CAPTCHA = {
        "token": secrets.token_urlsafe(16),
        "platform": platform,
        "url": url,
        "challenge_url": challenge_url or url,
        "created_at": datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
    }
    # A fresh challenge supersedes any earlier "gave up" marker.
    _delete_state(_cancel_file())
    _write_state(_state_file(), _PENDING_CAPTCHA)
    return _PENDING_CAPTCHA["token"]


def clear_pending_captcha(token: str) -> bool:
    """Resolve a pending challenge if `token` matches. Returns True on ack."""
    global _PENDING_CAPTCHA
    pending = get_pending_captcha()
    if not pending or pending.get("token") != token:
        return False
    _PENDING_CAPTCHA = None
    _delete_state(_state_file())
    return True


def force_clear_pending_captcha():
    """Drop the pending challenge (scan finished/crashed, or a hard reset)."""
    global _PENDING_CAPTCHA
    _PENDING_CAPTCHA = None
    _delete_state(_state_file())


def cancel_pending_captcha() -> Optional[str]:
    """Human gave up: stop the wait and mark the in-flight token as cancelled.

    Returns the cancelled token (None when nothing was pending). The waiting scan
    stops immediately, and `was_captcha_cancelled` lets `ensure_page_ok` skip the
    target instead of re-navigating straight back into the same challenge.
    """
    global _PENDING_CAPTCHA
    pending = get_pending_captcha()
    if not pending:
        return None
    token = pending.get("token")
    _PENDING_CAPTCHA = None
    _write_state(_cancel_file(), {"token": token})
    _delete_state(_state_file())
    return token


def was_captcha_cancelled(token: Optional[str]) -> bool:
    """True if `token` was cancelled by the human (as opposed to acked/solved)."""
    if not token:
        return False
    return (_read_state(_cancel_file()) or {}).get("token") == token


def reset_waf_blocks():
    """Clear the per-scan blocked-target telemetry + cancellation marker."""
    global _WAF_BLOCKS
    _WAF_BLOCKS = []
    _delete_state(_cancel_file())


def get_waf_blocks() -> List[Dict[str, str]]:
    return list(_WAF_BLOCKS)


def _record_waf_block(platform: str, url: str, reason: str = "unspecified"):
    """Record a skipped target with the reason, so the UI can explain the skip."""
    entry = {"platform": platform, "url": url, "reason": reason}
    if not any(
        b.get("platform") == platform and b.get("url") == url and b.get("reason") == reason
        for b in _WAF_BLOCKS
    ):
        _WAF_BLOCKS.append(entry)

async def polite_sleep(min_sec: float = MIN_REQUEST_DELAY_SEC, max_sec: float = MAX_REQUEST_DELAY_SEC):
    """Randomized human jitter between scrapes to avoid rate limiting."""
    delay = random.uniform(min_sec, max_sec)
    await asyncio.sleep(delay)

async def wait_for_any(page, selectors: List[str], timeout: float = 35.0, interval: float = 1.0) -> bool:
    """
    Poll until at least one element matching any of `selectors` is present.

    Unlike Playwright's `wait_for_selector` (whose default state is "visible"
    and which can miss async-hydrated grids), this polls with authoritative
    element counts on a short interval. That lets Shopify/Searchanise/lazy
    pipelines that briefly unmount and re-mount SSR cards settle first.

    Returns True if any selector matched within `timeout` seconds.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for sel in selectors:
            try:
                if await page.locator(sel).count() > 0:
                    return True
            except Exception:
                pass
        await asyncio.sleep(interval)
    return False

async def count_selector(page, selector: str) -> int:
    """
    Read-only probe: how many elements currently match `selector` (or -1 when the
    page cannot be queried).

    Used by the T0 triage harness (`python_app/tools/triage.py`) to tell "the grid
    never rendered" (0 hits -- a WAF block or selector drift) apart from "the grid
    rendered but the scraper dropped every row".
    """
    try:
        return int(
            await page.evaluate(
                "(sel) => document.querySelectorAll(sel).length", selector
            )
        )
    except Exception:
        return -1


# ---------------------------------------------------------------------------
# Advertised-vs-read parity (TASKS.md section T13.2)
# ---------------------------------------------------------------------------
# "Cards on the page" and "cards the parser accepts" are different populations:
# bazzstore's Searchanise widget renders ~223 tiles of which the reader keeps ~6 (it
# skips tiles with no `/products/` link, no title or no parseable price), so
# read/hits was ~3% for reasons that have nothing to do with the page walk. Rather
# than duplicate every scraper's accept rule in the harness, a `read_page` callback
# may return `(kept, examined)` instead of a bare list: `kept` are the rows it would
# store, `examined` how many cards its reader looked at before applying its own
# accept / off-brand rule. `paginate()` then records, per page, cards -> examined ->
# kept, which tells parser loss (examined < cards: the reader skipped cards) apart
# from gate loss (kept < examined: the brand gate dropped them) apart from depth
# loss (kept < advertised: the walk stopped before the result set ended).


async def count_cards(page, selector: str) -> Optional[int]:
    """How many cards `selector` currently matches anywhere in the document.

    None (never -1) when the page cannot be queried, so a caller can tell "not
    measurable" from "zero cards". `paginate()` uses the difference between this
    and the *unmatched* count to measure how much of the grid it dropped, which is
    what keeps advertised-vs-read parity an honest number (TASKS.md §T13.2).
    """
    hits = await count_selector(page, selector)
    return None if hits < 0 else hits


# Number-shaped text an item grid prints above itself: the count an English or
# Japanese search page advertises for the whole result set ("1,234 items",
# "124 件の結果を表示", "商品 (665)", "841 hits"). Anchored on those unit words so a
# price ("¥4,390") or a page number ("1 / 42") is not mistaken for a result count.
_ADVERTISED_PATTERNS = (
    # 「全841件」 first, on purpose: Rakuten's search header reads "1〜45件（全841件）",
    # and the generic 「N件」 pattern below matches the leftmost number — the page
    # size — which would turn a 19-page result set into a 1-page "parity" of 1,789%.
    # Only this store states a total this way; the others fall through to the generic
    # patterns unchanged.
    re.compile(r"全\s*([0-9][0-9,]{0,8})\s*件"),
    re.compile(r"([0-9][0-9,]{0,8})\s*件"),
    re.compile(r"([0-9][0-9,]{0,8})\s*(?:items?|results?|hits?)\b", re.IGNORECASE),
    re.compile(r"([0-9][0-9,]{0,8})\s*(?:products?|matches?)\b", re.IGNORECASE),
)


async def advertised_count(page) -> Optional[int]:
    """The result count the loaded page advertises, or None when it states none.

    Read from one selection only (`[class*=result]`, `[class*=count]`,
    `[class*=toolbar]`, `h1`, `p`) rather than the whole body, so the first match
    is the grid's own header and not a recommendation strip further down. The page's
    own `<meta name="description">` is appended as a fallback: Rakuten renders the
    grid client-side and hydrates away from a near-empty body, but its head always
    states the total ("…メンズファッション）96件 人気の商品…"), which is the number
    §T13.2(b) is about. Purely diagnostic: nothing in the sweep branches on it, it
    fills the ADVERTISED column of `tools/triage.py` and the `adv=` field of the
    `[PAGE]` line.
    """
    try:
        text = await page.evaluate(
            """() => {
                const nodes = document.querySelectorAll(
                    '[class*="result"], [class*="count"], [class*="toolbar"], h1, p'
                );
                const out = [];
                for (const el of nodes) {
                    const t = (el.textContent || '').trim();
                    if (t && t.length <= 120) out.push(t);
                    if (out.length >= 60) break;
                }
                const meta = document.querySelector('meta[name="description"]');
                if (meta && meta.content) out.push(meta.content.trim());
                return out.join('\\n');
            }"""
        )
    except Exception:
        return None
    if not isinstance(text, str):
        # A page stub that answers every script with its own fixture data: there is
        # no count to read, and that must read as "not measured", never as a crash.
        return None
    for line in text.splitlines():
        for pattern in _ADVERTISED_PATTERNS:
            match = pattern.search(line)
            if match:
                try:
                    return int(match.group(1).replace(",", ""))
                except ValueError:
                    continue
    return None


# ---------------------------------------------------------------------------
# Brand relevance matching (TASKS.md section T6)
# ---------------------------------------------------------------------------
# Rakuten does not treat a search term as a brand filter: a query with few real
# hits is padded with "similar" items (the Beautiful People used-clothing search
# pads its later pages with other houses' stock). Every card used to be stored
# under the target's brand name, so those padding rows showed up under a brand
# they have nothing to do with. The helpers below decide whether a card title
# actually names the brand we searched for.
#
# Matching is on a *normalised* form (NFKC, lowercase, punctuation and spaces
# removed) so a spaced spelling, a glued spelling and the catalog's own spelling
# of one name are the same token.
_NON_MATCH_CHARS = re.compile(r"[^0-9a-z\u3040-\u30ff\u4e00-\u9fff]+")
_TITLE_TOKEN_SPLIT = re.compile(r"[^0-9a-z\u3040-\u30ff\u4e00-\u9fff]+")
_PARENTHETICAL = re.compile(r"[\(（][^\)）]*[\)）]")

# Aliases shorter than MIN_ALIAS_LENGTH are dropped entirely (a single character
# matches everything). Ones shorter than SHORT_ALIAS_LENGTH are not trusted as
# substrings: a two-kana Japanese alias sits inside longer apparel words (a belt
# cut, a sweatshirt, a lace fabric), so it may only match as a whole title token,
# never as a fragment.
MIN_ALIAS_LENGTH = 2
SHORT_ALIAS_LENGTH = 3

# >>> T90 PRIVATE BRAND DATA -- BEGIN (the one region the published mirror does not get)
# ===========================================================================
# This is the public copy of the region. In the private tree it is the measured
# deny-list of OTHER labels' product words; here it is EMPTY, and every word that was
# in it lives only in the private file.
#
# `FALSE_FRIEND_WORDS` may NOT be deleted, in either copy: it is a lexical deny-list
# of other labels' product words, unknowable at character level (a brand glued to
# its own line name is the same string shape), and `tools/purge_rakuten_padding.py`
# imports it.
#
# An EMPTY deny-list is a safe no-op, in the code and not merely by luck:
# `_latin_alias_hits_false_friend()` returns "not a false friend" before its loop
# when the set is empty, so no occurrence is ever rejected. Nothing else in the
# module indexes or dereferences the set, so this copy imports, parses and runs.
FALSE_FRIEND_WORDS = frozenset()
# <<< T90 PRIVATE BRAND DATA -- END

_LATIN_WORD = re.compile(r"[a-z]+")
# The run of letters immediately after a match, for the false-friend check.
_LATIN_TAIL = re.compile(r"[a-z]+")

# >>> T90 SHARED ALIAS SET -- BEGIN (identical in both trees, by decision)
# `UNSPACED_ALIASES` is NOT brand data and is NOT emptied in the public copy. It names
# the one alias that must be written as one unbroken run (§T69), and emptying it would
# make the public copy accept `Double T-Shirt Black` -- a verdict change, which §T90
# forbids. The user's decision (2026-11-24): the public copy keeps it.
# `tests/test_private_brand_block.py` asserts this region is byte-identical in both.
UNSPACED_ALIASES = frozenset({"mihara"})
# <<< T90 SHARED ALIAS SET -- END
# One marker per run of stripped separators, in the separator view. U+00B7 sits
# outside every kept character class, so it can never be part of a brand name.
_SEPARATOR_MARK = "\u00b7"


def normalize_match_text(text: str) -> str:
    """Comparison form for brand names and listing titles."""
    if not text:
        return ""
    return _NON_MATCH_CHARS.sub("", unicodedata.normalize("NFKC", text).lower())


def normalize_separator_text(text: str) -> str:
    """`normalize_match_text()` that remembers where the separators were (§T69).

    Every run of characters the collapsed form drops becomes one
    `_SEPARATOR_MARK`:

        "DOUBLE T シャツ"      -> "double·tシャツ"    (the space is visible)
        "Double  T ジャケット" -> "double·tジャケット" (a whole run is ONE marker)
        "DEVOAHooded"          -> "devoahooded"       (no separator, no marker)

    Used only by the `UNSPACED_ALIASES` rule; the rest of the matcher keeps using
    the ordinary collapsed form, so no existing verdict can change.
    """
    if not text:
        return ""
    return _NON_MATCH_CHARS.sub(_SEPARATOR_MARK, unicodedata.normalize("NFKC", text).lower())


def _title_tokens(text: str) -> List[str]:
    """Normalised words of a title, for the strict short-alias rule."""
    if not text:
        return []
    parts = _TITLE_TOKEN_SPLIT.split(unicodedata.normalize("NFKC", text).lower())
    return [p for p in parts if p]


def _latin_words(text: str) -> List[str]:
    """The runs of ASCII letters in a title, in order (section T47).

    Digits and separators are dropped, so they *are* boundaries: a title written
    "BRAND2" or "brand-2" still offers the word "brand", while a run that glues
    the alias to another word offers only the glued run.
    """
    if not text:
        return []
    return _LATIN_WORD.findall(unicodedata.normalize("NFKC", text).lower())


def _latin_alias_hits_false_friend(alias: str, haystack: str) -> bool:
    """True when EVERY occurrence of `alias` runs into a false-friend word.

    `alias` is the normalised spelling, `haystack` the collapsed title. An
    occurrence "runs into" a word when the letters immediately following it,
    prefixed by the alias' own last letter, spell an entry of
    `FALSE_FRIEND_WORDS`. With a hypothetical alias `brandx`:

        "brandx" + "aked..."   -> "xaked"     (BRANDX AKED -- a product word)
        "brandx" + "ailed..."  -> "xailed"    (BRANDX AILED -- the same shape)

    An alias followed by a plain word of its own line gives the last letter plus
    that word, which is not on the list, so an unknown continuation keeps the
    row: the deny-list only removes what was measured.

    Returning "every occurrence is a false friend" is what makes a title like
    "ブランドX brandx × ALO YOGA BRANDX" still match: one clean occurrence is
    enough to keep it.
    """
    if not alias or not haystack:
        return False
    seen = False
    start = haystack.find(alias)
    while start != -1:
        seen = True
        tail = _LATIN_TAIL.match(haystack, start + len(alias))
        if tail:
            # The alias' last letter + the run that follows it is the word the
            # alias is hiding inside (a two-letter alias' last letter plus the rest).
            following = alias[-1] + tail.group(0)
            if not FALSE_FRIEND_WORDS:
                # §T90: the public copy ships the deny-list empty. Nothing is a false
                # friend, so every occurrence names the brand -- said in the code so an
                # empty set can never mean "reject" (with no loops left, the `for/else`
                # below would otherwise fall through to the bottom and return `seen`).
                return False
            for size in range(2, len(following) + 1):
                if following[:size] in FALSE_FRIEND_WORDS:
                    break
            else:
                return False  # this occurrence names the brand cleanly
        else:
            return False  # end of the letters: nothing follows, so it is clean
        start = haystack.find(alias, start + 1)
    return seen


def _has_japanese(text: str) -> bool:
    """True when `text` carries a kana or ideograph character (§T48)."""
    if not text:
        return False
    return any(
        "\u3040" <= ch <= "\u30ff" or "\u4e00" <= ch <= "\u9fff"
        for ch in normalize_match_text(text)
    )


def _is_latin_alias(normalised: str) -> bool:
    """True when a normalised alias is nothing but ASCII letters (T47).

    Japanese aliases are unspaced by nature -- the kana spelling of a short-alias
    row must keep matching as a fragment -- and an alias carrying digits
    ("31phillip") is a spelling the word-run rule cannot express. Both keep the
    pre-T47 substring behaviour.
    """
    return bool(normalised) and all("a" <= ch <= "z" for ch in normalised)


def _has_unbroken_alias(alias: str, separator_haystack: str) -> bool:
    """True when `alias` appears in the title as one unbroken run (§T69).

    `separator_haystack` is `normalize_separator_text(title)`. An occurrence is
    unbroken when no `_SEPARATOR_MARK` falls inside it:

        "mihara ジャケット"       -> "mihara·ジャケット"   -> unbroken
        "【中古】miharaコート"     -> "中古·miharaコート"   -> unbroken (glued to CJK)
        "asics×mihara"            -> "asics·mihara"       -> unbroken (separator outside)
        "MIHARA T シャツ"          -> "mihara·t·シャツ"     -> STITCHED
        "mihara t"                -> "mihara·t"           -> STITCHED
        "mihara-t シャツ"          -> "mihara·t·シャツ"     -> STITCHED

    A marker only exists where the title had a separator, so this can never
    reject a brand glued to its own line name: `DEVO`+`AHooded` is one run.
    """
    if not alias or not separator_haystack:
        return False
    start = separator_haystack.find(alias)
    while start != -1:
        if _SEPARATOR_MARK not in separator_haystack[start : start + len(alias)]:
            return True
        start = separator_haystack.find(alias, start + 1)
    return False


def _alias_matches(
    normalised: str,
    haystack: str,
    tokens: Sequence[str],
    separator_haystack: str = "",
) -> bool:
    """The one place the brand-name rule lives (T13.3 + T47 + T69).

    `haystack` and `tokens` are the two prepared views of one title: the
    collapsed form the gate started with, and its whole normalised tokens (for
    aliases shorter than SHORT_ALIAS_LENGTH). `separator_haystack` is the third
    view, used only by the `UNSPACED_ALIASES` rule. Keeping the decision here is
    what makes `matches_brand_aliases()` and `resolve_card_brand()` unable to
    disagree.
    """
    if not normalised:
        return False
    if len(normalised) >= SHORT_ALIAS_LENGTH:
        if normalised not in haystack:
            return False
        if _is_latin_alias(normalised):
            # §T69: a handful of aliases must be written as one word. The check is
            # an allow-list, so every other alias takes exactly the path it took
            # before this card -- that is what keeps §T47's verdicts unchanged.
            if normalised in UNSPACED_ALIASES and not _has_unbroken_alias(
                normalised, separator_haystack
            ):
                return False
            return not _latin_alias_hits_false_friend(normalised, haystack)
        return True
    return normalised in tokens


def brand_aliases(
    name: str = "",
    japanese_name: str = "",
    keyword: str = "",
    extra: str = "",
) -> List[str]:
    """Every normalised spelling of a brand that a listing title may carry.

    `name` and `japanese_name` contribute their full form plus a form without any
    parenthetical suffix (the catalog labels lines as "Comme des Garçons (Multi)",
    "Yohji Yamamoto (All Lines)" -- nobody writes those in a listing title).
    A >=3-word `name` also contributes its first two words, because marketplace
    titles routinely drop the line suffix ("Yohji Yamamoto" for "Yohji Yamamoto
    POUR HOMME"). `keyword` and `extra` (comma-separated) are the escape hatch for
    spellings no rule can derive, e.g. a catalog's documented typo alias.
    """
    candidates: List[str] = []
    for value in (name, japanese_name):
        if not value:
            continue
        candidates.append(value)
        candidates.append(_PARENTHETICAL.sub(" ", value))

    # §T48: `keyword` is the *search term* a store target pages with, which is not
    # always a spelling of the name -- one curated row's keyword is a category
    # (a belt), the reason its store search is pages of other brands' belts. A
    # Japanese spelling is always derivable from `japanese_name` and an ASCII one
    # is what a keyword is for, so a Japanese keyword is dropped here. Without this
    # the write path would file every category row as that brand -- the same
    # mislabelling in a new place.
    if keyword and not _has_japanese(keyword):
        candidates.append(keyword.strip().strip("\"'"))

    candidates.extend(part for part in re.split(r"[,、]", extra or ""))

    words = [w for w in re.split(r"\s+", (name or "").strip()) if w]
    if len(words) >= 3:
        candidates.append(" ".join(words[:2]))

    aliases: List[str] = []
    for value in candidates:
        normalised = normalize_match_text(value)
        if len(normalised) >= MIN_ALIAS_LENGTH and normalised not in aliases:
            aliases.append(normalised)
    return aliases


def matches_brand_aliases(title: str, aliases: Sequence[str]) -> bool:
    """True when `title` names the brand.

    Aliases of SHORT_ALIAS_LENGTH+ characters match against the collapsed title
    -- that is what makes a glued "【中古】BRAND ストライプ..." and a spaced
    "BRAND" one hit. A **Latin** alias is then rejected when every one of its
    occurrences runs into a known false-friend word, so an alias matches
    "BRAND ジャケット" / "asics×BRAND" / "BRAND EMBROIDERED" but not a title whose
    only occurrence hides inside a false-friend word (TASKS.md section T47 --
    see `FALSE_FRIEND_WORDS` for why a whole-word rule cannot be used here).
    Shorter aliases must equal one whole title token, so a two-kana alias
    matches "AB シャツ" but not "ABCD" or "ABCDEF".

    An empty alias list means "no evidence either way" and passes everything
    through: a target whose brand could not be resolved from the catalog must
    never silently lose its whole page.
    """
    if not aliases:
        return True
    haystack = normalize_match_text(title)
    if not haystack:
        return False
    tokens = _title_tokens(title)
    separator_haystack = normalize_separator_text(title)
    for alias in aliases:
        normalised = normalize_match_text(alias) or alias
        if _alias_matches(normalised, haystack, tokens, separator_haystack):
            return True
    return False


def aliases_for_target(target: Dict[str, Any]) -> List[str]:
    """Alias list for a row from `database.get_targets()`.

    `get_targets()` joins the brand row, so a resolved target carries the catalog
    name, Japanese name, keyword and alias list. An unresolved target (brand_id
    NULL) falls back to its label, with any "(rakuten)"-style suffix stripped, so
    the gate still has something to match instead of silently passing every card.
    """
    return brand_aliases(
        name=target.get("brand_name") or target.get("label") or "",
        japanese_name=target.get("japanese_name") or "",
        keyword=target.get("brand_keyword") or "",
        extra=target.get("brand_aliases") or "",
    )


# ---------------------------------------------------------------------------
# Consignment brand gate (TASKS.md section T13.3)
# ---------------------------------------------------------------------------
# A multi-brand consignment store answers *any* query with whatever it stocks for
# it, and `vector_park` / `trefac` / `bazzstore` used to stamp every card with the
# *target's* brand -- so another house's tee filed under the searched brand, or an
# ASICS sneaker filed as Comme des Garçons. The card's own brand field decides;
# the title alias gate is the fallback for stores whose search cards render no
# brand at all (bazzstore's Searchanise tiles). Both rules reuse
# `matches_brand_aliases()`, so the gate and `tools/purge_offbrand_gate.py` can
# never disagree about a row.
DROP_OFF_BRAND = "off_brand"
DROP_NO_PRICE = "no_price"

# The card-side brand field the gate reads; stripped before the row is stored.
CARD_BRAND_FIELD = "card_brand"

# What a row is filed under when nothing can name its brand (§T48). A real,
# non-empty value on purpose: `database._brand_clause()` folds it into the
# brand filter and the brand grouping, so the row is still listed and still
# counted -- and visibly unresolved, instead of silently dropped or filed under
# a card value that is not a brand ("ベルト", "Mercari Search").
UNRESOLVED_BRAND = "Unresolved"


def resolve_card_brand(
    card_brands: Union[str, Sequence[str], None],
    title: str = "",
    aliases: Optional[Sequence[str]] = None,
) -> str:
    """The brand a card really belongs to, or "" when it is not the searched one.

    - The card's own brand (vendor / printed brand line) wins and is matched
      against the target's aliases, so a collaboration (`asics×BRAND`) still
      resolves to the searched brand.
    - With no card brand, the title is gated the same way: that is the only
      card-side signal bazzstore exposes.
    - An empty alias list cannot prove anything, so nothing is dropped: the first
      card brand (or the title) is kept, and the caller falls back to the target.
    """
    if isinstance(card_brands, str):
        candidates = [card_brands] if card_brands.strip() else []
    else:
        candidates = [c for c in (card_brands or []) if c and c.strip()]
    wanted = [a for a in (aliases or []) if a]
    if not wanted:
        # No aliases to match against: report what the card says and let the caller
        # fall back to the target's label. A title is never a brand name.
        return candidates[0].strip() if candidates else ""
    for candidate in candidates:
        for alias in wanted:
            if matches_brand_aliases(candidate, [alias]):
                return alias
    if candidates:
        # The card names a brand and it is not ours: no title fallback, or a
        # collaboration's other half could sneak the row back in.
        return ""
    if matches_brand_aliases(title, wanted):
        # The title glues the brand to the product name; report the matching alias.
        # The same helper decides, so this loop can only agree with the gate.
        haystack = normalize_match_text(title)
        tokens = _title_tokens(title)
        separator_haystack = normalize_separator_text(title)
        for alias in wanted:
            normalised = normalize_match_text(alias) or alias
            if _alias_matches(normalised, haystack, tokens, separator_haystack):
                return alias
        return wanted[0]
    return ""


# ---------------------------------------------------------------------------
# The catalogue spelling of a stored row's brand_name (TASKS.md section T48)
# ---------------------------------------------------------------------------
# `resolve_card_brand()` above answers "is this card the brand we searched?" by
# returning the *matching alias* -- and an alias is a normalised comparison key
# ("commedesgarcons", "コムデギャルソン"), never a display name. `upsert_listing()`
# stores whatever the caller hands it, so the alias reached `listings.brand_name`
# verbatim and the row was filed under a spelling no brand filter and no brand
# group recognises: bazzstore's Storefront `vendor` is written "commedesgarcons",
# vector-park.jp prints 「コムデギャルソン」, kindal's `brand_*` tag slug is
# "beautifulpeople". The count was honest, the label was not -- that is the whole
# of the 2026-11-11 report ("number shown, no listings under the brand").
#
# These helpers are the ONE place the stored spelling is decided. They reuse the
# same `brand_aliases()` / `_alias_matches()` the gate matches with (§T47
# consolidated the matcher; this must not become a second normaliser) and the
# `find_matching_brand_id()` resolver the purge tools already use.
def _catalogue_entries(brand_catalogue: Sequence[Mapping[str, Any]]) -> List[Dict[str, Any]]:
    """`brands` rows (dicts, or `sqlite3.Row`s) as plain dicts with an `id`."""
    entries: List[Dict[str, Any]] = []
    for index, brand in enumerate(brand_catalogue or []):
        entry: Dict[str, Any] = dict(brand)
        entry.setdefault("id", index)
        entries.append(entry)
    return entries


def _own_name_spelling(
    text: str, brands: Sequence[Mapping[str, Any]], field: str = "name"
) -> str:
    """The brand whose own `name` (or `japanese_name`) `text` is, or \"\" when none.

    Compared normalised, so a one-word nickname -> the full catalogue `name` and a
    kana spelling -> the row that carries it. An own-name match is not a
    guess and beats the fuzzy passes below -- but only when it points at ONE brand, by
    the same rule as the rest of `brand_candidates()`: an exact spelling (or, failing
    that, a text that *contains* exactly one of them) with one hit. Two catalogue rows
    sharing a Japanese name is a tie, and a tie is not an answer.
    """
    wanted = normalize_match_text(text)
    if not wanted:
        return ""

    def _names(accept) -> List[str]:
        found: List[str] = []
        for brand in brands:
            value = brand.get(field)
            if not value or not brand.get("name"):
                continue
            normalised = normalize_match_text(str(value))
            if normalised and accept(normalised) and str(brand["name"]) not in found:
                found.append(str(brand["name"]))
        return found

    exact = _names(lambda value: value == wanted)
    if len(exact) == 1:
        return exact[0]
    if exact:
        return ""
    contained = _names(lambda value: value in wanted)
    return contained[0] if len(contained) == 1 else ""


def catalogue_brand_name(
    text: str,
    brand_catalogue: Sequence[Mapping[str, Any]],
) -> Optional[str]:
    """The catalogue spelling of `text`, or None when it is not a catalogue brand.

    `brand_catalogue` is `database.get_brands(only_active=False)` -- every row of
    the `brands` table. **Pure**: it never writes the catalogue, because a missing
    alias is a finding to report (§T48's `tools/probe_brand_labels.py` counts
    them), not something the writer may invent.

    Resolution order, most specific first:

    1. the text IS a catalogue `name` / `japanese_name`, normalised (a one-word
       nickname -> the full name; a kana spelling -> the row that carries it);
    2. `find_matching_brand_id()` -- the resolver `tools/purge_offbrand_gate.py`
       already uses (bookmarks_parser.py): full spellings first, derived aliases
       second, longest match wins;
    3. the text names exactly ONE catalogue brand by `_alias_matches()` (a
       separator-free spelling, a two-word name, an `aliases` entry).

    Two brands from step 3 is ambiguous, not a match. A store-wide word (a
    category one row uses as its *keyword*, under which 184 rows were filed) and
    a site's own name ("Mercari Search") resolve to nothing; the caller files
    those as `UNRESOLVED_BRAND` rather than storing them as if they were brands.

    Two brands from step 3 is ambiguous for `catalogue_brand_name()` but not for a
    row that already knows which brand it belongs to: `brand_name_for_row()` reads
    `brand_candidates()` (every brand the text could be, ambiguous ones included) and
    files such a row under its target.
    """
    candidates = brand_candidates(text, brand_catalogue)
    return candidates[0] if len(candidates) == 1 else None


def brand_candidates(
    text: str,
    brand_catalogue: Sequence[Mapping[str, Any]],
) -> List[str]:
    """Every catalogue `name` `text` could be, most specific first -> `[]` if none.

    The body of `catalogue_brand_name()`, exposed because one ambiguity is not a
    failure for a caller that has a tie-breaker. `["Comme des Garçons"]` and
    `["Comme des Garçons", "Comme des Garçons HOMME"]` are different answers, and a
    row gated against the *second* brand's target is the second one's.
    """
    from bookmarks_parser import find_matching_brand_id  # local: keeps the import one-way

    brands = _catalogue_entries(brand_catalogue)
    raw = (text or "").strip()
    if not brands or not raw:
        return []

    own = _own_name_spelling(raw, brands, "name") or _own_name_spelling(
        raw, brands, "japanese_name"
    )
    if own:
        return [own]

    brand_id = find_matching_brand_id(brands, raw)
    if brand_id is not None:
        for brand in brands:
            if brand.get("id") == brand_id and brand.get("name"):
                return [str(brand["name"])]

    normalised = normalize_match_text(raw)
    tokens = _title_tokens(raw)
    hits: List[str] = []
    for brand in brands:
        if not brand.get("name"):
            continue
        aliases = brand_aliases(
            name=str(brand.get("name") or ""),
            japanese_name=str(brand.get("japanese_name") or ""),
            keyword=str(brand.get("keyword") or ""),
            extra=str(brand.get("aliases") or ""),
        )
        if any(_alias_matches(alias, normalised, tokens) for alias in aliases):
            if str(brand["name"]) not in hits:
                hits.append(str(brand["name"]))
    return hits


def brand_name_for_row(
    row: Dict[str, Any],
    target_brand: str = "",
    brand_catalogue: Optional[Sequence[Mapping[str, Any]]] = None,
) -> str:
    """The `brand_name` one scraper row is stored under (§T48).

    Runs as the last step of the write path, after the scraper has gated the row,
    so it can never change *which* rows are kept -- only what they are called:

    - the catalogue spelling of the row's own brand (what the scraper resolved) --
      and when that text names more than one catalogue brand, the one the target
      gated the row against: `asics×BRAND` on that brand's target is that brand;
    - else the catalogue spelling of `target_brand` -- the brand the target
      searched for. The row was already gated against that target's aliases, so
      its identity is not in doubt even when the card spelled it in a way the
      catalogue cannot resolve;
    - else `UNRESOLVED_BRAND`: never the raw card text, never "". A row that
      cannot be named is still listed and still counted, under a visible group
      (`database._brand_clause()`), so the feed's number and its rows agree.

    Without a catalogue the row's own label is kept as-is (pre-T48 behaviour);
    every production caller passes one.
    """
    if brand_catalogue is None:
        return (row.get("brand_name") or "").strip()
    target = catalogue_brand_name(target_brand, brand_catalogue) if target_brand else None
    own = brand_candidates(row.get("brand_name") or "", brand_catalogue)
    if len(own) == 1:
        return own[0]
    if own:
        if target in own:
            return target
        return UNRESOLVED_BRAND  # several brands and no tie-breaker among them
    if target:
        return target
    return UNRESOLVED_BRAND


def canonicalise_row_brands(
    items: Sequence[Dict[str, Any]],
    target_brand: str = "",
    brand_catalogue: Optional[Sequence[Mapping[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """`brand_name_for_row()` over a whole batch -> new dicts, never in place."""
    if brand_catalogue is None:
        return list(items)
    return [
        {**row, "brand_name": brand_name_for_row(row, target_brand, brand_catalogue)}
        for row in items
    ]


def gate_consignment_rows(
    items: Sequence[Dict[str, Any]],
    brand_aliases: Optional[Sequence[str]] = None,
    default_brand: str = "",
    *,
    target_brand: str = "",
    brand_catalogue: Optional[Sequence[Mapping[str, Any]]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Keep only the rows that belong to the searched brand -> `(kept, dropped)`.

    Each row carries its card-side brand in `card_brand` ("" when the store renders
    none). Kept rows get `brand_name` resolved from the card and the marker field
    removed, so what reaches `upsert_listing` is a plain listing dict. `default_brand`
    is the target's label, used only when the alias list is empty and no card-side
    evidence exists at all.

    §T48: with a `brand_catalogue` the stored label is the catalogue spelling --
    of the row's own brand, else of `target_brand` (the brand the target searched
    for), else `UNRESOLVED_BRAND`. A junk card value ("ベルト") can therefore
    never become a brand. Without one the pre-T48 label is kept unchanged.
    """
    wanted = [a for a in (brand_aliases or []) if a]
    kept: List[Dict[str, Any]] = []
    dropped: Counter = Counter()
    for item in items:
        if int(item.get("price") or 0) <= 0:
            dropped[DROP_NO_PRICE] += 1
            continue
        card_brand = item.get(CARD_BRAND_FIELD) or ""
        brand = resolve_card_brand(card_brand, item.get("title") or "", wanted)
        if not brand and wanted:
            dropped[DROP_OFF_BRAND] += 1
            continue
        row = {k: v for k, v in item.items() if k != CARD_BRAND_FIELD}
        row["brand_name"] = brand or default_brand or card_brand or ""
        if brand_catalogue is not None:
            row["brand_name"] = brand_name_for_row(
                row, target_brand or default_brand, brand_catalogue
            )
        kept.append(row)
    return kept, dict(dropped)


# ---------------------------------------------------------------------------
# Pagination (TASKS.md section T3)
# ---------------------------------------------------------------------------
# Every one of these stores renders a single batch of cards per page while
# advertising far more matches (a Kindal brand search advertised 119 matches on
# 2026-10-14, but its Boost-app pager re-serves the same 16 cards as page 1, so page
# walks stop on no_new_items; Trefac: 90 visible / 25 read; Rakuten: 45 per page).
# Before this existed the scrapers read page 1 only (and often truncated it too),
# so the database held a fraction of what the store already showed.
STOP_END_OF_RESULTS = "end_of_results"  # the grid came back empty
STOP_NO_NEW_ITEMS = "no_new_items"      # the page repeated cards we already had
STOP_MAX_PAGES = "max_pages"            # cap reached (MAX_PAGES_PER_TARGET)
STOP_BLOCKED = "blocked"                # WAF / unsolved challenge mid-walk
STOP_NO_GRID = "no_grid"                # page loaded but no cards rendered
STOP_NAV_ERROR = "nav_error"            # navigation raised
STOP_SINGLE_PAGE = "single_page"        # platform exposes no page parameter
# The platform pages through a cursor we could not obtain, so only page 1 was
# read. Mercari is the first one: its pager token lives in the JSON body of the
# search page's own `entities:search` XHR, so when that response is never seen
# the walk is DOM-only and this says so instead of pretending page 1 is all.
STOP_API_UNAVAILABLE = "api_unavailable"
# The store stopped returning cards of the brand we asked for: the page's cards are
# mostly padding (Rakuten fills a thin result set with other brands), so walking
# deeper only pays for page loads that cannot yield rows (TASKS.md §T13.2).
STOP_PADDING_TAIL = "padding_tail"
# Every card on the page is already in the database and the store sorts newest
# first, so everything deeper is older still: the incremental stop (TASKS.md §T13.5).
# `FULL_RESWEEP=1` disables it for one sweep.
STOP_KNOWN_KEYS = "known_keys"
# One target reached `MAX_KEPT_PER_TARGET` rows (TASKS.md §T13.2).
STOP_MAX_KEPT = "max_kept"

# Stop reasons that mean "there is more inventory we chose not to read", i.e. the
# ones worker.py surfaces as `[CAPPED]` notes on the scan run.
CAPPED_STOP_REASONS = (STOP_MAX_PAGES, STOP_NAV_ERROR, STOP_BLOCKED, STOP_MAX_KEPT)

# Per-target pagination outcomes for the current scan, mirroring the WAF-block
# telemetry so the CLI/UI can say *why* a target yielded what it yielded.
_PAGE_STOPS: List[Dict[str, Any]] = []


def reset_page_stops():
    """Clear the per-scan pagination telemetry (called once per scan)."""
    global _PAGE_STOPS
    _PAGE_STOPS = []


def get_page_stops() -> List[Dict[str, Any]]:
    return list(_PAGE_STOPS)


def record_page_stop(
    platform: str,
    url: str,
    pages: int,
    items: int,
    reason: str,
    grid_hits: Optional[int] = None,
    advertised: Optional[int] = None,
    cards_seen: Optional[int] = None,
    cards_examined: Optional[int] = None,
    cards_total: Optional[int] = None,
) -> Dict[str, Any]:
    """Record (and print) why a target's page loop stopped.

    The line stays `[PAGE] <platform> pages= items= stop=` -- it is quoted all over
    TASKS.md and the handoffs -- and gains the parity fields the depth work needs
    (`adv=` advertised count, `cards=` grid matches, `examined=` cards the reader
    looked at), only when they were actually measured. A stop reason alone can no
    longer be mistaken for a complete read: `stop=max_pages` with `items=` far below
    `adv=` is now visible on the same line (TASKS.md §T13.2).

    `cards_seen` is the *last* page's grid count (what the padding stop compares
    against) and `cards_total` is the sum over every page read. They differ on any
    multi-page walk, so the parity ratios are computed against the total -- dividing
    a whole-walk `examined` by one page of cards reported Rakuten as 1,900%
    "matched".
    """
    entry: Dict[str, Any] = {
        "platform": platform,
        "url": url,
        "pages": pages,
        "items": items,
        "reason": reason,
    }
    if grid_hits is not None:
        entry["grid_hits"] = grid_hits
    if advertised is not None:
        entry["advertised"] = advertised
    if cards_seen is not None:
        entry["cards"] = cards_seen
    if cards_total is not None:
        entry["cards_total"] = cards_total
    if cards_examined is not None:
        entry["examined"] = cards_examined
        cards_denominator = cards_total if cards_total else cards_seen
        if cards_denominator:
            # Kept / cards rendered across the walk: the number that has to reach
            # ~1.0 for a target advertising what it renders.
            entry["keep_rate"] = round(items / cards_denominator, 3)
    _PAGE_STOPS.append(entry)
    parity = ""
    if advertised is not None:
        parity += f" adv={advertised}"
    if cards_seen is not None:
        parity += f" cards={cards_seen}"
        if cards_total is not None and cards_total != cards_seen:
            parity += f" cards_total={cards_total}"
    if cards_examined is not None:
        parity += f" examined={cards_examined}"
    print(f"[PAGE] {platform} pages={pages} items={items} stop={reason}{parity}")
    return entry


def page_url(url: str, page_param: str, page_number: int) -> str:
    """Return `url` with `page_param=<page_number>` (page 1 is the given URL).

    Every store spells its pager differently (Kindal `page=`, Trefac/Vector Park
    `p=`, Rakuten `p=`), so the parameter name is the caller's decision and only
    the URL surgery is shared.
    """
    if not page_param or page_number <= 1:
        return url
    parts = urlsplit(url)
    query = [
        (k, v)
        for k, v in parse_qsl(parts.query, keep_blank_values=True)
        if k != page_param
    ]
    query.append((page_param, str(page_number)))
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment)
    )


async def detect_page_param(page, candidates: Sequence[str]) -> str:
    """Return the query parameter this site's own pager links use.

    Candidate names are matched against the anchors already in the DOM (`?p=2`,
    `&page=2`, ...), so a store whose convention we have not verified (rakuten,
    bazzstore) is discovered instead of guessed. Empty string when the page shows
    no numbered pager at all.
    """
    try:
        found = await page.evaluate(
            """(names) => {
                const counts = {};
                for (const a of document.querySelectorAll('a[href]')) {
                    const href = a.getAttribute('href') || '';
                    for (const name of names) {
                        if (new RegExp('[?&]' + name + '=[0-9]+').test(href)) {
                            counts[name] = (counts[name] || 0) + 1;
                        }
                    }
                }
                let best = '';
                let bestCount = 0;
                for (const name of names) {
                    if ((counts[name] || 0) > bestCount) {
                        best = name;
                        bestCount = counts[name];
                    }
                }
                return best;
            }""",
            list(candidates),
        )
    except Exception as exc:
        print(f"[WARN] pager detection failed ({exc}); using {candidates[0]!r}.")
        return ""
    if found:
        print(f"[PAGE] detected page parameter '{found}'")
    return found or ""


async def paginate(
    page,
    platform: str,
    url: str,
    read_page: Callable[..., Any],
    *,
    page_param: Optional[Union[str, Sequence[str]]] = "page",
    max_pages: Optional[int] = None,
    max_kept: Optional[int] = None,
    known_keys: Optional[Union[set, Sequence[str]]] = None,
    wait_selectors: Optional[Sequence[str]] = None,
    wait_timeout: float = 40.0,
    settle_range: Tuple[float, float] = (0.8, 1.5),
    grid_selector: Optional[str] = None,
    timeout_ms: int = 40000,
    nav_retries: int = 0,
    next_page: Optional[Callable[[Any, int], Any]] = None,
    measured_pages: bool = True,
) -> Tuple[List[Dict[str, Any]], str]:
    """Walk one target's result pages -> `(items, stop_reason)`.

    `page_param` is the store's pager query key; pass a sequence when the
    convention has not been verified and the page's own pager anchors should
    decide (`detect_page_param`).

    `read_page(page, page_number)` runs the caller's own card extraction against
    the page that is already loaded. It returns this page's items (each carrying an
    `item_key`) -- and may return `(kept, examined)` instead, where `examined` is how
    many cards its reader looked at before its own accept/off-brand rule. The loop
    only handles navigation, pacing, de-duplication and the stop decision.

    Depth controls (TASKS.md §T13.2/§T13.5), all optional and all additive to the
    existing cap/stop rules:

    - `max_kept` caps the rows one target may contribute (default
      `config.MAX_KEPT_PER_TARGET`, 0 = unlimited). Stopping records `max_kept`.
    - `known_keys` is the set of `item_key`s already stored for this platform. When
      every card of a page is already stored and the store sorts newest-first,
      everything deeper is older still, so the walk stops with `known_keys` -- this
      is what makes a repeat sweep cost fewer page loads than the first
      (acceptance (d) of §T13). Pass None (or leave `config.FULL_RESWEEP` on) to
      re-read every page.
    - A page that keeps less than `config.PADDING_TAIL_RATIO` of the cards it
      rendered stops the walk with `padding_tail`, but only once
      `PADDING_TAIL_MIN_PAGES` pages have been read: that is a keyword-padded
      store's tail (Rakuten fills a thin result set with other brands), and pages
      past it cannot yield rows.

    `next_page(page, page_number)` is for pagers that expose no page URL at all.
    Mercari's search page ignores `?page=2`; its next batch is only reachable by
    re-posting the site's own `entities:search` XHR with the `pageToken` from the
    previous response. When this hook is given, page 1 is still loaded with
    `page.goto(url)` and every later page is whatever the callback did: it
    returns a URL-ish label for the telemetry, or `None`/`""` when the cursor is
    exhausted; return `(None, STOP_<REASON>)` to control the recorded reason
    instead. Pacing, `ensure_page_ok()`, de-duplication, the page cap and
    `record_page_stop()` stay in this function, so a token walk is paced and
    logged exactly like a numbered one.

    Safety is not optional: every page re-runs `ensure_page_ok()` before it is
    read and `polite_sleep()` between pages, so a 40-page walk stays paced like 40
    single-page loads instead of a burst that gets the IP blocked.

    Telemetry: every measured page updates `last_hits` (grid matches) and
    `examined_total`, and the recorded `[PAGE]` entry gains `adv=` (the count the
    page advertises), `cards=` and `examined=`, so advertised-vs-read parity is read
    off the same line the sweep already prints instead of needing a second probe.

    `measured_pages=False` turns the page *measurement* off and leaves everything
    else untouched: no grid count, no advertised count, and no `padding_tail` stop
    (which is a decision taken from those two numbers). Mercari passes it when its
    reader does not report `examined` -- i.e. for a facet target, where the reader
    has no gate to measure -- so that `[PAGE]` keeps reporting exactly what it
    reported before §T49. A keyword target keeps the measurement on (§T49).
    """
    cap = max_pages if max_pages else max_pages_for(platform)
    kept_cap = MAX_KEPT_PER_TARGET if max_kept is None else max(0, max_kept)
    already_known = set(known_keys or ())
    params = [
        p for p in ([page_param] if isinstance(page_param, str) else list(page_param or []))
        if p
    ]
    param = params[0] if params else ""
    items: List[Dict[str, Any]] = []
    seen: set = set()
    reason = STOP_END_OF_RESULTS
    pages_read = 0
    last_hits: Optional[int] = None
    examined_total: Optional[int] = None
    cards_total: Optional[int] = None
    advertised: Optional[int] = None

    def _record() -> Dict[str, Any]:
        return record_page_stop(
            platform,
            url,
            pages_read,
            len(items),
            reason,
            last_hits,
            advertised=advertised,
            cards_seen=last_hits if last_hits is not None else None,
            cards_examined=examined_total,
            cards_total=cards_total,
        )

    for page_number in range(1, cap + 1):
        target_url = url
        if page_number > 1 and next_page is not None:
            # No URL for this batch: the callback performs the transition itself
            # (usually an in-page XHR) and tells us where it "went" for the log.
            await polite_sleep()
            try:
                label = await next_page(page, page_number)
            except Exception as exc:
                print(
                    f"[WARN] {platform} page {page_number} fetch failed ({exc}); "
                    f"keeping {len(items)} items."
                )
                reason = STOP_NAV_ERROR
                break
            stop_reason = None
            if isinstance(label, tuple):
                # A callback may return `(None, reason)` to name *why* the walk
                # ends (Mercari: the pager token was unavailable) instead of the
                # generic end_of_results.
                label, stop_reason = (list(label) + [None])[:2]
            if not label:
                reason = stop_reason or STOP_END_OF_RESULTS
                break
            target_url = str(label)
        else:
            if page_number > 1 and len(params) > 1 and param == params[0]:
                # The pager anchors live on the previous page: confirm the site's own
                # query parameter before spending a request on a guess.
                param = await detect_page_param(page, params) or param
            target_url = page_url(url, param, page_number)
            load_error: Optional[Exception] = None
            for attempt in range(nav_retries + 1):
                try:
                    await page.goto(
                        target_url, wait_until="domcontentloaded", timeout=timeout_ms
                    )
                    load_error = None
                    break
                except Exception as exc:
                    load_error = exc
                    if attempt < nav_retries:
                        # Heavy stores (bazzstore's Shopify/Searchanise page) time out on
                        # a cold load; one paced retry costs less than a lost page.
                        print(
                            f"[WARN] {platform} page {page_number} load failed ({exc}); retrying."
                        )
                        await polite_sleep(2.0, 3.0)
            if load_error is not None:
                if page_number == 1:
                    print(f"[ERROR] {platform} page 1 failed to load ({load_error}).")
                else:
                    print(
                        f"[WARN] {platform} page {page_number} failed to load ({load_error}); "
                        f"keeping {len(items)} items."
                    )
                reason = STOP_NAV_ERROR
                break

            await polite_sleep()

        # Anti-bot: route WAF/CHALLENGE states through ensure_page_ok per page.
        if await ensure_page_ok(page, platform, target_url) != OK:
            reason = STOP_BLOCKED
            break

        if wait_selectors and not await wait_for_any(
            page, list(wait_selectors), timeout=wait_timeout
        ):
            if page_number == 1:
                print(f"[WARN] {platform} grid did not render for {url}; treating as empty.")
                reason = STOP_NO_GRID
            else:
                reason = STOP_END_OF_RESULTS
            break

        # Let images / remaining hydration settle before reading the DOM.
        await polite_sleep(*settle_range)
        pages_read = page_number
        if grid_selector and measured_pages:
            counted = await count_cards(page, grid_selector)
            if counted is not None:
                last_hits = counted
                # Summed over the walk, not just this page: the parity ratios divide
                # a whole-walk `examined` by it (TASKS.md §T13.2).
                cards_total = (cards_total or 0) + counted
            if advertised is None:
                # Only asked once per target: the count describes the whole result
                # set, so re-reading it per page would just spend DOM queries.
                advertised = await advertised_count(page)

        result = await read_page(page, page_number)
        examined: Optional[int] = None
        if isinstance(result, tuple):
            page_items, examined = (list(result) + [None])[:2]
        else:
            page_items = list(result or [])
        if examined is not None:
            examined_total = (examined_total or 0) + int(examined)

        fresh = []
        for it in page_items:
            key = it.get("item_key")
            if not key or key in seen:
                continue
            # Mark as seen here, not after the loop: a single page can repeat a card
            # (Kindal re-mounts its grid), and those repeats must not both survive.
            seen.add(key)
            fresh.append(it)
        items.extend(fresh)

        if not page_items:
            reason = STOP_END_OF_RESULTS
            break
        if not fresh:
            # Most of these stores clamp an out-of-range page to the last one
            # (Kindal's page=43 returns page 42's cards), so "nothing new" -- not
            # an empty grid -- is what end-of-results looks like in practice.
            reason = STOP_NO_NEW_ITEMS
            break
        if kept_cap and len(items) >= kept_cap:
            # The per-target budget is the real ceiling now that pages go deeper
            # (TASKS.md §T13.2): one prolific brand must not eat a sweep.
            reason = STOP_MAX_KEPT
            break
        if already_known and _page_is_known(page_items, already_known):
            # Newest-first order plus "nothing on this page was new" means every
            # page below it is older still (TASKS.md §T13.5).
            reason = STOP_KNOWN_KEYS
            break
        if _padding_tail(
            page_number,
            examined,
            len(page_items),
            last_hits if (grid_selector and measured_pages) else None,
        ):
            reason = STOP_PADDING_TAIL
            break
        if not params and next_page is None:
            reason = STOP_SINGLE_PAGE
            break
    else:
        reason = STOP_MAX_PAGES

    entry = _record()
    if reason == STOP_MAX_PAGES:
        print(
            f"[PAGE] {platform} hit the {cap}-page cap (MAX_PAGES_<platform>); "
            f"{len(items)} items collected. Raise the cap to crawl deeper."
        )
    elif reason == STOP_PADDING_TAIL:
        print(
            f"[PAGE] {platform} stopped on padding (kept/examined under "
            f"{PADDING_TAIL_RATIO:.0%} of the cards); deeper pages are another brand's stock."
        )
    elif reason == STOP_KNOWN_KEYS:
        print(
            f"[PAGE] {platform} stopped early: every card on page {pages_read} is already "
            "stored (FULL_RESWEEP=1 re-reads every page)."
        )
    return items, entry["reason"]


def _page_is_known(page_items: Sequence[Dict[str, Any]], known_keys: set) -> bool:
    """True when every card on a page is already stored for this platform."""
    keys = [it.get("item_key") for it in page_items if it.get("item_key")]
    return bool(keys) and all(key in known_keys for key in keys)


def _padding_tail(
    page_number: int,
    examined: Optional[int],
    kept: int,
    cards: Optional[int],
) -> bool:
    """True when this page's kept/cards share says the result set has run out.

    Measured against the *cards* the page rendered (not against the reader's own
    `examined` total, which is already after its accept rule) so the ratio means
    "of the stock this page showed, how much was ours". Disabled when the ratio is
    0, when no page has rendered cards, or before `PADDING_TAIL_MIN_PAGES` pages,
    because one thin page is normal in a paginated result set and a stop on page 1
    would throw away the whole target.
    """
    if PADDING_TAIL_RATIO <= 0 or page_number < PADDING_TAIL_MIN_PAGES:
        return False
    shown = cards if cards is not None else examined
    if not shown or shown <= 0:
        return False
    return (kept / shown) < PADDING_TAIL_RATIO


# ---------------------------------------------------------------------------
# JSON fallbacks (TASKS.md section T5)
# ---------------------------------------------------------------------------
# A store whose grid is rendered by a third-party widget (bazzstore's
# Searchanise tiles) loses *every* row when that widget is slow, blocked or
# renamed, and the sweep used to report `completed` on the empty result -- the
# silent-zero failure §T0 warned about. The widget's own data feed is reachable
# without the widget, so a scraper can degrade to it instead of to zero.
#
# The requests below go through Playwright's `context.request`, not a second
# HTTP client: it shares the browser's cookies, user agent and proxy with the
# page walk, so a fallback request is indistinguishable from the page's own XHR
# and whatever proxy that context was launched with (if any) keeps applying. They
# are paced by `polite_sleep()` like every other request in the suite.
JSON_SOURCE_BLOCKED = "blocked"   # the answer classified as a WAF block
JSON_SOURCE_BAD = "bad_answer"    # not JSON / no expected key


class JsonAnswer:
    """The outcome of one JSON request: `data` when usable, `reason` when not.

    `reason` is one of `JSON_SOURCE_BLOCKED` / `JSON_SOURCE_BAD` (or the
    exception text when the request itself raised), so a caller can tell "the
    store refused us" from "the feed's schema changed" in a log line instead of
    recording a silent zero.
    """

    __slots__ = ("data", "reason", "status")

    def __init__(self, data: Any = None, reason: str = "", status: Optional[int] = None):
        self.data = data
        self.reason = reason
        self.status = status

    @property
    def ok(self) -> bool:
        return self.data is not None

    def __repr__(self) -> str:
        return f"JsonAnswer(ok={self.ok}, status={self.status}, reason={self.reason!r})"


async def fetch_json(context, url: str, *, timeout_ms: int = 30000) -> JsonAnswer:
    """GET `url` through the browser context and return its JSON body.

    Never raises: a refused, blocked, non-JSON or malformed answer comes back as
    a `JsonAnswer` with `reason` set, so a fallback path can log *why* it read
    nothing rather than reporting an empty result as a complete one. The answer
    text is classified with `classify_text()` -- the same marker list the page
    walk uses -- so a 200-with-block-page answer is a block here too.
    """
    request = getattr(context, "request", None)
    if request is None:
        return JsonAnswer(reason="no_request_context")
    try:
        response = await request.get(url, timeout=timeout_ms)
    except Exception as exc:
        return JsonAnswer(reason=f"request_failed: {exc}")
    status = getattr(response, "status", None)
    try:
        body = await response.text()
    except Exception as exc:
        return JsonAnswer(reason=f"body_failed: {exc}", status=status)
    if classify_text(body=body, url=url) == ACCESS_DENIED:
        return JsonAnswer(reason=JSON_SOURCE_BLOCKED, status=status)
    try:
        data = json.loads(body)
    except Exception:
        return JsonAnswer(reason=JSON_SOURCE_BAD, status=status)
    if isinstance(data, dict) and data.get("status") in (403, 417, 429):
        # Shopify's own error envelope ("Unsupported buyer locale", 417) is a
        # valid JSON document but not a result: read it as a bad answer, never
        # as an empty one.
        return JsonAnswer(reason=JSON_SOURCE_BAD, status=status)
    return JsonAnswer(data=data, status=status)


def json_answer_is_blocked(answer: JsonAnswer) -> bool:
    """True when a JSON answer means "stop asking", not "nothing here"."""
    return answer.reason == JSON_SOURCE_BLOCKED


def classify_text(title: str = "", body: str = "", url: str = "") -> str:
    """
    Classify a page as OK / access_denied / challenge from its text + URL.

    Pure string logic (no browser needed) so it is unit-testable.
    """
    url_lower = (url or "").lower()
    # A challenge takeover URL is the strongest signal (Mercari _sec_cp_challenge
    # etc.) -- check it first because the page body/text may already be garbled.
    for marker in CHALLENGE_URL_MARKERS:
        if marker in url_lower:
            return CHALLENGE

    text = ((title or "") + " " + (body or "")).lower()
    if any(m in text for m in HARD_BLOCK_MARKERS):
        return ACCESS_DENIED
    if any(m in text for m in CHALLENGE_TEXT_MARKERS):
        return CHALLENGE
    return OK


def is_access_denied(title: str = "", body: str = "") -> bool:
    """Backwards-compatible WAF detector (== classify_text(..., url=''))."""
    return classify_text(title, body) == ACCESS_DENIED


async def classify_page(page, url: str = "") -> str:
    """Classify the current state of a Playwright page."""
    current_url = ""
    try:
        current_url = page.url or ""
    except Exception:
        current_url = ""
    if not current_url:
        current_url = url or ""

    title = ""
    try:
        title = await page.title()
    except Exception:
        title = ""

    body = ""
    try:
        body = await page.evaluate(
            "() => document.body ? "
            "(document.body.innerText || document.body.textContent || '').slice(0, 30000) : ''"
        )
    except Exception:
        body = ""

    return classify_text(title, body, current_url)


async def wait_for_captcha_ack(
    page,
    token: str,
    timeout: Optional[float] = None,
    poll_interval: float = 2.0,
) -> bool:
    """
    Block (while a human solves the challenge) until either:
      - the human confirms via /api/scan/ack (clears pending state), or
      - the challenge page clears on our own browser (headed/loaded solve).
    Returns True if resolved, False on timeout.

    `timeout` defaults to the *current* CAPTCHA_WAIT_TIMEOUT_SEC, resolved here at
    call time rather than bound at import time, so a patched/reconfigured value is
    actually honoured (tests patch it to exercise the timeout path quickly).
    """
    if timeout is None:
        timeout = CAPTCHA_WAIT_TIMEOUT_SEC
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if get_pending_captcha() is None:
            return True
        try:
            if await classify_page(page, page.url) == OK:
                clear_pending_captcha(token)
                return True
        except Exception:
            pass
        await asyncio.sleep(poll_interval)
    return False


async def ensure_page_ok(
    page,
    platform: str,
    url: str,
    allow_captcha: Optional[bool] = None,
) -> str:
    """
    Route a freshly-loaded page into ok / access_denied / challenge.

    - `ok`:            the scraper may continue extracting.
    - `access_denied`: hard WAF block (or interactive challenge with the human
                       hand-off disabled) -- caller should return [] immediately.
    - `challenge`:     interactive challenge was handed to a human and resolved;
                       the page has been re-navigated; caller may continue.
    """
    if allow_captcha is None:
        allow_captcha = captcha_allowed()

    status = await classify_page(page, url)

    if status == OK:
        return OK

    if status == ACCESS_DENIED:
        _record_waf_block(platform, url, REASON_ACCESS_DENIED)
        print(f"[WAF] {platform} hard-blocked (Access Denied) at {url}; skipping target.")
        return ACCESS_DENIED

    # status == CHALLENGE
    if not allow_captcha:
        _record_waf_block(platform, url, REASON_CHALLENGE_NOT_ALLOWED)
        print(
            f"[WAF] {platform} returned an interactive challenge at {url} but "
            "ALLOW_INTERACTIVE_CAPTCHA is off; treating as blocked (no hang)."
        )
        return ACCESS_DENIED

    # Hand off to a human: surface awaiting_captcha + challenge URL and wait for ack.
    token = set_pending_captcha(platform, url, url)
    print(
        f"[CAPTCHA] {platform} needs a human solve -> {url}\n"
        f"          Open the challenge in a browser, solve it, then confirm via:\n"
        f"          `curl -X POST '/api/scan/ack?token={token}'`\n"
        f"          (auto-resumes if the challenge clears on our side.)"
    )

    resolved = await wait_for_captcha_ack(page, token)
    if not resolved:
        print(
            f"[WAF] {platform} CAPTCHA ack timeout ({CAPTCHA_WAIT_TIMEOUT_SEC}s); "
            f"treating as blocked."
        )
        _record_waf_block(platform, url, REASON_CHALLENGE_TIMEOUT)
        force_clear_pending_captcha()
        return ACCESS_DENIED

    # The human may have resolved the pending state by giving up instead of solving
    # it. Re-navigating would just hit the same challenge again, so skip the target
    # and record why (the UI shows this as an explicit, deliberately abandoned skip).
    if was_captcha_cancelled(token):
        print(f"[WAF] {platform} challenge cancelled by the user at {url}; skipping target.")
        _record_waf_block(platform, url, REASON_CANCELLED)
        return ACCESS_DENIED

    # Re-navigate so the scraper reads fresh (post-solve) content.
    try:
        await page.goto(url, wait_until="domcontentloaded", timeout=40000)
    except Exception:
        pass
    await polite_sleep(0.5, 1.0)

    final = await classify_page(page, url)
    if final == ACCESS_DENIED:
        print(f"[WAF] {platform} still hard-blocked after ack at {url}.")
        _record_waf_block(platform, url, REASON_ACCESS_DENIED)
        return ACCESS_DENIED
    if final == CHALLENGE:
        print(
            f"[WAF] {platform} still challenged after ack at {url}; returning "
            "whatever is available."
        )
        # Still challenged after a human ack -> surface it as a skip in the UI.
        _record_waf_block(platform, url, REASON_RECHALLENGED)
    return OK


# ---------------------------------------------------------------------------
# Display capability (TASKS.md section T24)
# ---------------------------------------------------------------------------
# A headed browser needs an X server that is actually listening. `CAPTCHA_DISPLAY`
# is a *configuration* value (":99", the display python_app/vnc.sh starts) and is
# always set -- including in a container with no Xvfb and no published X socket,
# where Chromium dies with "Missing X server or $DISPLAY" before the first page
# loads and the scan run is marked failed in under a second. The helpers below
# model the display as a capability: the request says what it wants, these say
# what the box can actually do.
DISPLAY_SOCKET_DIR = Path("/tmp/.X11-unix")

# Why a headed request was downgraded, reported by POST /api/scan.
REASON_NO_DISPLAY = "no-display"


def display_number(display: Optional[str]) -> str:
    """The X display number in `display`: ":99" / ":99.0" -> "99", junk -> ""."""
    value = (display or "").strip()
    if not value:
        return ""
    if value.startswith(":"):
        value = value[1:]
    number = value.split(":")[-1].split(".")[0]
    return number if number.isdigit() else ""


def display_is_live(display: Optional[str]) -> bool:
    """True when `display` names an X server whose socket exists right now.

    The socket is the only signal that works in both places we run: on this box
    under `bash python_app/vnc.sh` (Xvfb creates `/tmp/.X11-unix/X99`) and in the
    container (no Xvfb, so the file is absent even though `CAPTCHA_DISPLAY` is
    set). `$DISPLAY` looked plausible in both, which is exactly how a headed scan
    kept dying in <1 s instead of degrading.
    """
    number = display_number(display)
    if not number:
        return False
    return (DISPLAY_SOCKET_DIR / f"X{number}").exists()


def resolve_scan_mode(headed: bool, display: Optional[str] = None) -> Dict[str, Any]:
    """The mode a scan will *actually* run in, and why.

    Returns `{"headless": bool, "display": str, "reason": Optional[str]}`. A headed
    request on a box with no live X socket comes back as headless with
    `reason="no-display"`, so the API can report the truth instead of echoing the
    flag and letting the browser launch fail.
    """
    requested = (display or "").strip()
    if not headed:
        return {"headless": True, "display": "", "reason": None}
    if display_is_live(requested):
        return {"headless": False, "display": requested, "reason": None}
    return {"headless": True, "display": "", "reason": REASON_NO_DISPLAY}


# ---------------------------------------------------------------------------
# Chromium's persistent-profile lock (§T27)
# ---------------------------------------------------------------------------
# `SingletonLock` is a symlink to "<hostname>-<pid>". A lock left behind by a *replaced
# container* names a hostname that can never come back, so it is stale by construction --
# and a headed Chromium refuses to start on it: "The profile appears to be in use by
# another Chromium process (119) on another computer". Inside Docker every `compose up`
# mints a new hostname, so this is exactly what the first headed scan after a rebuild trips
# over. Headless runs update the profile without enforcing the lock, which is why it never
# showed up before the display existed.
SINGLETON_LOCK_FILES = ("SingletonLock", "SingletonCookie", "SingletonSocket")


def _pid_is_alive(pid: int) -> bool:
    """True when `pid` still exists (a permission error still means it exists)."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True
    return True


def stale_profile_lock(profile_dir: Optional[str]) -> str:
    """The `<hostname>-<pid>` text when `profile_dir` is locked by a process that is gone.

    Returns "" when there is no lock, when this host cannot make sense of it, or when the
    lock belongs to a live process *here* (that is a real "in use", not a leftover).
    """
    if not profile_dir:
        return ""
    try:
        target = os.readlink(Path(profile_dir) / "SingletonLock")
    except OSError:
        return ""
    host, _, pid = target.rpartition("-")
    if not host or not pid.isdigit():
        return ""
    if host != socket.gethostname():
        return target
    return "" if _pid_is_alive(int(pid)) else target


def clear_stale_profile_lock(profile_dir: Optional[str]) -> str:
    """Drop a dead process's profile lock so a headed launch can start.

    Returns the cleared `<hostname>-<pid>` text (for the log) or "" when nothing was stale.
    Only the three singleton entries are removed -- the profile itself (cookies, storage)
    is untouched.
    """
    target = stale_profile_lock(profile_dir)
    if not target:
        return ""
    for name in SINGLETON_LOCK_FILES:
        try:
            os.unlink(Path(profile_dir) / name)
        except OSError:
            pass
    return target


def redact_proxy_url(proxy_url: str) -> str:
    """The proxy URL with its userinfo replaced by `***:***`, safe to log.

    A proxy URL is the one place `config.py` explicitly supports a credential
    (`socks5://user:password@host:port`), and §T37 R8 measured that the launch log
    printed it in clear on every browser launch -- so the password sat in
    `docker logs` forever. Redacting here rather than dropping the line keeps the
    one question that log line has to answer -- *was a proxy applied, and to
    which host?* -- while the answer no longer contains a secret.

    Anything without userinfo is returned unchanged (there is nothing to hide),
    and a string `urlsplit` cannot make sense of is returned unchanged rather
    than raising on a logging path.
    """
    try:
        parts = urlsplit(proxy_url)
    except ValueError:
        return proxy_url
    if not parts.netloc:
        return proxy_url
    _, at, host_port = parts.netloc.rpartition("@")
    if not at:
        return proxy_url
    return urlunsplit((parts.scheme, f"***:***@{host_port}", parts.path, parts.query, parts.fragment))


class BrowserManager:
    """
    Manages Playwright persistent browser context.
    The persistent context preserves cookies, tokens, and browser storage
    so Akamai and Cloudflare treat subsequent daily visits as returning sessions.
    """
    def __init__(self, headless: bool = DEFAULT_HEADLESS, profile_dir: Optional[str] = None,
                 proxy_url: Optional[str] = None, display: Optional[str] = None):
        # What the caller asked for, kept for logging/reporting: a headed request
        # that cannot be honoured degrades here rather than failing the launch.
        self.requested_headed = not headless
        self.headless = headless
        self.profile_dir = str(profile_dir or BROWSER_PROFILE_DIR)
        # Egress is a *per-context* decision, never a global default (§T45). This used
        # to fall back to `config.PROXY_URL`, which made one variable route every
        # platform through the proxy -- including the six that need direct egress --
        # because `worker.run_scan()` opens a single context for the whole sweep and no
        # caller ever passed `proxy_url`. The parameter stays: a future caller that
        # needs a proxied context (2ndstreet/ragtag, §T1) opts in explicitly, and that
        # work needs a *second* context with its own cookie profile, not a changed
        # default here.
        self.proxy_url = (proxy_url or "").strip()
        # X display used for the headed human-solve surface (":99" = the Xvfb started
        # by python_app/vnc.sh, ":1" = this box's real desktop). Ignored when headless,
        # because a headless browser renders nothing a human could look at.
        self.display = (display or "").strip() if not headless else ""
        # Set to REASON_NO_DISPLAY when a headed launch had to fall back (TASKS.md §T24).
        self.display_reason: Optional[str] = None
        self.playwright = None
        self.context = None

    def _prepare_display(self) -> bool:
        """Point the browser process at the headed-solve display.

        Playwright inherits `os.environ` when it spawns the browser, so setting
        DISPLAY here is all that is needed (passing `env=` to
        launch_persistent_context would *replace* the whole environment). One scan
        runs at a time, so a process-wide variable is safe.

        Returns True when a headed launch can proceed. A display with no live X
        socket is a *capability* gap, not a configuration one: the browser falls
        back to headless with `display_reason = "no-display"` instead of launching
        into the "Missing X server or $DISPLAY" crash that failed runs 14-16.
        """
        if self.headless or not self.display:
            return False
        if not display_is_live(self.display):
            print(
                f"[SCAN] headed requested but no display -> headless "
                f"(DISPLAY={self.display} has no X socket; start the VNC stack with "
                "'bash python_app/vnc.sh', see RUNNING.md)"
            )
            self.headless = True
            self.display = ""
            self.display_reason = REASON_NO_DISPLAY
            return False
        cleared = clear_stale_profile_lock(self.profile_dir)
        if cleared:
            print(
                f"[CAPTCHA] cleared a stale Chromium profile lock ({cleared}) -- left by a "
                "replaced container; a headed launch would have refused to start"
            )
        os.environ["DISPLAY"] = self.display
        print(f"[CAPTCHA] human-solve surface -> DISPLAY={self.display}")
        return True

    async def __aenter__(self):
        try:
            from playwright.async_api import async_playwright
            # Display *before* the driver starts: `async_playwright().start()` spawns the
            # Node driver, and the browser inherits that process's environment -- so a
            # DISPLAY set afterwards never reaches Chromium and a headed launch dies with
            # "Missing X server or $DISPLAY" (§T27, first container headed scan).
            self._prepare_display()
            self.playwright = await async_playwright().start()
            launch_kwargs = dict(
                user_data_dir=self.profile_dir,
                headless=self.headless,
                user_agent=DEFAULT_USER_AGENT,
                viewport={"width": 1440, "height": 900},
                locale="ja-JP",
                timezone_id="Asia/Tokyo",
                args=[
                    "--disable-blink-features=AutomationControlled",
                    "--no-sandbox",
                    "--disable-infobars",
                    "--disable-renderer-backgrounding",
                    "--disable-background-timer-throttling",
                    "--autoplay-policy=user-gesture-required",
                    # Place the headed window predictably on the solve display even if
                    # no window manager is running on it.
                    "--window-position=0,0",
                ]
            )
            # Optional proxy, opt-in per context (§T45). The launch log answers "was a
            # proxy applied?" -- redacted, because the URL is where a credential lives
            # (§T37 R8). The direct path is the default and prints nothing: a line that
            # fires on every launch carries no information.
            if self.proxy_url:
                print(f"[PROXY] Routing browser through proxy: {redact_proxy_url(self.proxy_url)}")
                launch_kwargs["proxy"] = {"server": self.proxy_url}
            self.context = await self.playwright.chromium.launch_persistent_context(**launch_kwargs)
            # Stealth: remove automation signals that anti-bot (Akamai/Cloudflare)
            # fingerprint, and present a more ordinary browser surface.
            await self.context.add_init_script("""
                Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
                window.chrome = { runtime: {}, csi: function(){}, loadTimes: function(){}, app: {} };
                Object.defineProperty(navigator, 'languages', { get: () => ['ja-JP', 'ja', 'en-US', 'en'] });
                Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
                Object.defineProperty(navigator, 'permissions', { get: () => ({ query: () => Promise.resolve({ state: 'granted' }) }) });
            """)
            return self.context
        except ImportError:
            print("[WARN] Playwright not installed. Run 'pip install playwright && playwright install chromium'.")
            return None
        except Exception as e:
            print(f"[ERROR] Failed to start Playwright persistent context: {e}")
            return None

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        if self.context:
            await self.context.close()
        if self.playwright:
            await self.playwright.stop()
