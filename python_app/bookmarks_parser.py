import re
import urllib.parse
from pathlib import Path
from html.parser import HTMLParser
from database import (
    init_db,
    upsert_brand,
    upsert_target,
    get_brands,
    get_targets,
    get_connection,
    find_brand_by_name,
)
from config import BASE_DIR, RAKUTEN_BASE_URL, RAKUTEN_USED_CATEGORY_ID
from scrapers.base import _has_japanese, brand_aliases, normalize_match_text

import re
import urllib.parse
from pathlib import Path
from html.parser import HTMLParser
from database import init_db, upsert_brand, upsert_target, get_brands, get_targets
from config import BASE_DIR, RAKUTEN_USED_CATEGORY_ID
from scrapers.base import _has_japanese, brand_aliases, normalize_match_text

# Master Catalog as specified in Section 4 & 5
# Master Catalog — the brands this tracker watches.
#
# This public mirror ships a **curated set of six**, deliberately: the catalogue
# is the one thing in this repo that says what a person is shopping for, so
# publishing a real watchlist would publish a person. The rows below are chosen
# to exercise every field, which makes the generators easier to read than the
# original fifty-row list was:
#
#   Yohji Yamamoto POUR HOMME   one line inside a larger house
#   Yohji Yamamoto              a house whose diffusion lines share one search
#   Comme des Garçons           a non-ASCII spelling needing transliterated aliases
#   Beautiful People            a Japanese label searched in Latin script
#   Mihara Yasuhiro             a label whose store search pads with sneakers
#   Vivienne Westwood MAN       an English house with a men's line
#
# `parse_and_seed()` seeds the `brands` table from this list and then generates
# one store search per brand per platform, so replacing these rows with your own
# is the only edit needed for the app to track something else. Field notes:
#
#   name              the catalogue spelling -- `?brand=` matches this
#   japanese_name     the Japanese spelling; an alias for the relevance gate
#   mercari_brand_ids comma-separated Mercari brand facets
#   default_category_id  Mercari category id, when a facet alone is too broad
#   keyword           the store search term (`search_term_for_brand()` prefers it)
#   exclude_keywords  passed to the store as `exclude_keyword`
#   aliases           extra title spellings the gate should accept
MASTER_CATALOG = [
    { "name": "Yohji Yamamoto POUR HOMME", "japanese_name": "ヨウジヤマモト プールオム", "mercari_brand_ids": "51232", "default_category_id": "2", "keyword": "", "exclude_keywords": "", "notes": "Main men's line" },
    { "name": "Yohji Yamamoto", "japanese_name": "ヨウジヤマモト", "mercari_brand_ids": "51232,7361,51233,7486,6887,7562,1253,16258,46010,53500", "default_category_id": "2", "keyword": "", "exclude_keywords": "", "aliases": "groundy, グラウンドワイ", "notes": "All Yohji diffusion lines (bookmarked as 'ground y' on Rakuten)" },
    { "name": "Comme des Garçons", "japanese_name": "コムデギャルソン", "mercari_brand_ids": "563,7319,7320,7321,29860,7812,7831,17687,7322,11605", "default_category_id": "2", "keyword": "", "exclude_keywords": "play", "aliases": "commedesgarcons,commedegarcon", "notes": "Homme Plus, Shirt, Noir, etc." },
    { "name": "Beautiful People", "japanese_name": "ビューティフルピープル", "mercari_brand_ids": "5185", "default_category_id": "3088", "keyword": "Beautiful People", "exclude_keywords": "GU, バッグ", "notes": "Exclude bags/GU" },
    { "name": "Mihara Yasuhiro", "japanese_name": "ミハラヤスヒロ", "mercari_brand_ids": "1888,13164", "default_category_id": "", "keyword": "Mihara Yasuhiro", "exclude_keywords": "gu, スニーカー, ハンク, Blakey, peterson, ピーターソン, ブレイキー, BAKE", "notes": "Exclude sneakers/GU/Blakey" },
    { "name": "Vivienne Westwood MAN", "japanese_name": "ヴィヴィアンウエストウッドマン", "mercari_brand_ids": "7554", "default_category_id": "2", "keyword": "", "exclude_keywords": "", "notes": "Category 2" },
]

# Hand-curated seed URLs. Empty on purpose: every URL in the private list was a
# brand-named search (`?keyword=<brand>`, `?brand_id=<facet>`), so keeping any of
# it would republish the watchlist the catalogue above deliberately does not.
# Nothing is lost by dropping them -- `parse_and_seed()` generates the same
# targets from `MASTER_CATALOG`, with `buildMercariUrl()` supplying the shape.
DEFAULT_MERCARI_URLS = []

# Rakuten queries that no bookmark covers. Rakuten pads a thin result set with
# other brands, so a brand whose stock is titled in Japanese needs its own
# Japanese query -- the Latin one alone returns a page of DSQUARED2. The card
# relevance gate in scrapers/rakuten.py keeps the genuine rows either way.
# Rakuten queries no bookmark covers. Empty for the same reason as the Mercari
# list above: the private entries were brand-named searches. Rakuten targets are
# generated from the catalogue like every other platform's.
DEFAULT_RAKUTEN_URLS = []

def _exact_brand_tokens(b) -> list:
    """Full catalog spellings only -- no derived/alias forms.

    Pass 1 of `find_matching_brand_id`, so a bookmark titled "Yohji Yamamoto"
    binds to the "Yohji Yamamoto" row and not to "Yohji Yamamoto POUR HOMME"
    (whose derived two-word form is the same token).
    """
    tokens = []
    for value in (b.get("name"), b.get("japanese_name")):
        normalised = normalize_match_text(value or "")
        if normalised:
            tokens.append(normalised)
    # The keyword only when it is not Japanese (TASKS.md §T48). A keyword is the
    # *store search term*, and it once was a category for a row -- a category word
    # ("ベルト", belt), the reason its store search was pages of other brands'
    # stock, until §T72 made it the brand name -- so a keyword is not evidence that a
    # text IS that brand. A Japanese spelling always comes from `japanese_name`; an
    # ASCII keyword is a real spelling (a one-word slug).
    if b.get("keyword") and not _has_japanese(str(b.get("keyword"))):
        normalised = normalize_match_text(b.get("keyword"))
        if normalised:
            tokens.append(normalised)
    return tokens


def find_matching_brand_id(brand_list, text_or_url: str):
    """Resolve a bookmark label/URL to a catalog brand id.

    Two passes, most specific first. Pass 1 compares the full catalog spellings;
    pass 2 falls back to the derived short forms (`brand_aliases`) that exist
    because bookmarked searches spell a brand differently from the catalog
    (a two-word short form, a truncated slug, a transliteration). Longest match
    wins, so a specific alias beats a short
    prefix shared with another brand.
    """
    haystack = normalize_match_text(text_or_url)
    if not haystack:
        return None

    for derived in (False, True):
        best_id = None
        best_len = 0
        for b in brand_list:
            if derived:
                tokens = brand_aliases(
                    name=b.get("name", ""),
                    japanese_name=b.get("japanese_name") or "",
                    keyword=b.get("keyword") or "",
                    extra=b.get("aliases") or "",
                )
            else:
                tokens = _exact_brand_tokens(b)
            for token in tokens:
                if token in haystack and len(token) > best_len:
                    best_id, best_len = b["id"], len(token)
        if best_id is not None:
            return best_id
    return None

def detect_platform(url: str) -> str:
    url_lower = url.lower()
    if "mercari.com" in url_lower:
        return "mercari"
    elif "rakuten.co.jp" in url_lower:
        return "rakuten"
    elif "2ndstreet.jp" in url_lower:
        return "2ndstreet"
    elif "ragtag.jp" in url_lower:
        return "ragtag"
    elif "trefac.jp" in url_lower:
        return "trefac"
    elif "kind.co.jp" in url_lower:
        return "kindal"
    elif "vector-park.jp" in url_lower:
        return "vector_park"
    elif "bazzstore.com" in url_lower:
        return "bazzstore"
    else:
        return "web"

# --- Consignment target generation (TASKS.md section T2) ---------------------
# `bookmarks.html` carried five hand-curated brand searches per consignment
# store, so four of the six stores could only ever surface those few brands.
# `seed_consignment_targets()`
# generates one keyword-search target per active catalog brand per store.
#
# Every URL shape below was read off the store's own search box / result page:
#   trefac       ?srchword=<t>&order=new         (a house name -> ~1,400 hits)
#   vector_park  ?kw=<t>&od=4&lm=180             (od=4 = newest, lm=180 = 180 days;
#                                                 a house name -> ~130 hits)
#   kindal       ?q=<t>&sort=number-extra-sort1-descending  (a label -> ~950 hits)
#   bazzstore    ?q=<t>                          (cards are injected by the Searchanise
#                                                 widget -- TASKS.md section T5)
#   2ndstreet    ?keyword=<t>&sortBy=arrival     (parked, TASKS.md section T10)
#   ragtag       ?ff=1&limit=200&fr=<t>&so=NEW   (parked, TASKS.md section T10)
#
# `quote(..., safe="")` keeps spaces as `%20`, matching the links the stores emit
# and the existing bookmark URLs, so a generated target and a hand-curated one for
# the same brand can never differ only by `+` vs `%20`.
def _quote_search_term(term: str) -> str:
    return urllib.parse.quote(term, safe="")


CONSIGNMENT_URL_BUILDERS = {
    "trefac": lambda t: f"https://www.trefac.jp/store/tcpsb/?srchword={_quote_search_term(t)}&order=new",
    "vector_park": lambda t: f"https://vector-park.jp/list/?kw={_quote_search_term(t)}&od=4&lm=180",
    "kindal": lambda t: (
        f"https://shop.kind.co.jp/search?q={_quote_search_term(t)}"
        "&sort=number-extra-sort1-descending"
    ),
    "bazzstore": lambda t: f"https://ec.bazzstore.com/pages/search-results-page?q={_quote_search_term(t)}",
    "2ndstreet": lambda t: f"https://www.2ndstreet.jp/search?keyword={_quote_search_term(t)}&sortBy=arrival",
    "ragtag": lambda t: (
        f"https://www.ragtag.jp/search?ff=1&limit=200&fr={_quote_search_term(t)}"
        "&so=NEW&aid=floor__menu-search"
    ),
}

# Curated store-search spellings for catalog names a shop search handles badly:
# a full line name ("Yohji Yamamoto POUR HOMME") over-narrows, and "Comme des
# Garçons" carries a cedilla the stores transliterate.
CONSIGNMENT_SEARCH_OVERRIDES = {
    "Yohji Yamamoto POUR HOMME": "Yohji Yamamoto",
    "Comme des Garçons": "Comme des Garcon",
    "Vivienne Westwood MAN": "Vivienne Westwood",
}

# Words that name a *kind of product*, not a brand (TASKS.md §T72). A store search term
# must never be one of these: searching "ベルト" pages every brand's belts, which is how
# the measured row -- whose keyword was "ベルト" until §T72 -- filled all eight of its
# targets with other brands' stock and stored 235 rows under `brand_name = 'ベルト'`. The
# list is deliberately short: the category words the 2026-11-17 sweep grepped for
# (ベルト|バッグ|財布|シューズ|パンツ|シャツ), not a proliferation of synonyms. §T72's fix is
# the catalogue data (the row now searches the brand); this is the tripwire that makes the
# *class* of bug loud if it recurs, used by `is_category_search_term()` (a seeding guard, a
# test, and a grep-able constant) rather than by silently rewriting what a row asks for.
CATEGORY_SEARCH_TERMS = frozenset({
    "ベルト",   # belt
    "バッグ",   # bag
    "鞄",       # bag
    "財布",     # wallet
    "シューズ",  # shoes
    "靴",       # shoes
    "スニーカー",  # sneakers
    "パンツ",   # trousers
    "シャツ",   # shirt
    "帽子",     # hat
    "時計",     # watch
    "眼鏡",     # glasses
    "ウェア",   # wear
    "服",       # clothes
    "古着",     # used clothes
})

# The English words for the same categories, so an ASCII keyword ("belts") is caught too.
CATEGORY_SEARCH_TERMS_LATIN = frozenset({
    "belt", "belts", "bag", "bags", "wallet", "wallets",
    "shoes", "shoe", "pants", "trousers", "shirt", "shirts",
    "sneaker", "sneakers", "hat", "hats", "watch", "watches",
    "jacket", "jackets", "clothing", "apparel", "accessories",
})


def is_category_search_term(term) -> bool:
    """True when `term` names a product category rather than a brand (§T72, §T73).

    ONE predicate, two readers, on purpose: `seed_consignment_targets()` uses it as a
    seeding tripwire (§T72 — a target built from a category word can only leak), and
    `review_keyword()` uses it to refuse a category keyword at `POST /api/brands`
    (§T73). A second list would be a second definition of "category word", which is
    exactly the drift §T52/T70 exist to prevent. A keyword arriving as a query operator
    (a quoted exact phrase) has its quotes stripped first, so the quoting cannot hide a word.

    Compared case-folded and whitespace-collapsed; `None` / `""` are not category words
    (they are the "no term" case, handled by `search_term_for_brand()`).
    """
    text = " ".join(str(term or "").strip().strip("\"'").split()).strip()
    if not text:
        return False
    if text in CATEGORY_SEARCH_TERMS:
        return True
    return text.casefold() in CATEGORY_SEARCH_TERMS_LATIN


def search_term_for_brand(brand) -> str:
    """Store-search term for a brand row: curated override -> keyword -> name.

    `keyword` is shared with the Mercari generator, where a few entries carry
    query syntax rather than a plain term (a row may be stored as `"term"`); those
    quotes are operators, not part of the name, so they are stripped. Kana
    keywords (a short kana term) are kept as-is.
    """
    name = (brand.get("name") or "").strip()
    candidates = (
        CONSIGNMENT_SEARCH_OVERRIDES.get(name, ""),
        (brand.get("keyword") or "").strip(),
        name,
    )
    for candidate in candidates:
        term = " ".join(candidate.strip().strip('"').split())
        if term and any(ch.isalnum() for ch in term):
            return term
    return ""


def build_consignment_url(platform: str, term: str) -> str:
    """The URL that searches `platform` for `term`."""
    try:
        builder = CONSIGNMENT_URL_BUILDERS[platform]
    except KeyError:
        raise ValueError(f"unknown consignment platform: {platform!r}") from None
    return builder(term)


# --- One derivation source for every brand target (TASKS.md §T73) ------------
# Before this card the URL shapes lived in two places: the consignment builders above
# and an inline copy of Mercari's query assembly inside `parse_and_seed()`. A form that
# previews "the URL seeding would write" therefore had no way to be right -- it would
# have had to re-implement both. `derive_brand_targets()` is now the ONLY place a brand
# row becomes a URL, `write_brand_targets()` is the only place one is stored, and
# `parse_and_seed()` calls the same pair, so the preview and the write cannot drift.
# `test_the_derived_url_matches_what_the_seeder_writes` pins that equality.
PLATFORMS = (
    "mercari",
    "rakuten",
    "kindal",
    "vector_park",
    "trefac",
    "bazzstore",
    "2ndstreet",
    "ragtag",
)


def build_mercari_url(brand: dict) -> str:
    """Mercari's search URL for one brand row, exactly as `parse_and_seed()` built it.

    Component order (`brand_id`, `category_id`, `keyword`, `exclude_keyword`, `sort`,
    `order`) and `urlencode` (spaces as `+`) are load-bearing: an existing target is
    matched by exact string, so changing either would silently create a second target
    for every brand.
    """
    params = []
    brand_ids = brand.get("mercari_brand_ids") or ""
    if brand_ids:
        params.append(("brand_id", brand_ids))
    if brand.get("default_category_id"):
        params.append(("category_id", brand["default_category_id"]))
    if brand.get("keyword"):
        params.append(("keyword", brand["keyword"]))
    if brand.get("exclude_keywords"):
        params.append(("exclude_keyword", brand["exclude_keywords"]))
    params += [("sort", "created_time"), ("order", "desc")]
    return "https://jp.mercari.com/search?" + urllib.parse.urlencode(params)


def has_mercari_target(brand: dict) -> bool:
    """True when the row carries anything Mercari can search on at all.

    A row with neither brand ids nor a keyword derived nothing before this card either
    (`parse_and_seed()` skipped it), and inventing a bare `?sort=created_time` target
    would sweep all of Mercari under one brand's name -- the §T49 failure mode.
    """
    return bool((brand.get("mercari_brand_ids") or "").strip()
                or (brand.get("keyword") or "").strip())


# --- A brand may be scanned on some platforms, not all (TASKS.md §T80) -------
# The user's model, verbatim (2026-11-20): *"i'd like to be able to add sites without
# the assistance of an agent ... one label only works on mercari and has no listings
# elsewhere."* §T73's `POST /api/brands` derived ONE TARGET PER PLATFORM unconditionally,
# so that one row carried NINE active targets while only its
# Mercari one had ever stored a row: the other eight scanned every sweep, spent the
# politeness budget on stores that never stocked the brand, and made the Targets list
# claim eight searches that cannot return anything.
#
# **Absent rows, not `is_active = 0`.** Turning a platform off DELETES that platform's
# managed target rather than deactivating it. The argument for `is_active = 0` is
# reversibility; the argument for deleting is that a deactivated row is *still in the
# Targets list and still counted* -- `get_targets()` defaults to `is_active = 1`, but
# `count_brand_targets()`, `brand_deletion_impact()` and the Targets table a user reads
# all see inactive rows, so an off platform would still be advertised as a target of the
# brand. The user's complaint is precisely a false picture in that list, so a row that is
# not scanned must not exist. Reversibility is not lost: the *set* is stored on the brand,
# so re-enabling a platform re-derives the target, and `upsert_target()` is keyed on the
# URL, so the row comes back with the same id and the listings it filed are untouched (a
# listing's `brand_name` is a label, §T52).
#
# **`NULL`/empty means "every platform"**, not "none". Every row written before this card
# carries no set and every seeder call has no opinion about one, so absence of a set has
# to mean exactly what the code did before: derive all eight. That is what makes
# `test_omitting_platforms_still_derives_all_eight` true of old rows as well as of a new
# `POST` with no `platforms` key.
def normalise_platforms(platforms) -> list:
    """A caller's platform list -> `PLATFORMS`-ordered, de-duplicated, validated names.

    Raises `ValueError` naming the offending entries when anything is not a platform this
    build knows -- the §T12/§T18 rule that a request-vocabulary error names the accepted
    set instead of being silently ignored. An empty/absent value returns `[]`, which every
    reader treats as "no subset" (all platforms); `database.set_brand_platforms()` decides
    whether to store that as `NULL`.
    """
    if platforms is None:
        return []
    if isinstance(platforms, str):
        platforms = [platforms]
    try:
        wanted = [str(name).strip().lower() for name in platforms]
    except TypeError:
        raise ValueError(
            f"`platforms` must be a list of platform names, got {platforms!r}"
        ) from None
    unknown = sorted({name for name in wanted if name and name not in PLATFORMS})
    if unknown:
        raise ValueError(
            f"Unknown platform(s): {', '.join(unknown)}. Accepted: {', '.join(PLATFORMS)}."
        )
    seen = {name for name in wanted if name}
    return [platform for platform in PLATFORMS if platform in seen]


def enabled_platforms(brand: dict) -> list:
    """The platforms this brand row is scanned on, in `PLATFORMS` order.

    `[]`/absent on the row means "no subset" -- every platform -- so this returns
    `PLATFORMS` for it. That single reading is what keeps every pre-§T80 row (and the
    seeder's calls) deriving exactly what it derived before.
    """
    declared = brand.get("platforms")
    if declared is None or declared == "":
        return list(PLATFORMS)
    try:
        wanted = normalise_platforms(declared)
    except ValueError:
        # A hand-edited row naming a platform this build does not know must not take the
        # whole catalogue down. Fall back to the wide mode (the pre-§T80 behaviour) and
        # let the unknown name be invisible rather than fatal.
        return list(PLATFORMS)
    return wanted or list(PLATFORMS)


def platform_enabled(brand: dict, platform: str) -> bool:
    """True when `platform` is in this brand's set (or the row has no subset)."""
    return str(platform or "").strip().lower() in enabled_platforms(brand)


# --- One host rule per platform (TASKS.md §T80) -----------------------------
# A pasted URL is the primary way to add a site now, so the one mistake a paste can make
# has to be refused *before* it is stored: a Kindal search filed under `mercari` would
# silently scan the wrong store, and the only symptom would be a target that never yields
# -- the §T45 class of silent misconfiguration. `detect_platform()` above is the existing
# oracle for "which store is this URL"; this is the same knowledge used as a check, so
# there is one table of hosts rather than two that could drift.
#
# `web` is deliberately absent: it is `detect_platform()`'s "not a store" answer, and a
# brand target on it has no scraper, so a URL filed under `web` fails the host check
# rather than being accepted for a platform nothing scans.
PLATFORM_HOSTS = {
    "mercari": ("mercari.com",),
    "rakuten": ("rakuten.co.jp",),
    "2ndstreet": ("2ndstreet.jp",),
    "ragtag": ("ragtag.jp",),
    "trefac": ("trefac.jp",),
    "kindal": ("kind.co.jp",),
    "vector_park": ("vector-park.jp",),
    "bazzstore": ("bazzstore.com",),
}


def platform_host_mismatch(platform: str, url: str) -> str:
    """Why `url` cannot be the target for `platform`; `""` when it fits (§T80).

    Returns a sentence a form can show, never a bare boolean: the card requires the
    mismatch to be *visible* ("a kindal URL pasted into the mercari row is a configuration
    bug that would silently scan the wrong store. Show the mismatch rather than saving
    it"). The three failures are distinct sentences because each needs a different fix:

    * not an absolute http(s) URL -- the paste was truncated, or is a path;
    * a host no platform claims -- the paste is not a store search at all;
    * a host that belongs to a *different* platform -- the row is the mistake, and the
      sentence names the row the URL belongs to so it can be moved there.
    """
    text = str(url or "").strip()
    if not text:
        return ""
    if not text.startswith(("http://", "https://")):
        return (
            f"The {platform} URL must be an absolute http(s) link; got {text!r}. "
            "Paste the whole address from the browser's bar."
        )
    actual = detect_platform(text)
    if actual == "web":
        return (
            f"That URL is not a search on any store this build scans, so it cannot be the "
            f"{platform} target. Accepted hosts: "
            f"{', '.join(h for hosts in PLATFORM_HOSTS.values() for h in hosts)}."
        )
    if actual != str(platform or "").strip().lower():
        return (
            f"That is a {actual} URL, but it is filed under {platform}. One URL belongs to "
            f"one store; paste it in the {actual} row instead."
        )
    return ""


def build_rakuten_url(brand: dict) -> str:
    """Rakuten's mall search for one brand, with the used-apparel category facet.

    Rakuten was the one platform seeded from a hand-written URL list and
    `bookmarks.html` rather than derived, so this shape is new in §T73. It mirrors the
    form of the seeded bookmark: `/search/mall/<term>/<RAKUTEN_USED_CATEGORY_ID>/`,
    percent-encoded with `%20` for spaces because that is what Rakuten's own links use.
    """
    term = search_term_for_brand(brand)
    encoded = _quote_search_term(term)
    if not encoded:
        return ""
    return f"{RAKUTEN_BASE_URL}/{encoded}/{RAKUTEN_USED_CATEGORY_ID}/"


def normalise_keyword_for_review(value: str) -> str:
    """The comparable form of a keyword: quotes and query operators stripped.

    A row's keyword may be stored as `"term"` (a Rakuten exact-phrase operator, not part
    of the term), so a review that compared the raw string would miss both the category
    check and the name check for that row.
    """
    return " ".join((value or "").strip().strip("\"'").split()).lower()


def review_keyword(name: str, keyword: str, japanese_name: str = "") -> dict:
    """Judge a brand's `keyword`; returns `{level, code, message}` and never raises.

    Two findings, decided separately on purpose (§T73 acceptance (f)):

    - **a bare category word is an ERROR** (`level: "error"`). It is not a matter of
      taste: the keyword becomes the store-search term for six targets, so "ベルト"
      fetches other brands' belts and files them under this brand — measured, 235 rows.
      Warning and saving anyway would knowingly write the bug. The caller turns an
      error into a 400; `?force=true` is the escape hatch, and even then the warning
      comes back in the response so it is never silent.
    - **a keyword that appears nowhere in the brand's own name is a WARNING**
      (`level: "warning"`). This is the rule that would have caught the measured row, and
      it must not reject: a transliteration, a shortened line name or a documented
      spelling is a legitimate keyword. A warning that blocks a save trains the user to
      click through it, and the whole point is that a keyword is worth looking at.

    The name comparison reads the **Japanese name too** — a catalogue keyword that is
    exactly the kana spelling would otherwise be compared against the Latin name only
    spelling, and a review that only read the Latin name would warn on both. A warning
    that fires on the common, correct case is a warning nobody reads (§T35's "always
    red, so never read").

    A keyword matching the name either way round is `ok` — the name with its spaces
    removed, or a trailing word of a longer name, are both the brand. An empty keyword is `ok`:
    "no keyword" is a legitimate, common configuration.
    """
    cleaned = normalise_keyword_for_review(keyword)
    if not cleaned:
        return {"level": "ok", "code": "empty", "message": ""}
    if is_category_search_term(cleaned):
        return {
            "level": "error",
            "code": "category_word",
            "message": (
                f"'{keyword.strip()}' is a category word, not a brand. It is the store-search "
                "term for every platform target, so it would fetch other brands' stock and "
                "file it under this brand. Use the brand's own name or spelling instead."
            ),
        }
    keyword_form = normalize_match_text(keyword or "")
    for candidate in (name, japanese_name):
        name_form = normalize_match_text(candidate or "")
        if name_form and keyword_form and (
            keyword_form in name_form or name_form in keyword_form
        ):
            return {"level": "ok", "code": "matches_name", "message": ""}
    return {
        "level": "warning",
        "code": "absent_from_name",
        "message": (
            f"The keyword '{keyword.strip()}' does not appear in the brand name "
            f"'{name.strip()}'. That is allowed (a spelling, a transliteration or a "
            "shortened line name), but it is the shape §T72 hit: a keyword that names "
            "something else quietly searches for the wrong stock."
        ),
    }


def derive_brand_targets(brand: dict, platforms=None) -> list:
    """Every platform target one brand row implies — the derivation, and only that.

    Returns one dict per platform, in `PLATFORMS` order:

        {"platform", "url", "label", "brand_id", "sort_mode", "category_id",
         "source", "ok", "reason", "derived", "override", "enabled", "state"}

    `ok` is the contract T74's form renders: a `false` row carries a `reason` a user can
    act on ("no brand_id or keyword to search on"), never an empty URL with no
    explanation. `derived` is `False` when a pasted URL supplied the URL, which is how a
    per-platform override wins over the rule (acceptance (d)).

    **§T80 adds `enabled` and `state`.** `enabled` is whether this platform is in the
    brand's set (see `enabled_platforms()`); `state` is the three-way answer the form
    renders, and it is computed HERE rather than in TypeScript because §T73's acceptance
    (c) forbids the frontend a second copy of a derivation rule:

        "not_scanned"  the platform is not in the set — no target exists, none will be
                       written, and the row is skipped entirely unless the caller asked
                       for it explicitly (see `platforms=` below);
        "pasted"       the brand carries an override for this platform; that exact string
                       is the target, verbatim, whitespace aside;
        "derived"      the rule produced a URL;
        "invalid"      an override exists but fails `platform_host_mismatch()` — it is NOT
                       `ok`, so it is never written; `reason` carries the sentence;
        "blocked"      no URL could be derived; `reason` says why.

    `platforms` narrows the **rows returned**, not the brand's set. The two are separate
    on purpose: the form asks for every platform so it can show `not_scanned` rows (the
    user needs to see that Kindal exists and is off), while the seeder asks for the enabled
    ones because writing a target for a disabled platform is exactly what §T80 forbids.
    `write_brand_targets()` is the caller that intersects the two.
    """
    # The brand's own set decides which platforms are ON. A caller's `platforms` can only
    # narrow the rows it wants to look at; it can never switch a disabled platform on.
    enabled = set(enabled_platforms(brand))
    if platforms is None:
        wanted = list(PLATFORMS)
    else:
        try:
            wanted = normalise_platforms(platforms)
        except ValueError:
            wanted = list(platforms)
    overrides = brand.get("target_url_overrides") or {}
    if not isinstance(overrides, dict):
        overrides = {}
    name = (brand.get("name") or "").strip()
    brand_id = brand.get("id")
    results = []

    # `platforms=` that names only enabled platforms is the seeder's call, and skipping
    # the off ones there is the §T80 behaviour: an absent target, not a disabled row.
    narrow_to_caller = platforms is not None

    for platform in wanted:
        is_enabled = platform in enabled
        if narrow_to_caller and not is_enabled:
            continue
        entry = {
            "platform": platform,
            "url": "",
            "label": f"{name} ({platform} auto)" if name else f"{platform} auto",
            "brand_id": brand_id,
            "sort_mode": "date",
            "category_id": "",
            "source": "brand_api",
            "ok": False,
            "reason": "",
            "derived": True,
            "override": False,
            "enabled": is_enabled,
            "state": "blocked",
        }
        if not is_enabled:
            entry.update(
                reason=(
                    f"{platform} is not in this brand's platform set, so nothing is "
                    "scanned here. Add it on the brand to derive a target."
                ),
                state="not_scanned",
            )
            results.append(entry)
            continue

        override_url = str(overrides.get(platform) or "").strip()
        if override_url:
            # A pasted URL is stored and scraped VERBATIM (whitespace aside). No sorting
            # parameter is appended, no query field is reordered: the whole point of the
            # user's model is that the site's own filters and exclusions are inside the
            # link, so touching it would be rewriting the user's search.
            mismatch = platform_host_mismatch(platform, override_url)
            if mismatch:
                entry.update(
                    url=override_url,
                    ok=False,
                    reason=mismatch,
                    derived=False,
                    override=True,
                    state="invalid",
                )
            else:
                entry.update(
                    url=override_url,
                    ok=True,
                    reason="pasted URL for this platform",
                    derived=False,
                    override=True,
                    state="pasted",
                )
            results.append(entry)
            continue

        try:
            if platform == "mercari":
                if not has_mercari_target(brand):
                    entry["reason"] = (
                        "Mercari needs a brand_id or a keyword; this brand has neither. "
                        "Set the numeric Mercari brand id, or a per-platform URL override."
                    )
                else:
                    entry["url"] = build_mercari_url(brand)
                    entry["category_id"] = brand.get("default_category_id") or ""
            elif platform == "rakuten":
                url = build_rakuten_url(brand)
                if url:
                    entry["url"] = url
                    entry["category_id"] = RAKUTEN_USED_CATEGORY_ID
                else:
                    entry["reason"] = (
                        "No usable search term: the name, keyword and overrides are all empty."
                    )
            elif platform in CONSIGNMENT_URL_BUILDERS:
                term = search_term_for_brand(brand)
                if term:
                    entry["url"] = build_consignment_url(platform, term)
                else:
                    entry["reason"] = (
                        "No usable search term: the name, keyword and overrides are all empty."
                    )
            else:
                entry["reason"] = f"Unknown platform {platform!r}; no URL rule exists."
        except ValueError as exc:  # a builder refusing the platform -- never a crash
            entry["reason"] = str(exc)

        if entry["url"]:
            entry["ok"] = True
            entry["reason"] = entry["reason"] or "derived from the brand row"
            entry["state"] = "derived"
        results.append(entry)
    return results


def seed_consignment_targets(brand_list) -> dict:
    """Ensure one search target per active brand per consignment store.

    Gap-filling rather than blind insert: a brand that already has a target on a
    store is left alone. That keeps the hand-curated bookmark URLs (including the
    a Vector brand-facet URL, which is more precise than a keyword
    search) and makes re-seeding add zero rows. Returns per-platform counts.
    """
    summary = {}
    for platform in CONSIGNMENT_URL_BUILDERS:
        existing = get_targets(platform=platform, only_active=False)
        covered = {t["brand_id"] for t in existing if t.get("brand_id") is not None}
        covered_urls = {t["url"] for t in existing}
        added = 0
        already = 0
        skipped_off = 0
        for brand in brand_list:
            if not brand.get("is_active", 1):
                continue
            if not platform_enabled(brand, platform):
                # §T80: a brand narrowed to some platforms must not gain a target on one
                # it was turned off on. Counted, not printed per brand: 50 brands × six
                # stores would bury the summary the line above exists to give.
                skipped_off += 1
                continue
            if brand["id"] in covered:
                already += 1
                continue
            term = search_term_for_brand(brand)
            if not term:
                print(f"  [WARN] {brand['name']}: no usable search term, skipped")
                continue
            if is_category_search_term(term):
                # §T72's tripwire: a category word here would page every brand's stock in
                # that category (the "ベルト" bug). Skip loudly -- the catalog row is wrong.
                print(f"  [WARN] {brand['name']}: search term {term!r} is a product category,"
                      " not a brand -- skipped (fix the catalog row, §T72)")
                continue
            url = build_consignment_url(platform, term)
            if url in covered_urls:
                # Two catalog rows can share one store search term ("Yohji Yamamoto"
                # and its POUR HOMME line both search "Yohji Yamamoto"). The first
                # brand to claim the URL owns the target; without this check the
                # second brand would rewrite `brand_id` on every re-seed.
                already += 1
                continue
            upsert_target(
                url=url,
                platform=platform,
                label=f"{brand['name']} ({platform} auto)",
                brand_id=brand["id"],
                sort_mode="date",
            )
            covered_urls.add(url)
            added += 1
        summary[platform] = {"added": added, "covered": already}
        if skipped_off:
            # Reported only when it happened, so the summary's existing contract (an exact
            # `{added, covered}` per platform, asserted by two older suites) is unchanged for
            # every brand that has no subset. A run that DOES skip says so on its own line.
            summary[platform]["off"] = skipped_off
        print(
            f" -> {platform}: {added} generated, {already} brand(s) already covered"
            + (f", {skipped_off} brand(s) not scanned here (§T80)" if skipped_off else "")
        )
    return summary

def write_brand_targets(brand: dict, platforms=None, source: str = "brand_api") -> dict:
    """Store the derived targets for one brand; returns `{added, unchanged, failed, targets}`.

    This is the ONLY place a brand target is written from a brand row, so the seeder and
    `POST/PATCH /api/brands` produce byte-identical URLs. A platform whose derivation
    failed writes nothing (and says why), which keeps a half-built row out of `targets`.

    `upsert_target()` is keyed on `url`, so re-running this is idempotent: the second
    call reports `unchanged` for every platform. A platform whose URL has *changed* (the
    keyword was edited) leaves the old row behind here on purpose — the route calls
    `remove_stale_brand_targets()` after this, which is why that is a separate function.
    """
    summary = {"added": 0, "unchanged": 0, "skipped": 0, "failed": 0,
               "not_scanned": 0, "targets": []}
    for entry in derive_brand_targets(brand, platforms=platforms):
        if entry.get("state") == "not_scanned":
            # §T80: not a failure and not a write. A platform the brand does not scan is
            # ABSENT from `targets`, but the entry is still REPORTED (appended to
            # `summary["targets"]`) so a caller — the 201 body, the PATCH body — can render
            # the row as "not scanned" instead of leaving it out of the picture entirely.
            # Counting it as `failed` would make a correctly narrowed brand look broken.
            summary["not_scanned"] += 1
            summary["targets"].append(entry)
            continue
        if not entry["ok"]:
            summary["failed"] += 1
            summary["targets"].append(entry)
            continue
        existing = [t for t in get_targets(platform=entry["platform"], only_active=False)
                    if t["url"] == entry["url"]]
        owner = existing[0]["brand_id"] if existing else None
        if existing and owner is not None and owner != entry["brand_id"]:
            # Two catalogue rows can share one store search term ("Yohji Yamamoto" and
            # its POUR HOMME line both search "Yohji Yamamoto"), and `targets.url` is
            # UNIQUE, so only one row can exist. The first brand to claim it owns it --
            # the same rule `seed_consignment_targets()` documents. Without this check a
            # re-seed would rewrite `brand_id` on every pass, moving the target (and
            # every listing it files) between two brands.
            entry["ok"] = False
            entry["owner_brand_id"] = owner
            entry["reason"] = (
                f"This URL is already a target for another brand (id {owner}); one URL can "
                "belong to one brand. Give this brand its own override for this platform."
            )
            summary["skipped"] += 1
            summary["targets"].append(entry)
            continue
        upsert_target(
            url=entry["url"],
            platform=entry["platform"],
            label=entry["label"],
            brand_id=entry["brand_id"],
            sort_mode=entry["sort_mode"],
            category_id=entry["category_id"],
            source=source,
        )
        summary["added" if not existing else "unchanged"] += 1
        summary["targets"].append(entry)
    return summary


def remove_stale_brand_targets(brand_id: int, keep_urls, sources=("brand_api", "seed")) -> int:
    """Delete this brand's derived targets whose URL is no longer current.

    Without it, editing a keyword would leave the old target scanning (and filing rows
    under the brand) for ever — §T72's "nothing could show or fix it" with an extra step.
    Only rows with a managed `source` are touched, so a hand-curated bookmark URL bound
    to the same brand survives an edit.
    """
    if not brand_id:
        return 0
    keep = {str(url).strip() for url in (keep_urls or []) if str(url or "").strip()}
    managed = [str(s).strip().lower() for s in (sources or []) if str(s or "").strip()]
    query = "SELECT id, url FROM targets WHERE brand_id = ?"
    params: list = [brand_id]
    if managed:
        query += f" AND source IN ({','.join('?' * len(managed))})"
        params.extend(managed)
    with get_connection() as conn:
        stale = [row["id"] for row in conn.execute(query, params).fetchall()
                 if row["url"] not in keep]
        if not stale:
            return 0
        placeholders = ",".join("?" for _ in stale)
        conn.execute(f"DELETE FROM targets WHERE id IN ({placeholders})", stale)
    return len(stale)


def _strip_store_suffix(title: str) -> str:
    """Drop the store name a bookmark title already carries ("Label (Vector)").

    The target label appends the platform itself, so keeping the parenthetical
    produced labels like "Label (Vector) (vector_park)".
    """
    cleaned = (title or "").strip()
    if cleaned.endswith(")") and " (" in cleaned:
        cleaned = cleaned[: cleaned.rfind(" (")].strip()
    return cleaned


class BookmarkHTMLParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self._current_tag = None
        self._current_href = None
        self._current_tags = ""
        self._current_text = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() == "a":
            self._current_tag = "a"
            attr_dict = dict(attrs)
            self._current_href = attr_dict.get("href", "")
            self._current_tags = attr_dict.get("tags", "")
            self._current_text = []

    def handle_data(self, data):
        if self._current_tag == "a":
            self._current_text.append(data)

    def handle_endtag(self, tag):
        if tag.lower() == "a" and self._current_href:
            title = "".join(self._current_text).strip()
            self.links.append({
                "href": self._current_href,
                "title": title,
                "tags": self._current_tags
            })
            self._current_tag = None
            self._current_href = None
            self._current_tags = ""
            self._current_text = []

def seed_master_catalog() -> dict:
    """Write `MASTER_CATALOG` into `brands` — the SEED, and only for a fresh install (§T73).

    **The guard is the tombstone, not "only seed when the table is empty".** A seeded
    brand is written through `upsert_brand(resurrect=False)`, which refuses to touch a
    row carrying a `deleted_at`, so a brand the user deleted stays deleted across every
    re-seed. The other candidate — seed only while `brands` is empty — was rejected
    because it cannot survive the first `POST /api/brands`: the moment the table has one
    hand-added row it is no longer empty, so a fresh install of a *later* catalogue
    version would never seed at all. The tombstone answers the only question that
    matters ("did the user remove this?") and the row it leaves behind keeps
    `targets.brand_id` valid.

    Returns `{seeded, resurrected, tombstoned}` so `parse_and_seed()` can report it.
    """
    report = {"seeded": 0, "resurrected": 0, "tombstoned": 0}
    for item in MASTER_CATALOG:
        existing = find_brand_by_name(item["name"], include_deleted=True)
        if existing is not None and existing.get("deleted"):
            # The user removed this brand. Do not write it, do not clear the tombstone.
            report["tombstoned"] += 1
            continue
        brand_id = upsert_brand(
            name=item["name"],
            japanese_name=item.get("japanese_name", ""),
            mercari_brand_ids=item.get("mercari_brand_ids", ""),
            default_category_id=item.get("default_category_id", ""),
            keyword=item.get("keyword", ""),
            exclude_keywords=item.get("exclude_keywords", ""),
            aliases=item.get("aliases", ""),
            notes=item.get("notes", ""),
        )
        if existing is None:
            report["seeded"] += 1
        elif brand_id:
            report["resurrected"] += 1
    return report


def parse_and_seed():
    print("[1/7] Initializing SQLite database...")
    init_db()

    print("[2/7] Seeding Master Brand Catalog (seed-once: `brands` is authoritative after this)...")
    report = seed_master_catalog()
    if report["tombstoned"]:
        print(f" -> {report['tombstoned']} catalogue brand(s) deleted by the user; left deleted.")
    all_brands = get_brands(only_active=False)
    print(f" -> {len(all_brands)} brands on file ({report['seeded']} new from the catalogue).")

    print("[3/7] Ingesting Default Mercari Search Queries...")
    for url in DEFAULT_MERCARI_URLS:
        url = url.strip()
        if not url:
            continue
        parsed = urllib.parse.urlparse(url)
        params = urllib.parse.parse_qs(parsed.query)

        brand_id_val = params.get("brand_id", [""])[0]
        keyword_val = params.get("keyword", [""])[0]

        matched_bid = None
        label = "Mercari Search"

        # Match by brand ID or keyword
        for b in all_brands:
            b_mids = [x.strip() for x in (b.get("mercari_brand_ids") or "").split(",") if x.strip()]
            if brand_id_val and any(mid in brand_id_val for mid in b_mids):
                matched_bid = b["id"]
                label = f"{b['name']} (Mercari)"
                break
            elif keyword_val and (keyword_val.lower() == b["name"].lower() or keyword_val == b.get("japanese_name")):
                matched_bid = b["id"]
                label = f"{b['name']} (Mercari)"
                break

        sort_mode = "price" if params.get("sort", [""])[0] == "price" else "date"
        category_id = params.get("category_id", [""])[0]

        upsert_target(
            url=url,
            platform="mercari",
            label=label,
            brand_id=matched_bid,
            sort_mode=sort_mode,
            category_id=category_id
        )

    print("[4/7] Generating brand targets from the catalog (Mercari + Rakuten)...")
    # Routed through `write_brand_targets()` on purpose (§T73): this is the same function
    # `POST/PATCH /api/brands` calls, so the URL the API previews and the URL the seeder
    # writes are the same string by construction, not by two implementations agreeing.
    # A per-platform override stored on the brand row is therefore honoured on a re-seed
    # too, which is acceptance (d) holding at boot and not only in the form.
    generated_count = 0
    failed_count = 0
    for b in all_brands:
        summary = write_brand_targets(b, platforms=("mercari", "rakuten"), source="seed")
        generated_count += summary["added"] + summary["unchanged"]
        failed_count += summary["failed"]
    print(
        f" -> {generated_count} catalog-based Mercari/Rakuten target(s) ensured"
        + (f", {failed_count} platform(s) had nothing to derive" if failed_count else "")
        + "."
    )

    print("[5/7] Ingesting seed Rakuten queries...")
    rakuten_seeded = 0
    for url in DEFAULT_RAKUTEN_URLS:
        url = url.strip()
        if not url:
            continue
        matched_bid = find_matching_brand_id(all_brands, urllib.parse.unquote(url))
        matched_name = next(
            (b["name"] for b in all_brands if b["id"] == matched_bid), "Rakuten"
        )
        upsert_target(
            url=url,
            platform="rakuten",
            label=f"{matched_name} (rakuten seed)",
            brand_id=matched_bid,
            sort_mode="date",
            category_id=RAKUTEN_USED_CATEGORY_ID,
        )
        rakuten_seeded += 1
    print(f" -> {rakuten_seeded} seed Rakuten target(s) ensured.")

    print("[6/7] Ingesting bookmarks.html (Rakuten & Consignment)...")
    bookmarks_file = BASE_DIR / "bookmarks.html"
    if bookmarks_file.exists():
        with open(bookmarks_file, "r", encoding="utf-8", errors="ignore") as f:
            html_content = f.read()

        parser = BookmarkHTMLParser()
        parser.feed(html_content)

        count = 0
        for link in parser.links:
            href = link["href"]
            if not href or not href.startswith("http"):
                continue

            title = link["title"]
            tags = link["tags"]
            sort_mode = "price" if "price" in tags.lower() or "s=2" in href or "cost-low" in href else "date"
            platform = detect_platform(href)

            matched_bid = find_matching_brand_id(all_brands, title + " " + href)
            category_id = "551177" if "551177" in href else ""

            label = f"{_strip_store_suffix(title)} ({platform})" if title else f"{platform} Target"

            upsert_target(
                url=href,
                platform=platform,
                label=label,
                brand_id=matched_bid,
                sort_mode=sort_mode,
                category_id=category_id
            )
            count += 1
        print(f" -> {count} targets parsed from bookmarks.html.")
    else:
        print(" -> bookmarks.html not found, skipped.")

    print("[7/7] Generating consignment search targets from brand catalog...")
    summary = seed_consignment_targets(all_brands)
    consignment_total = sum(counts["added"] for counts in summary.values())
    print(f" -> {consignment_total} consignment target(s) generated from the catalog.")

    print("\n[SUCCESS] Catalog, bookmarks and consignment targets ingested successfully into SQLite!")

if __name__ == "__main__":
    parse_and_seed()
