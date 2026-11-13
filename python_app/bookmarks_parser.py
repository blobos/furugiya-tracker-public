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
# Nothing is lost by dropping them -- `parse_and_seed()` step 4 generates the same
# targets from `MASTER_CATALOG`, with `buildMercariUrl()` supplying the URL shape.
# Put your own exports here if you want to pin a specific search.
DEFAULT_MERCARI_URLS = []

# Rakuten queries that no bookmark covers. Rakuten pads a thin result set with
# other brands, so a brand whose stock is titled in Japanese needs its own
# Japanese query -- the Latin one alone returns a page of DSQUARED2. The card
# relevance gate in scrapers/rakuten.py keeps the genuine rows either way.
# Rakuten queries no bookmark covers. Empty for the same reason as the Mercari
# list above: the private entry was a brand-named search. Rakuten targets are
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
    # *store search term*, which is a category for some rows -- one brand's is
    # "ベルト" (belt), the reason its store search is pages of other brands' belts --
    # so it is not evidence that a text IS that brand. A Japanese spelling always
    # comes from `japanese_name`; an ASCII keyword is a real spelling ("mybrand").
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
    (a store's nickname -> the house, a short form -> the full name, a
    Comme des Garçons). Longest match wins, so a specific alias beats a short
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
# store, so four of the six stores could only ever surface those five brands
# (`the five brands in bookmarks.html`). `seed_consignment_targets()`
# generates one keyword-search target per active catalog brand per store.
#
# Every URL shape below was read off the store's own search box / result page:
#   trefac       ?srchword=<t>&order=new         ("Yohji Yamamoto" -> 1,415 hits)
#   vector_park  ?kw=<t>&od=4&lm=180             (od=4 = newest, lm=180 = 180 days;
#                                                 "Yohji Yamamoto" -> 134 hits)
#   kindal       ?q=<t>&sort=number-extra-sort1-descending  (a search -> hundreds of hits)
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
}


def search_term_for_brand(brand) -> str:
    """Store-search term for a brand row: curated override -> keyword -> name.

    `keyword` is shared with the Mercari generator, where a few entries carry
    query syntax rather than a plain term (a brand can be stored as `"quoted"`);
    quotes are operators, not part of the name, so they are stripped. Kana
    keywords (a one-kana term, a katakana name) are kept as-is.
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


def seed_consignment_targets(brand_list) -> dict:
    """Ensure one search target per active brand per consignment store.

    Gap-filling rather than blind insert: a brand that already has a target on a
    store is left alone. That keeps the hand-curated bookmark URLs (including the
    `bookmarks.html` brand-facet URL, which is more precise than a keyword
    search) and makes re-seeding add zero rows. Returns per-platform counts.
    """
    summary = {}
    for platform in CONSIGNMENT_URL_BUILDERS:
        existing = get_targets(platform=platform, only_active=False)
        covered = {t["brand_id"] for t in existing if t.get("brand_id") is not None}
        covered_urls = {t["url"] for t in existing}
        added = 0
        already = 0
        for brand in brand_list:
            if not brand.get("is_active", 1):
                continue
            if brand["id"] in covered:
                already += 1
                continue
            term = search_term_for_brand(brand)
            if not term:
                print(f"  [WARN] {brand['name']}: no usable search term, skipped")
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
        print(f" -> {platform}: {added} generated, {already} brand(s) already covered")
    return summary

def _strip_store_suffix(title: str) -> str:
    """Drop the store name a bookmark title already carries ("Brand (Store)").

    The target label appends the platform itself, so keeping the parenthetical
    produced labels like "Brand (Store) (vector_park)".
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

def parse_and_seed():
    print("[1/7] Initializing SQLite database...")
    init_db()

    print("[2/7] Seeding Master Brand Catalog...")
    for item in MASTER_CATALOG:
        upsert_brand(
            name=item["name"],
            japanese_name=item.get("japanese_name", ""),
            mercari_brand_ids=item.get("mercari_brand_ids", ""),
            default_category_id=item.get("default_category_id", ""),
            keyword=item.get("keyword", ""),
            exclude_keywords=item.get("exclude_keywords", ""),
            aliases=item.get("aliases", ""),
            notes=item.get("notes", "")
        )

    all_brands = get_brands(only_active=False)
    print(f" -> {len(all_brands)} brands seeded.")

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

    print("[4/7] Generating Mercari search targets from brand catalog...")
    # Mirrors buildMercariUrl() in src/data/catalog.ts so worker.py --platform mercari
    # always has up-to-date search targets, even if the default URL list drifts.
    generated_count = 0
    for b in all_brands:
        brand_ids = b.get("mercari_brand_ids") or ""
        named = brand_ids or b.get("keyword") or ""
        if not named:
            continue  # only brands the catalog assigns Mercari brand IDs or a keyword
        params = []
        if brand_ids:
            params.append(("brand_id", brand_ids))
        if b.get("default_category_id"):
            params.append(("category_id", b["default_category_id"]))
        if b.get("keyword"):
            params.append(("keyword", b["keyword"]))
        if b.get("exclude_keywords"):
            # buildMercariUrl uses the literal exclude string; URL-encode for path safety
            params.append(("exclude_keyword", b["exclude_keywords"]))
        params += [("sort", "created_time"), ("order", "desc")]
        gen_url = "https://jp.mercari.com/search?" + urllib.parse.urlencode(params)

        upsert_target(
            url=gen_url,
            platform="mercari",
            label=f"{b['name']} (Mercari auto)",
            brand_id=b["id"],
            sort_mode="date",
            category_id=b.get("default_category_id", "")
        )
        generated_count += 1
    print(f" -> {generated_count} catalog-based Mercari targets ensured.")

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
