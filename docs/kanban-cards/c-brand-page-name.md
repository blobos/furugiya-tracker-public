# Card C — the Brand page has a name that describes what it *used* to do

**STATUS:** CONSUMED BY T106 — merged 2026-11-30 as `72a402c`; the label became `Brand Links & Pulls`. This file is kept in place as the brief, not moved.

**PRE-ASSIGNED NUMBER:** T106 (allocated by the Kanban agent per `CONTRIBUTING.md` §10; this file arrived unnumbered and now records the number it became)

**PRIORITY:** P4 (one menu label; frontend only)

**TASK TYPE:** FRONTEND (one string, two test pins, one comment)

**FOLLOWS:** §T100 (which rebuilt the page and deliberately left the label alone), §T51 (the
destination list that owns the name), §T99 (the last card to change a user-visible name).

---

## What is wrong, measured

The menu entry reads **"Brand Direct Links"** — a name from the page's old life as a grid of
**two** hand-built links per brand. After §T100 the page is:

- six platform rows per brand (not two links);
- a **PULL** button on every row, which starts a scan;
- the brand list read live from `GET /api/brands`.

So the label names a subset of what the page does, and says nothing about the half the user asked
for (*"add buttons to pull listings from that particular brand from that particular platform"*).

§T100 left the label alone **on purpose** and said so: `src/utils/navigation.test.ts` pins it twice
(a pre-§T51 tab list at line ~58, and a `label.startsWith(...)` assertion at line ~72), so renaming
it is a test change that belonged in its own card rather than in a wiring card.

## The name is the user's decision — three candidates

| Candidate | For | Against |
| --- | --- | --- |
| **`Brand Pulls`** *(recommended)* | two words, says the page's verb (pull), reads well beside **Brands** and **Track Item URL**, and keeps the menu to one line at 375px | drops "links", which is still true |
| **`Brand Links & Pulls`** | keeps both truths, unambiguous | four words; the longest Views entry |
| **`Brand editing and pulling/refreshing`** | closest to the words the user gave | a sentence, not a label — it will wrap in the menu and it duplicates **Brands**, which is where editing actually lives |

**Recommendation: `Brand Pulls`**, with the hint line carrying the rest — the destination already
has one:

    hint: "All six platforms per brand: the server's link, and a Pull scoped to that platform"

**Ask the user to pick before starting.** Do not choose for them: §T99 and §T100 both treated a
user-visible name as the user's call, and a rename is a one-line change that is expensive to revisit
because it touches pinned tests.

## New Name

**DECIDED 2026-11-27 — the user's answer, verbatim: "T106 use Brand Links & Pulls."**

The label is **`Brand Links & Pulls`**.

| | |
| --- | --- |
| Chosen | **`Brand Links & Pulls`** — the second candidate |
| Not chosen | `Brand Pulls` — this doc's own **recommendation**, overridden |
| Not chosen | `Brand editing and pulling/refreshing` |
| Why | it keeps both truths the page now carries: the server's link per platform **and** the Pull scoped to that platform. `Brand Pulls` was recommended for reading well beside *Brands* / *Track Item URL* and fitting one line at 375px; the user chose the long form deliberately, and the hint line carries the remaining explanation |
| Ampersand | it is part of the label. A plain `&` in a TypeScript string — **not** an HTML entity, and nothing may double-escape it on the way to the menu |

The pick is what this doc's "ask the user" constraint asked for; the recommendation above stands as
recorded history and must not be "restored". The shipped work is **§T106** (`Brand Links & Pulls`,
`src/utils/navigation.ts` label only — `id`, `buttonId`, group and order untouched).

## What to build

1. **`src/utils/navigation.ts`** — the `catalog` destination's `label` becomes the chosen string.
   Its `id` stays `"catalog"` and its `buttonId` stays `"tab-btn-catalog"`: those are the `selectedTab`
   value and the DOM id, and §T51's rule is that the **label** is the only thing a rename touches.
   Update the §T100 comment above the hint to say which name won and why, replacing the "label stays"
   note.
2. **`src/utils/navigation.test.ts`** — two pins, both must move together:
   - the `PRE_TAB_BAR_TABS` row (`label: "Brand Direct Links"`) — that array is written from the
     **old markup** so a destination deleted from `DESTINATIONS` fails there instead of agreeing
     with itself. **Keep the old text in that array** and add a named exception beside the
     `startsWith` assertion, explaining that §T100 rebuilt the page and card C renamed it — the
     assertion's purpose (nothing was quietly dropped) is served by an explicit change, not by
     deleting the pin;
   - the same for the `startsWith` check: `spec.label.startsWith(tab.label)` must become something
     that still fails if the destination disappears. Suggested shape: assert the id and `buttonId`
     are unchanged, and assert the label **equals the new name**, with a comment giving the old text.
3. **Check for other copies.** `grep -rn "Brand Direct Links" src/ index.html README.md` — at the
   time of writing the only hits are `navigation.ts`, its suite and a `README.md` line about
   `/api/brands/{id}/derived-targets` (which is prose about the route, not the page; decide whether
   it reads better updated).

## Out of scope

- The `catalog` id, the `tab-btn-catalog` DOM id, the menu **section** (`Views`), and the menu order
  — all §T51's, and `navigation.test.ts` pins the order.
- The page's own `<h2>`/title content, if any, beyond what it already says.
- Renaming the **Brands** page (it is the edit/delete surface and its name is accurate).
- Any change to what the page does.

## Tests

`navigation.test.ts` is the gate (it runs under `tsx` in `docker build --target check .`). The card
is done when:

- the suite passes with the **new** label;
- **deliberately** changing only `navigation.ts` (not the suite) makes it fail — quote that failure
  in the evidence, because it is the proof the pin still bites;
- restoring the old label makes the **new** assertion fail (so the test is not vacuous).

**`check` count does not change** — no checks are added or removed, only one expected string. Say so
in the card: a flat count here is correct, and the "both counts must rise" rule of
`CONTRIBUTING.md` §5 item 5 applies to **behaviour** cards, not to a rename.

## Acceptance — the evidence table to fill in

| # | Criterion | Evidence |
| --- | --- | --- |
| (a) | the menu shows the chosen name, and the hint still says what the page does | |
| (b) | `id`/`buttonId`/menu order are unchanged (the deep-link and bookmarklet contract, §T51) | |
| (c) | the old label is **named in the suite** with the reason, not silently deleted | |
| (d) | `navigation.test.ts` fails when only one side changes — quoted | |
| (e) | `docker build --target check .` green, count **flat** (and that is stated, not glossed) | |

## Constraints

- **Ask the user to pick the name first.** Three candidates above, one recommendation.
- `docker`, never `sudo docker`.
- `TASKS.md`: §2 row and §4 card. **The §3 row is written when the board says the card is closed** —
  see `docs/kanban-cards/README.md`.