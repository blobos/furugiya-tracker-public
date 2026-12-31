/**
 * The header brand lockup: **one** font pairing per page load (TASKS.md §T169).
 *
 * The owner, 2026-12-23, asked for two Google-Fonts pairings behind a coin flip:
 *
 * | | monogram 古i | wordmark FuruIndex |
 * | --- | --- | --- |
 * | **Pair A** | Dela Gothic One 400, 16 px | Zilla Slab 700, 20 px |
 * | **Pair B** | Hachi Maru Pop 400, 15 px | Young Serif 400, 19 px |
 *
 * Three rules make that safe, and each of them is why this is a module rather than two
 * inline `className` strings:
 *
 * 1. **One roll per load, read by both halves.** The coin is flipped **once**, at module
 *    load, and the badge and the wordmark are both derived from that one value. React can
 *    re-render a hundred times; `BRAND_LOCKUP` is a module constant, so a re-render cannot
 *    re-roll and the two halves cannot disagree. `Math.random()` inside the component body
 *    would have re-rolled on every state change — the header re-renders on every scan tick —
 *    and the monogram would have changed font while the title kept the old one.
 * 2. **No storage, no backend, no cookie.** The owner asked for a *per page load* flip, so
 *    the roll is deliberately NOT persisted. §T148's `fi_` namespace is not touched, and
 *    there is nothing to migrate.
 * 3. **Pure and testable.** `pairingFor(roll)` takes the roll as an argument, so the suite
 *    can assert both branches and the boundary without depending on randomness. The live
 *    constant is `pairingFor(Math.random())` and nothing else calls `Math.random()`.
 *
 * ## The reversal this card records (§T149 → §T169)
 *
 * §T149 made the monogram a **self-hosted two-glyph subset** and pinned it,
 * *because* a logo that needs the network to not look broken is a defect and a CJK glyph
 * with no local font paints tofu. §T169 puts the four display faces back on Google Fonts.
 * That guarantee is **given up for the four faces** and kept for the glyphs that could
 * not otherwise paint: the badge's stack names `FuruIndexMonogram` **after** the chosen
 * display face and **before** the system JP faces and generic `serif`
 * (`LOCKUP_STACKS`), so with the network blocked both characters still come from the
 * local subset — its `unicode-range` is `U+53E4, U+69` and the file's own cmap carries
 * both, which **§T175** re-cut it to do. Before §T175 the range was `U+53E4, U+49` (built
 * for the old `古I`), so `i` fell through to a system Latin serif when the CDN was
 * blocked: a shape difference, never tofu, but two typefaces where the badge should be
 * one. The @font-face is therefore **not** dead code and is not removed; see
 * `src/index.css`.
 *
 * No DOM, no fetch, no dependency — `npm run test:utils` pins it (`brandLockup.test.ts`).
 */

/** Which of the owner's two pairings this load shows. */
export type BrandPairing = "A" | "B";

/**
 * The coin. `Math.random()` is in `[0, 1)`, so `roll < 0.5` is Pair A and **exactly 0.5
 * belongs to Pair B** — the boundary is stated, not left to whichever comparison happened
 * to be typed. Both branches are equally likely: `P(A) = 0.5`, `P(B) = 0.5`.
 */
export const PAIRING_THRESHOLD = 0.5;

export function pairingFor(roll: number): BrandPairing {
  return roll < PAIRING_THRESHOLD ? "A" : "B";
}

/**
 * **§T169 follow-up (owner, 2026-12-26): "Make it Bigger by 25%".** Every dimension of the
 * lockup is the owner's original number × **1.25**, rounded to the nearest half pixel so the
 * badge stays square on a fractional-pixel-capable display:
 *
 * | | before | ×1.25 | now |
 * | --- | --- | --- | --- |
 * | badge | 34×34 | 42.5 | **`h-[42.5px] w-[42.5px]`** |
 * | badge → wordmark | 10 px | 12.5 | **`gap-[12.5px]`** |
 * | wordmark → Scan (desktop) | 12 px | 15 | **`md:mr-[15px]`** |
 * | badge font, Pair A | 16 px | 20 | **`text-[29px]`** (§T184 — 20 was the ×1.25 value) |
 * | badge font, Pair B | 15 px | 18.75 | **`text-[25px]`** (§T184 — 18.75 was the ×1.25 value) |
 * | wordmark, Pair A | 20 px | 25 | **`text-[31.5px]`** (§T184 — 25 was the ×1.25 value) |
 * | wordmark, Pair B | 19 px | 23.75 | **`text-[27.25px]`** (§T184 — 23.75 was the ×1.25 value) |
 * | corner radius (`rounded-md`, 6 px) | 6 px | 7.5 | **`rounded-[7.5px]`** |
 *
 * The four **font sizes** above are the only cells the §T184 follow-up below replaced; the box,
 * gap, margin and radius are still the ×1.25 values, unchanged.
 *
 * **The vertical padding is gone with it** — the same owner message: *"remove vertical padding
 * in tile bar"*. The button carried `p-1` (4 px top and bottom), so a 42.5 px badge would have
 * made the lockup line **42.5 + 8 = 50.5 px**. With `py-0` the badge *is* the line, and the
 * `min-h-12` (48 px) floor below keeps the two numbers the owner has already given us: the
 * line measures **48 px**, inside his 48–52 px band, and the hit target does not shrink.
 *
 * `shrink-0` keeps the badge at its full size in the lockup. The button's floor history:
 * §T132's `min-h-11` was chosen when the tile was 44 px; §T169 moved it to `min-h-12` when the
 * badge was 34 px (34 + `p-1` cleared only 42 px); now 42.5 px + `py-0` clears 42.5 px, so
 * `min-h-12` is what holds the line at 48 px rather than the content. The header itself never
 * moved: **57 px at 320–639 and 65 px at 640+**, unchanged from the parent.
 *
 * ## §T187 follow-up (owner, 2026-12-29): the wordmark on phones, the burger's height
 *
 * Two sentences from the owner, both about a *rendered* surface:
 *
 * > "add full wordmark next to the monogram, i think there's space even in the mobile vesion."
 * >
 * > "make the burger menu the heigh of the monogra text as well. it's off balance"
 *
 * **A. The wordmark is no longer hidden below 420 px.** §T169 shipped
 * `hidden min-[420px]:inline`, so at EVERY phone width the wordmark did not paint
 * (`getComputedStyle(wordmark).display === "none"` at 320, 375 and 419 on the built bundle,
 * `brandLockup.test.ts` pinned the pair). §T187 drops both halves: `WORDMARK_SHARED_CLASSES`
 * carries no `hidden` and no `min-[…]:inline` release, so the wordmark paints at 320 too.
 * **Measured, because "i think there's space" is a claim and not a fit**: at 320 px the
 * header row's inner width is `320 − 2 × 10` (its `px-2.5`) = **300 px**; the lockup is
 * **203.28 px** (Pair A) / **198.89 px** (Pair B) at the §T184 sizes, the home button adds
 * `px-1` (8 px) → **211.28 / 206.89**, and the row's `gap-2` (8) plus the 42 px phone burger
 * make **261.28 / 256.89 px** — **38.7 / 43.1 px of slack**, `document.documentElement.
 * scrollWidth - innerWidth` **0** at 320 and 375, both pairings. Nothing is shrunk to achieve
 * it: the badge stays 42.5, the gap 12.5 and the wordmark keeps its §T184 sizes. The row is
 * `flex-wrap` (§T46/§T115b), so if a future size change ever runs out of room the title block
 * wraps to line 2 rather than the page scrolling sideways.
 *
 * **B. The burger button is the badge's own height.** `#btn-app-menu` took its height from
 * `py-1.5` + a `w-4 h-4` icon: measured **30 px** against the **42.5 px** badge, at both the
 * icon-only (<640) and the `Menu`-labelled (≥640) widths. It now carries
 * **`LOCKUP_HEIGHT_CLASSES`**, the ONE constant `BADGE_BOX_CLASSES` also builds its
 * `h-[42.5px]` from — one source, so the two cannot drift apart again (§T140/§T143). The
 * burger's `px-3`, its width, its border/colour, its `Menu` icon and its `hidden sm:inline`
 * label are untouched; its vertical padding is removed with the height it used to derive
 * (the §T169 precedent: `py-0` on the lockup button when the badge box became the line).
 * **The burger also carries `-my-1`, and that is measured, not tidied.** Without it the
 * compact wrapper's two stacked lines measured **42.5 + 8 + 8 = 58.5 px** and the header
 * grew **57 → 59.5 px at 640–767 px only** (the 8 px is the wrapper's `gap-2`; at <640 the
 * title block is `w-full` and sits on its own line). `-my-1` pulls the margin box back to
 * 40.5 px (42.5 - 2), which is exactly what the home button's own `-my-1` already did for
 * the same reason, so the same 40 px line floor still decides the line. Measured after
 * it: header **57 px at 320–639 and 65 px at 640+**, unchanged from `main` at every
 * width probed (320/375/419/420/639/640/641/700/767/768/1280).
 *
 * ## §T184 follow-up (owner, 2026-12-28): the FINAL sizes, a BARE monogram, one 1 px stroke
 *
 * The owner drove a scratch Chromium 159 mockup of the real lockup (same four Google Fonts, same
 * 42.5 px box, same 12.5 px gap, same 420 px wordmark hide) and signed off on these values. **The
 * table below is the contract**; the ×1.25 table above stays as history.
 *
 * | slot | value |
 * | --- | --- |
 * | Bottoms | monogram text `translateY(−2.25px)` **Pair A**, `translateY(−2.15px)` **Pair B** |
 * | Monogram treatment | **bare** — no painted box; the 42.5 × 42.5 footprint kept |
 * | Pair A badge | Dela Gothic One 400, `text-[29px]`, `font-normal` |
 * | Pair A wordmark | Zilla Slab 700, `text-[31.5px]`, `font-bold` |
 * | Pair B badge | Hachi Maru Pop, `text-[25px]`, `font-bold` + 1 px stroke (`badge-stroke`) |
 * | Pair B wordmark | Young Serif 400, `text-[27.25px]`, `font-normal` |
 *
 * **What the measurements say** (the owner's mockup, the numbers this edit is judged against):
 *
 * | measurement | value |
 * | --- | --- |
 * | Dela 29 ink (outline) | **37.95 × 24.00 px**, fits the 40.5 px content box |
 * | Hachi 25 + 1 px stroke ink | **36.14 × 25.52 px**, fits the 40.5 px content box |
 * | Zilla 31.5 ink / Young 27.25 ink | **22.00 / 22.00 px** — height matched |
 * | Zilla 31.5 cap / Young 27.25 cap | **21.00 / 21.00 px** |
 * | Lockup width (bare) | **203.3 px** Pair A, **198.9 px** Pair B |
 * | Bottom delta after offset | **0.00 px** both pairings |
 *
 * **Four things a later reader must not re-derive, because the brief measured them:**
 *
 * 1. **700 = 800 = 900 for Hachi Maru Pop.** The face ships only a 400 weight; Chromium renders
 *    weights 700, 800 and 900 **pixel-identically** (measured at 29 px: 38.5 × 28.5 px, ink mass
 *    300,653 for all three). The mockup's weight control read `900` when the owner copied the
 *    readouts, but its own class output says `font-bold`. So the code says `font-bold` (700)
 *    **plus** the 1 px stroke and never `font-black`; the stroke is the only lever past 700.
 * 2. **Bare keeps a 1 px TRANSPARENT border.** The mockup's bare treatment is `border-color:
 *    transparent; background: none; box-shadow: none`, with the 1 px border **width** kept: the
 *    42.5 px box still has a 40.5 px content box, which is what makes the two ink fits above
 *    true. `border-0` would widen the content box to 42.5 px and quietly invalidate both. The
 *    7.5 px radius and `transition-colors` are inert in bare and kept to avoid churn.
 * 3. **The offset is PER PAIRING and lives on the badge.** −2.25 px Pair A, −2.15 px Pair B. In
 *    this bare design the 42.5 px box is invisible, so the translate utility moves 古i and
 *    nothing visible else. It is **not** on the wordmark, and `align-items: baseline` was tried
 *    in the
 *    mockup and **did not move this flex child** (the badge's line box is not a usable
 *    baseline). If the boxed tile ever returns, move the offset to an inner span so the tile
 *    stays centred.
 * 4. **No `font-synthesis: none` anywhere.** It would silently undo the synthesised bold on
 *    Hachi Maru Pop's 400 face; `src/index.css` carries `.badge-stroke` and
 *    `brandLockup.test.ts` pins both the rule and the absence.
 *
 * The gradient, `from-slate-800`, `to-slate-950`, `shadow-md`, `border-slate-700/80` and
 * `group-hover:border-emerald-500/40` are **gone with the painted box**. The button's hover
 * background (`hover:bg-[#181e2b]`) stays — that is the hit-target affordance, not a box around
 * the monogram. §T175's 1,068-byte subset, the unicode range, the monogram text and its
 * `aria-hidden` are untouched; §T176's launcher icons are painted from a separate surface and
 * were not regenerated.
 */
/**
 * **§T187: the lockup's ONE height, as a class token.** The badge box and the burger
 * button both build their height from this string, so the two cannot drift apart again —
 * one source, not two copies of `42.5` (§T140/§T143). Written out in full (never
 * `h-[${n}px]`) because Tailwind's scanner emits a utility only for a token it can see.
 *
 * Before §T187 `#btn-app-menu` had no height at all: `py-1.5` + a `w-4 h-4` icon measured
 * **30 px** against this 42.5 px box — the owner's *"it's off balance"*.
 */
export const LOCKUP_HEIGHT_CLASSES = "h-[42.5px]";

export const BADGE_BOX_CLASSES =
  `flex ${LOCKUP_HEIGHT_CLASSES} w-[42.5px] shrink-0 items-center justify-center rounded-[7.5px] border border-transparent leading-none tracking-[-0.02em] text-slate-100 transition-colors`;

/**
 * The wordmark's shared half: `line-height: 1`, never wrapped, crisp light text — **and,
 * since §T187, shown at every width**, phones included.
 *
 * §T169 shipped `hidden min-[420px]:inline`, so below 420 px the wordmark did not paint at
 * all. The owner, 2026-12-29: *"add full wordmark next to the monogram, i think there's
 * space even in the mobile vesion."* The pair is dropped, not re-cut to a lower breakpoint:
 * measured on the built bundle at **320 px** the row holds the lockup (211.28 px Pair A /
 * 206.89 px Pair B including the button's `px-1`), the 8 px gap and the 42 px burger inside
 * its 300 px inner width with **38.7 / 43.1 px of slack** and **0** horizontal overflow, so
 * there is no width that needs a release. The row is `flex-wrap` (§T46/§T115b): if a later
 * size ever ran out of room the title block wraps under line 1 instead of the page
 * scrolling sideways.
 *
 * `text-slate-100` is the token that reads on all three shipped themes without a new theme
 * rule: it is `#f1f5f9` in Dark and OLED, and `src/index.css` remaps it to `#0f172a` under
 * `html[data-theme="light"]`. `antialiased` is what makes a 19–20 px light wordmark crisp
 * rather than chunky on the dark surfaces.
 */
export const WORDMARK_SHARED_CLASSES =
  "whitespace-nowrap leading-none text-slate-100 antialiased";

/**
 * The badge's font stack per pairing. The **order is the contract**: the chosen display
 * face first, then the self-hosted subset (§T149's face, kept as the offline backstop for
 * both glyphs of `古i` since §T175 re-cut it), then the JP system faces, then generic
 * `serif`. `navigation.test.ts` reads this order off the rendered tag, so a later edit
 * cannot quietly drop the backstop.
 *
 * The arbitrary-value class names are written out in full (no concatenation of fragments)
 * because Tailwind's scanner emits a utility only when it can see the whole token.
 */
export const LOCKUP_STACKS: Record<BrandPairing, { badge: string; wordmark: string }> = {
  A: {
    badge:
      "font-['Dela_Gothic_One','FuruIndexMonogram','Noto_Serif_JP','Hiragino_Mincho_ProN','Yu_Mincho',serif] text-[29px] font-normal translate-y-[-2.25px]",
    wordmark: "font-['Zilla_Slab',serif] text-[31.5px] font-bold",
  },
  B: {
    badge:
      "font-['Hachi_Maru_Pop','FuruIndexMonogram','Noto_Serif_JP','Hiragino_Mincho_ProN','Yu_Mincho',serif] text-[25px] font-bold badge-stroke translate-y-[-2.15px]",
    wordmark: "font-['Young_Serif',serif] text-[27.25px] font-normal",
  },
};

/** Everything the markup needs, for one pairing. */
export interface BrandLockup {
  /** Which pairing this is — so a probe can log the roll once and name it. */
  pairing: BrandPairing;
  containerClasses: string;
  badgeClasses: string;
  wordmarkClasses: string;
}

/**
 * The gap between badge and wordmark is **10 px × 1.25 = 12.5 px** and lives on this
 * container, not on the button: the button's own `gap-*` would have spaced the badge from
 * the wordmark at whatever value the button happened to carry (the old `gap-4` was 16 px).
 *
 * `shrink-0` is the owner's "never wraps or squishes": the lockup keeps its intrinsic width
 * inside the flex row, so it cannot be squeezed by the telemetry beside it.
 *
 * `md:mr-[15px]` is the **12 px × 1.25 = 15 px between the wordmark and the Scan button on
 * desktop** and sits here rather than on the button so the button's own `-m-1` stays
 * symmetric. It is `md:`-only because below `md` the first line is a two-line wrap
 * (§T130/§T156). The wordmark is shown at every width since §T187, so the lockup's text
 * edge now sits 15 px from the desktop actions instead of ending at the badge.
 */
export const LOCKUP_CONTAINER_CLASSES =
  "flex min-w-0 shrink-0 items-center gap-[12.5px] md:mr-[15px]";

export function lockupFor(pairing: BrandPairing): BrandLockup {
  const stacks = LOCKUP_STACKS[pairing];
  return {
    pairing,
    containerClasses: LOCKUP_CONTAINER_CLASSES,
    badgeClasses: `${BADGE_BOX_CLASSES} ${stacks.badge}`,
    wordmarkClasses: `${WORDMARK_SHARED_CLASSES} ${stacks.wordmark}`,
  };
}

/**
 * **The one roll.** `Math.random()` is evaluated exactly once, here, when this module is
 * first imported — so the win is the same for the whole session and a re-render cannot
 * flip it. `lockupFor` is a pure lookup, so both halves read one record.
 */
export const BRAND_PAIRING: BrandPairing = pairingFor(Math.random());
export const BRAND_LOCKUP: BrandLockup = lockupFor(BRAND_PAIRING);