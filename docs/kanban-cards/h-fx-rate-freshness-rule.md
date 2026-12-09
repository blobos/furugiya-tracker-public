# Card H — the rate badge calls a live rate "stale", and nothing the user clicks refreshes it

**STATUS:** CONSUMED BY T123 — shipped 2026-12-08. The card is `docs/tasks/T123.md`; read it with
`python3 scripts/task-log.py --show T123`. **This file is not moved** (its path is referenced from
`TASKS.md`), so this line is the pointer. Where this brief and §T123 disagree, §T123 wins: it was
measured later, and re-measuring found **one wrong line number here** — the two thresholds the
brief cites at `src/utils/fxFreshness.ts:2-3` are at `:9` and `:10`.

**PRE-ASSIGNED NUMBER:** T123 — allocated from `TASKS.md` §3 at the moment the branch was cut, as
this file asked. `python3 scripts/number-registry.py --check` was clean and
`git log --all --format=%s | grep -c '(T123)'` printed **0** before the branch existed. The owner's
instruction (2026-12-03) was *"for new card, don't give number, just write card"*. The Kanban agent
allocates the number per [`CONTRIBUTING.md`](../CONTRIBUTING.md) §10 at the moment the branch is cut,
and by then it must re-run the pre-flight itself.

> ### INSTRUCTION TO THE KANBAN AGENT — DOUBLE-CHECK THIS CARD BEFORE MAKING IT
>
> **The owner's words (2026-12-03):** *"make sure to tell kanban agent to double check card before
> making."*
>
> So before you cut a branch: **re-measure every number on this page against the tree you are actually
> on, and re-read §"The decision" with the owner.** This card was written on 2026-12-03 from a running
> dashboard on `main` @ `a851f14`; both facts it depends on are cheap to re-check and both could have
> moved:
>
> ```bash
> # 1. the THREE thresholds -- this is the whole card. If all three are already 36000 s, STOP: done.
> grep -n 'FX_AGING_WITHIN_SECONDS'   src/utils/fxFreshness.ts     # display: amber -> red
> grep -n 'RATE_STALE_AFTER_SECONDS'  src/utils/exchangeRate.ts    # client: re-fetch trigger
> grep -n 'FX_STALE_AFTER_SECONDS'    python_app/database.py       # server: the `stale:` field
>
> # 2. nothing refreshes the store from the client. If this is non-zero, part of the card is done.
> grep -rn 'force_refresh' src/
>
> # 3. a live reading, to see what the server actually says
> curl -s 'http://127.0.0.1:8080/api/exchange-rate?target=HKD'
> curl -s 'http://127.0.0.1:8080/api/exchange-rate?target=USD'
> ```
>
> **Also check, before you start:**
> - **Is §T119 merged?** This card assumes `#fx-rate-updated-at` exists in the burger menu (the age
>   line). It was written after §T119 (`804365d`). If the menu has no age line, fix (b) has nowhere
>   sensible to put a refresh affordance — re-scope against what §T119 actually shipped.
> - **The owner's decision is ANSWERED** (2026-12-03: *"b1, a) set both to 10 then"*). It supersedes his
>   earlier "12 hours" — **10 h** is the number. Re-read *The decision* anyway: it names **three**
>   constants across two languages, and the easy mistake is to move only the two in `src/`.
> - **The number: allocate it yourself** from `TASKS.md` §3, not from this file.

**PRIORITY:** P2 — a user-facing readout that is wrong in the *reassuring-dangerous* direction is worse
than no readout, but nothing is blocked by it.

**TASK TYPE:** DECISION + FRONTEND. **No backend change is expected** — `GET /api/exchange-rate`
already accepts `force_refresh` (`python_app/app.py:1641`).

**FOLLOWS:** §T57 (the freshness badge and its age-versus-provenance split), §T56 (the worker's
per-pull FX refresh — currently the only thing that makes the number newer), §T119 (which moved the age
into the burger menu and **deliberately left this rule alone**), §T121 (which deleted the duplicate pill
and badge from the toolbar on the owner's instruction) and §T28/§T53 (the rate cache).

---

## The report, verbatim (2026-12-03)

> *"Also it's ways saying stale, so why isn't it updating? need new card?"*

Yes — new card. It is not the same defect as the two before it, and it is not a relayout.

## What is wrong, measured

Three separate facts, all measured on the running dashboard on 2026-12-03 (`main` @ `a851f14`):

| # | fact | where | the number |
| --- | --- | --- | --- |
| 1 | **two different freshness rules** | `src/utils/fxFreshness.ts:2-3` vs `src/utils/exchangeRate.ts:46` | badge: `FX_FRESH_WITHIN_SECONDS = 15*60`, `FX_AGING_WITHIN_SECONDS = 6*60*60`. server: `RATE_STALE_AFTER_SECONDS = 6*60*60`. A rate **16 minutes** old is *not-fresh* to the badge and `stale: false` to the API |
| 2 | **the client never asks for a refresh** | `grep -rn 'force_refresh' src/` | **0 hits.** `queryLiveExchangeRate()` calls `/api/exchange-rate?target=…` with no `force_refresh`, although the route accepts it and runs `update_exchange_rate()` when true |
| 3 | **the store is only refreshed by a scan** | `GET /api/scan/status` | `"is_running": false`, `"progress": {"status": "idle"}` — so with the scanner idle the age only ever grows, and no click can change that |

**A live rate's real numbers** — `curl -s '/api/exchange-rate?target=HKD'`:

```json
{"base":"JPY","target":"HKD","rates":{"HKD":0.04871},"rate_known":true,
 "updated_at":"2026-12-03 05:28:50","age_seconds":17202,"stale":false,
 "source":"open.er-api","error":null,"rate":0.04871}
```

`age_seconds: 17202` = **4 h 47 m**, and the server says `stale: false`. The badge called that same
number *aging* → red.

**A different state that is easy to mistake for "stale"** — `curl -s '/api/exchange-rate?target=USD'`:

```json
{"base":"JPY","target":"USD","rates":{"USD":null},"rate_known":false,
 "updated_at":null,"age_seconds":null,"stale":true,"source":"fallback",
 "error":"no rate has been stored yet"}
```

That one is **not** "the rate went stale" — it is *this currency has never been fetched at all*. It
prints `fallback`, and its fix is different again (see *Out of scope*). If the owner's "always says
stale" turns out to be about a currency like this, the card is smaller than it looks and (a) is not
needed.

## The decision — ANSWERED by the owner, 2026-12-03

> *"b1, a) set both to 10 then"*

**(b) = (b1): the refresh sends `force_refresh=true`**, so a click actually asks the store to fetch. The
route already supports it (`python_app/app.py:1641`); the client has never sent it. The control belongs
**beside the age line in the menu** (`#fx-rate-updated-at`) — §T121 deleted `#btn-refresh-fx` from the
toolbar on the owner's instruction, so do **not** put it back there.

**(a) = (a1) at TEN hours, not twelve** — his first message said 12 h; this one corrects it to **10 h**.
Take the later instruction.

### "Both" is THREE constants, not two — this is the trap in this card

The first draft of this card said "two thresholds". That was wrong, and implementing it literally would
leave the bug half-fixed. There are **three** numbers, in **two languages**:

| # | constant | file:line | now | becomes | what it decides |
| --- | --- | --- | --- | --- | --- |
| 1 | `FX_AGING_WITHIN_SECONDS` | `src/utils/fxFreshness.ts:10` | 6 h | **10 h** | the badge's **amber -> red** line (`rateFreshness()`), i.e. the report |
| 2 | `FX_STALE_AFTER_SECONDS` | `python_app/database.py:3002` | 6 h | **10 h** | the **server's** `stale:` field (`database.py:3162`: `stale = age is None or age > FX_STALE_AFTER_SECONDS`) — what `GET /api/exchange-rate` reports |
| 3 | `RATE_STALE_AFTER_SECONDS` | `src/utils/exchangeRate.ts:46` | 6 h | **10 h** | the client's **"fetch it again"** rule for a static build (`:123-126`: `cacheFresh = ... cached.ageSeconds <= RATE_STALE_AFTER_SECONDS`) |

**All three must move together, or the card ships a new disagreement:**

- (1) without (2) -> the UI goes red at 10 h while the API still says `stale: false`. That is the *same*
  bug the owner reported, with the sign flipped.
- (1) without (3) -> a build with no backend re-fetches `open.er-api.com` every **6 h** while the UI says
  the rate is good for **10 h**. Two windows over one number.
- (3) is **not** a display rule despite its name: it is the re-fetch trigger, so it is the one a careful
  implementer reads as "already handled" and leaves behind.

`FX_FRESH_WITHIN_SECONDS` (15 min, the "live" window) is **not** in scope. The owner asked about
*stale*; widening the live window to 10 h would make the word "live" cover a rate most of a working day
old — a second, larger claim he did not make.

### The invariant this card exists to leave behind

**A test must read all three constants and assert they are equal.** One rule, stated once per language,
plus a check that fails the day somebody moves one and not the others. That test is the deliverable even
if the numbers move again: it is what turns "I changed both" into a fact. The two client constants live
in different modules with different jobs (`fxFreshness.ts` displays, `exchangeRate.ts` fetches), which is
exactly how they came to disagree in the first place.

## Acceptance criteria

1. **One rule, one number, three constants.** `FX_AGING_WITHIN_SECONDS` (client, display),
   `RATE_STALE_AFTER_SECONDS` (client, re-fetch) and `FX_STALE_AFTER_SECONDS` (server) are **all 10 h**,
   and a test **reads all three and asserts they are equal** — so a future card cannot move one and not
   the others. This is the card's main deliverable.
2. **A never-fetched currency is not a stale rate.** `source: 'fallback'` with `updated_at: null` keeps
   its own sentence ("never fetched"), distinct from "this rate is old".
3. **Nothing claims freshness the store cannot back.** No timestamp ⇒ no "just now"; the existing
   `describeRateUpdatedAt()` contract (§T119) is unchanged and its tests still pass.
4. If (b1): the refresh sends `force_refresh=true`, and **a failed fetch leaves the previous number and
   its true age on screen** rather than an optimistic blank (§T22's rule).
5. If (b1): with the backend unreachable the control **says so** and does not pretend to have refreshed.
   A static build has no store to refresh — that is a sentence, not a silent no-op.
6. The red/amber/green *colour* continues to come from `rateFreshness()` in `src/utils/fxFreshness.ts` —
   one place, both consumers.
7. A 5-hour-old live rate **does not read as red** afterwards (amber is fine); that is the report, and
   it is the one user-visible fact this card is judged on. A 4 h rate was red before and must not be.

## Tests this card must leave behind

- a threshold test that reads **both** constants and asserts the relationship in (1);
- a 10 h boundary test: 9 h 59 m is not red, **10 h 01 m is** (and 5 h 59 m is still **amber**, so the
  change did not collapse the amber band into the red one);
- a cross-language test: the server's `stale` flips at the same age the badge goes red (a pytest case and
  a `tsx` case, each asserting its own constant, plus the equality check above);
- if (b1): a `force_refresh` test — the refresh URL contains it and a plain read's does not;
- if (b1): a failure test — a rejected refresh keeps the prior rate **and** its prior age;
- `fxFreshness.test.ts` / `currencyToggle.test.ts` / `exchangeRate.test.ts` stay green.

## Out of scope

- **The `fallback` state for a currency that was never fetched.** Real, measured (`target=USD`), and a
  different fix (fetch every currency in `TARGET_CURRENCY_OPTIONS` at least once, or make the picker say
  "never fetched" *at pick time*). It shares this card's code and none of its decision — its own card.
- **A request per currency on every page load** — a different cost decision.
- **The rate's history, a rates page, any new endpoint.** None is needed; the store already has the
  number and the timestamp.
- **The toolbar.** §T121 removed the pill and the badge on the owner's instruction. Do not reintroduce a
  second rate readout there to host this card's control.

## Evidence to gather when it is made

The gate count, plus the two `curl`s above **re-run on that day**, plus a browser probe showing the same
rate rendered by the menu age line and the API's own `age_seconds` — two views of one number, agreeing —
and a 4-hour-old rate that no longer reads as red.

