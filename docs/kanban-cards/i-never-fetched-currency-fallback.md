# Card I — FOUR of the seven convertible currencies had never been fetched, so the feed prices them in a hardcoded constant and says nothing

**STATUS:** CONSUMED BY T126

> **Corrected 2026-12-08 by §T126, which is the card this became.** The headline above used to read
> *"six of the seven convertible currencies have never been fetched"*. **It is four of seven**, and
> the difference is not a detail — it is the better description of the bug:
>
> | target | `source` | `rate_known` | `age_seconds` |
> | --- | --- | --- | --- |
> | HKD | `open.er-api` | true | 11044 |
> | **USD** | `open.er-api` | true | **~1198** ← fetched since this card was written |
> | **KRW** | `open.er-api` | true | **~1198** ← fetched since this card was written |
> | EUR | `fallback` | **false** | — |
> | GBP | `fallback` | **false** | — |
> | CNY | `fallback` | **false** | — |
> | TWD | `fallback` | **false** | — |
>
> USD and KRW were written by §T123's **per-currency refresh path** (`force_refresh=true` on
> `GET /api/exchange-rate`), which fetches whatever target it is asked for. So the store was
> populated by **whichever currencies a human happened to refresh** — the set was a **side effect of
> clicking, not a policy**, and it would drift. That is the real shape of this defect: not "six have
> never been fetched", but "the number of currencies that work is an accident, so nobody can tell
> how many are broken on any given day".
>
> The still-true half was the defect, and §T126 fixed it: `python_app/worker.py:805` called
> `update_exchange_rate("HKD")` — one currency, every sweep, forever — and `EUR`, `GBP`, `CNY` and
> `TWD` answered `rate_known: false`, so the feed priced them off `FALLBACK_RATES` (error up to
> **~13 % for CNY**) with no warning on the feed. §T126 makes the sweep write all seven off one
> request, and puts the caveat on the feed in words.

**PRE-ASSIGNED NUMBER:** `T126` — **already taken and merged; do not reuse this number.**

> ### INSTRUCTION TO THE KANBAN AGENT — DOUBLE-CHECK THIS CARD BEFORE MAKING IT
>
> **The owner's standing rule (2026-12-03):** *"make sure to tell kanban agent to double check card
> before making."* Every number below was measured on 2026-12-08 against `main` @ `6fa895f`. All of
> them are cheap to re-check, and the first one decides whether the card is needed at all:
>
> ```bash
> # 1. THE WHOLE CARD. If every currency answers `rate_known: true`, STOP: done, card is void.
> for c in HKD USD EUR GBP CNY KRW TWD; do printf '%s ' $c
>   curl -s "http://127.0.0.1:8080/api/exchange-rate?target=$c" \
>     | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["source"], d["rate_known"])'
> done
>
> # 2. the only currency the worker ever refreshes. If this loop is non-empty, part of the card is done.
> grep -n 'update_exchange_rate(' python_app/worker.py
>
> # 3. what the source actually carries (all seven, measured: 166 rates)
> curl -s 'https://open.er-api.com/v6/latest/JPY' | python3 -c \
>   'import json,sys; r=json.load(sys.stdin)["rates"]; print({k:r[k] for k in ["HKD","USD","EUR","GBP","CNY","KRW","TWD"]})'
> ```
>
> **Also confirm, before you cut a branch:**
> - **Is §T123 merged?** It shipped 2026-12-08 (`6fa895f`). This card is its *Out of scope* line, so
>   it **starts** from the state T123 left: three thresholds at 10 h, `classifyRateRefresh()` with a
>   `never-fetched` status, and `#btn-refresh-fx-rate` beside the menu's age line. Do **not** re-do
>   any of that. If §T123 is not on `main`, stop and read `python3 scripts/task-log.py --show T123`.
> - **Restart the stack before you measure.** A container built before `6fa895f` still holds the old
>   constant — measured: `docker exec fashion-dashboard python -c "import database;
>   print(database.FX_STALE_AFTER_SECONDS)"` printed **21600** on an image that predates the merge.
>   That is not a defect; it is a reminder that "the code says 36000" and "the server says 36000" are
>   two different facts, and this card has the same trap (see *The trap*, below).

**PRIORITY:** P2 — a price that is **13% wrong** with no warning on the screen the prices are on is
worse than the rate being red, but nothing is blocked by it.

**TASK TYPE:** FRONTEND + one backend constant + one backend behaviour. `GET /api/exchange-rate`
already accepts `force_refresh`; **no new endpoint.**

**FOLLOWS:** §T123 (this is its *Out of scope* line; it built `classifyRateRefresh()` and the
`never-fetched` status this card renders), §T57 (the age-versus-provenance split, and the rule that a
fallback is *labelled*), §T53 (the per-pair rate store and `FALLBACK_RATES`), §T113 (the currency
picker whose option list is the set this card fetches), §T95 (the precedent: an unconfigured channel
is a **feed banner**, not a tooltip), §T33 (a state is stated in words, not by colour alone).

---

## The report

There is no user report. This card exists because §T123's *Out of scope* named it, and its evidence
was re-measured on 2026-12-08 so the next agent does not have to take that line on trust.

## What is wrong, measured

### 1. Six of seven currencies have never been fetched — and the one that has, refreshes only itself

`curl -s 'http://127.0.0.1:8080/api/exchange-rate?target=<c>'` for every target, 2026-12-08:

| target | `source` | `rate_known` | `rate` | `error` |
| --- | --- | --- | --- | --- |
| **HKD** | `open.er-api` | **true** | 0.048854 | — |
| USD | `fallback` | **false** | `null` | `no rate has been stored yet` |
| EUR | `fallback` | **false** | `null` | `no rate has been stored yet` |
| GBP | `fallback` | **false** | `null` | `no rate has been stored yet` |
| CNY | `fallback` | **false** | `null` | `no rate has been stored yet` |
| KRW | `fallback` | **false** | `null` | `no rate has been stored yet` |
| TWD | `fallback` | **false** | `null` | `no rate has been stored yet` |

**Six of the seven.** The cause is one line — `python_app/worker.py:805`:

```python
live_fx = update_exchange_rate("HKD")
```

`update_exchange_rate(target)` has taken a `target` since §T57 and the store keeps **one row per
pair** (`fx_key()`); the worker simply passes one currency, on every sweep, forever. So the number is
only ever asked for in the pair the app started with, while `TARGET_CURRENCY_OPTIONS` offers **seven**
(`src/utils/currencyPairs.ts:70`) minus the base.

### 2. The source has all seven — so this is not "the provider has no rate", it is "nobody asked"

`curl -s 'https://open.er-api.com/v6/latest/JPY'`, 2026-12-08 — **166 rates** in one payload:

```json
{"HKD": 0.048854, "USD": 0.006236, "EUR": 0.00574, "GBP": 0.004799,
 "CNY": 0.041607, "KRW": 8.185861, "TWD": 0.205568}
```

One request already carries every target, and `parse_exchange_payload(payload, target)`
(`python_app/database.py:3119`) reads exactly one key out of it. So the honest framing of the fix is
**one fetch, seven writes** — not seven fetches. (See *What to build* 2 for why that matters.)

### 3. The price on screen is the constant, with **no warning on the feed**

`formatCurrency()` (`src/utils/formatters.ts:17`) falls back **silently**:

```ts
const rate = Number.isFinite(exchangeRate) && exchangeRate > 0
  ? exchangeRate : FALLBACK_RATES[currency] ?? 1;      // <- the should-be-labelled constant, used anyway
```

Measured in Chromium against the built bundle, with `/api/exchange-rate` answering **today's real
fallback body** (`rate: null, rate_known: false, source: "fallback"`) and a ¥28,000 listing:

| what the browser can reach | price rendered for ¥28,000 | `#fx-rate-updated-at` | colour | warning on the feed? |
| --- | --- | --- | --- | --- |
| the public feed as well | **`$175`** — a real rate, silently rescued | `Updated now` | emerald | **no** |
| **not** the public feed (the self-hosted case) | **`$185`** — the constant, silently | `Rate never fetched — showing the built-in fallback` | rose | **no** |

`$185` is the shop's price to nobody: the live rate is `0.006236`, so ¥28,000 is **`$175`**. The
constant is `0.0066`. **5.84% high on USD**, and worse elsewhere:

| currency | `FALLBACK_RATES` | live 2026-12-08 | price error | ¥28,000 shown as |
| --- | --- | --- | --- | --- |
| HKD | 0.0515 | 0.048854 | **+5.42%** | HK$1,442 (real HK$1,368) |
| USD | 0.0066 | 0.006236 | **+5.84%** | $185 (real $175) |
| EUR | 0.0061 | 0.00574 | **+6.27%** | €171 (real €161) |
| GBP | 0.0052 | 0.004799 | **+8.36%** | £146 (real £134) |
| CNY | 0.047 | 0.041607 | **+12.96%** | CN¥1,316 (real CN¥1,165) |
| KRW | 9.1 | 8.185861 | **+11.17%** | ₩254,800 (real ₩229,204) |
| TWD | 0.21 | 0.205568 | **+2.16%** | NT$5,880 (real NT$5,756) |

**The two sentences that matter.** The person shopping in CNY is reading a price **13% high**, and
the only place the app says so is inside the burger menu. §T57 already forbids this in words — a
fallback "is always labelled, never presented as a market rate" — and on the feed it is not labelled.

### 4. A defect this card's investigation found: `FilterBar` takes three rate facts and renders none

`src/components/FilterBar.tsx` declares and destructures `rateSource` (`:210`, `:350`), `rateStale`
(`:212`, `:352`) and `rateError` (`:213`, `:353`) — and **uses none of them in the render body**
(`grep -n 'rateSource\|rateStale\|rateError' src/components/FilterBar.tsx | awk -F: '$1>353'` →
**0 lines**). They survived §T121's deletion of the badge that read them, and `App.tsx` still passes
all three (`:3680`, `:3682`, `:3683`). A prop with no reader is the §T112 defect class, and it is why
the feed is silent: the data needed to say *"this is not a market rate"* is **already in the
component**.

## The decision this card needs — FROM THE OWNER

Pick **one** for each. Each is a visible product choice, so it is the owner's and not the agent's
(§T113, §T121 and §T106 were each decided, not inferred).

**(a) Where does "this price is not a market rate" appear on the feed?**

1. **A dismissible banner above the feed**, beside §T95's `NotifierHealthBanner` — the precedent for
   exactly this shape: a state the user must know about, on the page they use, with a link to the
   control that fixes it. Names the currency and the reason.
2. **A marker on each converted price** (`$185†`) with one legend line.
3. **A line in the menu only** — today's state. **Not recommended:** it is the state that is wrong.

**(b) How are the never-fetched currencies actually fetched?**

1. **One request, seven writes** — the worker fetches `latest/JPY` **once** per sweep and stores
   every target in `TARGET_CURRENCY_OPTIONS`. Same HTTP cost as today, and §2 above proves the
   payload already holds all seven.
2. **One `update_exchange_rate()` per target** — seven HTTP calls per sweep.
3. **On demand only** — the server fetches a currency the first time it is picked.

**(c) What should a converted price show while its rate has never been fetched?**

1. **The amount plus (a)'s marker** — the number stays useful and the caveat sits beside it.
2. **`—` instead of a price** — honest, and it removes information the user can still use.
3. **The JPY price as well** (`¥28,000 / $185†`) — always useful, the densest change.

## What to build

1. **Record the owner's answers to (a), (b) and (c) in this card's status block** before writing
   code. They change the diff more than any other decision here.
2. **Backend, if (b) is 1 or 2.** Keep the reason next to the code — `update_exchange_rate()`'s own
   docstring says it runs "on every pull", so it must not turn one pull into seven requests without
   saying why. If (b) is 1, parse every target out of the payload **already in hand**, so a sweep
   still makes exactly one request; `parse_exchange_payload(payload, target)` already takes a target,
   so this is a loop, not a second fetch. **Leave `update_exchange_rate(target)` as it is** —
   `force_refresh=true` uses it and §T123's refresh control depends on it.
3. **Frontend, whichever of (a)/(c) is chosen.** The judgement already exists —
   `classifyRateRefresh()` in `src/utils/fxRefresh.ts` returns a **`never-fetched`** status with its
   own sentence, pinned by `src/utils/fxRateFreshness.test.ts` (§T123). Extend that module rather
   than writing a second rule; a second rule is how §T57 went wrong the first time.
4. **Delete the three dead props** from `FilterBar` (`rateSource`, `rateStale`, `rateError`) and the
   pass-through in `App.tsx` — **unless** (a) uses them, in which case say so and give them a reader
   *and* a test. Either way the diff must not leave a declared prop nobody renders.
5. **Keep `FALLBACK_RATES` as the last resort, labelled.** Do not delete it: §T22's rule is that a
   failed fetch is not an answer, and a labelled constant is what a static build has. The change is
   that its use becomes **visible**, not that it stops happening.

## The trap

**"Never fetched" and "the rate is old" are different facts about different numbers, and the fix for
one hides the other.** Three ways to finish this card and still be wrong:

- **Fetching the currencies and stopping there.** A *successful* fetch produces
  `source: "open.er-api"`, so the silence disappears — until the first sweep that fails, when a
  months-old rate renders as a market price again. Whatever (a) is must key on
  `rate_known === false` **or** a recorded error, not on whether today's fetch worked.
- **Printing the server's `rate` "so it is never null".** For a never-fetched currency it is
  **`null`** (measured — `database.py:3235` returns `FX_FALLBACK_JPY_HKD_RATE` for HKD only, `None`
  otherwise), while `formatCurrency()` needs a number. The constant is substituted **client-side** by
  `getCachedExchangeRate()`'s `return { rate: fallbackRate(pair.target), …, rateKnown: false }`
  (`src/utils/currencyPairs.ts:205`). A fix that adds a *second* substitution "so the number is never
  null" is a third place a rate can be invented. One is enough, and it already carries `rateKnown`.
- **(b) without (c).** Fetching on demand while the feed still prints the constant makes the flash of
  wrong price *shorter*, not absent — a speed-up presented as a fix.

## Tests this card must leave behind

Write them first and watch each fail (the §T43 rule):

- **the report's own fact**: with `rate_known: false`, the **feed** says the price is not a market
  rate (banner or marker per (a)); with `rate_known: true` it does not — **including when
  `stale: true`**, because an *old* rate is a different sentence and must not be folded into this one;
- **one fetch, seven writes** (if (b) 1): a single stubbed HTTP call refreshes **every**
  `TARGET_CURRENCY_OPTIONS` pair, and the stub is asserted to be called **once** — a count, not a
  shape;
- **never-fetched is not stale**: `classifyRateRefresh()`'s `never-fetched` sentence is used for
  `rate_known: false`, and `kept`/`offline` for a failed refresh. §T123's suite already pins the
  statuses; this card adds the feed-side rendering;
- **no dead props**: `FilterBar` either renders each rate prop or does not declare it (a source-level
  assertion, the shape `currencySetting.test.ts` already uses);
- `fxFreshness.test.ts`, `exchangeRate.test.ts`, `fxRateFreshness.test.ts` and
  `python_app/tests/test_fx_rate_freshness.py` stay green.

## Evidence to gather when it is made

- **Re-run the seven `curl`s and the one `latest/JPY`** from the day the card is made, and paste
  both. The `fallback` rows must be **gone** after (b) — that is the whole card — or the card says
  which target the source itself cannot answer for.
- **The two browser probes this card was written from**, re-run: the price rendered for ¥28,000 and
  what the **feed** says about it. The deciding number is that the ¥28,000 price equals the **live**
  conversion (`$175`, not `$185`), or that the feed says why it does not.
- A **network count** for (b) 1: one `run_scan()` sweep → **one** request to the feed, and **seven**
  rows in `app_settings` (`SELECT key FROM app_settings WHERE key LIKE 'jpy_hkd_rate%'`), not one.
- The gate counts: `docker build --target test` **must rise** by the new pytest cases (today
  **969 passed, 15 skipped**), and `docker build --target check` by the new frontend ones (today
  **2,675 checks / 31 suites**) — attribute every delta.
- `scripts/sync-showcase.sh --no-push --dry-run`: `src/App.tsx` and `python_app/database.py` are both
  **overlays** and must be re-cut; `src/components/FilterBar.tsx` is **not** in `OVERLAYS` — check
  whether it needs to be (`grep -n FilterBar scripts/sync-showcase.sh`).

## Out of scope

- **A rate provider other than `open.er-api.com`**, a fallback chain, or a retry policy — a different
  card, and none of it is needed to stop printing an unlabelled constant.
- **A rates page or rate history.** The store already has the number and the timestamp per pair.
- **Making `FALLBACK_RATES` more accurate.** A better guess is still a guess; the card is about
  saying so, not about guessing better.
- **The 10-hour freshness window and the refresh control.** §T123 shipped them; this card neither
  moves them nor adds a second one.
- **A request per currency on every page load.** Even (b) 3 fetches from the *server*, not the
  browser, and only for a currency the user chose.

## Closing report (required — the six headings, in this order)

`WHAT WAS WRONG` · `WHAT SOLVED IT` · `WHAT I SHOULD LEARN` · `CAN WE CLOSE THE CARD` ·
`WHAT I NEED FROM YOU TO CLOSE IT` · `DO WE NEED A FOLLOW-UP CARD`, then the three-sentence summary.
`python3 scripts/number-registry.py --check` fails a finished card without them
(`--closing-analysis T<n>` answers it for one card), and they belong in the **§4 entry**, not only in
the chat message.