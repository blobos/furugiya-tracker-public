import json
import sqlite3
# §T126: `Sequence` is for `update_exchange_rates(targets=...)` -- a tuple default
# (`FX_TARGET_CURRENCIES`) and a caller's list both have to be accepted.
from typing import List, Dict, Any, Optional, Iterable, Tuple, Sequence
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

# The watchlist (§T82), declared here for the same reason: one shape, two readers.
#
# Why a table and not the browser's `localStorage` list it replaces: the old key held
# **row ids** (`be-12`) and died with the browser profile, so a saved listing could not be
# matched once it left the loaded page. `item_key` is the one identifier stable across
# rescans (a row id is not: the same listing gets a new `listings.id` after a retention
# prune), so it is the key here. `last_price` / `last_checked_at` are the rescan's memory,
# and `missed_checks` is the removal evidence --- see `python_app/watchlist.py` for the rule
# that a single miss is never a removal.
WATCHLIST_DDL = """
    CREATE TABLE IF NOT EXISTS watchlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_key TEXT UNIQUE NOT NULL,
        platform TEXT NOT NULL,
        added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        last_checked_at DATETIME,
        last_price INTEGER,
        last_seen_at DATETIME,
        missed_checks INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1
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


class ClosingConnection(sqlite3.Connection):
    """A connection whose `with` block **closes** it, not just commits.

    sqlite3's own `Connection.__exit__` only commits/rolls back; it never closes, so
    every `with get_connection() as conn:` in this module leaked the three file
    descriptors `journal_mode=WAL` opens (db + `-wal` + `-shm`). The leak was invisible
    for years and only bit the pytest suite, where hundreds of throwaway DBs are built
    in one process: at the default `ulimit -n` of 1024 a full run died with
    `sqlite3.OperationalError: unable to open database file` on a path that existed.
    Measured on this tree 2026-11-24: fds ratcheted 13 -> 892 across one suite run and
    never came back down.

    Fixed here rather than at the ~70 call sites because that is where the two things
    this code already means by `with` (commit on the way out) and what it needs (release
    the handle) coincide. `close()` is idempotent, so a caller that also closes
    explicitly (`compact_database()`, `brand_scan_summary()`) is unaffected, and a caller
    that keeps the connection open past the block would already have been holding a
    committed-and-untouched handle.
    """

    def __exit__(self, exc_type, exc, tb):
        try:
            return super().__exit__(exc_type, exc, tb)
        finally:
            self.close()


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), factory=ClosingConnection)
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
            deleted_at DATETIME,
            target_url_overrides TEXT,
            platforms TEXT,
            parent_id INTEGER REFERENCES brands(id) ON DELETE SET NULL,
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
            source TEXT,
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
        # no rule can derive: a glued slug, a short form, a two-word umbrella). Gating
        # in scrapers/rakuten.py reads it; bookmarks_parser.py seeds it.
        brand_cols = [r["name"] for r in conn.execute("PRAGMA table_info(brands)")]
        if "aliases" not in brand_cols:
            conn.execute("ALTER TABLE brands ADD COLUMN aliases TEXT")

        # The brand catalogue becomes the user's, not Python's (TASKS.md §T73). Three
        # idempotent columns, so a live `tracker_data` volume upgrades on the next boot
        # with no wipe and no re-seed:
        #
        # - `deleted_at` is the tombstone. §T73 had to choose between this and "only seed
        #   when the table is empty"; the tombstone wins because *the row has to keep
        #   existing* for two readers that hold its id: `targets.brand_id` (an FK) and
        #   `listings.brand_name` (matched by name, §T40/§T52). A hard delete would have
        #   to guess what to do with both. A tombstone also lets `parse_and_seed()` tell
        #   "the user removed this" from "this build has never seen it", which the
        #   seed-only-when-empty rule cannot express once one brand has been added by hand.
        # - `target_url_overrides` is the per-platform URL escape hatch (acceptance (d)):
        #   a JSON object `{"mercari": "https://jp.mercari.com/search?brand_id=6981"}`, for
        #   the platform whose target no rule can derive. Stored here, read by
        #   `bookmarks_parser.derive_brand_targets()`, served by the brands API.
        if "deleted_at" not in brand_cols:
            conn.execute("ALTER TABLE brands ADD COLUMN deleted_at DATETIME")
        if "target_url_overrides" not in brand_cols:
            conn.execute("ALTER TABLE brands ADD COLUMN target_url_overrides TEXT")

        # `platforms` is the set of platforms this brand is scanned on (§T80), stored as
        # JSON text (`["mercari"]`) for the same reason `target_url_overrides` is: a new
        # platform is not a migration. **NULL means "every platform"**, which is what makes
        # this backwards-compatible with every row written before §T80 and with the seeder's
        # call shape — a row that has never been given a subset derives all eight, exactly as
        # it did, and the `test_omitting_platforms_still_derives_all_eight` case pins that.
        if "platforms" not in brand_cols:
            conn.execute("ALTER TABLE brands ADD COLUMN platforms TEXT")

        # `parent_id` is the umbrella link (§T88): a *relationship between brand rows*,
        # deliberately beside the alias list rather than instead of it. An alias is what
        # the MATCHER reads (§T70/T87, untouched here); this column is what a USER can
        # see and manage — "this sub-label belongs to that house", "this row has 3 children".
        #
        # **Nullable, and `NULL` means root.** Every row written before this card gets
        # `NULL`, which is why the migration is a no-op for the 51 live brands and why a
        # missing `parent_id` is indistinguishable from today.
        #
        # **`ON DELETE SET NULL` is declared and is not the whole story:** §T73's delete
        # is a TOMBSTONE (`UPDATE … SET deleted_at`), so the foreign key's action never
        # fires. `soft_delete_brand()` therefore detaches its children explicitly, and
        # `brand_deletion_impact()` reports how many it will — see those two functions.
        #
        # **One level only.** A brand with a parent cannot itself be a parent. That is a
        # guard in `set_brand_parent()` (the single write path both routes call), not a
        # `CHECK`, because SQLite's `ALTER TABLE … ADD COLUMN` cannot add a table-level
        # `CHECK (parent_id <> id)` to an existing table — and a constraint that only
        # exists on a fresh install is worse than an enforced guard.
        if "parent_id" not in brand_cols:
            conn.execute(
                "ALTER TABLE brands ADD COLUMN parent_id INTEGER "
                "REFERENCES brands(id) ON DELETE SET NULL"
            )

        # `targets.source` records who wrote a row -- `seed` (the catalogue seeder),
        # `brand_api` (POST/PATCH `/api/brands`) or NULL (a hand-curated bookmark).
        # It is what makes DELETE able to answer "these 6 targets are this brand's
        # derived ones" without guessing from label text, and what keeps a curated
        # bookmark URL out of a brand's edit/re-derive path.
        target_cols = [r["name"] for r in conn.execute("PRAGMA table_info(targets)")]
        if "source" not in target_cols:
            conn.execute("ALTER TABLE targets ADD COLUMN source TEXT")

        # `scan_runs` gained one row per platform per sweep (§T30): the sweep's own row
        # keeps `sweep_id IS NULL` and each platform row points at it. Idempotent, so an
        # existing `tracker_data` volume migrates on the next boot without a wipe.
        run_cols = [r["name"] for r in conn.execute("PRAGMA table_info(scan_runs)")]
        if "sweep_id" not in run_cols:
            conn.execute("ALTER TABLE scan_runs ADD COLUMN sweep_id INTEGER")
        # `kind` records whether a sweep was the cheap one (`incremental`, the §T13.5
        # known-key stop) or the exhaustive one (`full`, every page re-read). The
        # daemon's §T78 cadence is a COUNT of sweeps between full ones, so it is read
        # back from here rather than held in the process: a restart must not reset the
        # count (which would make every boot's first sweep full) nor lose it. A row
        # written before this column existed has NULL, and NULL counts as "not full".
        if "kind" not in run_cols:
            conn.execute("ALTER TABLE scan_runs ADD COLUMN kind TEXT")

        conn.execute("CREATE INDEX IF NOT EXISTS idx_listings_category ON listings(category)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_listings_posted_at ON listings(posted_at)")

        # `app_settings` is the key/value store the notifier credentials live in
        # (§T12). It is created here as well as lazily by the helpers below, so a
        # fresh database never needs the FX fetch (`update_exchange_rate`) to have
        # run before a channel config can be saved.
        conn.execute(APP_SETTINGS_DDL)

        # The watchlist (§T82). `CREATE TABLE IF NOT EXISTS`, so an existing `tracker_data`
        # volume gains it on the next boot with no wipe; the index is what makes the
        # per-item pass ("the N active watches, oldest checked first") a cheap query.
        conn.execute(WATCHLIST_DDL)
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_watchlist_active "
            "ON watchlist(is_active, last_checked_at)"
        )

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
                 aliases: str = "", resurrect: bool = False) -> int:
    """Insert a brand, or update one already on file, and return its id.

    `resurrect=False` is the §T73 rule that makes the table authoritative: an
    `ON CONFLICT(name)` update **never clears a tombstone**, so re-running
    `bookmarks_parser.parse_and_seed()` cannot bring back a brand the user deleted.
    Only an explicit `POST /api/brands` (`resurrect=True`) revives one, which is why
    the flag exists rather than the tombstone simply being ignored.

    Returns 0 when the name is tombstoned and `resurrect` is False, so a caller can
    tell "written" from "deliberately skipped" without a second read. Ids are never
    reused: the row keeps its id, so `targets.brand_id` stays valid either way.
    """
    with get_connection() as conn:
        row = conn.execute(
            "SELECT id, deleted_at FROM brands WHERE name = ?", (name,)
        ).fetchone()
        if row is not None and row["deleted_at"] and not resurrect:
            return 0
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
                notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE notes END,
                deleted_at = CASE WHEN ? THEN NULL ELSE deleted_at END
            RETURNING id;
        """, (name, japanese_name, mercari_brand_ids, default_category_id, keyword,
              exclude_keywords, notes, aliases, 1 if resurrect else 0))
        result = cursor.fetchone()
        return result[0] if result else 0

def upsert_target(url: str, platform: str, label: str, brand_id: Optional[int] = None, 
                  sort_mode: str = "date", category_id: str = "",
                  source: Optional[str] = None) -> int:
    """Insert or refresh one scrape target by URL; returns its id.

    `source` names the writer (§T73): `seed`, `brand_api`, or `None` for the
    hand-curated bookmark rows. `brand_id` stays `COALESCE`-protected so a re-seed
    never un-resolves a target a user's edit has already bound to a brand.
    """
    with get_connection() as conn:
        cursor = conn.execute("""
            INSERT INTO targets (url, platform, label, brand_id, sort_mode, category_id, source)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(url) DO UPDATE SET
                label = excluded.label,
                brand_id = COALESCE(excluded.brand_id, brand_id),
                sort_mode = excluded.sort_mode,
                category_id = excluded.category_id,
                source = COALESCE(excluded.source, source)
            RETURNING id;
        """, (url, platform, label, brand_id, sort_mode, category_id, source))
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

def _brand_platforms(row: Dict[str, Any] | None) -> list:
    """`brands.platforms` as a list of platform names (§T80).

    **`[]` (an empty list) means "every platform"** — the same meaning the stored
    `NULL` has, and it is a return value a caller can iterate without a `None` check.
    A row written before §T80, or by the seeder, carries `NULL` and therefore scans all
    eight platforms: that is the "omitting `platforms` behaves exactly as today"
    guarantee, held at the storage layer rather than in each caller.

    Unparseable or unknown values degrade to `{}`/dropped names, for exactly the reason
    `_brand_overrides()` does: one hand-edited row must not break the catalogue listing.
    """
    raw = (row or {}).get("platforms")
    if not raw:
        return []
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return []
    if isinstance(parsed, str):
        parsed = [parsed]
    if not isinstance(parsed, (list, tuple, set)):
        return []
    known = {str(name).strip().lower() for name in parsed if str(name or "").strip()}
    # Ordered by the one platform vocabulary (`bookmarks_parser.PLATFORMS`) so a stored
    # set and a derived set print identically, and so a platform this build does not know
    # is dropped rather than inventing a ninth name. Imported here, not at module level:
    # `bookmarks_parser` imports this module, so a top-level import would be circular.
    from bookmarks_parser import PLATFORMS  # noqa: PLC0415  (deliberate, see above)

    return [platform for platform in PLATFORMS if platform in known]


def _brand_overrides(row: Dict[str, Any] | None) -> Dict[str, str]:
    """`brands.target_url_overrides` as `{platform: url}` (§T73).

    Stored as JSON text so a new platform is not a migration. Anything unparseable
    degrades to `{}` for the same reason `get_notifier_rules()` does: one hand-edited
    row must not break the whole catalogue listing.
    """
    raw = (row or {}).get("target_url_overrides")
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {
        str(key).strip().lower(): str(value).strip()
        for key, value in parsed.items()
        if str(key).strip() and str(value or "").strip()
    }


def get_brands(only_active: bool = True, include_deleted: bool = False) -> List[Dict[str, Any]]:
    """Brand rows, oldest-defined order replaced by name, deleted ones excluded by default.

    `include_deleted=True` is for the diagnostics tools and for a re-seed that needs to
    see the tombstones (`bookmarks_parser.parse_and_seed()`), never for a caller that is
    going to show the list to a user — §T73's whole point is that a deleted brand stays
    deleted, so the default read path must not serve it. The column is exposed as
    `deleted` (a bool) as well as `deleted_at`, so a JSON client does not have to know
    how a tombstone is spelled.

    §T88 adds the family fields (`parent_id` is the column; `parent_name` and
    `child_count` are derived here). **Two aggregate queries for the whole list**, never
    one per row: the Brands page renders ~50 rows and must not become 50 extra
    statements, which is the same rule `get_brands_with_counts()` already follows.
    """
    with get_connection() as conn:
        query = "SELECT * FROM brands"
        clauses = []
        if only_active:
            clauses.append("is_active = 1")
        if not include_deleted:
            clauses.append("deleted_at IS NULL")
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        query += " ORDER BY name ASC"
        rows = [dict(r) for r in conn.execute(query).fetchall()]
        _attach_families(rows, conn)
    for row in rows:
        row["deleted"] = bool(row.get("deleted_at"))
        row["target_url_overrides"] = _brand_overrides(row)
        row["platforms"] = _brand_platforms(row)
    return rows


def _attach_families(brands: List[Dict[str, Any]], conn: sqlite3.Connection) -> None:
    """Fill `parent_name` and `child_count` on every row of one brand list (§T88).

    `child_count` is **direct** children only, and that is a decision, not an oversight:
    nesting is one level (§T88's pin), so a number that needed recursion would describe a
    shape this catalogue cannot hold.

    It counts children the catalogue **still carries** (`deleted_at IS NULL`), because the
    Brands page renders that same set — a count of 3 with two rows visible would be the
    §T68 plausible-but-wrong number in miniature. A tombstoned child keeps its
    `parent_id` on purpose: reviving it must restore the family it was in rather than
    silently promote it to a root, and `parent_name` resolves from every row (tombstones
    included) so the field never reads blank for a row that has one.
    """
    if not brands:
        return
    names = {
        int(r["id"]): r["name"]
        for r in conn.execute("SELECT id, name FROM brands").fetchall()
    }
    counts = {
        int(r["parent_id"]): int(r["n"] or 0)
        for r in conn.execute(
            "SELECT parent_id, COUNT(*) AS n FROM brands "
            "WHERE parent_id IS NOT NULL AND deleted_at IS NULL GROUP BY parent_id"
        ).fetchall()
    }
    for brand in brands:
        parent_id = brand.get("parent_id")
        brand["parent_name"] = names.get(int(parent_id)) if parent_id else None
        brand["child_count"] = counts.get(int(brand["id"]), 0) if brand.get("id") else 0


def count_brand_children(brand_id: int, include_deleted: bool = False) -> int:
    """Direct children of one brand — the number `DELETE` reports and `child_count` shows.

    `include_deleted=False` (the default, and what the Brands page renders) counts only
    the children the catalogue still carries. `include_deleted=True` is the DELETE path's
    question — "is there anything still pointing at this row that needs detaching" — and
    the two differ on purpose: a tombstoned child is already off the page, so a `child_count`
    of 0 beside two detached rows is correct, while a delete that skipped it would leave a
    tombstone pointing at a tombstone for ever (§T88's *one level* has to stay true).
    """
    if not brand_id:
        return 0
    query = "SELECT COUNT(*) AS n FROM brands WHERE parent_id = ?"
    if not include_deleted:
        query += " AND deleted_at IS NULL"
    with get_connection() as conn:
        row = conn.execute(query, (brand_id,)).fetchone()
    return int(row["n"] or 0)


def brand_parent_error(brand_id: int, parent_id: Optional[int]) -> str:
    """Why `parent_id` may not be this brand's parent — or `""` when it may (§T88).

    One validator, three callers (`set_brand_parent()`, `POST` and `PATCH`), so a rule
    cannot hold on one route and not the other. The refusals are the card's own words: a
    brand is not **its own parent**, a **deleted** row is not a parent, and nesting is
    **one level only** — which has two halves, and both are about the ROW AT DEPTH 1:

    * the proposed parent must itself be a root (`parent.parent_id IS NULL`), or the
      child would sit at depth 2;
    * the brand being pointed must have **no children of its own**, or it would be both
      a child and a parent, which is the same depth-2 shape from the other side.

    **Moving a child from one parent to another is allowed and always has been.** The
    rule is about depth, not about how many times a row may change its parent — so an
    already-attached brand may be re-pointed, and `brand_id=0` (a brand being created,
    which has neither a parent nor children yet) passes both checks. Refusing the move
    would have made the picker un-editable and is not what "one level" means.

    Returning a sentence rather than raising keeps the route able to answer with the
    §T73 `{error, ...}` body without a second copy of the wording; `set_brand_parent()`
    turns a non-empty answer into a `ValueError` so a tool script that skips the route
    is refused too.
    """
    if parent_id is None:
        return ""
    parent = get_brand(int(parent_id), include_deleted=True)
    if parent is None:
        return f"There is no brand with id {parent_id}."
    if int(parent["id"]) == int(brand_id or 0):
        return "A brand cannot be its own parent."
    if parent.get("deleted"):
        return f"'{parent['name']}' is deleted, so it cannot be a parent."
    if parent.get("parent_id"):
        return (
            f"'{parent['name']}' already belongs to "
            f"'{parent.get('parent_name') or parent['parent_id']}', and nesting is one "
            "level only — a child cannot be a parent."
        )
    me = get_brand(int(brand_id), include_deleted=True) if brand_id else None
    if me is not None and count_brand_children(int(me["id"]), include_deleted=True) > 0:
        return (
            f"'{me['name']}' has children, and nesting is one level only — a parent "
            "cannot itself be given a parent."
        )
    return ""


def set_brand_parent(brand_id: int, parent_id: Optional[int]) -> Dict[str, Any]:
    """Point one brand at its umbrella parent, or detach it with `None` (§T88).

    **The single write path both routes use**, so `POST` and `PATCH` cannot enforce
    different rules. `brand_parent_error()` is the whole guard: `NULL` always means
    *root*, and it is always allowed — detaching is how a child is moved or freed, so
    it can never be the thing that creates a cycle.

    Raises `ValueError` (the error's own sentence) rather than returning a flag, because
    a caller that ignored a `False` would have written nothing and believed it had.
    Returns the brand row afterwards, decoded the way every §T73/§T88 reader expects —
    `parent_name` and `child_count` included, so a route has nothing left to look up.
    """
    me = get_brand(int(brand_id), include_deleted=True) if brand_id else None
    if me is None:
        raise ValueError(f"There is no brand with id {brand_id}.")
    target = None if parent_id in (None, "") else int(parent_id)
    problem = brand_parent_error(int(brand_id), target)
    if problem:
        raise ValueError(problem)
    with get_connection() as conn:
        conn.execute("UPDATE brands SET parent_id = ? WHERE id = ?", (target, brand_id))
    stored = get_brand(int(brand_id), include_deleted=True)
    return stored or {}


def detach_brand_children(brand_id: int) -> int:
    """Cut every child's `parent_id` to `NULL`; returns how many rows were detached.

    **This is the write `ON DELETE SET NULL` cannot do.** The column carries the clause —
    it is honest documentation of the intent and it protects a `DELETE FROM brands` — but
    §T73's delete is a TOMBSTONE (`UPDATE … SET deleted_at`), which fires no foreign-key
    action at all. So the detach is explicit, and it is the same statement the DELETE
    route reports a count from.

    Children that are themselves tombstoned are detached too: leaving one pointing at a
    tombstoned parent would keep a family edge alive between two rows nobody can see, and
    the next `parent_name` lookup would name a brand the page no longer lists.
    """
    if not brand_id:
        return 0
    with get_connection() as conn:
        cursor = conn.execute(
            "UPDATE brands SET parent_id = NULL WHERE parent_id = ?", (brand_id,)
        )
        return cursor.rowcount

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


# ---------------------------------------------------------------------------
# The brand catalogue as a table the user owns (TASKS.md §T73)
#
# `MASTER_CATALOG` in `bookmarks_parser.py` is the SEED for a fresh install; after the
# first run `brands` is authoritative. These helpers are the whole write path the
# `/api/brands` routes use, kept here rather than in `app.py` so the SQL stays in one
# module and so a `python_app/tools/` script can call the same code.
# ---------------------------------------------------------------------------


def get_brand(brand_id: int, include_deleted: bool = False) -> Optional[Dict[str, Any]]:
    """One brand by id, with `deleted`, `target_url_overrides` and `platforms` decoded."""
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM brands WHERE id = ?", (brand_id,)).fetchone()
    return _brand_row(row, include_deleted=include_deleted)


def _brand_row(row: Any, include_deleted: bool = True) -> Optional[Dict[str, Any]]:
    """Decode one `brands` row the way every §T73/§T80/§T88 reader expects it."""
    if row is None:
        return None
    brand = dict(row)
    brand["deleted"] = bool(brand.get("deleted_at"))
    brand["target_url_overrides"] = _brand_overrides(brand)
    # `[]` = every platform (§T80). Decoded here rather than in each route so the
    # derivation, the preview and the form all read one shape.
    brand["platforms"] = _brand_platforms(brand)
    # §T88: one row still needs its family fields, and a single-row read is cheaper as
    # two lookups than as a second pass over the whole table. `_attach_families()` is the
    # list shape of the same rule — the two must not disagree about what a child is.
    # Its own `with` block, so the connection is released (`ClosingConnection`'s contract).
    with get_connection() as families:
        _attach_families([brand], families)
    if brand["deleted"] and not include_deleted:
        return None
    return brand


def find_brand_by_name(name: str, include_deleted: bool = True) -> Optional[Dict[str, Any]]:
    """Case-insensitive lookup, tombstones included by default (that is the point).

    `brands.name` is UNIQUE and case-sensitive in SQLite, so `brandx` and `Brandx`
    would otherwise be two rows — the §T40 lesson (`Mihara Yasuhiro` and
    `mihara yasuhiro` are one brand to a user).
    """
    cleaned = (name or "").strip()
    if not cleaned:
        return None
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM brands WHERE lower(name) = lower(?)", (cleaned,)
        ).fetchone()
    return _brand_row(row, include_deleted=include_deleted)


def count_brand_listings(name: str) -> int:
    """How many stored listings are filed under this brand (§T73 acceptance (b)).

    A *contains* match on `brand_name`, deliberately the same predicate §T40's
    `?brand=` filter uses (`_brand_clause`), so the number a DELETE reports is the
    number the feed shows for that brand. A delete never removes these rows: a row's
    brand is a label on a stored listing (§T52), not a foreign key, so removing the
    catalogue row must not remove history.
    """
    cleaned = (name or "").strip()
    if not cleaned:
        return 0
    params: List[Any] = []
    clause = _brand_clause("brand_name", cleaned, params)
    with get_connection() as conn:
        row = conn.execute(
            f"SELECT COUNT(*) AS n FROM listings WHERE {clause}", params
        ).fetchone()
    return int(row["n"] or 0)


def count_brand_targets(brand_id: int) -> int:
    """Every target row bound to this brand, derived or curated."""
    if not brand_id:
        return 0
    with get_connection() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM targets WHERE brand_id = ?", (brand_id,)
        ).fetchone()
    return int(row["n"] or 0)


def brand_with_counts(brand: Dict[str, Any], conn: Optional[sqlite3.Connection] = None) -> Dict[str, Any]:
    """A brand row plus `target_count` and `listing_count` (§T73 acceptance (b)).

    One connection when called in a loop (`get_brands_with_counts`), so listing N
    brands is two statements, not 2N.
    """
    enriched = dict(brand)
    brand_id = enriched.get("id")
    name = enriched.get("name") or ""
    params: List[Any] = []
    clause = _brand_clause("brand_name", name, params) if name else "0"
    if conn is not None:
        targets = conn.execute(
            "SELECT COUNT(*) AS n FROM targets WHERE brand_id = ?", (brand_id,)
        ).fetchone()["n"]
        listings = conn.execute(
            f"SELECT COUNT(*) AS n FROM listings WHERE {clause}", params
        ).fetchone()["n"]
    else:
        targets = count_brand_targets(int(brand_id or 0))
        listings = count_brand_listings(name)
    enriched["target_count"] = int(targets or 0)
    enriched["listing_count"] = int(listings or 0)
    return enriched


def brand_scan_summary(brand_id: int,
                       conn: Optional[sqlite3.Connection] = None) -> Dict[str, Any]:
    """What a brand's `targets` rows say about its pulls (TASKS.md §T85).

    `last_scanned_at` is `MAX(targets.last_scanned_at)` over this brand's rows — the newest
    moment any of its targets was actually visited, which is the only per-brand pull time
    the worker records (`mark_targets_scanned()`). It is `NULL` for a brand never pulled.

    `scannable_target_count` is what a manual pull would iterate: active rows minus the
    parked platforms (§T10) — `run_scan()`'s own `get_targets(only_active=True)` +
    `scannable_targets()` pair, so the number under the button cannot promise a scan the
    worker would not run. `scanned_target_count` is how many of them carry a stamp.

    **`last_scanned_by_platform` is `{platform: stamp}` — the per-row age (§T105).** The
    grouped statement below already keeps `MAX(last_scanned_at)` PER PLATFORM; until §T105
    that answer was collapsed into the single brand-wide value above and thrown away, so
    the Brand page could say when the BRAND was last pulled and not when each of its six
    rows was. It is built from the very rows the counts come from, so the two answers
    cannot disagree: a platform is in this map only when it has an ACTIVE target that has
    been visited, and a parked platform (§T10) is excluded by the same predicate
    `scannable_platforms` uses. A platform with a target but no visit is **absent** — the
    page renders `Never pulled` from that absence, which is a fact; a `"0"` or an `""`
    would be a value the page could paint as a date.

    Read-only, two integers, a timestamp and one map, **one statement** — `GET /api/brands`
    serves this for every row, so it must not become a query per target.
    """
    summary: Dict[str, Any] = {
        "last_scanned_at": None,
        "last_scanned_by_platform": {},
        "scanned_target_count": 0,
        "scannable_target_count": 0,
        "scannable_platforms": [],
    }
    if not brand_id:
        return summary
    from config import is_platform_disabled  # circular import, see `set_brand_platforms`

    # One statement: the newest stamp plus, per active platform, how many rows it has. The
    # parked-platform subtraction then happens in Python, from the same `config` predicate
    # `worker.scannable_targets()` uses, so the number under the button and the number the
    # scan iterates cannot disagree.
    query = """
        SELECT platform, COUNT(*) AS active,
               SUM(CASE WHEN last_scanned_at IS NOT NULL THEN 1 ELSE 0 END) AS stamped,
               MAX(last_scanned_at) AS last_scanned_at
        FROM targets WHERE brand_id = ? AND is_active = 1
        GROUP BY platform
    """
    if conn is not None:
        rows = conn.execute(query, (brand_id,)).fetchall()
    else:
        with get_connection() as own:
            rows = own.execute(query, (brand_id,)).fetchall()
    scannable = sorted(
        (r["platform"] or "").strip().lower()
        for r in rows if r["platform"] and not is_platform_disabled(r["platform"])
    )
    summary["last_scanned_at"] = max(
        (r["last_scanned_at"] for r in rows if r["last_scanned_at"]), default=None
    )
    summary["scanned_target_count"] = sum(int(r["stamped"] or 0) for r in rows)
    # §T105: the per-platform answer the grouped statement ALREADY produced, kept instead
    # of discarded. Built from the same `rows`, with the same parked-platform predicate as
    # `scannable_platforms` below — so "does this platform have an age" and "would a pull
    # visit it" are one answer, and cannot drift. A row with no stamp is omitted rather
    # than defaulted: the page's `describeLastPulled(undefined)` reads `Never pulled`.
    summary["last_scanned_by_platform"] = {
        (r["platform"] or "").strip().lower(): r["last_scanned_at"]
        for r in rows
        if r["platform"] and r["last_scanned_at"] and not is_platform_disabled(r["platform"])
    }
    summary["scannable_platforms"] = scannable
    summary["scannable_target_count"] = sum(
        int(r["active"] or 0) for r in rows
        if r["platform"] and not is_platform_disabled(r["platform"])
    )
    return summary


def get_brands_with_counts(only_active: bool = True) -> List[Dict[str, Any]]:
    """`get_brands()` with both counts attached — the shape `GET /api/brands` serves.

    §T85 adds the pull summary (`brand_scan_summary()`): `last_scanned_at`,
    `scanned_target_count`, `scannable_target_count` and `scannable_platforms`. One
    connection, two extra statements per brand, so the Brands page can say when a brand
    was last pulled and what a Pull button would scan without a second round-trip.
    """
    brands = get_brands(only_active=only_active)
    with get_connection() as conn:
        rows = [brand_with_counts(brand, conn) for brand in brands]
        for row in rows:
            # Two statements per brand on ONE connection, so the aggregate is computed for
            # every row visible in the list (including inactive ones) at list time.
            row.update(_brand_scan_summary_with(conn, row.get("id")))
        return rows


def _brand_scan_summary_with(conn: sqlite3.Connection, brand_id: Any) -> Dict[str, Any]:
    """`brand_scan_summary()` on an existing connection — the SQL lives in one place."""
    return brand_scan_summary(int(brand_id or 0), conn=conn)


def set_brand_overrides(brand_id: int, overrides: Dict[str, str]) -> Dict[str, str]:
    """Store the per-platform URL overrides for one brand; returns what was stored.

    `{}` clears the column (back to pure derivation). Kept as JSON text so a platform
    added later needs no migration — the same choice `notifier_rules.knobs` made.
    """
    cleaned = {
        str(platform).strip().lower(): str(url).strip()
        for platform, url in (overrides or {}).items()
        if str(platform or "").strip() and str(url or "").strip()
    }
    with get_connection() as conn:
        conn.execute(
            "UPDATE brands SET target_url_overrides = ? WHERE id = ?",
            (json.dumps(cleaned, ensure_ascii=False) if cleaned else None, brand_id),
        )
    return cleaned


def set_brand_platforms(brand_id: int, platforms) -> list:
    """Store the platforms this brand is scanned on; returns the stored list (§T80).

    **`None` means "no subset" and stores `NULL`**, which every reader decodes as "all
    platforms" — the same value a row written before this card has. That is the whole
    reversibility story for the "absent, not deactivated" decision below: a brand can be
    narrowed and then widened again by sending `platforms: null`, and it comes back with
    its full set with no target resurrection problem because:

    * narrowing DELETES the managed targets for the platforms that were turned off
      (`remove_stale_brand_targets()`, called by the route), so the Targets list stops
      showing rows that can never yield;
    * widening re-derives them, and `upsert_target()` is keyed on the URL, so a target
      that comes back with the same URL is the same row with the same id. The only thing
      that widened-then-narrowed-then-widened loses is `last_scanned_at` on the platforms
      that were off in between, which is honest: they were not scanned.

    An EMPTY list is also stored as `NULL`, deliberately: "scanned on no platform" and
    "not narrowed" would otherwise be two different spellings of the same JSON that
    behave differently. A brand with no platforms at all is what `is_active = 0` is for,
    and the route refuses the empty list rather than inventing a third state.
    """
    cleaned: list = []
    if platforms is not None:
        from bookmarks_parser import normalise_platforms  # circular import, see above

        cleaned = normalise_platforms(platforms)
    with get_connection() as conn:
        conn.execute(
            "UPDATE brands SET platforms = ? WHERE id = ?",
            (json.dumps(cleaned, ensure_ascii=False) if cleaned else None, brand_id),
        )
    return cleaned


def set_brand_active(brand_id: int, is_active: bool) -> bool:
    """Flip `brands.is_active`; returns whether a row was touched."""
    with get_connection() as conn:
        cursor = conn.execute(
            "UPDATE brands SET is_active = ? WHERE id = ?",
            (1 if is_active else 0, brand_id),
        )
        return cursor.rowcount > 0


def soft_delete_brand(brand_id: int) -> bool:
    """Tombstone a brand — the row stays, `deleted_at` is stamped (§T73).

    Not a `DELETE FROM brands`: `targets.brand_id` is a foreign key and
    `listings.brand_name` is matched by name (§T52/T70), so the row has to keep
    existing for both readers. Also flips `is_active = 0`, so a reader that only knows
    about the older column is *also* protected from resurrecting it.

    **§T88: a tombstoned parent detaches its children in the same call.** The column is
    declared `ON DELETE SET NULL`, but a tombstone is an `UPDATE`, so no foreign-key action
    fires and the detach has to be an explicit statement. Doing it here (rather than in the
    route) means every caller — the route and a tool script alike — cannot tombstone a
    parent and leave a family pointing at it. `detach_brand_children()` is idempotent, so a
    second DELETE detaches nothing and reports 0 (see `brand_deletion_impact()`).
    """
    with get_connection() as conn:
        cursor = conn.execute(
            "UPDATE brands SET deleted_at = ?, is_active = 0 "
            "WHERE id = ? AND deleted_at IS NULL",
            (_utc_stamp(), brand_id),
        )
        deleted = cursor.rowcount > 0
    # Outside the `if`: a row already tombstoned by an older build can still have live
    # children, and that is exactly the state this card must not leave behind.
    detach_brand_children(brand_id)
    return deleted


def delete_brand_targets(brand_id: int, sources: Optional[Iterable[str]] = None) -> int:
    """Remove this brand's target rows; returns how many were deleted.

    `sources` narrows the deletion: `("brand_api",)` removes only the rows the API
    derived, leaving a hand-curated bookmark target alone. `None` removes every target
    bound to the brand, which is what `DELETE /api/brands/{id}?delete_targets=true`
    asks for.
    """
    if not brand_id:
        return 0
    query = "DELETE FROM targets WHERE brand_id = ?"
    params: List[Any] = [brand_id]
    wanted = [str(s).strip().lower() for s in (sources or []) if str(s or "").strip()]
    if wanted:
        query += f" AND source IN ({','.join('?' * len(wanted))})"
        params.extend(wanted)
    with get_connection() as conn:
        cursor = conn.execute(query, params)
        return cursor.rowcount


def delete_listings_by_brand(name: str) -> int:
    """Remove the stored listings filed under a brand; returns how many were deleted.

    **Only** `DELETE /api/brands/{id}?delete_listings=true` calls this, and it never
    runs by default: a listings row is history (§T52's whole point is that a row's
    `brand_name` is a label, not a foreign key), so deleting it is a purge, not a
    catalogue edit. Kept here rather than in `app.py` so the tab order of the writes is
    obvious: the listing's `price_history` rows go with it by the FK's own cascade.
    """
    cleaned = (name or "").strip()
    if not cleaned:
        return 0
    params: List[Any] = []
    clause = _brand_clause("brand_name", cleaned, params)
    with get_connection() as conn:
        cursor = conn.execute(f"DELETE FROM listings WHERE {clause}", params)
        return cursor.rowcount


def brand_deletion_impact(brand_id: int) -> Dict[str, Any]:
    """What `DELETE /api/brands/{id}` would affect, computed **before** it acts.

    Every number here is a read. §T73's hard constraint is that a delete must say how
    many targets *and* listings it touches before doing anything, so this is the one
    place those counts are derived — the `DELETE` route answers with the same dict, so
    the preview and the effect cannot disagree.

    §T88 adds `children`: the direct children a delete would **detach**, never delete. It
    is `include_deleted=True` on purpose — the question here is "how many rows would this
    leave pointing at a tombstone", and a tombstoned child still holds a `parent_id` that
    has to be cut. The count is the DELETE's own honesty number, so it is derived from the
    same predicate the detach uses (`parent_id = ?`), not from what the page happens to
    render.
    """
    brand = get_brand(brand_id, include_deleted=True)
    if brand is None:
        return {}
    derived = 0
    curated = 0
    with get_connection() as conn:
        for row in conn.execute(
            "SELECT COALESCE(source, '') AS source, COUNT(*) AS n "
            "FROM targets WHERE brand_id = ? GROUP BY COALESCE(source, '')",
            (brand_id,),
        ).fetchall():
            if row["source"] in ("brand_api", "seed"):
                derived += int(row["n"])
            else:
                curated += int(row["n"])
    return {
        "brand": brand,
        "targets": derived + curated,
        "derived_targets": derived,
        "curated_targets": curated,
        "listings": count_brand_listings(brand["name"]),
        # §T88: detached, never deleted. Read before the tombstone, so a dry run and a
        # real delete answer the same number and a second DELETE answers 0 (the detach
        # has already happened).
        "children": count_brand_children(brand_id, include_deleted=True),
    }


def _search_clause(q: Optional[str], params: List[Any]) -> str:
    """The free-text search predicate for one query string; appends its parameters (§T83).

    Returns `""` (no clause at all) for an absent, empty or whitespace-only term — clearing
    the box must restore the unsearched feed, never match nothing.

    **What it matches, and what it deliberately does not.** A case-insensitive *substring*
    over `title` **and** `japanese_title` — the two fields the search box's own placeholder
    names ("Search unified listings by title, Japanese keyword…"). It does **not** search
    `brand_name`: choosing a brand is a *filter* (§T40's `?brand=`, with its alias and
    umbrella handling), and folding it into the search would bypass that — a title search
    that can only be narrowed by the brand pill, never widened by it.

    **The folding decision is §T40's, made the same way:** `LIKE` in SQLite folds ASCII
    case only, so `Mihara` and `MIHARA` are one term while `ミハラ` is an exact substring.
    That is the right trade at this scale (52,223 rows in the measured window, §T59): every
    Japanese character is a caseless case, so there is nothing to fold, and a term stored in
    the exact spelling a user pastes from the page matches.

    **The term's own `%` and `_` are neutralised** so a user typing `_` gets the underscore
    they typed rather than SQL's single-wildcard — and `ESCAPE '\\'` makes the escape an
    explicit part of the query rather than a reliance on an unspecified default.

    **Why `LIKE` and not FTS5 (§T83, out of scope on purpose):** a leading `%` cannot seek an
    index either way, so `LIKE` reads the rows it must read and nothing else — from the same
    connection and the same WHERE as the row query, inside the one snapshot `COUNT(*)` and
    `SELECT` already share. FTS5 would add a virtual table, a tokenizer that drops Japanese
    text unless configured (`unicode61`), and a rebuild path kept in step with every
    `upsert_listing()` — for a latency tens of thousands of rows do not justify.
    """
    term = (q or "").strip()
    if not term:
        return ""
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    pattern = f"%{escaped}%"
    params.extend([pattern, pattern])
    return (
        "(title LIKE ? ESCAPE '\\' "
        "OR COALESCE(japanese_title, '') LIKE ? ESCAPE '\\')"
    )


def _watchlist_clause(watched: bool, alias: str = "listings") -> str:
    """The watchlist predicate for the feed, or `""` when the filter is off (§T82).

    `EXISTS` rather than a join, because the feed query already has a `WHERE` that both of
    its ranking branches share and a join would have to be repeated in each; `watchlist`
    is UNIQUE on `item_key`, so `EXISTS` reads at most one row per listing.

    `alias` is the table name the predicate is spliced into: both feed queries put their
    `WHERE` inside `SELECT ... FROM listings {alias}`, so the column has to be named
    through *that* alias (`l.item_key`) — naming the table directly is a "no such column"
    inside the subquery. No bind parameters, so nothing is appended to the caller's list.

    `is_active = 1` is deliberate: an item the rescan has declared removed stays saved (the
    API still shows it) but is not "in the watchlist" as a *feed filter*, because a removed
    listing is not a listing the user can browse to.
    """
    if not watched:
        return ""
    return (
        f"EXISTS (SELECT 1 FROM watchlist w "
        f"WHERE w.item_key = {alias}.item_key AND w.is_active = 1)"
    )


# ---------------------------------------------------------------------------
# The feed's ORDER BY (§T93 part 3, §T124)
# ---------------------------------------------------------------------------
# The user report was *"for sorting, it seems to sort within in shown listings page and not
# overall"*. It did: `src/App.tsx` ran the whole `sortBy` switch over the 600/1,200/2,000 rows
# of the current page, after `/api/listings` had already chosen them, and the route had no sort
# parameter at all. An order belongs to the query — the same way `?brand=` (§T40) and `?q=`
# (§T83) are clauses of it — so the row the user asked for (the cheapest, the newest listed) can
# be a row the first page never held.
#
# **`brand-roundrobin` is not in this table on purpose.** It is a page *composition* (rank each
# brand's / platform's newest row first, §T23), not a row order: it lives in the `ROW_NUMBER()
# OVER (PARTITION BY ...)` branch of `get_recent_listings()` and a comparator could not express
# it. It is the default (`sort=None`) and the explicit `brand-roundrobin` both, so the parameter
# cannot silently change who is on page 1.
#
# **`unseen-first` JOINED this table in §T124, and the note that used to sit here is why.** §T93
# left it client-side because the seen set was browser-local (`localStorage['jdf_seen_items']`);
# §T96 then moved the set onto the server (`viewed_items`, keyed by `item_key`) and nothing came
# back to remove the fallback, so the browser went on re-ordering only the page it held — the
# owner's report: *"the unseen items are per page only rather than pushed all froward to the 1st
# pages"*. The blocker §T93 named was real and was a **join**, not an order: the feed query
# selected from `listings` and never read `viewed_items`. §T124 adds that join
# (`_viewed_projection()`, spliced into both ranking branches) and this key orders the whole
# filtered window by the per-row flag it now carries. The old note said the join *"belongs with
# whoever needs the per-row flag"* — this is that card.
#
# **The `user_id` caveat (§T124, written down and NOT fixed).** `viewed_items` has no
# `user_id`: one user, one shared seen set (§T96's stated decision — the product has no
# accounts). A server-side `unseen-first` is therefore exactly right for a single user and wrong
# the day a second one exists, because both users would share one ordering. Adding the column is
# a different card; until then this is the documented limit of the feature, not a bug in it.

#: A `posted_at` as a comparable UTC instant, or NULL when the row has none (`§T20`).
#:
#: The stored shapes are the capture paths' own: `YYYY/MM/DD` (the Mercari 出品日 reader and
#: `_posted_at_from_epoch()`), `YYYY-MM-DD` with an optional time, and an ISO 8601 timestamp
#: with an explicit zone. `julianday()` alone parses **only** the last two (measured: it answers
#: NULL for `2026/11/23`), so the slashed form is rewritten first — otherwise two thirds of the
#: dated rows would silently fall back to discovery time and the listed sort would quietly be
#: `date-desc`.
_LISTED_AT_SQL = (
    "julianday(CASE"
    " WHEN posted_at GLOB '[0-9][0-9][0-9][0-9]/[0-9][0-9]/[0-9][0-9]*'"
    " THEN replace(substr(posted_at, 1, 10), '/', '-') || substr(posted_at, 11)"
    " ELSE posted_at END)"
)

#: The key `listed-desc` ranks on: the posted date when there is one, else `first_seen_at`.
#:
#: *Not* `COALESCE(listed_at, 0)`. §T20's rule — the one the client comparator implements — is
#: that a blank posted date ranks **where the scan found the row**, not as ancient and not as
#: new. So a dated row is compared on its date and an undated one on its discovery time in the
#: same key space, and the direction does the honest thing on its own: with `DESC` an undated row
#: ranks by how recently it was found, with `ASC` by how long ago. Undated rows are **not**
#: pushed to one end, which is what "neither ancient nor brand new" means.
_LISTED_KEY_SQL = "COALESCE(" + _LISTED_AT_SQL + ", julianday(first_seen_at))"

#: The order of every branch for each key: the sort key, then `id DESC`.
#:
#: `id DESC` is not decoration. Paging is `OFFSET`-based, so the order has to be **total**
#: (§T17): prices tie constantly (and 2,183 rows once shared one `first_seen_at`), and `OFFSET`
#: over a partial order repeats or skips rows. Every sort therefore ends in `id DESC`, which is
#: unique, and a row can never appear on two pages of the same walk.
_SORT_ORDERS: Dict[str, str] = {
    "date-desc": "first_seen_at DESC, id DESC",
    "price-asc": "price ASC, id DESC",
    "price-desc": "price DESC, id DESC",
    "listed-desc": _LISTED_KEY_SQL + " DESC, id DESC",
    # §T124: the per-row seen flag, then recency, then `id DESC`. Unseen rows (`0`) lead; the
    # seen group is not a black hole — it keeps the same newest-first order inside itself, so
    # the order is still a total one and `OFFSET` still walks every row exactly once.
    "unseen-first": "_viewed_rank ASC, first_seen_at DESC, id DESC",
}

#: Every key `?sort=` accepts. `brand-roundrobin` means "no reordering" (the default).
FEED_SORT_KEYS = ("date-desc", "price-asc", "price-desc", "listed-desc", "unseen-first",
                  "brand-roundrobin")

#: The `LEFT JOIN` that gives a row its seen flag (§T124), or `""` when the order needs none.
#:
#: `LEFT`, not an inner join: the flag is `viewed_items` PRESENCE, so a row with no `viewed_items`
#: entry is the *unseen* case and must still be returned. `viewed_items.item_key` is `UNIQUE`, so
#: this can match at most one row per listing and cannot multiply the feed (the §T82 `EXISTS`
#: argument, made by a join here because the flag is a *value* the ORDER BY reads).
#:
#: Added **only** for `unseen-first`: every other order already answers without it, and leaving
#: the join out of them keeps their query plans byte-identical to §T93's (§T124 changed no other
#: key's SQL).
_VIEWED_JOIN_SQL = " LEFT JOIN viewed_items v ON v.item_key = l.item_key"

#: The projected flag the `unseen-first` order reads: `0` = not yet opened, `1` = seen.
#:
#: It has to be **projected into the ranking subquery** rather than read as `v.item_key` in the
#: outer `ORDER BY`: the subquery selects `l.*`, so a joined column is not in scope outside it
#: (SQLite answers "no such column: v.item_key"). `_viewed_rank` is stripped from each row before
#: it is served, exactly as `_brand_rank` / `_platform_rank` already are.
_VIEWED_RANK_SQL = "CASE WHEN v.item_key IS NULL THEN 0 ELSE 1 END AS _viewed_rank"


def _viewed_projection(sort: Optional[str]) -> Tuple[str, str]:
    """`(join, ", flag")` for one order — `("", "")` unless the order reads the seen flag.

    One function so the join and the column it feeds cannot drift apart: a query that ordered by
    `_viewed_rank` without the join would be a "no such column", and a query that joined without
    ordering by it would do the work for nothing.
    """
    if sort != "unseen-first":
        return "", ""
    return _VIEWED_JOIN_SQL, ", " + _VIEWED_RANK_SQL


def _served_row(row: Any, strip: Tuple[str, ...]) -> Dict[str, Any]:
    """One row as the API serves it: the ranking columns stripped, `_viewed_rank` named `viewed`.

    **The per-row seen flag is carried on the wire rather than re-read (§T124's decision).** The
    two options were "the row says whether it is seen" or "the client re-reads
    `/api/items/viewed` for every page"; the flag wins because it is *free* (the `unseen-first`
    query already computes it to order by) and because it **cannot drift**: it and the order come
    out of the same query, from the same snapshot, whereas a second request answers the seen set
    as of *after* the rows were chosen. The trade-off, stated: it adds one key to what `SELECT`
    returns — `viewed: true|false` — and only for the orders that join `viewed_items`, so a
    caller must read **absent as "unknown"**, never as "unseen". Every other order is unchanged,
    key for key, which is why the join is not spliced into them.

    `_viewed_rank` itself is internal (`0`/`1`, the `ORDER BY` key) and is never served: the
    public spelling is `viewed`, a boolean.
    """
    out = {k: v for k, v in dict(row).items() if k not in strip}
    if "_viewed_rank" in out:
        out["viewed"] = bool(out.pop("_viewed_rank"))
    return out

#: Spellings of "the default composition", accepted so a client can always say what it means.
_DEFAULT_SORT_SPELLINGS = ("", "brand-roundrobin", "brandroundrobin", "brand-mix", "default", "date")


def normalise_feed_sort(value: Optional[str]) -> Optional[str]:
    """`?sort=` as an accepted key, `None` for the default, or `ValueError` for a refusal.

    - absent / blank / `brand-roundrobin` / `date` / `brand-mix` -> `None` (the §T23 default).
      `brand-roundrobin` is *recognised* and answers the default: it is a page composition, and
      a client that asks for it must get exactly the feed it always got.
    - `price-asc` / `price-desc` / `listed-desc` / `date-desc` / `unseen-first` -> themselves.
      **`unseen-first` is no longer a refusal (§T124):** `_viewed_projection()` gives the query
      the per-row seen flag `_SORT_ORDERS` orders by, so the one `ValueError` this function used
      to raise is gone and the route's 400 with it. Every key `?sort=` accepts is now an order
      the server applies.
    - anything else -> `None`. An unknown key is the default order, never a 500 — the value is
      only ever compared against this map, so it cannot reach the SQL.
    """
    key = (value or "").strip().lower()
    if key in _DEFAULT_SORT_SPELLINGS:
        return None
    return key if key in FEED_SORT_KEYS else None


def _sort_clause(sort: Optional[str], prefix: str = "") -> str:
    """The `ORDER BY` tail for one key, or `""` for the default composition.

    `prefix` names the columns through the alias the branch reads them by (`l.` inside the
    ranking subquery), the same convention `_watchlist_clause()` uses. `None` /
    `brand-roundrobin` adds nothing, so the branch's own §T17/§T23 composition is the whole
    order — the default stays byte-identical.

    `_viewed_rank` is **not** prefixed: it is a column the ranking subquery *projects*
    (`_viewed_projection()`), not a `listings` column, so the outer `ORDER BY` reads it bare —
    and `l._viewed_rank` would be a "no such column". It is the only key in `_SORT_ORDERS` whose
    first term is not a stored column, which is why it is named with a leading underscore the
    same way `_brand_rank` / `_platform_rank` are.
    """
    try:
        key = normalise_feed_sort(sort)
    except ValueError:
        key = None  # a caller that bypassed the route gets the default, never an error here
    if not key:
        return ""
    order = _SORT_ORDERS[key]
    if prefix:
        order = (
            order.replace("first_seen_at", f"{prefix}first_seen_at")
            .replace("posted_at", f"{prefix}posted_at")
            .replace("price ", f"{prefix}price ")
            .replace("id DESC", f"{prefix}id DESC")
        )
    return ", " + order


def get_recent_listings(limit: int = 100, brand: Optional[str] = None, platform: Optional[str] = None, days: Optional[int] = None, per_platform_limit: Optional[int] = None, exclude_platforms: Optional[Iterable[str]] = None, offset: int = 0, q: Optional[str] = None, watchlist_only: bool = False, sort: Optional[str] = None) -> List[Dict[str, Any]]:
    """The feed window: `limit` rows starting at `offset` (TASKS.md §T17).

    `days=None` means "all time" (the retained window, `LISTING_RETENTION_DAYS`),
    `per_platform_limit=0` means "uncapped" and `None` keeps the default fair cap
    of `max(10, limit // 4)`.

    Paging is offset-based, so the row order must be a **total** order --
    `first_seen_at` alone ties constantly (2,183 rows shared one second on
    2026-09-30) and `OFFSET` over a partial order repeats or skips rows. Every
    branch therefore breaks ties by `id DESC`, and a row can never appear on two
    pages of the same walk.

    `q` is the free-text search (§T83). It joins the **same** WHERE as `brand` and
    `platform`, so a search inside a platform view searches that platform's rows, and
    `count_feed_window()` (which shares `_search_clause()`) counts exactly the rows served
    here. Both branches below share `filters`, so neither can forget it.

    `sort` (§T93) is the row order, applied by the server over the **whole** filtered window
    before `LIMIT`/`OFFSET` — not a re-order of the page the caller already holds, which is
    the defect the card reports. `None` / `brand-roundrobin` is the default composition below
    (unchanged, byte for byte); the other keys replace the branch's tail order (see
    `_SORT_ORDERS`). The row *set* is decided by `filters` alone: a sort never changes which
    rows qualify, only their order — `count_feed_window()` needs no `sort`, because the count
    does not depend on it.

    **`unseen-first` (§T124) is an order, and the join it needs changes no predicate.** It reads
    `_viewed_rank`, a `CASE` over a `LEFT JOIN viewed_items` that `_viewed_projection()` splices
    into the branch (and returns `("", "")` for every other key, so their SQL is untouched). A
    `LEFT` join cannot drop a row, so the served set is exactly `filters` — which is why
    `count_feed_window()` still needs neither the join nor a `sort` parameter, and why the pager
    keeps agreeing with the rows (§T28). A seen row is *ranked* after the unseen ones, never
    filtered away: the walk under this order serves every row exactly once.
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
    search = _search_clause(q, filter_params)
    if search:
        filters += " AND " + search

    # Parked platforms (config.DISABLED_PLATFORMS) are hidden from every feed view, so a
    # row left behind by an old sweep can never resurface in the UI. The clause is part of
    # `filters`, which both branches below share: the single-platform branch then simply
    # returns [] for a parked platform, and the mixed feed never ranks one of them.
    excluded = _normalise_platform_filter(exclude_platforms)
    if excluded:
        filters += f" AND platform NOT IN ({','.join('?' * len(excluded))})"
        filter_params.extend(excluded)

    # §T82: the watchlist is a clause of the SAME WHERE, so it composes with brand,
    # platform, days and search instead of filtering the loaded page. Both branches
    # below splat it inside `FROM listings l{...}`, so it names the column as `l.item_key`.
    watch_clause = _watchlist_clause(watchlist_only, "l")
    if watch_clause:
        filters += " AND " + watch_clause

    # §T93: the order of the window. `None` / `brand-roundrobin` keeps §T17/§T23 exactly as
    # they were (rank first, then recency, then id) — byte for byte, because a sort parameter
    # must not change the feed it was not asked about. Any other key **is** the order:
    #
    #   ORDER BY <sort columns>, id DESC
    #
    # over the whole filtered window, before `LIMIT`/`OFFSET`. That is what the report asked
    # for — *"it seems to sort within in shown listings page and not overall"* — and it is the
    # only way the globally cheapest row can lead from page 1.
    #
    # **What §T17/§T23 still do under a sort: page *composition*.** The rank columns stay in
    # the subquery and the per-platform cap stays a `WHERE` on them, so a loud platform still
    # cannot fill a page (the platform view ranks per *brand* the same way). The rank is simply
    # no longer an `ORDER BY` key, because a rank-first order would put an expensive rank-1 row
    # above the cheapest row of the window — the defect, one level down. Stated as the
    # trade-off it is: with a sort key, a page holds each platform's/brand's best rows *under
    # that key* rather than its newest, which is exactly what sorting means.
    try:
        active_sort = normalise_feed_sort(sort)
    except ValueError:
        active_sort = None  # a caller that bypassed the route gets the default, never an error
    # The sort's own columns (`id DESC` included), or `None` for the default composition.
    sort_tail = _sort_clause(active_sort) or None
    sort_columns = sort_tail[len(", "):] if sort_tail else None

    # §T124: the seen flag, as a JOIN and a projected column. Empty strings for every other
    # order, so their SQL is unchanged — `unseen-first` is the only key that reads it, and the
    # helper returns the pair together so the join and the column cannot drift apart. The join
    # goes **inside** the ranking subquery (ahead of `filters`, so `l.item_key` is in scope)
    # and the flag is projected there, because the outer `ORDER BY` reads the subquery's
    # columns and a joined column would not be in scope outside it.
    viewed_join, viewed_flag = _viewed_projection(active_sort)

    # Default: the composition, unchanged (§T17/§T23). A sort key: the key IS the order over
    # the whole filtered window; the rank column and the cap keep deciding *which* rows are in
    # the window, never where they come in it.
    brand_order = (
        "ORDER BY " + sort_columns if sort_columns
        else "ORDER BY _brand_rank ASC, first_seen_at DESC, id DESC"
    )
    platform_order = (
        "ORDER BY " + sort_columns if sort_columns
        else "ORDER BY _platform_rank ASC, first_seen_at DESC, id DESC"
    )

    with get_connection() as conn:
        if platform:
            # A single-platform view shows one platform, so the *brands* take the place
            # the platforms hold in the fairness argument below (§T23).
            #
            # `first_seen_at` is scan-batch time and one target is one burst (Mercari's
            # Yohji target wrote 100 rows in 35 s on 2026-10-20). A plain
            # `ORDER BY first_seen_at DESC` page is therefore 2 brands out of 51: that is
            # the "mercari only shows yohji" report. Rank each brand the same way the
            # mixed feed ranks each platform -- rank 1 of every brand, then rank 2, ... --
            # so page 1 holds all 51 mercari brands and the loudest holds 12 of 600
            # (measured on the live DB 2026-10-29), instead of 100 of 120.
            #
            # `_brand_rank` plus recency plus id is a total order, so `OFFSET` still walks
            # every row exactly once and no row can appear on two pages. The tail pages
            # necessarily hold the deepest ranks of the biggest brands (mercari's last
            # page is 230/571 Yohji); that leftover split is unavoidable while every row
            # is served exactly once, and it is why page 1 is the page that matters.
            rows = conn.execute(
                f"""SELECT * FROM (
                        SELECT l.*, ROW_NUMBER() OVER (
                            PARTITION BY l.brand_name
                            ORDER BY l.first_seen_at DESC, l.id DESC
                        ) AS _brand_rank{viewed_flag}
                        FROM listings l{viewed_join}{filters}
                    )
                    {brand_order}
                    LIMIT ? OFFSET ?""",
                filter_params + [limit, max(0, offset)],
            ).fetchall()
            return [_served_row(r, ("_brand_rank",)) for r in rows]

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
        #
        # §T93: the cap is a **selection** rule ("which rows exist in this window"), so with a
        # sort key it is lifted entirely (`sort_columns` truthy). Leaving it on would delete
        # every platform row past the cap *before* the sort ran — the globally cheapest row of
        # a loud platform could be rank 900 and simply not in the window, which is the same
        # class of bug the card removes. The quiet platform is not starved by that: the cap's
        # job (a loud platform filling the page) is done by the sort itself, which interleaves
        # platforms on every key it can order by. `per_platform_limit=0` means "uncapped" and
        # still does; the default composition keeps its cap exactly as before.
        per_platform = per_platform_limit
        if per_platform is None:
            per_platform = max(10, limit // 4)
        if sort_columns:
            per_platform = 0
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
                    ) AS _platform_rank{viewed_flag}
                    FROM listings l{viewed_join}{filters}
                ) {cap_clause}
                {platform_order}
                LIMIT ? OFFSET ?""",
            params,
        ).fetchall()
        return [_served_row(r, ("_platform_rank",)) for r in rows]


def _brand_clause(column: str, value: str, params: List[Any]) -> str:
    """The brand predicate for one filter value; appends its parameters (§T48).

    A brand filter is a *contains* match (§T40: "Yohji" finds "Yohji Yamamoto
    POUR HOMME"), and `UNRESOLVED_BRAND` is matched exactly as well as by
    contains. The fold is half of why the 2026-11-11 report stops here: rows
    written before §T48 are filed under a card spelling ("commedesgarcons",
    "コムデギャルソン") that the catalogue lacks, so the feed entry that shows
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


def feed_window_age(exclude_platforms: Optional[Iterable[str]] = None) -> Dict[str, Any]:
    """How old the retained inventory actually is, so the UI can stop promising 30 days (§T59).

    The `Last 30 days` / `All time` toggle is a real filter (measured: on a copy of the
    live table with 5,867 rows backdated to 2026-09-01 the two modes answered 46,356
    and 52,223), but while the whole table is younger than 30 days the two modes are
    *necessarily* identical, and a user clicking between them sees nothing move and
    concludes the button is broken. The honest answer is a number, not a code change:

    - `total` — every retained row (the parked platforms excluded, like the feed);
    - `within_30_days` — how many of those are inside the toggle's 30-day window;
    - `oldest_first_seen_at` / `newest_first_seen_at` — the brackets of that data;
    - `span_days` — how many days of data there are, i.e. the widest window that can
      differ from a narrower one;
    - `source` — `"listings"`, or `"unavailable"` with `total: 0` when the table cannot
      be read. A caller then says *nothing* rather than inventing an age; an empty feed
      and an unreadable one both count as 0 here, which is why `source` exists.

    Read-only: two aggregate reads, no schema change, no write.
    """
    excluded = _normalise_platform_filter(exclude_platforms)
    where = " WHERE 1=1"
    params: List[Any] = []
    if excluded:
        where += f" AND platform NOT IN ({','.join('?' * len(excluded))})"
        params.extend(excluded)
    try:
        with get_connection() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS n,"
                " MIN(first_seen_at) AS oldest,"
                " MAX(first_seen_at) AS newest,"
                " SUM(CASE WHEN first_seen_at >= datetime('now', '-30 days')"
                "     THEN 1 ELSE 0 END) AS recent"
                f" FROM listings{where}",
                params,
            ).fetchone()
            span = conn.execute(
                "SELECT julianday(?) - julianday(?) AS days",
                (row["newest"], row["oldest"]),
            ).fetchone() if row["oldest"] and row["newest"] else None
    except Exception as exc:  # a missing table must degrade, never break the count route
        return {"total": 0, "within_30_days": 0, "oldest_first_seen_at": None,
                "newest_first_seen_at": None, "span_days": None,
                "source": "unavailable", "error": str(exc)}
    span_days = span["days"] if span and span["days"] is not None else None
    return {
        "total": int(row["n"] or 0),
        "within_30_days": int(row["recent"] or 0),
        "oldest_first_seen_at": row["oldest"],
        "newest_first_seen_at": row["newest"],
        "span_days": None if span_days is None else round(float(span_days), 2),
        "source": "listings",
    }


def count_feed_window(brand: Optional[str] = None, platform: Optional[str] = None,
                      days: Optional[int] = None,
                      exclude_platforms: Optional[Iterable[str]] = None,
                      q: Optional[str] = None,
                      watchlist_only: bool = False) -> Dict[str, Any]:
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

    `q` is §T83's search. It is a clause of the same WHERE, so **every** number here is
    search-scoped: `total` becomes the number of matches, which is what makes a narrow
    search read `Page 1 of 1` instead of `Page 1 of 12`. That is the whole point of the
    card -- the pager's denominator is the matches, not the rows in the window. The
    `data` block on the route (`feed_window_age`) stays deliberately *un*scoped: it
    answers "how much history exists", which a search term does not change.
    """
    # Same rows get_recent_listings() counts, minus the platform clause: brand, days,
    # search and the parked-platform exclusion. The platform filter is applied to `total`
    # alone, below -- never to the GROUP BY.
    filters = " WHERE 1=1"
    params: List[Any] = []
    if days:
        filters += " AND first_seen_at >= datetime('now', '-' || ? || ' days')"
        params.append(days)
    if brand:
        filters += " AND " + _brand_clause("brand_name", brand, params)
    search = _search_clause(q, params)
    if search:
        filters += " AND " + search
    excluded = _normalise_platform_filter(exclude_platforms)
    if excluded:
        filters += f" AND platform NOT IN ({','.join('?' * len(excluded))})"
        params.extend(excluded)
    # §T82: the same clause `get_recent_listings()` appends, so the pager's denominator is
    # the number of saved rows the feed would serve -- and with a platform selected,
    # `by_platform` still answers per platform, only narrower. This query is
    # `FROM listings{filters}` with no alias, so the predicate names the table itself.
    watch_clause = _watchlist_clause(watchlist_only, "listings")
    if watch_clause:
        filters += " AND " + watch_clause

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


def delete_app_setting(key: str) -> bool:
    """Remove one setting row; returns whether a row existed.

    This is how "revert to the .env default" is expressed (§T66): with the row gone,
    `settings.resolve()` falls through to the `config.py` value, the same way §T12's
    notifier credentials hand a field back to the environment when cleared.
    """
    _ensure_app_settings_table()
    with get_connection() as conn:
        cursor = conn.execute("DELETE FROM app_settings WHERE key = ?", (key,))
    return cursor.rowcount > 0


def apply_retention(listing_days: Optional[int] = None,
                    scan_run_days: Optional[int] = None,
                    notifier_log_days: Optional[int] = None) -> Dict[str, int]:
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
    - `notifier_log_days` -> `config.NOTIFIER_LOG_RETENTION_DAYS` (90 by default,
      §T18). **`0` means keep every record forever** and is passed through as such,
      never clamped to 1: for this one window 0 is a value (and the consequence —
      the dedupe key never re-arms — is documented in `config.py`). The window is a
      parameter since §T66 so a stored override resolved at call time reaches the
      DELETE; `retention.run_retention_cleanup()` is the only caller that omits it.

    Order matters. `listings` goes first so its FK (`price_history.item_key ...
    ON DELETE CASCADE`) takes each pruned listing's price rows with it; the orphan
    sweeps afterwards catch rows inserted while `PRAGMA foreign_keys` was off -- the
    live DB on 2026-10-28 still had 7 such `price_history` rows. `viewed_items` has
    no FK at all, so without the sweep every prune leaves a viewed-flag behind that
    the UI still counts (`/api/items/viewed` returns the whole table).
    """
    listing_days = LISTING_RETENTION_DAYS if listing_days is None else listing_days
    scan_run_days = SCAN_RUN_RETENTION_DAYS if scan_run_days is None else scan_run_days
    if notifier_log_days is None:
        notifier_log_days = NOTIFIER_LOG_RETENTION_DAYS

    removed = {
        "listings": 0,
        "price_history": 0,
        "viewed_items": 0,
        "scan_runs": 0,
        "notifier_log": 0,
    }
    with get_connection() as conn:
        removed["listings"] = conn.execute(
            "DELETE " + _LISTINGS_AGED_SQL, (listing_days,)
        ).rowcount
        removed["price_history"] = conn.execute(
            "DELETE " + _PRICE_ORPHANS_SQL
        ).rowcount
        removed["viewed_items"] = conn.execute(
            "DELETE " + _VIEWED_ORPHANS_SQL
        ).rowcount
        removed["scan_runs"] = conn.execute(
            "DELETE " + _SCAN_RUNS_AGED_SQL, (scan_run_days,)
        ).rowcount
    # §T18: the dispatch log grows one row per rule × channel per notified item, so it
    # needs the same ceiling as everything else. Pruning also re-arms dedupe for those
    # items, which is exactly what a dedupe window means.
    removed["notifier_log"] = _purge_notifier_log(notifier_log_days)
    return removed


# The predicates `apply_retention()` deletes by, written once. The DELETE below and
# `retention_counts()`'s COUNT read the same constants, so the Options page's impact
# preview (§T66) cannot drift from what a prune actually removes — the preview is the
# prune with the verb changed, not a second query that happens to agree today.
_LISTINGS_AGED_SQL = "FROM listings WHERE first_seen_at < datetime('now', '-' || ? || ' days')"
_SCAN_RUNS_AGED_SQL = "FROM scan_runs WHERE started_at < datetime('now', '-' || ? || ' days')"
_NOTIFIER_LOG_AGED_SQL = "FROM notifier_log WHERE created_at < datetime('now', ?)"
_PRICE_ORPHANS_SQL = "FROM price_history WHERE item_key NOT IN (SELECT item_key FROM listings)"
_VIEWED_ORPHANS_SQL = "FROM viewed_items WHERE item_key NOT IN (SELECT item_key FROM listings)"
# Listings whose `item_key` sits on more than one platform: `item_key` is UNIQUE today,
# so this is 0, but a count of rows and a rowcount of deleted rows would disagree by
# exactly this number if the constraint ever went away.
_DUPLICATE_LISTINGS_SQL = (
    "FROM listings WHERE item_key IN"
    " (SELECT item_key FROM listings GROUP BY item_key HAVING COUNT(*) > 1)"
)


def retention_counts(
    listing_days: Optional[int] = None,
    scan_run_days: Optional[int] = None,
    notifier_log_days: Optional[int] = None,
) -> Dict[str, int]:
    """How many rows a prune would delete for these windows. **Reads only.**

    Same keys, order and predicates as `apply_retention()` (`compacted` is not a row
    count and is not reported), so a caller can show a user the impact before they
    commit to it. `notifier_log_days=0` means "keep forever" and counts 0, matching
    the prune. `duplicates` is the one key `apply_retention()` does not have: see
    `_DUPLICATE_LISTINGS_SQL`.
    """
    listing_days = LISTING_RETENTION_DAYS if listing_days is None else listing_days
    scan_run_days = SCAN_RUN_RETENTION_DAYS if scan_run_days is None else scan_run_days
    if notifier_log_days is None:
        notifier_log_days = NOTIFIER_LOG_RETENTION_DAYS
    days = int(notifier_log_days or 0)

    counts = {
        "listings": 0,
        "price_history": 0,
        "viewed_items": 0,
        "scan_runs": 0,
        "notifier_log": 0,
        "duplicates": 0,
    }
    with get_connection() as conn:
        counts["listings"] = conn.execute(
            f"SELECT COUNT(*) {_LISTINGS_AGED_SQL}", (listing_days,)
        ).fetchone()[0]
        counts["price_history"] = conn.execute(
            f"SELECT COUNT(*) {_PRICE_ORPHANS_SQL}"
        ).fetchone()[0]
        counts["viewed_items"] = conn.execute(
            f"SELECT COUNT(*) {_VIEWED_ORPHANS_SQL}"
        ).fetchone()[0]
        counts["scan_runs"] = conn.execute(
            f"SELECT COUNT(*) {_SCAN_RUNS_AGED_SQL}", (scan_run_days,)
        ).fetchone()[0]
        counts["duplicates"] = conn.execute(
            f"SELECT COUNT(*) {_DUPLICATE_LISTINGS_SQL}"
        ).fetchone()[0]
    if days > 0:
        _ensure_notifier_tables()
        with get_connection() as conn:
            counts["notifier_log"] = conn.execute(
                f"SELECT COUNT(*) {_NOTIFIER_LOG_AGED_SQL}", (f"-{days} days",)
            ).fetchone()[0]
    return {key: int(value) for key, value in counts.items()}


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

def record_scan_start(platform: str = "all", sweep_id: Optional[int] = None,
                      kind: Optional[str] = None) -> int:
    """Open a `scan_runs` row; `sweep_id` links a per-platform row to its sweep (§T30).

    A sweep row has `sweep_id IS NULL`; every platform row of that sweep points at it,
    so "what did this sweep actually do, per store" is `WHERE sweep_id = ?` instead of
    a guess from timestamps. The default keeps every pre-§T30 call site unchanged.

    `kind` is `incremental` or `full` (§T78). It is written on the top-level sweep row
    only -- the daemon passes it, `run_scan()`'s call sites keep their default -- and
    is what lets the card *prove* which cadence ran (`SELECT kind FROM scan_runs`).
    """
    with get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO scan_runs (platform, status, sweep_id, kind) "
            "VALUES (?, 'running', ?, ?) RETURNING id",
            (platform, sweep_id, kind),
        )
        return cur.fetchone()[0]


def last_finished_sweep() -> Optional[Dict[str, Any]]:
    """The last top-level sweep that finished, or `None` when none ever has (§T78).

    "Finished" is a non-'running' top-level row (`sweep_id IS NULL`), and the moment is
    `completed_at`, falling back to `started_at` for a row a reaper closed without one.
    This is the anchor the daemon's interval is measured from -- not the boot clock --
    so a container that restarts more often than the interval still scans
    (`scan_schedule.next_due_at`).

    Only rows from *this* cadence count: a sweep with no recorded `kind` predates
    §T78, and the old wall-clock daemon's rows must not make the new interval look
    already satisfied by a 09:00 sweep from days ago... they still anchor the first
    wait, which is the honest behaviour -- the last real sweep really was that long
    ago. The return is the row as a dict so a caller can log it.
    """
    with get_connection() as conn:
        row = conn.execute(
            """SELECT id, started_at, completed_at, kind, status
               FROM scan_runs
               WHERE sweep_id IS NULL AND status != 'running'
               ORDER BY COALESCE(completed_at, started_at) DESC, id DESC
               LIMIT 1"""
        ).fetchone()
    return dict(row) if row else None


def recent_sweep_kinds(limit: int = 200) -> List[Optional[str]]:
    """The last `limit` finished top-level sweeps' `kind`s, **oldest first** (§T78).

    The daemon's full-resweep cadence is a count of sweeps since the last full one
    (`scan_schedule.sweeps_since_full_resweep`), so it is read back from here instead
    of held in the process: a restart must not reset the count. `None` (a row from
    before the column existed) is reported as-is and counts as "not full".
    """
    with get_connection() as conn:
        rows = conn.execute(
            """SELECT kind FROM scan_runs
               WHERE sweep_id IS NULL AND status != 'running'
               ORDER BY COALESCE(completed_at, started_at) DESC, id DESC
               LIMIT ?""",
            (max(1, int(limit)),),
        ).fetchall()
    return [row["kind"] for row in reversed(rows)]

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


# §T68 -- "when did the last pull finish?" is a question the table has always been able
# to answer (`scan_runs.completed_at`) and that nothing ever asked. The header showed a
# time derived from a *browser* clock and, worse, parsed the stored naive-UTC text as
# local time, so it was plausibly wrong by the UTC offset.
#
# The threshold was chosen when the daemon was a once-a-day 09:00 sweep: a full sweep has
# been measured at up to ~2 h (`[budget]` lines, §T30), so 26 h = the daily cadence plus
# the sweep ceiling, and a 24 h threshold would have flagged a healthy daemon every day
# (the same "always red, so never read" failure the coverage strip avoids). §T78 replaced
# the daily cadence with an interval (default 6 h), so 26 h is now a *deliberately
# conservative* ceiling: a healthy daemon never reaches it, and a stopped one is still
# flagged rather than hidden. It is not tightened to the interval on purpose -- a slow
# full resweep (§T78 runs one every 7 days) must not look like a dead daemon.
LAST_PULL_STALE_AFTER_SECONDS = 26 * 3600


def _seconds_since(stamp: Optional[str], now: Optional[datetime] = None) -> Optional[int]:
    """Seconds between a stored naive-UTC stamp and `now` (UTC), or `None`.

    The stored format is `'YYYY-MM-DD HH:MM:SS'` with **no** offset (§T26), so a bare
    `datetime.fromisoformat()` yields a *naive* value that must be tagged UTC before it is
    subtracted from an aware clock. Skipping that tag is exactly how "2 hours ago" becomes
    "10 hours ago" on this box (UTC+08:00) — a plausible, wrong number.
    """
    text = (stamp or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    reference = now or datetime.now(UTC)
    return max(0, int((reference - parsed).total_seconds()))


def get_last_pull(now: Optional[datetime] = None) -> Dict[str, Any]:
    """When the most recent **finished** pull ended, globally and per platform (§T68).

    `scan_runs` has recorded this since §T29; the feed never showed it, and the number it
    did show came from the browser. This is the server's own answer, so the UI cannot
    invent one:

    - `global` is the newest run with `completed_at` set and `sweep_id IS NULL` — a
      top-level pull (a full sweep, or a `--platform` run). A per-platform child row of a
      sweep is a *slice* of a pull and finishes before the sweep does, so it must not be
      reported as "the last pull"; it is what `by_platform` is for.
    - `by_platform` is the newest finished row per platform, child row included, because
      "when did Mercari last finish" is exactly its own row's `completed_at`.
    - `server_now` travels with the age so the client can advance the clock from the
      **server's** reading instead of trusting a browser whose clock may be days off.
    - `stale` is decided here (`LAST_PULL_STALE_AFTER_SECONDS`) rather than in the UI, so
      a second client cannot pick a different threshold and disagree about the same row.

    A `running` row is not a finished pull and is skipped by construction (`completed_at`
    is NULL until `record_scan_end()` writes it), so a scan that is in flight today still
    reports yesterday's completion — which is what "when did the last pull finish" means.
    """
    reference = now or datetime.now(UTC)
    server_now = reference.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")

    def describe(row: Any) -> Dict[str, Any]:
        completed = (row["completed_at"] or "").strip()
        age = _seconds_since(completed, reference)
        return {
            "finished_at": completed,
            "started_at": (row["started_at"] or "").strip() or None,
            "platform": (row["platform"] or "").strip() or None,
            "status": (row["status"] or "").strip() or None,
            "total_found": row["total_found"] or 0,
            "new_items": row["new_items"] or 0,
            # `None` rather than 0 when the stamp could not be read: "we do not know how
            # old this is" and "it finished just now" are different claims.
            "age_seconds": age,
            "stale": (age is not None and age > LAST_PULL_STALE_AFTER_SECONDS),
        }

    payload: Dict[str, Any] = {
        "server_now": server_now,
        "source": "scan_runs",
        "stale_after_seconds": LAST_PULL_STALE_AFTER_SECONDS,
        "global": None,
        "by_platform": {},
    }

    try:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT platform, started_at, completed_at, status,
                       total_found, new_items, sweep_id
                FROM scan_runs
                WHERE completed_at IS NOT NULL AND TRIM(COALESCE(completed_at, '')) <> ''
                ORDER BY completed_at DESC, id DESC
                """
            ).fetchall()
    except Exception as exc:  # a missing table must not take /api/scan/status down
        payload["source"] = "unavailable"
        payload["error"] = str(exc)
        return payload

    by_platform: Dict[str, Dict[str, Any]] = {}
    top_level: Optional[Dict[str, Any]] = None
    for row in rows:
        entry = describe(row)
        platform = entry["platform"]
        if platform and platform not in by_platform:
            by_platform[platform] = entry
        if top_level is None and row["sweep_id"] is None:
            top_level = entry

    # Fallback, stated rather than silent: if no top-level row ever finished (a DB whose
    # only surviving rows are pre-§T30, or a sweep the reaper closed but whose own
    # `record_scan_end` never ran), the newest finished row of any kind is still more
    # honest than "no pull has ever happened".
    payload["global"] = top_level or (rows and describe(rows[0])) or None
    payload["by_platform"] = by_platform
    return payload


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
            # §T59: the value retention actually resolved, so the feed UI can say when the
            # retained window is shorter than the `Last 30 days` button asks for
            # (`LISTING_RETENTION_DAYS=10` must not be presented as 30 days of data).
            # Reported, never enforced here: the window itself is `config`'s.
            "retention_days": LISTING_RETENTION_DAYS,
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
# The watchlist (§T82) — the saved listings, server-side and keyed by `item_key`
# ---------------------------------------------------------------------------
# These are the storage half; `watchlist.py` owns the per-item pass (what to fetch, when
# to notify, the removal rule) and `app.py` owns the routes. Everything here is total on a
# database that has never been migrated: `_ensure_watchlist_table()` is the "no such table"
# guard, the same pattern `_ensure_notifier_tables()` established, so a route or a daemon
# started against an old volume answers an empty list rather than a 500.


def _ensure_watchlist_table() -> None:
    """Create `watchlist` if this database predates it. Idempotent, cheap, never raises."""
    with get_connection() as conn:
        conn.execute(WATCHLIST_DDL)


def _watchlist_row(row: sqlite3.Row) -> Dict[str, Any]:
    """One stored watch as the API and the pass both read it (booleans as real booleans)."""
    data = dict(row)
    data["is_active"] = bool(data.get("is_active"))
    data["missed_checks"] = int(data.get("missed_checks") or 0)
    return data


def get_watchlist_rows(only_active: bool = True) -> List[Dict[str, Any]]:
    """Every saved item, newest save first (the API's order).

    `only_active=True` is what the rescan and the feed filter ask for; a removed watch is
    kept (`is_active = 0`) so the API can show *what* was removed and *when* it was last
    seen, instead of the item silently disappearing from the user's list.
    """
    _ensure_watchlist_table()
    where = " WHERE is_active = 1" if only_active else ""
    with get_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM watchlist{where} ORDER BY added_at DESC, id DESC"
        ).fetchall()
    return [_watchlist_row(row) for row in rows]


def get_watchlist_item_keys(only_active: bool = True) -> List[str]:
    """Just the keys — what the worker's `watched=` and the feed filter need."""
    return [row["item_key"] for row in get_watchlist_rows(only_active=only_active)]


def get_watchlist_row(item_key: str) -> Optional[Dict[str, Any]]:
    """One watch by `item_key`, or `None` when that item was never saved."""
    _ensure_watchlist_table()
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM watchlist WHERE item_key = ?", (item_key,)
        ).fetchone()
    return _watchlist_row(row) if row else None


def get_listing(item_key: str) -> Optional[Dict[str, Any]]:
    """One stored listing by `item_key` (the event the dispatcher needs)."""
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM listings WHERE item_key = ?", (item_key,)).fetchone()
    return dict(row) if row else None


def get_listing_price(item_key: str) -> Optional[int]:
    """The stored price, or `None` when the row is gone."""
    row = get_listing(item_key)
    if not row or row.get("price") is None:
        return None
    return int(row["price"])


def add_to_watchlist(item_key: str, platform: Optional[str] = None) -> Dict[str, Any]:
    """Save an item. Idempotent: saving twice does not duplicate or re-date the row.

    `platform` falls back to the stored listing's own platform, so a caller that only has
    an `item_key` (the API route) does not have to look one up twice. `last_price` is
    seeded from the listing **at save time**, which is what the first rescan compares
    against --- without it the first pass would have to guess whether a price "changed".
    On conflict the row is re-activated and its miss run cleared, but `last_price` is kept:
    a re-save is not a reason to forget what the item last cost.
    """
    _ensure_watchlist_table()
    key = str(item_key or "").strip()
    if not key:
        raise ValueError("item_key is required")
    now = _utc_stamp()
    with get_connection() as conn:
        listing = conn.execute(
            "SELECT platform, price FROM listings WHERE item_key = ?", (key,)
        ).fetchone()
        resolved_platform = str(platform or (listing["platform"] if listing else "") or "").strip()
        price = listing["price"] if listing else None
        conn.execute(
            """
            INSERT INTO watchlist (item_key, platform, added_at, last_price, last_seen_at, is_active)
            VALUES (?, ?, ?, ?, ?, 1)
            ON CONFLICT(item_key) DO UPDATE SET
                platform = CASE WHEN excluded.platform != '' THEN excluded.platform ELSE platform END,
                is_active = 1,
                missed_checks = 0,
                last_price = COALESCE(watchlist.last_price, excluded.last_price)
            """,
            (key, resolved_platform, now, price, now),
        )
    return get_watchlist_row(key) or {
        "item_key": key, "platform": resolved_platform, "is_active": True
    }


def remove_from_watchlist(item_key: str) -> bool:
    """Forget an item. A hard delete: "unsave" means the row is not the user's any more.

    Deliberately **not** `is_active = 0` (that is what a *detected removal* sets): the two
    are different facts, and a re-save after an unsave must not resurrect a removal's
    evidence. Returns whether a row existed, so a double-unsave can 404 honestly.
    """
    _ensure_watchlist_table()
    with get_connection() as conn:
        cursor = conn.execute("DELETE FROM watchlist WHERE item_key = ?", (str(item_key or ""),))
    return cursor.rowcount > 0


def toggle_watchlist(item_key: str, platform: Optional[str] = None) -> bool:
    """Save it if it is not saved, unsave it if it is. Returns the resulting state."""
    if get_watchlist_row(item_key):
        remove_from_watchlist(item_key)
        return False
    add_to_watchlist(item_key, platform=platform)
    return True


def due_watchlist_rows(limit: int) -> List[Dict[str, Any]]:
    """The watches one pass should check: active, oldest `last_checked_at` first.

    Never-checked rows sort first (`last_checked_at IS NULL`), which is what makes a newly
    saved item picked up on the **first** pass rather than after one interval. `limit` is
    the pass's rate limit (`watchlist.MAX_CHECKS_PER_PASS`) --- the watchlist can be large,
    so a pass is bounded and the remainder is the head of the next pass's queue.
    """
    _ensure_watchlist_table()
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM watchlist WHERE is_active = 1 "
            "ORDER BY (last_checked_at IS NOT NULL), last_checked_at ASC, id ASC LIMIT ?",
            (max(0, int(limit)),),
        ).fetchall()
    return [_watchlist_row(row) for row in rows]


def record_watchlist_check(item_key: str, *, price: Optional[int] = None,
                           found: bool = True) -> Dict[str, Any]:
    """Write one pass's verdict for one item and return the row afterwards.

    - **found** (`price` given): the item is still listed at that price. The miss run goes
      to 0, `last_seen_at` / `last_checked_at` are stamped, and `last_price` follows only
      when the price is real --- a page that rendered without a price is not a free item.
    - **missing** (`found=False`): `missed_checks` increments and `last_checked_at` moves.
      **`last_seen_at` does not**, which is what keeps "last seen 3 days ago" true: the
      pass *looked*, it did not see the item.
    """
    now = _utc_stamp()
    with get_connection() as conn:
        if found:
            conn.execute(
                "UPDATE watchlist SET last_checked_at = ?, last_seen_at = ?, "
                "last_price = COALESCE(?, last_price), missed_checks = 0 WHERE item_key = ?",
                (now, now, price, str(item_key)),
            )
        else:
            conn.execute(
                "UPDATE watchlist SET last_checked_at = ?, "
                "missed_checks = missed_checks + 1 WHERE item_key = ?",
                (now, str(item_key)),
            )
    return get_watchlist_row(item_key) or {}


def deactivate_watchlist_item(item_key: str) -> bool:
    """Mark a saved item as gone (`is_active = 0`) once the removal rule has fired."""
    _ensure_watchlist_table()
    with get_connection() as conn:
        cursor = conn.execute(
            "UPDATE watchlist SET is_active = 0 WHERE item_key = ?", (str(item_key),)
        )
    return cursor.rowcount > 0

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
# Older than this and the number is reported `stale`, and the UI's badge goes amber -> red.
#
# **§T123: 6 h -> 10 h, and this is ONE OF THREE constants that must be the same number.** The
# owner, 2026-12-03: *"b1, a) set both to 10 then"*. The other two are the client's:
# `FX_AGING_WITHIN_SECONDS` (`src/utils/fxFreshness.ts`, the display) and
# `RATE_STALE_AFTER_SECONDS` (`src/utils/exchangeRate.ts`, the re-fetch trigger). Moving this one
# alone would make the API say `stale: false` while the badge was red -- the reported bug with the
# sign flipped. `tests/test_fx_rate_freshness.py` reads all three and fails if they disagree.
FX_STALE_AFTER_SECONDS = 10 * 60 * 60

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


# Every target the app can display prices in (TASKS.md §T126). **`JPY` is not here** — it is the
# base, the currency prices are *stored* in, so there is no JPY -> JPY rate to fetch (§T113 made the
# same point about the target setting's option list).
#
# **This is a copy of `TARGET_CURRENCY_OPTIONS` (`src/utils/currencyPairs.ts`), and that is a
# deliberate duplication with a test against it.** The two trees share no module (`docker build
# --target test` copies `python_app/` only; `--target check` copies `src/` only), so the list has to
# be written twice. `tests/test_fx_rate_all_targets.py::test_the_target_list_is_the_client_s_currency_list`
# parses the TypeScript list out of its real file and fails the day the two disagree — which is the
# failure mode §T126 measured: **four of seven** currencies answering `rate_known: false`, with no
# error anywhere, because the backend had never been told what the frontend offered.
FX_TARGET_CURRENCIES: Tuple[str, ...] = ("HKD", "USD", "EUR", "GBP", "CNY", "KRW", "TWD")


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


def update_exchange_rates(
    targets: Optional[Sequence[str]] = None,
) -> Dict[str, float]:
    """Fetch the live JPY payload **once** and store a rate for **every** target (TASKS.md §T126).

    **Why a separate function, and not a loop over `update_exchange_rate()`.** That function's
    docstring says it runs "on every pull", so calling it once per currency would turn one pull into
    **seven HTTP requests**. The provider's payload already carries all of them -- measured
    2026-12-08: **166 rates** in one `latest/JPY` body -- and `parse_exchange_payload(payload,
    target)` already takes a target, so this is a LOOP over a payload **already in hand**: one
    request per sweep, seven writes. That is the whole economy of the card.

    `update_exchange_rate(target)` is deliberately left **untouched**: §T123's refresh control sends
    `force_refresh=true`, which calls it for the ONE currency the user asked about, and making that
    path write six extra rows would be a click the user did not make.
    `tests/test_fx_rate_all_targets.py::test_the_single_currency_pull_is_unchanged` pins that.

    **Failure behaviour, per target, stated rather than hidden** (§T57 acceptance (e), carried to
    seven rows):

      * the source is unreachable -> every stored rate, its `updated_at` and its `source` stay
        exactly as they were, each one's `_error` records why, and the last known good number is
        returned for each;
      * the source answers but carries no believable rate for one target -> the other targets are
        still stored (a payload missing one key must not cost the other six a sweep), and that one
        target keeps its last number with its own reason recorded;
      * nothing has ever been stored for a target -> the labelled `FX_FALLBACK_JPY_HKD_RATE` is
        returned **only for HKD** (the constant is an HKD-shaped number) and `get_exchange_rate_status()`
        reports `source: "fallback"` / `rate_known: False` for every one of them, so the UI can say
        so instead of presenting a guess as a market rate.

    The return value is `{target: rate}` — the number to *use*, not a success flag. Callers that
    need the provenance read `get_exchange_rate_status()`, which is the one place that owns it.

    `targets` is for tests and for a future caller that wants a subset; it defaults to
    `FX_TARGET_CURRENCIES`.
    """
    import urllib.request

    wanted_targets = [str(t).upper() for t in (targets or FX_TARGET_CURRENCIES)]
    # JPY is the base: there is no JPY -> JPY rate to fetch, so it is never a target.
    wanted_targets = [t for t in wanted_targets if t != "JPY"]

    fetch_error: Optional[str] = None
    payload: Any = None
    try:
        req = urllib.request.Request(
            "https://open.er-api.com/v6/latest/JPY", headers={"User-Agent": "Mozilla/5.0"}
        )
        with urllib.request.urlopen(req, timeout=4) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except Exception as exc:  # network, DNS, timeout, bad JSON -- all one answer
        fetch_error = f"{type(exc).__name__}: {exc}"

    results: Dict[str, float] = {}
    for target in wanted_targets:
        if fetch_error is not None:
            # The source never answered: record it per target (each pair's own row says why) and
            # keep whatever that pair last stored.
            try:
                record_exchange_rate_failure(target, fetch_error)
            except Exception:
                pass
            results[target] = _kept_rate_or_fallback(target)
            continue

        rate = parse_exchange_payload(payload, target)
        if rate is None:
            # The source answered but carried no believable number for THIS target. The other
            # targets are unaffected -- a missing key is one currency's problem, not the sweep's.
            reason = f"the source answered but carried no believable JPY->{target} rate"
            try:
                record_exchange_rate_failure(target, reason)
            except Exception:
                pass
            results[target] = _kept_rate_or_fallback(target)
            continue

        store_exchange_rate(target, rate, "open.er-api")
        results[target] = rate

    if fetch_error is not None:
        print(f"[FX] live rate unavailable, keeping the last known rates: {fetch_error}")
    else:
        stored = ", ".join(f"{t}={results[t]:.6f}" for t in wanted_targets)
        print(f"[FX] stored {len(wanted_targets)} pair(s) from one request: {stored}")
    return results


def _kept_rate_or_fallback(target: str) -> float:
    """The number to use when a target could not be refreshed: the stored one, else the constant.

    **One substitution, labelled.** An HKD-shaped constant substituted for EUR would be worse than
    useless, so the constant is returned only for HKD -- the pair it was written for (§T53). For
    every other target a `None` here means "no number", and `get_exchange_rate_status()` reports
    `rate_known: False` so the client substitutes the *right* per-currency constant itself, with the
    provenance attached. That is the one substitution §T126 *The trap* item 2 protects.
    """
    wanted = (target or "HKD").upper()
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

