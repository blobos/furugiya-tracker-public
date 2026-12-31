# Notifier — manual verification against the real channels

**What this is:** the half of notifier verification that **cannot be automated offline**.
`python_app/tests/test_notifier_e2e.py` (§T39) proves the dispatch path against a local stub
server: request counts, embed counts, `Retry-After` handling, key release. It cannot prove
that *your* Discord webhook / ntfy topic / Telegram chat accepts the message, because that
needs a real credential and a third party's uptime.

Run this once per channel after setting credentials, after any change to
`alerts/notifier.py` / `alerts/dispatch.py`, and whenever "the alerts stopped arriving".

- **Related:** `TASKS.md` §T12 (transports/settings), §T18 (rules + log), §T19 (Notifier
  tab), §T36 (batching + 429 retry), §T39 (the automated half).
- **Time:** ~10 minutes for all three channels.

---

## 0. Before you start

1. Start the stack and confirm it is healthy:

   ```bash
   docker compose up -d --build
   curl -s localhost:8080/api/stats | head -c 200
   ```

2. Confirm the three tables exist (a first boot creates them):

   ```bash
   docker compose exec -T dashboard python - <<'PY'
   import sqlite3
   db = sqlite3.connect("file:/app/data/tracker.db?mode=ro", uri=True)
   for name in ("notifier_rules", "notifier_log", "app_settings"):
       row = db.execute(
           "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", (name,)
       ).fetchone()
       print(name, "exists" if row[0] else "MISSING")
   PY
   ```

   Expected: `notifier_rules exists`, `notifier_log exists`, `app_settings exists`.
   A `MISSING` means the container has not run `init_db()` — restart it and re-run.

3. Note the current log size, so §4 can compare against a baseline:

   ```bash
   docker compose exec -T dashboard python - <<'PY'
   import sqlite3
   db = sqlite3.connect("file:/app/data/tracker.db?mode=ro", uri=True)
   print("rows before:", db.execute("SELECT count(*) FROM notifier_log").fetchone()[0])
   PY
   ```

---

## 1. Credentials

You need one of each, or skip the channel you do not have:

| Channel | What you need | Where to get it |
| --- | --- | --- |
| Discord | A webhook URL | Server settings → Integrations → Webhooks → *New Webhook* → **Copy Webhook URL** |
| ntfy | A topic name (or a full `https://ntfy.sh/<topic>` URL) | Pick a long, unguessable topic; nothing to create |
| Telegram | A bot token **and** a chat id | Message `@BotFather` → `/newbot`; then message your bot once and read `https://api.telegram.org/bot<TOKEN>/getUpdates` for `chat.id` |

Save them through the API — **never** paste a secret into `TASKS.md`, a commit, or a chat
log. `GET` masks every secret, so you can verify a save without reading the value back:

```bash
curl -s -X POST localhost:8080/api/notifier/settings \
  -H 'Content-Type: application/json' \
  -d '{"discord":{"webhook_url":"https://discord.com/api/webhooks/…"}}'
curl -s localhost:8080/api/notifier/settings      # expect "••••xxxx", never the token
```

Repeat with `{"ntfy":{"topic":"…"}}` and
`{"telegram":{"bot_token":"…","chat_id":"…"}}`. Each field reports
---

## 2. Channel by channel: send and confirm

### 2.1 Discord

1. Send a test message to the **saved** webhook:

   ```bash
   curl -s -X POST localhost:8080/api/notifier/test \
     -H 'Content-Type: application/json' -d '{"channel":"discord"}'
   ```

2. Expected body: `{"ok": true, "status": 204, "latency_ms": <int>, …}`.
3. Expected in Discord: a message titled `Mihara Yasuhiro — MERCARI` whose body starts
   `🧪 [TEST] Test alert …`.
4. **If `ok` is false, stop and read `error`** — that field carries Discord's own words
   (`Unknown Webhook`, `Invalid Webhook Token`, `Missing Permissions`). Do not continue until
   it is `ok: true`.

### 2.2 ntfy

1. Subscribe to the topic in the app, or open `https://ntfy.sh/<topic>` in a browser tab.
2. Send:

   ```bash
   curl -s -X POST localhost:8080/api/notifier/test \
     -H 'Content-Type: application/json' -d '{"channel":"ntfy"}'
   ```

3. Expected body: `{"ok": true, "status": 200, …}`.
4. Expected: the message appears in the app/tab within a couple of seconds.
5. ntfy answers **200**, not 204 — that is correct, and it is how you tell an ntfy row from a
   Discord row in `notifier_log` without reading `channel`.

### 2.3 Telegram

1. Send:

   ```bash
   curl -s -X POST localhost:8080/api/notifier/test \
     -H 'Content-Type: application/json' -d '{"channel":"telegram"}'
   ```

2. Expected body: `{"ok": true, "status": 200, …}`.
3. Expected: the message arrives in the chat the `chat_id` names.
4. Common failures, in Telegram's own words (`error`): `Unauthorized` (wrong token),
   `chat not found` (bot never messaged, or wrong `chat_id`), `Bad Request: can't parse
   entities` (a title with Markdown characters — the transport sends `parse_mode: Markdown`).

---

## 3. Prove the full path: a rule, a scan, a delivery

A `Test` proves the *credential*. This proves the *pipeline*: rules → dispatcher → batcher →
transport → log.

1. Enable one narrow rule — a single brand, so the scan cannot flood you:

   ```bash
   curl -s -X POST localhost:8080/api/notifier/rules \
     -H 'Content-Type: application/json' \
     -d '{"rules":[{"trigger":"new_brand_item","enabled":true,
                    "channels":["discord"],"knobs":{"brands":"Mihara Yasuhiro"}}]}'
   ```

2. Run a scan that should match something new:

   ```bash
   docker compose run --rm worker python worker.py --now --platform mercari --brand "Mihara Yasuhiro"
   ```

3. Watch the worker log for the batching line — **this is §T36 made visible**:

   ```
   [NOTIFY] 1 enabled rule(s): #1 new_brand_item
   [NOTIFY] Discord batches: up to 10 embed(s) per POST, up to 3 attempt(s) per POST (retry honours Retry-After, capped at 60s)
   …
   [NOTIFY] flushed 25 Discord alert(s) in 3 POST(s)
   ```

   `flushed N … in ceil(N/10) POST(s)` is the property the automated test pins. If the POST
   count equals `N`, `NOTIFIER_EMBEDS_PER_POST` is set to `1`.

4. Confirm in Discord that the messages arrived, then continue to §4.
`"source": "settings"` once saved, `"env"` if it came from `.env`.