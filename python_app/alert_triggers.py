"""The trigger ids the *producers* name, in one place (§T82).

`alerts/rules.TRIGGERS` is the vocabulary the matcher and the API expose. A producer —
`worker.py` for a sweep, `watchlist.py` for a saved item's own re-check — needs **one** id
out of it, and importing `alerts.rules` for the literal would drag the whole matcher into
every caller. This module is the thin, import-free home for the ids that cross a module
boundary, so a rename is a rename rather than a hunt.

Kept deliberately tiny: a value here is a fact about the wire (it is stored in
`notifier_rules.trigger` and echoed by `GET /api/notifier/rules`), and `alerts/rules.py`
asserts that every constant here is in its own `TRIGGERS` tuple, so the two cannot drift.
"""

#: §T82: a saved listing's own page could not see it for N consecutive passes.
TRIGGER_WATCHLIST_REMOVED = "watchlist_removed"

#: §T18 trigger 5, wired to the `watchlist` table by §T82 (it used `viewed_items`).
TRIGGER_WATCHLIST_PRICE_DROP = "watchlist_price_drop"