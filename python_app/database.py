import json
import sqlite3
from typing import List, Dict, Any, Optional, Iterable, Tuple
from datetime import UTC, datetime
from config import (
    DB_PATH,
    LISTING_RETENTION_DAYS,
    NOTIFIER_LOG_RETENTION_DAYS,
    SCAN_RUN_RETENTION_DAYS,
)
# The one label a row carries when nothing could name its brand (§T48). Defined in
# the scraper module (that is where the write path decides it) and imported here so
# the read path's brand filter can fold it in: one constant, two readers, no drift.
from scrapers.base import UNRESOLVED_BRAND


def _utc_stamp() -> str:
    """`now` in the format the timestamp columns store: naive UTC, 'YYYY-MM-DD HH:MM:SS'.

    `datetime.utcnow()` was deprecated in Python 3.12 and warned on every row it
    touched (TASKS.md §T26). The replacement has to keep the *string* naive,
    because retention compares these columns against SQLite's `datetime('now')`,
    which is UTC without an offset; storing an aware ISO value instead would
    silently break `first_seen_at >= datetime('now', '-N days')`.
    """
    return datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S")


# One row per key. Used by `jpy_hkd_rate` (FX) and by the notifier credentials
# (§T12): `notifier.<channel>.<field>` / `notifier.<channel>.enabled`. Declared once
# so `init_db()` and the helpers cannot drift into two different shapes.
APP_SETTINGS_DDL = (
    "CREATE TABLE IF NOT EXISTS app_settings ("
    "key TEXT PRIMARY KEY, value TEXT, "
    "updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);"
)

# The rules engine's two tables (§T18), declared in one place for the same reason.
#
# `notifier_rules` holds one row per trigger; everything trigger-specific lives in
# `knobs` as JSON, so adding a knob is not a migration. `trigger` is stored as the
# API spells it (`new_brand_item`, …) and `channels` as a JSON array of §T12 channel
# ids — both are read back by `alerts/rules.normalise_rule()`.
#
# `notifier_log` is two things at once: the dispatch record the UI lists, and **the
# dedupe key**. `dedupe_key` is UNIQUE (`rule:<rule_id>:<item_key>`), so
# `INSERT OR IGNORE` is the whole of "this listing cannot notify twice" — and because
# the key lives in a table, it survives a process restart (a scan re-run, a new
# container), which an in-memory set would not. `suppressed` rows carry the same key,
# so quiet hours cannot be re-fired late by a later sweep either.
NOTIFIER_RULES_DDL = """
    CREATE TABLE IF NOT EXISTS notifier_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trigger TEXT NOT NULL,
        label TEXT,
        enabled INTEGER NOT NULL DEFAULT 0,
        channels TEXT NOT NULL DEFAULT '[]',
        knobs TEXT NOT NULL DEFAULT '{}',
        dedupe_hours INTEGER NOT NULL DEFAULT 0,
        quiet_hours TEXT NOT NULL DEFAULT '{}',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
"""

NOTIFIER_LOG_DDL = """
    CREATE TABLE IF NOT EXISTS notifier_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        rule_id INTEGER,
        trigger TEXT,
        channel TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        ok INTEGER NOT NULL DEFAULT 0,
        suppressed INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        error TEXT,
        http_status INTEGER,
        latency_ms INTEGER,
        item_key TEXT,
        title TEXT,
        brand_name TEXT,
        platform TEXT,
        price INTEGER,
        item_url TEXT,
        dedupe_key TEXT UNIQUE,
        payload TEXT
    );
"""


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn

def init_db():
    with get_connection() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS brands (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL,
            japanese_name TEXT,
            mercari_brand_ids TEXT,
            default_category_id TEXT,
            keyword TEXT,
            exclude_keywords TEXT,
            aliases TEXT,
            notes TEXT,
            is_active INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS targets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL,
            platform TEXT NOT NULL,
            label TEXT NOT NULL,
            url TEXT UNIQUE NOT NULL,
            sort_mode TEXT DEFAULT 'date',
            category_id TEXT,
            is_active INTEGER DEFAULT 1,
            last_scanned_at DATETIME,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS listings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            item_key TEXT UNIQUE NOT NULL,
            platform TEXT NOT NULL,
            brand_name TEXT NOT NULL,
            title TEXT NOT NULL,
            price INTEGER NOT NULL,
            item_url TEXT NOT NULL,
            image_url TEXT,
            condition TEXT,
            size TEXT,
            category TEXT,
            posted_at TEXT,
            seller_name TEXT,
            original_price INTEGER,
            japanese_title TEXT,
            is_sold INTEGER DEFAULT 0,
            first_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS price_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            item_key TEXT NOT NULL REFERENCES listings(item_key) ON DELETE CASCADE,
            old_price INTEGER NOT NULL,
            new_price INTEGER NOT NULL,
            recorded_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS scan_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            completed_at DATETIME,
            platform TEXT,
            total_found INTEGER DEFAULT 0,
            new_items INTEGER DEFAULT 0,
            price_drops INTEGER DEFAULT 0,
            status TEXT DEFAULT 'running',
            error_log TEXT,
            sweep_id INTEGER REFERENCES scan_runs(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS viewed_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            item_key TEXT UNIQUE NOT NULL,
            viewed_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_listings_brand ON listings(brand_name);
        CREATE INDEX IF NOT EXISTS idx_listings_first_seen ON listings(first_seen_at);
        CREATE INDEX IF NOT EXISTS idx_listings_platform ON listings(platform);
        CREATE INDEX IF NOT EXISTS idx_targets_platform ON targets(platform);
        """)
        # Idempotent migration: add columns added after the initial schema to
        # pre-existing DBs (new databases get them from the CREATE TABLE above).
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(listings)")]

        migrations = {
            "category": "ALTER TABLE listings ADD COLUMN category TEXT",
            "posted_at": "ALTER TABLE listings ADD COLUMN posted_at TEXT",
            "seller_name": "ALTER TABLE listings ADD COLUMN seller_name TEXT",
            "original_price": "ALTER TABLE listings ADD COLUMN original_price INTEGER",
            "japanese_title": "ALTER TABLE listings ADD COLUMN japanese_title TEXT",
        }
        for column, ddl in migrations.items():
            if column not in cols:
                conn.execute(ddl)

        # Brands gained a free-form alias list (spellings a listing title uses that
        # no rule can derive). Relevance gating
        # in scrapers/rakuten.py reads it; bookmarks_parser.py seeds it.
        brand_cols = [r["name"] for r in conn.execute("PRAGMA table_info(brands)")]
        if "aliases" not in brand_cols:
            conn.execute("ALTER TABLE brands ADD COLUMN aliases TEXT")

        # `scan_runs` gained one row per platform per sweep (§T30): the sweep's own row
        # keeps `sweep_id IS NULL` and each platform row points at it. Idempotent, so an
        # existing `tracker_data` volume migrates on the next boot without a wipe.
        run_cols = [r["name"] for r in conn.execute("PRAGMA table_info(scan_runs)")]
        if "sweep_id" not in run_cols:
            conn.execute("ALTER TABLE scan_runs ADD COLUMN sweep_id INTEGER")

        conn.execute("CREATE INDEX IF NOT EXISTS idx_listings_category ON listings(category)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_listings_posted_at ON listings(posted_at)")

        # `app_settings` is the key/value store the notifier credentials live in
        # (§T12). It is created here as well as lazily by the helpers below, so a
        # fresh database never needs the FX fetch (`update_exchange_rate`) to have
        # run before a channel config can be saved.
        conn.execute(APP_SETTINGS_DDL)

        # The rules engine (§T18). Both are `CREATE TABLE IF NOT EXISTS`, so an existing
        # `tracker_data` volume gains them on the next boot with no wipe and no separate
        # migration step. The log's indexes are what keep "recent dispatches" and the
        # dedupe lookup cheap once the table has a few thousand rows.
        conn.executescript(NOTIFIER_RULES_DDL + NOTIFIER_LOG_DDL)
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_notifier_log_created "
            "ON notifier_log(created_at DESC)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_notifier_log_rule ON notifier_log(rule_id)"
        )

        seed_sample_listings_if_empty(conn)

def seed_sample_listings_if_empty(conn: sqlite3.Connection):
    """No longer seeds fabricated sample listings.

    Previously this inserted 12 hard-coded mock rows (fake Mercari item IDs and
    Unsplash stock photos) to demo the UI. Those are hallucinated data — dead
    links and placeholder images — so they were removed. Real listings are only
    produced by actual scrapes (see worker.py / api '/api/scan'); a fresh DB
    starts empty until a real scan populates it.
    """
    return

def upsert_brand(name: str, japanese_name: str = "", mercari_brand_ids: str = "", 
                 default_category_id: str = "", keyword: str = "", 
                 exclude_keywords: str = "", notes: str = "",
                 aliases: str = "") -> int:
    with get_connection() as conn:
        cursor = conn.execute("""
            INSERT INTO brands (name, japanese_name, mercari_brand_ids, default_category_id, keyword, exclude_keywords, notes, aliases)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(name) DO UPDATE SET
                japanese_name = COALESCE(excluded.japanese_name, japanese_name),
                mercari_brand_ids = CASE WHEN excluded.mercari_brand_ids != '' THEN excluded.mercari_brand_ids ELSE mercari_brand_ids END,
                default_category_id = CASE WHEN excluded.default_category_id != '' THEN excluded.default_category_id ELSE default_category_id END,
                keyword = CASE WHEN excluded.keyword != '' THEN excluded.keyword ELSE keyword END,
                exclude_keywords = CASE WHEN excluded.exclude_keywords != '' THEN excluded.exclude_keywords ELSE exclude_keywords END,
                aliases = CASE WHEN excluded.aliases != '' THEN excluded.aliases ELSE aliases END,
                notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE notes END
            RETURNING id;
        """, (name, japanese_name, mercari_brand_ids, default_category_id, keyword, exclude_keywords, notes, aliases))
        row = cursor.fetchone()
        return row[0] if row else 0

def upsert_target(url: str, platform: str, label: str, brand_id: Optional[int] = None, 
                  sort_mode: str = "date", category_id: str = "") -> int:
    with get_connection() as conn:
        cursor = conn.execute("""
            INSERT INTO targets (url, platform, label, brand_id, sort_mode, category_id)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(url) DO UPDATE SET
                label = excluded.label,
                brand_id = COALESCE(excluded.brand_id, brand_id),
                sort_mode = excluded.sort_mode,
                category_id = excluded.category_id
            RETURNING id;
        """, (url, platform, label, brand_id, sort_mode, category_id))
        row = cursor.fetchone()
        return row[0] if row else 0

def mark_targets_scanned(target_ids: Iterable[int]) -> int:
    """Stamp `targets.last_scanned_at` for the targets a sweep actually scanned.

    Consignment sweeps are capped per platform (TASKS.md section T2), and the
    rotation that makes the cap fair reads this column: a target that was never
    scanned sorts first, so the next sweep picks up where the last one stopped.
    Nothing wrote this column before, which is why the cap could not be added
    without it. Returns the number of rows touched.
    """
    ids = sorted({int(t) for t in target_ids if t})
    if not ids:
        return 0
    placeholders = ",".join("?" for _ in ids)
    with get_connection() as conn:
        cursor = conn.execute(
            f"UPDATE targets SET last_scanned_at = CURRENT_TIMESTAMP WHERE id IN ({placeholders})",
            ids,
        )
        return cursor.rowcount

def upsert_listing(item_key: str, platform: str, brand_name: str, title: str, 
                   price: int, item_url: str, image_url: str = "", 
                   condition: str = "", size: str = "", category: str = "",
                   is_sold: int = 0, posted_at: str = "", seller_name: str = "",
                   original_price: Optional[int] = None, japanese_title: str = "") -> Dict[str, Any]:
    """
    Returns dict with info:
    {"is_new": bool, "is_price_drop": bool, "old_price": Optional[int]}
    """
    result = {"is_new": False, "is_price_drop": False, "old_price": None}
    with get_connection() as conn:
        cursor = conn.execute("SELECT id, price FROM listings WHERE item_key = ?", (item_key,))
        existing = cursor.fetchone()

        now = _utc_stamp()

        if not existing:
            conn.execute("""
                INSERT INTO listings (item_key, platform, brand_name, title, price, item_url, image_url, condition, size, category, posted_at, seller_name, original_price, japanese_title, is_sold, first_seen_at, last_seen_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (item_key, platform, brand_name, title, price, item_url, image_url, condition, size, category, posted_at, seller_name, original_price, japanese_title, is_sold, now, now))
            result["is_new"] = True
        else:
            old_price = existing["price"]
            if price < old_price:
                # Price drop detected
                result["is_price_drop"] = True
                result["old_price"] = old_price
                conn.execute("""
                    INSERT INTO price_history (item_key, old_price, new_price, recorded_at)
                    VALUES (?, ?, ?, ?)
                """, (item_key, old_price, price, now))

            # Preserve previously-enriched detail fields when this scan has
            # nothing to say about them. Mercari search cards only expose
            # title/price/image, so a plain overwrite would erase whatever the
            # (bounded) item-page enrichment recovered on an earlier scan --
            # and an empty string means "not seen here", not "no longer true".
            conn.execute("""
                UPDATE listings 
                SET price = ?,
                    title = ?,
                    image_url = COALESCE(NULLIF(?, ''), image_url),
                    condition = COALESCE(NULLIF(?, ''), condition),
                    size = COALESCE(NULLIF(?, ''), size),
                    category = COALESCE(NULLIF(?, ''), category),
                    posted_at = COALESCE(NULLIF(?, ''), posted_at),
                    seller_name = COALESCE(NULLIF(?, ''), seller_name),
                    original_price = COALESCE(?, original_price),
                    japanese_title = COALESCE(NULLIF(?, ''), japanese_title),
                    is_sold = ?,
                    last_seen_at = ?
                WHERE item_key = ?
            """, (price, title, image_url, condition, size, category, posted_at, seller_name, original_price, japanese_title, is_sold, now, item_key))

    return result

def get_brands(only_active: bool = True) -> List[Dict[str, Any]]:
    with get_connection() as conn:
        query = "SELECT * FROM brands"
        if only_active:
            query += " WHERE is_active = 1"
        query += " ORDER BY name ASC"
        return [dict(r) for r in conn.execute(query).fetchall()]

def get_targets(platform: Optional[str] = None, only_active: bool = True) -> List[Dict[str, Any]]:
    with get_connection() as conn:
        query = """
            SELECT t.*, b.name as brand_name, b.japanese_name, b.exclude_keywords,
                   b.keyword as brand_keyword, b.aliases as brand_aliases
            FROM targets t
            LEFT JOIN brands b ON t.brand_id = b.id
            WHERE 1=1
        """
        params = []
        if only_active:
            query += " AND t.is_active = 1"
        if platform:
            query += " AND t.platform = ?"
            params.append(platform)
        query += " ORDER BY t.platform ASC, b.name ASC"
        return [dict(r) for r in conn.execute(query, params).fetchall()]

def _normalise_platform_filter(platforms: Optional[Iterable[str]]) -> List[str]:
    """Lower-cased, de-duplicated platform names ready for a `NOT IN (...)` clause."""
    return sorted({name.strip().lower() for name in (platforms or []) if name and name.strip()})


def get_recent_listings(limit: int = 100, brand: Optional[str] = None, platform: Optional[str] = None, days: Optional[int] = None, per_platform_limit: Optional[int] = None, exclude_platforms: Optional[Iterable[str]] = None, offset: int = 0) -> List[Dict[str, Any]]:
    """The feed window: `limit` rows starting at `offset` (TASKS.md §T17).

    `days=None` means "all time" (the retained window, `LISTING_RETENTION_DAYS`),
    `per_platform_limit=0` means "uncapped" and `None` keeps the default fair cap
    of `max(10, limit // 4)`.

    Paging is offset-based, so the row order must be a **total** order --
    `first_seen_at` alone ties constantly (2,183 rows shared one second on
    2026-09-30) and `OFFSET` over a partial order repeats or skips rows. Every
    branch therefore breaks ties by `id DESC`, and a row can never appear on two
    pages of the same walk.
    """
    filters = " WHERE 1=1"
    filter_params: List[Any] = []
    if days:
        filters += " AND first_seen_at >= datetime('now', '-' || ? || ' days')"
        filter_params.append(days)
    if brand:
        filters += " AND " + _brand_clause("brand_name", brand, filter_params)
    if platform:
        filters += " AND platform = ?"
        filter_params.append(platform)

    # Parked platforms (config.DISABLED_PLATFORMS) are hidden from every feed view, so a
    # row left behind by an old sweep can never resurface in the UI. The clause is part of
    # `filters`, which both branches below share: the single-platform branch then simply
    # returns [] for a parked platform, and the mixed feed never ranks one of them.
    excluded = _normalise_platform_filter(exclude_platforms)
    if excluded:
        filters += f" AND platform NOT IN ({','.join('?' * len(excluded))})"
        filter_params.extend(excluded)

    with get_connection() as conn:
        if platform:
            # A single-platform view shows one platform, so the *brands* take the place
            # the platforms hold in the fairness argument below (§T23).
            #
            # `first_seen_at` is scan-batch time and one target is one burst (one brand's
            # target wrote 100 rows in 35 s on 2026-10-20). A plain
            # `ORDER BY first_seen_at DESC` page is therefore 2 brands out of many: that is
            # the "only one brand shows" report. Rank each brand the same way the
            # mixed feed ranks each platform -- rank 1 of every brand, then rank 2, ... --
            # so page 1 holds every brand and the loudest holds 12 of 600
            # (measured on the live DB 2026-10-29), instead of 100 of 120.
            #
            # `_brand_rank` plus recency plus id is a total order, so `OFFSET` still walks
            # every row exactly once and no row can appear on two pages. The tail pages
            # necessarily hold the deepest ranks of the biggest brands (mercari's last
            # page is 230/571 of one brand); that leftover split is unavoidable while every row
            # is served exactly once, and it is why page 1 is the page that matters.
            rows = conn.execute(
                f"""SELECT * FROM (
                        SELECT l.*, ROW_NUMBER() OVER (
                            PARTITION BY l.brand_name
                            ORDER BY l.first_seen_at DESC, l.id DESC
                        ) AS _brand_rank
                        FROM listings l{filters}
                    )
                    ORDER BY _brand_rank ASC, first_seen_at DESC, id DESC
                    LIMIT ? OFFSET ?""",
                filter_params + [limit, max(0, offset)],
            ).fetchall()
            return [
                {k: v for k, v in dict(r).items() if k != "_brand_rank"} for r in rows
            ]

        # Mixed feed. A single global newest-first window is not fair: one Rakuten
        # sweep (140 targets) out-publishes every Mercari target, and the newest
        # 300 rows genuinely came back 100% Rakuten -- the Mercari rows existed but
        # sat below the cutoff, which is exactly what "Mercari doesn't work" looked
        # like in the UI.
        #
        # Fairness that survives paging (§T17): rank each platform separately, then
        # order by that rank first. Rank 1 of every platform comes first, then rank
        # 2, and so on, so any window of N consecutive rows holds an equal slice of
        # every platform -- page 3 is as balanced as page 1, and `OFFSET` walks a
        # deterministic total order (rank + recency + id) with no repeats.
        #
        # Trade-off, on purpose: the union is *not* globally date-sorted (platform
        # A's 100th row can be newer than platform B's 2nd). The client sorts each
        # page by date, and a global date order is what starved the quiet platforms
        # in the first place.
        per_platform = per_platform_limit
        if per_platform is None:
            per_platform = max(10, limit // 4)
        cap_clause = "WHERE _platform_rank <= ?" if per_platform else ""
        params: List[Any] = list(filter_params)
        if per_platform:
            params.append(per_platform)
        params += [limit, max(0, offset)]
        rows = conn.execute(
            f"""SELECT * FROM (
                    SELECT l.*, ROW_NUMBER() OVER (
                        PARTITION BY l.platform
                        ORDER BY l.first_seen_at DESC, l.id DESC
                    ) AS _platform_rank
                    FROM listings l{filters}
                ) {cap_clause}
                ORDER BY _platform_rank ASC, first_seen_at DESC, id DESC
                LIMIT ? OFFSET ?""",
            params,
        ).fetchall()
        return [
            {k: v for k, v in dict(r).items() if k != "_platform_rank"} for r in rows
        ]


def _brand_clause(column: str, value: str, params: List[Any]) -> str:
    """The brand predicate for one filter value; appends its parameters (§T48).

    A brand filter is a *contains* match (§T40: a short brand name finds every longer name that
    contains it), and `UNRESOLVED_BRAND` is matched exactly as well as by
    contains. The fold is half of why the 2026-11-11 report stops here: rows
    written before §T48 are filed under a store's spelling (a lowercase slug,
    a katakana form) that the catalogue lacks, so the feed entry that shows
    that brand has to find them -- and a row nothing can name gets a visible
    group ("Unresolved") instead of being unreachable. The other half is the
    write-time canonicalisation in `scrapers.base.brand_name_for_row()`.

    Idempotent on purpose: `UNRESOLVED_BRAND` contains itself, so the fragment
    never adds the exact clause twice.
    """
    params.append(f"%{value}%")
    if UNRESOLVED_BRAND in value:
        clause = f"({column} LIKE ? OR {column} = ?)"
        params.append(UNRESOLVED_BRAND)
        return clause
    return f"{column} LIKE ?"


def count_feed_window(brand: Optional[str] = None, platform: Optional[str] = None,
                      days: Optional[int] = None,
                      exclude_platforms: Optional[Iterable[str]] = None) -> Dict[str, Any]:
    """How much the feed *could* show under the same filters (§T17).

    The UI needs `page X of N` and "loaded / available", and both have to count the
    same rows `get_recent_listings()` counts -- same filters, same parked-platform
    exclusion -- or the pager promises pages that come back empty.

    Two numbers, one meaning each (§T28):

    - `total` is the **platform-scoped** count: the `page X of N` denominator, which
      has to divide the rows a `?platform=` request actually serves.
    - `by_platform` / `all_total` are **platform-agnostic**: the platform pills say
      "how much exists per platform", so a `?platform=mercari` call must still list
      every other platform. Dropping the platform clause only from `total` used to
      delete them (`{"total":12432,"by_platform":{"mercari":12432}}` -- byte-identical
      to the unfiltered call), so the pills could not be made right client-side.

    Both numbers come out of the **same** grouped query, so they cannot drift, and
    `total` is read out of that result (`by_platform.get(platform, 0)`) rather than
    from a second `COUNT(*)`: one statement, one snapshot. A parked platform is
    absent from the group, so asking for one still answers `total: 0` -- exactly what
    `get_recent_listings(platform=..., exclude_platforms=...)` serves.
    """
    # Same rows get_recent_listings() counts, minus the platform clause: brand, days
    # and the parked-platform exclusion. The platform filter is applied to `total`
    # alone, below -- never to the GROUP BY.
    filters = " WHERE 1=1"
    params: List[Any] = []
    if days:
        filters += " AND first_seen_at >= datetime('now', '-' || ? || ' days')"
        params.append(days)
    if brand:
        filters += " AND " + _brand_clause("brand_name", brand, params)
    excluded = _normalise_platform_filter(exclude_platforms)
    if excluded:
        filters += f" AND platform NOT IN ({','.join('?' * len(excluded))})"
        params.extend(excluded)

    with get_connection() as conn:
        by_platform = {
            row["platform"]: int(row["n"])
            for row in conn.execute(
                f"SELECT platform, COUNT(*) AS n FROM listings{filters} GROUP BY platform",
                params,
            ).fetchall()
        }
    all_total = sum(by_platform.values())
    total = all_total if not platform else by_platform.get(platform, 0)
    return {"total": total, "by_platform": by_platform, "all_total": all_total}


def apply_retention(listing_days: Optional[int] = None,
                    scan_run_days: Optional[int] = None) -> Dict[str, int]:
    """
    Delete every row the retention windows have aged out, in one transaction.

    Returns per-table counts so the caller can log exactly what it reclaimed:
    `{"listings": n, "price_history": n, "viewed_items": n, "scan_runs": n}`. The
    `price_history` count is the orphan sweep only -- rows the FK cascade removed
    alongside their listing are not reported separately.

    Both windows are resolved per call (not captured as default arguments) so a
    test or a caller can retune them without reloading this module:

    - `listing_days` -> `config.LISTING_RETENTION_DAYS` (env `LISTING_RETENTION_DAYS`,
      180 by default -- TASKS.md §T13.7). The window is the ceiling on what the feed
      can ever show, so a deep backfill's yield is only safe while it stays well above
      the crawl period. Deletes by `first_seen_at`, regardless of sold status. Known
      consequence: an item still on sale past the window is dropped and comes back as
      "new" on the next scan -- changing that is a policy decision, not a cleanup one.
    - `scan_run_days` -> `config.SCAN_RUN_RETENTION_DAYS` (90 by default, §T15).
      `scan_runs` grows a few rows per sweep forever and only the newest run is shown.

    Order matters. `listings` goes first so its FK (`price_history.item_key ...
    ON DELETE CASCADE`) takes each pruned listing's price rows with it; the orphan
    sweeps afterwards catch rows inserted while `PRAGMA foreign_keys` was off -- the
    live DB on 2026-10-28 still had 7 such `price_history` rows. `viewed_items` has
    no FK at all, so without the sweep every prune leaves a viewed-flag behind that
    the UI still counts (`/api/items/viewed` returns the whole table).
    """
    listing_days = LISTING_RETENTION_DAYS if listing_days is None else listing_days
    scan_run_days = SCAN_RUN_RETENTION_DAYS if scan_run_days is None else scan_run_days

    removed = {
        "listings": 0,
        "price_history": 0,
        "viewed_items": 0,
        "scan_runs": 0,
        "notifier_log": 0,
    }
    with get_connection() as conn:
        removed["listings"] = conn.execute(
            "DELETE FROM listings WHERE first_seen_at < datetime('now', '-' || ? || ' days')",
            (listing_days,),
        ).rowcount
        removed["price_history"] = conn.execute(
            "DELETE FROM price_history WHERE item_key NOT IN (SELECT item_key FROM listings)"
        ).rowcount
        removed["viewed_items"] = conn.execute(
            "DELETE FROM viewed_items WHERE item_key NOT IN (SELECT item_key FROM listings)"
        ).rowcount
        removed["scan_runs"] = conn.execute(
            "DELETE FROM scan_runs WHERE started_at < datetime('now', '-' || ? || ' days')",
            (scan_run_days,),
        ).rowcount
    # §T18: the dispatch log grows one row per rule × channel per notified item, so it
    # needs the same ceiling as everything else. Pruning also re-arms dedupe for those
    # items, which is exactly what a dedupe window means.
    removed["notifier_log"] = _purge_notifier_log(NOTIFIER_LOG_RETENTION_DAYS)
    return removed


def _purge_notifier_log(older_than_days: int) -> int:
    """Delete `notifier_log` rows older than the window (0 = keep everything).

    Private, and defined above its public alias, so `apply_retention()` can call it from
    mid-file while `purge_notifier_log()` stays with the rest of the §T18 helpers at the
    bottom. Swallows a missing table: a boot-time retention pass on a database that has
    never dispatched anything must not fail.
    """
    days = int(older_than_days or 0)
    if days <= 0:
        return 0
    try:
        _ensure_notifier_tables()
        with get_connection() as conn:
            cursor = conn.execute(
                "DELETE FROM notifier_log WHERE created_at < datetime('now', ?)",
                (f"-{days} days",),
            )
            conn.commit()
            return int(cursor.rowcount)
    except sqlite3.Error as exc:
        print(f"[WARN] notifier_log retention skipped: {exc}")
        return 0


def get_known_item_keys(platform: Optional[str] = None,
                        limit: Optional[int] = None) -> set:
    """The `item_key`s already stored for `platform` (all platforms when None).

    Feeds `base.paginate(known_keys=...)`, the incremental stop of TASKS.md §T13.5:
    with every store sorted newest-first, a page whose cards are all in this set
    means the rest of the result set is older stock we already hold. Read-only and
    cheap (one indexed column read); `limit` exists for a bounded probe and caps the
    set like `SELECT ... LIMIT`, so a truncated set can only make the stop *less*
    eager -- it never turns an unknown key into a known one.
    """
    sql = "SELECT item_key FROM listings"
    params: List[Any] = []
    if platform:
        sql += " WHERE platform = ?"
        params.append(platform)
    if limit:
        sql += " LIMIT ?"
        params.append(int(limit))
    try:
        with get_connection() as conn:
            return {row[0] for row in conn.execute(sql, params) if row[0]}
    except sqlite3.Error as exc:
        # A missing table (first boot, empty DB) must not stop a scan: no known keys
        # simply means every page is read, i.e. the pre-§T13.5 behaviour.
        print(f"[WARN] known item_key lookup skipped: {exc}")
        return set()


def prune_old_listings(days: Optional[int] = None) -> int:
    """
    Delete listings first seen more than `days` days ago, regardless of sold status.

    Kept as the listings-only entry point: it is what `retention.run_retention_cleanup()`
    used to be, and `tests/test_retention.py` pins its behaviour. Everything else the
    retention pass prunes lives in `apply_retention()`.
    """
    return apply_retention(listing_days=days)["listings"]


def compact_database() -> None:
    """Checkpoint the WAL and VACUUM so the file on disk tracks the row count.

    A DELETE only moves pages to SQLite's freelist -- the file never shrinks on its
    own -- and WAL mode keeps recent writes in `tracker.db-wal`. Both survive a prune,
    so `retention.run_retention_cleanup()` calls this whenever rows were actually
    removed (`config.RETENTION_VACUUM`). VACUUM cannot run inside a transaction, so it
    uses a raw autocommit connection rather than `get_connection()`/a `with` block.
    Cheap here (15.9k rows / 12 MB on 2026-10-28); on a much larger DB it takes a write
    lock for its duration, which is why it is opt-out.
    """
    conn = sqlite3.connect(str(DB_PATH))
    try:
        conn.isolation_level = None
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        conn.execute("VACUUM")
    finally:
        conn.close()

def get_price_drops(limit: int = 50, exclude_platforms: Optional[Iterable[str]] = None) -> List[Dict[str, Any]]:
    # Price-drop rows join back to `listings`, so a parked platform could leak through
    # this endpoint even though the feed hides it.
    excluded = _normalise_platform_filter(exclude_platforms)
    platform_clause = ""
    clause_params: List[Any] = []
    if excluded:
        platform_clause = f" WHERE l.platform NOT IN ({','.join('?' * len(excluded))})"
        clause_params = list(excluded)

    with get_connection() as conn:
        query = f"""
            SELECT ph.*, l.brand_name, l.title, l.item_url, l.image_url, l.platform
            FROM price_history ph
            JOIN listings l ON ph.item_key = l.item_key{platform_clause}
            ORDER BY ph.recorded_at DESC
            LIMIT ?
        """
        return [dict(r) for r in conn.execute(query, clause_params + [limit]).fetchall()]

def record_scan_start(platform: str = "all", sweep_id: Optional[int] = None) -> int:
    """Open a `scan_runs` row; `sweep_id` links a per-platform row to its sweep (§T30).

    A sweep row has `sweep_id IS NULL`; every platform row of that sweep points at it,
    so "what did this sweep actually do, per store" is `WHERE sweep_id = ?` instead of
    a guess from timestamps. The default keeps every pre-§T30 call site unchanged.
    """
    with get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO scan_runs (platform, status, sweep_id) VALUES (?, 'running', ?) RETURNING id",
            (platform, sweep_id),
        )
        return cur.fetchone()[0]

# `scan_runs.error_log` was written exactly once, by `record_scan_end()`, so a sweep
# that was killed kept nothing but the reaper's "process restarted" note. That is how
# the 2026-10-31 sweep, which scanned 141 Rakuten targets and stored zero rows, left no
# usable evidence at all (TASKS.md §T29). Per-target errors are now appended as they
# happen; the cap keeps a sweep where every target fails from turning the column into
# a megabyte of identical tracebacks.
SCAN_ERROR_LOG_CAP = 8000


def append_scan_error(run_id: int, message: str, cap: int = SCAN_ERROR_LOG_CAP) -> None:
    """Append one line to a running scan's `error_log`; never raises.

    Called from `worker.run_scan()` per failed target, so the reason a sweep went wrong
    survives a kill, a container restart or a reaper pass. Failures here must never abort
    the sweep -- the caller already holds the error and keeps scanning.
    """
    line = (message or "").strip()
    if not line:
        return
    try:
        with get_connection() as conn:
            row = conn.execute(
                "SELECT COALESCE(error_log, '') FROM scan_runs WHERE id = ?", (run_id,)
            ).fetchone()
            existing = row[0] if row else ""
            if len(existing) >= cap:
                return
            conn.execute(
                "UPDATE scan_runs SET error_log = ? WHERE id = ?",
                ((existing + line + "\n")[:cap], run_id),
            )
    except Exception as exc:
        print(f"[WARN] Could not append to the scan error log: {exc}")


def record_scan_end(run_id: int, total_found: int, new_items: int, price_drops: int, status: str = "completed", error_log: str = ""):
    now = _utc_stamp()
    with get_connection() as conn:
        conn.execute("""
            UPDATE scan_runs
            SET completed_at = ?, total_found = ?, new_items = ?, price_drops = ?, status = ?, error_log = ?
            WHERE id = ?
        """, (now, total_found, new_items, price_drops, status, error_log[:SCAN_ERROR_LOG_CAP], run_id))

def reap_stale_scans(reason: str = "process restarted") -> int:
    """Close out scan runs abandoned by a dead process.

    `IS_SCAN_RUNNING` (worker.py) is per-process, while the `scan_runs` row is
    persistent. A crash or a kill therefore left a row on 'running' forever, and
    the UI reported a scan that would never advance. On boot nothing from a
    previous process can still be alive, so those rows are marked 'abandoned'.
    """
    with get_connection() as conn:
        cur = conn.execute(
            """UPDATE scan_runs
               SET status = 'abandoned',
                   completed_at = COALESCE(completed_at, ?),
                   error_log = TRIM(COALESCE(error_log, '') || ?)
               WHERE status = 'running'""",
            (_utc_stamp(), f"\n[reaper] {reason}"),
        )
        return cur.rowcount


def get_platform_scan_states(blocked: Optional[Dict[str, int]] = None) -> List[Dict[str, Any]]:
    """Per-platform scan state for `GET /api/scan/status` (TASKS.md §T30).

    Answers the §T29 question with numbers instead of vibes: which platforms have
    targets at all, how many of those have *ever* finished a scan
    (`targets.last_scanned_at IS NOT NULL` -- the column nobody surfaced), when the
    newest one ran, and how many rows the platform actually holds.

    The field names are `PlatformScanStatus` in `src/types.ts` (§T33):
    `platform`, `targets`, `targets_scanned`, `targets_never_scanned`,
    `last_scanned_at`, `listings`, `blocked`. A second spelling here would make the UI
    print "never scanned" beside a row count again -- which is the exact label §T33
    exists to prevent, so the spelling is part of the contract, not a style choice.

    Parked platforms are **included**: `config.DISABLED_PLATFORMS` is echoed in the
    same payload and the client owns the `parked` label, so filtering here would make
    a deliberate decision look like missing data. A platform that holds rows but has no
    targets still appears (a re-seed can lag a scan), so its rows are never attributed
    to nobody.

    Read-only: `last_scanned_at IS NULL` plus a count is all it takes, no schema change.
    """
    states: Dict[str, Dict[str, Any]] = {}

    def blank(platform: str) -> Dict[str, Any]:
        return {
            "platform": platform,
            "targets": 0,
            "targets_scanned": 0,
            "targets_never_scanned": 0,
            "last_scanned_at": None,
            "listings": 0,
            "blocked": 0,
        }

    with get_connection() as conn:
        target_rows = conn.execute(
            """
            SELECT platform,
                   COUNT(*) AS targets,
                   SUM(CASE WHEN last_scanned_at IS NOT NULL THEN 1 ELSE 0 END) AS scanned,
                   MAX(last_scanned_at) AS last_scanned_at
            FROM targets
            GROUP BY platform
            """
        ).fetchall()
        listing_rows = conn.execute(
            "SELECT platform, COUNT(*) AS n FROM listings GROUP BY platform"
        ).fetchall()

    for row in target_rows:
        platform = (row["platform"] or "").strip()
        if not platform:
            continue
        targets = row["targets"] or 0
        scanned = row["scanned"] or 0
        state = blank(platform)
        state["targets"] = targets
        state["targets_scanned"] = scanned
        state["targets_never_scanned"] = max(0, targets - scanned)
        state["last_scanned_at"] = row["last_scanned_at"]
        states[platform] = state

    for row in listing_rows:
        platform = (row["platform"] or "").strip()
        if not platform:
            continue
        state = states.setdefault(platform, blank(platform))
        state["listings"] = row["n"] or 0

    for platform, count in (blocked or {}).items():
        key = (platform or "").strip()
        if key in states:
            states[key]["blocked"] = count

    return [states[platform] for platform in sorted(states)]


def get_system_stats(exclude_platforms: Optional[Iterable[str]] = None) -> Dict[str, Any]:
    # `total_listings` stays the true inventory count -- the handoffs read it as
    # "did rows land?" -- only the per-platform counters honour the parked list.
    # `total_targets` does honour it, because it is the number the dashboard compares
    # against a scan (`GET /api/targets` returns the same set); `parked_targets` keeps
    # the remainder visible instead of silently shrinking the inventory.
    excluded = set(_normalise_platform_filter(exclude_platforms))
    with get_connection() as conn:
        total_brands = conn.execute("SELECT COUNT(*) FROM brands").fetchone()[0]
        target_platforms = [
            row["platform"] for row in conn.execute("SELECT platform FROM targets").fetchall()
        ]
        parked_targets = sum(1 for platform in target_platforms if platform in excluded)
        total_targets = len(target_platforms) - parked_targets
        total_listings = conn.execute("SELECT COUNT(*) FROM listings").fetchone()[0]
        new_today = conn.execute("SELECT COUNT(*) FROM listings WHERE first_seen_at >= datetime('now', '-1 day')").fetchone()[0]
        total_price_drops = conn.execute("SELECT COUNT(*) FROM price_history").fetchone()[0]
        last_run = conn.execute(
            "SELECT * FROM scan_runs WHERE sweep_id IS NULL ORDER BY id DESC LIMIT 1"
        ).fetchone()
        return {
            "total_brands": total_brands,
            "total_targets": total_targets,
            "parked_targets": parked_targets,
            "total_listings": total_listings,
            "new_today": new_today,
            "total_price_drops": total_price_drops,
            "last_run": dict(last_run) if last_run else None,
            # T7: per-platform row counts so the UI can report loaded-vs-available
            # instead of letting a starved platform look broken. Parked platforms are
            # dropped so the UI never advertises rows it will not be sent.
            "platform_counts": {
                row["platform"]: row["n"]
                for row in conn.execute(
                    "SELECT platform, COUNT(*) AS n FROM listings GROUP BY platform ORDER BY n DESC"
                ).fetchall()
                if row["platform"] not in excluded
            }
        }

def toggle_item_viewed(item_key: str) -> bool:
    with get_connection() as conn:
        existing = conn.execute("SELECT id FROM viewed_items WHERE item_key = ?", (item_key,)).fetchone()
        if existing:
            conn.execute("DELETE FROM viewed_items WHERE item_key = ?", (item_key,))
            return False
        else:
            conn.execute("INSERT INTO viewed_items (item_key) VALUES (?)", (item_key,))
            return True

def mark_item_viewed(item_key: str):
    with get_connection() as conn:
        conn.execute("INSERT OR IGNORE INTO viewed_items (item_key) VALUES (?)", (item_key,))

def get_viewed_item_keys() -> List[str]:
    with get_connection() as conn:
        rows = conn.execute("SELECT item_key FROM viewed_items").fetchall()
        return [r["item_key"] for r in rows]

# ---------------------------------------------------------------------------
# The stored exchange rate (TASKS.md §T53 for the pair, §T57 for the refresh)
# ---------------------------------------------------------------------------
# `app_settings` is the one settings/state row store, so the rate already had a
# home: `jpy_hkd_rate`. §T57 keeps that key (and its companion keys) because a live
# `tracker_data` volume already holds them -- renaming would silently lose the last
# known good rate on the next boot -- and adds what the row was missing: **where the
# number came from**, **when**, **for which pair**, and **why an attempt failed**.
# Without those the old writer's failure path was invisible: it re-stored the
# previous value under a *fresh* `updated_at`, which is exactly the "a stale rate
# looks fresh" defect the card exists to fix.
FX_RATE_KEY = "jpy_hkd_rate"
FX_KEY_SUFFIXES = ("", "_updated", "_source", "_pair", "_error")

# Returned by `update_exchange_rate()` when no live number is stored at all (fresh
# volume + unreachable source). Mirrors `FALLBACK_JPY_HKD_RATE` in
# `src/utils/currencyPairs.ts`; it is only ever returned together with
# `source == "fallback"`, never as a silent substitute.
FX_FALLBACK_JPY_HKD_RATE = 0.0515
# The pre-§T57 writer accepted anything above this; the per-pair band below is the
# real guard.
FX_MIN_JPY_HKD_RATE = 0.01
# Older than this and the number is reported `stale` (a sweep plus slack).
FX_STALE_AFTER_SECONDS = 6 * 60 * 60

# The bands a fetched rate must land in to be believed, per currency. These are
# `PLAUSIBLE_RATE_BANDS` from `src/utils/currencyPairs.ts`, copied rather than
# imported because the frontend and the backend share no module. The HKD band is
# the exact one the pre-§T57 writer used, so HKD behaviour is unchanged.
FX_PLAUSIBLE_BANDS: Dict[str, Tuple[float, float]] = {
    "JPY": (0.5, 1.5),
    "HKD": (FX_MIN_JPY_HKD_RATE, 0.2),
    "USD": (0.002, 0.05),
    "EUR": (0.002, 0.05),
    "GBP": (0.001, 0.05),
    "CNY": (0.01, 0.2),
    "KRW": (1.0, 40.0),
    "TWD": (0.02, 1.0),
}


def fx_key(target: str, suffix: str = "") -> str:
    """The `app_settings` key for one pair's rate (and one of its companions).

    HKD keeps the pre-§T57 name exactly (`jpy_hkd_rate`, `jpy_hkd_rate_updated`,
    ...), so an existing volume upgrades in place; every other target gets its own
    row, so a second target can never overwrite the first's number or timestamp.
    """
    wanted = (target or "HKD").upper()
    base = FX_RATE_KEY if wanted == "HKD" else f"{FX_RATE_KEY}_{wanted.lower()}"
    return f"{base}{suffix}"


def parse_exchange_payload(payload: Any, target: str) -> Optional[float]:
    """The believable JPY -> `target` rate in an `open.er-api.com/v6/latest/JPY` body.

    `None` means "nothing believable here", never a guessed number: a payload with
    no `rates` map, a missing target, a non-numeric value or a number outside that
    currency's band is rejected. The pre-§T57 reader did
    `float(...get("HKD", 0.0515))`, so a malformed payload quietly became the
    hardcoded constant and a zero raised; both are answered here instead.
    """
    if not isinstance(payload, dict):
        return None
    rates = payload.get("rates")
    if not isinstance(rates, dict):
        return None
    raw = rates.get((target or "").upper())
    if isinstance(raw, bool):  # bool is an int subclass; `True` is not a rate
        return None
    try:
        rate = float(raw)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    band = FX_PLAUSIBLE_BANDS.get((target or "").upper())
    if band is None:
        return rate if rate > 0 else None
    return rate if band[0] <= rate <= band[1] else None


def _age_seconds(stamp: Optional[str]) -> Optional[int]:
    """Seconds between a stored naive-UTC stamp and now (`None` if unparseable)."""
    if not stamp:
        return None
    try:
        then = datetime.strptime(str(stamp)[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=UTC)
    except ValueError:
        return None
    return max(0, int((datetime.now(UTC) - then).total_seconds()))


def _write_setting(conn: sqlite3.Connection, key: str, value: str, stamp: str) -> None:
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        (key, value, stamp),
    )


def store_exchange_rate(target: str, rate: float, source: str, at: Optional[str] = None) -> str:
    """Write the stored rate for one pair and return the `updated_at` it was given.

    The caller supplies the timestamp (rather than SQLite's `CURRENT_TIMESTAMP`) so a
    test can read back exactly what was written and a future writer that trusts a
    `Date` header can store the source's own time.
    """
    wanted = (target or "HKD").upper()
    stamp = at or _utc_stamp()
    with get_connection() as conn:
        conn.execute(APP_SETTINGS_DDL)
        _write_setting(conn, fx_key(wanted), str(rate), stamp)
        _write_setting(conn, fx_key(wanted, "_updated"), stamp, stamp)
        _write_setting(conn, fx_key(wanted, "_source"), source, stamp)
        _write_setting(conn, fx_key(wanted, "_pair"), f"JPY->{wanted}", stamp)
        # A successful write clears whatever the last failed attempt said.
        conn.execute("DELETE FROM app_settings WHERE key = ?", (fx_key(wanted, "_error"),))
    return stamp


def record_exchange_rate_failure(target: str, error: str, at: Optional[str] = None) -> None:
    """Remember *why* the last fetch failed, without touching the stored rate.

    The rate, its `updated_at` and its `source` are left exactly as they were, so a
    failed pull keeps the last known good number and keeps saying how old it is
    (§T57 acceptance e). Only the error note moves.
    """
    wanted = (target or "HKD").upper()
    stamp = at or _utc_stamp()
    with get_connection() as conn:
        conn.execute(APP_SETTINGS_DDL)
        _write_setting(conn, fx_key(wanted, "_error"), f"{stamp}: {error}"[:500], stamp)

def get_exchange_rate_status(target: str = "HKD") -> Dict[str, Any]:
    """Everything a client needs to render the rate honestly -- one stored read.

    `source` is one of:
      * `open.er-api` -- a live number, stored by a pull;
      * `fallback`    -- **no live number has ever been stored**; `rate` is the
                         hardcoded constant, `rate_known` is False and `stale` is
                         True, so nothing can mistake it for a market rate;
      * anything else (`backend`, a test's `stub`, ...) -- whatever wrote it.

    `updated_at` is when the number was *fetched* (not when it was last read) and
    `age_seconds` is computed from it here, so every client shows the same age.
    """
    wanted = (target or "HKD").upper()
    keys = {suffix: fx_key(wanted, suffix) for suffix in FX_KEY_SUFFIXES}
    stored: Dict[str, str] = {suffix: "" for suffix in keys}
    try:
        with get_connection() as conn:
            conn.execute(APP_SETTINGS_DDL)
            rows = conn.execute(
                f"SELECT key, value FROM app_settings WHERE key IN ({', '.join('?' * len(keys))})",
                tuple(keys.values()),
            ).fetchall()
        by_key = {row["key"]: (row["value"] or "") for row in rows}
        stored = {suffix: by_key.get(key, "") for suffix, key in keys.items()}
    except Exception:
        pass

    try:
        rate = float(stored.get("", "")) if stored.get("", "") else None
    except (TypeError, ValueError):
        rate = None

    if rate is None:
        return {
            "base": "JPY",
            "target": wanted,
            "rate": FX_FALLBACK_JPY_HKD_RATE if wanted == "HKD" else None,
            "rate_known": False,
            "updated_at": None,
            "age_seconds": None,
            "source": "fallback",
            "stale": True,
            "error": stored.get("_error") or "no rate has been stored yet",
        }

    age = _age_seconds(stored.get("_updated"))
    source = stored.get("_source") or "unknown"
    # "Stale" is a statement about the number, computed in one place so the UI never
    # has to guess: an unknown timestamp is stale, and a known one is stale once it
    # is older than `FX_STALE_AFTER_SECONDS`.
    stale = age is None or age > FX_STALE_AFTER_SECONDS
    return {
        "base": "JPY",
        "target": wanted,
        "rate": rate,
        "rate_known": source != "fallback",
        "updated_at": stored.get("_updated") or None,
        "age_seconds": age,
        "source": source,
        "stale": stale,
        "error": stored.get("_error") or None,
    }


def update_exchange_rate(target: str = "HKD") -> float:
    """Fetch the live JPY -> `target` rate and STORE it; return the rate to use.

    This is the backend's pull step and it runs on **every pull** -- the worker calls
    it at the top of every sweep (`worker.run_scan()`), before the browser is opened,
    so the stored rate is fresh even when no browser tab is open (§T57 acceptance a).
    `GET /api/exchange-rate` calls the same function, so the UI's refresh is the same
    path rather than a second mechanism.

    Failure behaviour, stated rather than hidden (§T57 acceptance e): a source that
    is unreachable, slow, garbled or outside the pair's band leaves the stored rate,
    its `updated_at` and its `source` **untouched**, records why in
    `jpy_hkd_rate_error`, and returns the last known good number. Only when no live
    number has ever been stored does it return the labelled
    `FX_FALLBACK_JPY_HKD_RATE` constant -- `get_exchange_rate_status()` reports that
    case as `source: "fallback"` / `stale: True`, so the UI can say so instead of
    presenting a guess as a market rate.
    """
    import urllib.request

    wanted = (target or "HKD").upper()
    if wanted == "JPY":
        return 1.0

    error: Optional[str] = None
    try:
        req = urllib.request.Request(
            "https://open.er-api.com/v6/latest/JPY", headers={"User-Agent": "Mozilla/5.0"}
        )
        with urllib.request.urlopen(req, timeout=4) as response:
            payload = json.loads(response.read().decode("utf-8"))
        rate = parse_exchange_payload(payload, wanted)
        if rate is None:
            error = f"the source answered but carried no believable JPY->{wanted} rate"
        else:
            store_exchange_rate(wanted, rate, "open.er-api")
            print(f"[FX] stored 1 JPY = {rate:.6f} {wanted} (source: open.er-api)")
            return rate
    except Exception as exc:  # network, DNS, timeout, bad JSON -- all one answer
        error = f"{type(exc).__name__}: {exc}"

    print(f"[FX] live rate unavailable, keeping the last known rate: {error}")
    try:
        record_exchange_rate_failure(wanted, error or "unknown error")
    except Exception:
        pass
    status = get_exchange_rate_status(wanted)
    if status["rate_known"] and isinstance(status["rate"], (int, float)):
        return float(status["rate"])
    return FX_FALLBACK_JPY_HKD_RATE


def get_exchange_rate(target: str = "HKD") -> float:
    """The stored rate for one pair, without touching the network."""
    status = get_exchange_rate_status(target)
    rate = status["rate"]
    return float(rate) if isinstance(rate, (int, float)) else FX_FALLBACK_JPY_HKD_RATE


# ---------------------------------------------------------------------------
# `app_settings` key/value helpers (§T12)
# ---------------------------------------------------------------------------
# Configuration that has to survive a container restart but must not be baked into
# the image or `.env`: the notifier credentials are the first user. Deliberately
# dumb -- no caching, no chmod tricks -- because the values are read at *call* time
# by `alerts/settings.py`, which is what makes a saved setting take effect without
# restarting the API. These never log their value.
def _ensure_app_settings_table() -> None:
    with get_connection() as conn:
        conn.execute(APP_SETTINGS_DDL)


def get_app_settings(prefix: str = "") -> Dict[str, str]:
    """Every settings row whose key starts with `prefix`, as `{key: value}`."""
    _ensure_app_settings_table()
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT key, value FROM app_settings WHERE key LIKE ?",
            (f"{prefix}%",),
        ).fetchall()
    return {row["key"]: (row["value"] or "") for row in rows}


def get_app_setting(key: str, default: Optional[str] = None) -> Optional[str]:
    """One setting, or `default` when the key has never been written."""
    _ensure_app_settings_table()
    with get_connection() as conn:
        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = ?", (key,)
        ).fetchone()
    if row is None:
        return default
    return row["value"] if row["value"] is not None else default


def set_app_setting(key: str, value: str) -> None:
    """Insert or overwrite one setting (`updated_at` always moves)."""
    _ensure_app_settings_table()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE
                SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
            """,
            (key, "" if value is None else str(value)),
        )


# ---------------------------------------------------------------------------
# Notifier rules engine (§T18)
#
# Two tables, two jobs. `notifier_rules` is the user's matrix; `notifier_log` is the
# dispatch history *and* the dedupe key. The JSON columns are stored as text and
# decoded here, so callers (alerts/rules.py, app.py, worker.py) never see a raw string
# and never have to know the encoding.
#
# Everything is defensive on the read path: a row written by an older build, or a
# hand-edited `knobs` blob that is not JSON, must degrade to an empty object instead of
# breaking the whole rules list — one bad row would otherwise mute every rule.
# ---------------------------------------------------------------------------


def _ensure_notifier_tables() -> None:
    """Create the §T18 tables if `init_db()` has not run yet in this process.

    Same reasoning as `_ensure_app_settings_table`: a worker started against an empty
    DB, or a test that only touches the notifier, must not fail with "no such table".
    """
    with get_connection() as conn:
        conn.executescript(NOTIFIER_RULES_DDL + NOTIFIER_LOG_DDL)


def _json_load(raw: Any, default: Any) -> Any:
    """Decode a JSON text column; anything unparseable becomes `default`."""
    if raw is None or raw == "":
        return default
    if isinstance(raw, type(default)):
        return raw
    try:
        decoded = json.loads(raw)
    except (TypeError, ValueError):
        return default
    return decoded if isinstance(decoded, type(default)) else default


def _json_dump(value: Any) -> str:
    return json.dumps(value if value is not None else {}, ensure_ascii=False)


def _rule_row_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
    """One `notifier_rules` row as the API and the matcher both read it.

    `enabled` is an INTEGER in SQLite and a bool everywhere else; `channels`, `knobs`
    and `quiet_hours` are JSON text here and objects/arrays in the API. Converting in
    exactly one place is what keeps `GET /api/notifier/rules` -> `POST
    /api/notifier/rules` lossless.
    """
    data = dict(row)
    data["enabled"] = bool(data.get("enabled"))
    data["channels"] = _json_load(data.get("channels"), [])
    data["knobs"] = _json_load(data.get("knobs"), {})
    data["quiet_hours"] = _json_load(data.get("quiet_hours"), {})
    data["dedupe_hours"] = int(data.get("dedupe_hours") or 0)
    return data


def get_notifier_rules(only_enabled: bool = False) -> List[Dict[str, Any]]:
    """Every rule, oldest first (the matrix's stable order).

    `only_enabled=True` is what the worker asks for: a disabled rule must never be
    evaluated, and filtering in SQL means no stray default in the matcher can re-enable
    it.
    """
    _ensure_notifier_tables()
    sql = "SELECT * FROM notifier_rules"
    if only_enabled:
        sql += " WHERE enabled = 1"
    sql += " ORDER BY id ASC"
    with get_connection() as conn:
        rows = conn.execute(sql).fetchall()
    return [_rule_row_to_dict(row) for row in rows]


def get_notifier_rule(rule_id: int) -> Optional[Dict[str, Any]]:
    _ensure_notifier_tables()
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM notifier_rules WHERE id = ?", (int(rule_id),)
        ).fetchone()
    return _rule_row_to_dict(row) if row else None


def _channel_list(raw: Any) -> List[str]:
    """`"discord,ntfy"` / `["discord", "ntfy"]` / `""` → a clean, de-duped list.

    Accepts the comma-separated form a hand-written curl sends as well as the array the
    matrix posts, so the stored value is always the JSON array `_rule_row_to_dict()`
    reads back.
    """
    if isinstance(raw, str):
        entries = [part.strip() for part in raw.replace(";", ",").split(",")]
    elif isinstance(raw, (list, tuple, set)):
        entries = [str(part).strip() for part in raw]
    else:
        entries = []
    out: List[str] = []
    for entry in entries:
        lowered = entry.lower()
        if lowered and lowered not in out:
            out.append(lowered)
    return out


def _normalise_quiet_hours(raw: Any) -> Dict[str, Any]:
    """Store `quiet_hours` in the complete shape the matcher reads.

    Delegates to `alerts/rules.normalise_quiet_hours()` — imported at call time, because
    `alerts/settings.py` imports this module and a top-level import would be a cycle. An
    empty/absent block stays `{}`: "no window configured", which reads back unchanged, so
    a rule that never mentioned quiet hours does not acquire one on save.
    """
    if not raw:
        return {}
    from alerts.rules import normalise_quiet_hours

    return normalise_quiet_hours(raw)


def upsert_notifier_rule(rule: Dict[str, Any]) -> Dict[str, Any]:
    """Insert one rule, or update it in place when `rule["id"]` names an existing row.

    An `id` that no longer exists falls back to an INSERT rather than raising: the
    matrix is saved as one document, and a row deleted in another tab must not make the
    rest of the matrix unsaveable. Returns the stored row (with its real `id`).
    """
    _ensure_notifier_tables()
    values = (
        str(rule.get("trigger") or "").strip().lower(),
        str(rule.get("label") or "").strip() or None,
        1 if rule.get("enabled") else 0,
        _json_dump(_channel_list(rule.get("channels"))),
        _json_dump(rule.get("knobs") or {}),
        int(rule.get("dedupe_hours") or 0),
        # Normalised, not stored raw: a window posted as `{"start": "23:00", "end":
        # "07:00"}` is read back complete (`enabled: true`, `tz: "Asia/Tokyo"`), so what
        # GET returns is exactly what the matcher applies. `alerts/rules` is imported
        # lazily — `alerts/settings.py` already imports this module, and a top-level
        # import would be a cycle.
        _json_dump(_normalise_quiet_hours(rule.get("quiet_hours"))),
    )
    rule_id = rule.get("id")
    existing_id: Optional[int] = None
    try:
        if rule_id not in (None, ""):
            existing_id = int(rule_id)
    except (TypeError, ValueError):
        existing_id = None

    with get_connection() as conn:
        if existing_id is not None:
            cursor = conn.execute(
                """
                UPDATE notifier_rules
                   SET trigger = ?, label = ?, enabled = ?, channels = ?, knobs = ?,
                       dedupe_hours = ?, quiet_hours = ?,
                       updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                """,
                values + (existing_id,),
            )
            if cursor.rowcount:
                conn.commit()
                return get_notifier_rule(existing_id) or {}
        cursor = conn.execute(
            """
            INSERT INTO notifier_rules
                   (trigger, label, enabled, channels, knobs, dedupe_hours, quiet_hours)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            values,
        )
        new_id = cursor.lastrowid
        conn.commit()
    return get_notifier_rule(int(new_id)) or {}


def delete_notifier_rule(rule_id: int) -> bool:
    """Remove one rule. `True` when a row was actually deleted (so the API can 404).

    The rule's `notifier_log` rows are left alone on purpose: they are the record of
    what the user was told, and deleting a rule must not rewrite history. Because the
    dedupe key embeds the rule id, a re-created rule starts with a clean slate.
    """
    _ensure_notifier_tables()
    with get_connection() as conn:
        cursor = conn.execute("DELETE FROM notifier_rules WHERE id = ?", (int(rule_id),))
        conn.commit()
        return bool(cursor.rowcount)


def replace_notifier_rules(
    rules: List[Dict[str, Any]], allow_clear: bool = False
) -> List[Dict[str, Any]]:
    """Save the whole matrix as one document (`POST /api/notifier/rules`).

    Rows the document omits are **deleted**, which is what makes the matrix a document
    rather than a merge: §T19 sends the entire matrix back, so a row the user removed in
    the UI has to actually disappear. Rows with no `id` are inserted. Returns the stored
    matrix.

    **An empty document is not a document (§T48).** "Kept no ids" is also what a document
    that never loaded looks like — a tab posting before `GET /api/notifier/rules`
    answered, a re-save after a failed refresh, a double submit — and until §T48 this
    branch ran a bare `DELETE FROM notifier_rules`, so any of those silently wiped the
    user's whole notification setup. A caller must therefore say `allow_clear=True` to
    clear the matrix, and the API only sets it for an explicit `confirm_clear`. Refusing is
    `ValueError` **before** any write, so a refused clear leaves the table untouched. Note
    the asymmetry is deliberate: removing *some* rows (`kept_ids` non-empty) stays
    unconditional, because that is the matrix working as a document.
    """
    _ensure_notifier_tables()
    kept_ids: List[int] = []
    for rule in rules or []:
        stored = upsert_notifier_rule(rule)
        if stored.get("id") is not None:
            kept_ids.append(int(stored["id"]))
    if not kept_ids and not allow_clear:
        raise ValueError(
            "Refusing to save an empty rule matrix: it would delete every existing rule. "
            "Pass confirm_clear to do that on purpose."
        )
    with get_connection() as conn:
        if kept_ids:
            placeholders = ",".join("?" for _ in kept_ids)
            conn.execute(
                f"DELETE FROM notifier_rules WHERE id NOT IN ({placeholders})", kept_ids
            )
        else:
            conn.execute("DELETE FROM notifier_rules")
        conn.commit()
    return get_notifier_rules()


def _log_row_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
    """One log row as the API returns it.

    `ok`/`suppressed` are booleans and `status` is the string §T19 classifies on
    (`sent` / `failed` / `suppressed`). Deriving the booleans from the stored integers in
    one place stops a row from reporting `suppressed: false` with `status: suppressed`.
    """
    data = dict(row)
    data["ok"] = bool(data.get("ok"))
    data["suppressed"] = bool(data.get("suppressed"))
    data["payload"] = _json_load(data.get("payload"), {})
    return data


def log_notifier_dispatch(entry: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Record one dispatch (or suppression), deduping on `dedupe_key`.

    `INSERT OR IGNORE` against the UNIQUE key is the race-free form of "have I told the
    user about this already?": two scans in flight, or a re-run sweep, can both reach
    here and only the first insert wins. Returns the stored row, or **`None` when the
    key already existed** — that `None` is the dedupe signal the dispatcher acts on, so
    the check and the write cannot drift apart the way a separate SELECT-then-INSERT
    would.

    A `None`/empty `dedupe_key` is not deduped (it is stored as NULL, which SQLite
    allows to repeat): that is the escape hatch for a log-only record with no listing
    identity, e.g. a scan-health notice.
    """
    _ensure_notifier_tables()
    payload = entry.get("payload")
    key = str(entry.get("dedupe_key") or "").strip() or None
    with get_connection() as conn:
        cursor = conn.execute(
            """
            INSERT OR IGNORE INTO notifier_log
                   (rule_id, trigger, channel, status, ok, suppressed, reason, error,
                    http_status, latency_ms, item_key, title, brand_name, platform,
                    price, item_url, dedupe_key, payload, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry.get("rule_id"),
                entry.get("trigger"),
                entry.get("channel"),
                str(entry.get("status") or "sent"),
                1 if entry.get("ok") else 0,
                1 if entry.get("suppressed") else 0,
                entry.get("reason"),
                entry.get("error"),
                entry.get("http_status"),
                entry.get("latency_ms"),
                entry.get("item_key"),
                entry.get("title"),
                entry.get("brand_name"),
                entry.get("platform"),
                entry.get("price"),
                entry.get("item_url"),
                key,
                _json_dump(payload) if payload is not None else None,
                entry.get("created_at") or _utc_stamp(),
            ),
        )
        conn.commit()
        if not cursor.rowcount:
            return None
        row = conn.execute(
            "SELECT * FROM notifier_log WHERE id = ?", (cursor.lastrowid,)
        ).fetchone()
    return _log_row_to_dict(row) if row else None


def finish_notifier_dispatch(
    row_id: int,
    status: str,
    ok: bool = False,
    error: Optional[str] = None,
    http_status: Optional[int] = None,
    latency_ms: Optional[int] = None,
    reason: Optional[str] = None,
) -> bool:
    """Complete a row that `log_notifier_dispatch()` claimed as `sending`.

    The two-phase write is deliberate: the `dedupe_key` is claimed **before** the
    transport runs, so a slow or hanging provider cannot let a second scan slip a
    duplicate through, and a crash mid-send leaves a `sending` row (visible in the log)
    rather than no trace at all. This call fills in the verdict; it never touches
    `dedupe_key`, because re-writing the key is the one thing that could un-dedupe an
    item.
    """
    with get_connection() as conn:
        cursor = conn.execute(
            """
            UPDATE notifier_log
               SET status = ?, ok = ?, error = ?, http_status = ?, latency_ms = ?,
                   reason = COALESCE(?, reason)
             WHERE id = ?
            """,
            (
                str(status or "failed"),
                1 if ok else 0,
                error,
                http_status,
                latency_ms,
                reason,
                int(row_id),
            ),
        )
        conn.commit()
        return bool(cursor.rowcount)


def _log_filters(
    rule_id: Optional[int] = None,
    channel: Optional[str] = None,
    status: Optional[str] = None,
) -> Tuple[str, List[Any]]:
    """The shared WHERE for `get_notifier_log` / `count_notifier_log`."""
    clauses: List[str] = []
    params: List[Any] = []
    if rule_id is not None:
        clauses.append("rule_id = ?")
        params.append(int(rule_id))
    if channel:
        clauses.append("channel = ?")
        params.append(str(channel).strip().lower())
    if status:
        clauses.append("status = ?")
        params.append(str(status).strip().lower())
    return (f" WHERE {' AND '.join(clauses)}" if clauses else ""), params


def release_notifier_dispatch(row_id: int, reason: Optional[str] = None) -> bool:
    """Hand a claimed `dedupe_key` back so the item can be notified again (§T36).

    The §T18 design claims the key *before* the send, which is what makes "at most once"
    race-free. The cost is that a **transient provider failure** also consumes the key,
    and the audit measured exactly that: 25 of 106 live dispatches ended
    `failed: discord HTTP 429` and none were ever retried, because the key they had
    already claimed blocked a second attempt forever.

    So the rule is narrowed rather than the design replaced — §T18's dedupe is correct
    at-most-once, and this is a delivery-retry card, not a redesign:

    - a **successful** send keeps its key (the item never notifies twice);
    - a **suppressed** row keeps its key (§T18: suppress, do not queue);
    - a send that failed for a **retryable** reason (429 / 5xx) after its retries
      releases the key, so the next sweep tries again. `alerts/dispatch.py` decides
      which failures qualify; a 401/404 is a broken credential that a retry cannot fix
      and keeps its key, or every sweep would re-attempt (and re-log) a dead webhook.

    `status` is **not** rewritten: the row still says `failed`, because that is what
    happened. Only `dedupe_key` is nulled — SQLite allows repeated NULLs in a UNIQUE
    column, so the item becomes claimable again while every earlier attempt stays
    readable, and `reason` can carry the "will retry" note. Nothing is deleted: the
    history is the point of the table. Two channels claiming one item are separate rows
    with separate keys, so releasing one cannot un-dedupe the other.
    """
    with get_connection() as conn:
        cursor = conn.execute(
            """
            UPDATE notifier_log
               SET dedupe_key = NULL,
                   reason = COALESCE(?, reason)
             WHERE id = ?
            """,
            (reason, int(row_id)),
        )
        conn.commit()
        return bool(cursor.rowcount)


def get_notifier_log(
    limit: int = 50,
    rule_id: Optional[int] = None,
    channel: Optional[str] = None,
    status: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Recent dispatch records, newest first (`GET /api/notifier/log`).

    `limit` is clamped here as well as in the route, because the worker and scripts call
    this directly and an unbounded read of a growing table is the one thing that must
    not be reachable by accident.
    """
    _ensure_notifier_tables()
    where, params = _log_filters(rule_id=rule_id, channel=channel, status=status)
    sql = f"SELECT * FROM notifier_log{where} ORDER BY id DESC LIMIT ?"
    params.append(max(1, min(int(limit), 1000)))
    with get_connection() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [_log_row_to_dict(row) for row in rows]


def count_notifier_log(
    rule_id: Optional[int] = None,
    channel: Optional[str] = None,
    status: Optional[str] = None,
) -> int:
    """How many records the log holds (the `total` on `GET /api/notifier/log`)."""
    _ensure_notifier_tables()
    where, params = _log_filters(rule_id=rule_id, channel=channel, status=status)
    with get_connection() as conn:
        row = conn.execute(f"SELECT COUNT(*) FROM notifier_log{where}", params).fetchone()
    return int(row[0])


def notifier_dispatch_exists(dedupe_key: str) -> bool:
    """Has this exact `(rule, item)` already been logged (sent *or* suppressed)?"""
    key = str(dedupe_key or "").strip()
    if not key:
        return False
    _ensure_notifier_tables()
    with get_connection() as conn:
        row = conn.execute(
            "SELECT 1 FROM notifier_log WHERE dedupe_key = ? LIMIT 1", (key,)
        ).fetchone()
    return row is not None


def purge_notifier_log(older_than_days: int) -> int:
    """Drop log rows older than `older_than_days` (0/negative = keep everything).

    So the log obeys the same "nothing grows forever" rule as the listings (§T15).
    Purging also *re-arms* dedupe for those items, which is the intended reading of a
    dedupe window: once the window has passed, a listing may notify again.
    """
    return _purge_notifier_log(older_than_days)

