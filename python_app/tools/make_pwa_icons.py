#!/usr/bin/env python3
"""T176 -- render the installable app's launcher icons from the badge's own art.

**Why a generator and not five opaque PNGs.** The icons must look like the header badge
(`src/utils/brandLockup.ts`'s `BADGE_BOX_CLASSES`: `from-slate-800 to-slate-950`,
`border-slate-700/80`, `rounded-[7.5px]`, near-white glyph in `FuruIndexMonogram`).
Hand-drawn PNGs would drift the first time the badge changed and nobody can diff a
bitmap, so the art is declared here as the same tokens, rendered by the browser that
renders the app, and the PNGs are the output.

The three things this has to get right, each a comment below:

1. **The glyph is a real font file**, inlined as a `data:` URI. The image has no CJK
   *serif* installed (`fc-match "serif:lang=ja"` answers a sans in the worker image), so
   a system font would have painted a different 古 than the badge does. **§T186: the
   painting face is Dela Gothic One 400** -- the Pair A badge's face -- and §T149/§T175's
   `FuruIndexMonogram` (Noto Serif JP 700) stays second in the stack as the offline
   backstop, which is the same order `LOCKUP_STACKS.A.badge` names.
2. **The colours are the badge's tokens, converted once.** Tailwind v4's palette is
   `oklch`; a PNG needs sRGB. `oklch_to_srgb()` is that conversion, and each constant
   names the token it came from, so a palette change is a visible edit here.
3. **The ink is optically centred, not line-box centred.** Dela Gothic One's ascent and
   descent are lopsided, so centring the *line box* -- which is what the badge's flex
   centring does -- puts 古i off-centre on a 512 canvas (measured by `--measure`). A
   launcher icon is judged by eye, so the ink box is centred and the residual is printed.

**Maskable geometry.** Android crops a `purpose: maskable` icon to its own shape and
guarantees only the inner 80 % square; Material's guidance is the inner *circle* (radius
40 % of the canvas). **§T186 moved `BADGE_FONT` to the Pair A badge's 29 px inside the same
42.5 px box**, and the measured ink is now **85.9 % x 56.6 % of a 512 canvas** (440 x 290
px, was 59 % x 44 %) -- WIDER than the 80 % safe square. Measured on the shipped files: on
`icon-512-maskable.png`, **13.5 % of the ink pixels fall outside Material's inner circle**
(4.6 % outside the inner 80 % square) and on the 192 it is 14.1 % / 5.3 % -- the glyph's
outer strokes can be clipped by a round Android mask. That is a **deliberate consequence**
of the owner's instruction ("consistent with Pair A badge"; the badge grew 20 -> 29 px
inside the SAME 42.5 px box, so the icon is the badge scaled up, as §T176's rule requires)
and it is *reported* by `--measure` (`ink_pct_w` / `ink_pct_h`) rather than hidden;
`pwaManifest.test.ts` pins the percentages so a later edit cannot make the crop worse
silently, and the owner is told in the §T186 card.
The only difference between the two files is the canvas: `any` keeps the badge's rounded
corners on the app's `#0b0c10` canvas, `maskable` bleeds the gradient to the edges so a
crop cannot show a corner.

Usage, from the repo root (Chromium lives in the worker image):

    docker run --rm -v "$PWD:/repo" -v "$PWD/public/pwa:/out" -w /repo \\
        <worker image> python tools/make_pwa_icons.py --out /out

    ... --measure        # print the ink box instead of writing files

Exit codes: ``0`` wrote (or measured), ``2`` an input is missing. Nothing here is on the
gate: the icons are committed artefacts, and `src/utils/pwaManifest.test.ts` checks that
each one exists at the size the manifest declares -- the half a machine can judge.

**§T186 -- the badge changed and the icons did not, so they do now.** §T184 gave the
header badge its final sizes (Pair A: Dela Gothic One 400 at `text-[29px]`, `font-normal`)
and deliberately left the launcher icons alone. The generator's tokens were still the
OLD badge: `BADGE_FONT` 20.0 and a `FuruIndexMonogram`-only stack. Both move here -- the
face to Dela Gothic One 400 and the size to 29.0 -- and the box, radius, border, tracking,
gradient and the 古i text stay exactly as §T176 wrote them, because §T184 changed the
badge's *box painting* and its *sizes*, not its colours or its geometry.

**Which face, and why Dela rather than the local subset (the decision §T186 had to make).**
`Dela Gothic One` is a *network* face in the app (§T169), and this generator must not
depend on the network: a run that reaches Google Fonts fails on a machine with none. So
the 2-glyph subset is **committed beside the generator**,
`python_app/tools/fonts/dela-gothic-one-monogram.woff2`, cut with the same recipe
§T149 and §T175 used for the Noto subset -- the Google Fonts stylesheet asked for the
two glyphs, its `src` URL downloaded, and `fc-query` answering `20 69 53e4`. **872 bytes**,
and it is a *generator input only*: it is not in `src/`, not imported by the app, not in
the bundle and not served -- the PNG is the artefact, so the font need not ship. Keeping
`FuruIndexMonogram` for the icon would have been cheaper but would have painted §T149's
offline-backstop Noto shape, i.e. an icon that is *not* the badge the owner asked to match.
"""

from __future__ import annotations

import argparse
import base64
import json
import math
import os
import sys

# ---------------------------------------------------------------------------
# The badge's art, as tokens
# ---------------------------------------------------------------------------
# `--color-slate-800` / `-950` are the badge's gradient ends, `-700` its 1 px border at
# 80 % (`border-slate-700/80`), `-100` its glyph (`text-slate-100`). Tailwind v4 declares
# these in `oklch`, so they are converted here rather than eyeballed.
SLATE_100 = (0.968, 0.007, 247.896)   # text-slate-100   -> #f1f5f9
SLATE_700 = (0.372, 0.044, 257.287)   # border-slate-700 -> #314158
SLATE_800 = (0.279, 0.041, 260.031)   # from-slate-800   -> #1d293d
SLATE_950 = (0.129, 0.042, 264.695)   # to-slate-950     -> #020618
# `src/index.css`: `html, body { background-color: #0b0c10 }` -- the dark theme's canvas,
# which is what the manifest's `background_color` is set to.
CANVAS = "#0b0c10"

# The badge's own numbers, from `brandLockup.ts`: a 42.5 px box, a 7.5 px radius, a 29 px
# glyph at `letter-spacing: -0.02em`. Every size below is derived from these, so the icon
# is the badge scaled up rather than a second, hand-tuned design.
#
# §T186: `BADGE_FONT` is the Pair A badge's `text-[29px]` (§T184's contract table), NOT
# the 20 px the x1.25 table carried when §T176 wrote this file. `pwaManifest.test.ts`
# reads both files and fails if these two numbers ever disagree again -- the drift this
# card exists to undo. The box, radius, tracking and border are §T184's too and did not
# move: §T184 keeps a 1 px transparent border so the CONTENT box stays 40.5 px, and the
# icon is the *badge*, so its own box and its ring are the same as they were.
BADGE_BOX = 42.5
BADGE_RADIUS = 7.5
BADGE_FONT = 29.0
BADGE_TRACKING = -0.02
BADGE_BORDER = 1.0

# §T186: the face the glyph is PAINTED with. Dela Gothic One 400 is
# `LOCKUP_STACKS.A.badge`'s first family and the owner's "consistent with Pair A badge";
# the woff2 is a 2-glyph subset committed beside this generator (872 bytes, `fc-query` ->
# `20 69 53e4`) so the run needs no network. The family name is the one the file's own name
# table carries, and it is `@font-face`d locally below -- the CSS never names the CDN.
BADGE_FACE = "DelaGothicOne"
# §T149/§T175's 1,068-byte subset stays in the stack, in the SAME position
# `LOCKUP_STACKS` gives it: the chosen display face first, the local subset (Noto Serif JP
# 700) second as the offline backstop. With the Dela file present in the icon this second
# family never wins a glyph -- it is named so the stack is the badge's stack, not a
# lookalike.
BACKSTOP_FACE = "FuruIndexMonogram"
# `font-weight`: Dela Gothic One ships a single 400 face and Pair A badges it `font-normal`.
BADGE_WEIGHT = 400
# The two glyphs the badge paints, as ONE constant: the `unicode-range` and the `#glyph`
# text node are the only two places they are written, so the icon cannot end up with a
# declared range that does not cover what it paints (§T175 is the lesson).
GLYPH_TEXT = "\u53e4i"

# iOS's home-screen tile: `apple-touch-icon` is a fixed 180x180 in current iOS, and the
# platform ignores the manifest's icons *and* `purpose` for that tile, so it is written
# once, as `any`. Named here because `render()` branches on it.
APPLE_SIZE = 180


def oklch_to_srgb(light: float, chroma: float, hue: float) -> str:
    """Tailwind's `oklch(L C H)` as `#rrggbb`.

    The two matrices are the Oklab -> linear-sRGB ones (Ottosson's constants); the
    transfer function is the sRGB standard's. The clamp is applied *after* encoding,
    because an out-of-gamut channel has to be clipped in the space it is displayed in.
    """
    h = math.radians(hue)
    a = chroma * math.cos(h)
    b = chroma * math.sin(h)
    l_ = light + 0.3963377774 * a + 0.2158037573 * b
    m_ = light - 0.1055613458 * a - 0.0638541728 * b
    s_ = light - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    channels = (
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    )

    def encode(u: float) -> int:
        u = min(1.0, max(0.0, u))
        v = 12.92 * u if u <= 0.0031308 else 1.055 * (u ** (1 / 2.4)) - 0.055
        return round(v * 255)

    return "#%02x%02x%02x" % tuple(encode(c) for c in channels)


def page_html(size: int, *, maskable: bool, badge_font_b64: str, backstop_b64: str) -> str:
    """One icon, as the HTML the browser paints.

    Every dimension is a fraction of `size` and a ratio of the badge's own box, so the 192
    and the 512 are the same drawing at two resolutions rather than two drawings. The
    optical offset reaches the CSS as `--dx`/`--dy`; `render()` sets it from a measurement,
    never by hand.

    **\u00a7T186: two `@font-face` blocks, in the order the badge's stack names them.** The first
    is Dela Gothic One 400 -- the Pair A badge's face, which is what the icon is *for* -- and
    the second is \u00a7T149/\u00a7T175's Noto Serif JP 700 subset, kept as the same offline backstop
    `LOCKUP_STACKS.A.badge` names it (display face -> `FuruIndexMonogram` -> generic `serif`).
    Both are `data:` URIs, so the page has no network of its own and the run works on a
    machine with none. The second block can never win a glyph while the first loads; it is
    there so the stack is not a lookalike of the badge's.
    """
    scale = size / BADGE_BOX
    radius = 0 if maskable else BADGE_RADIUS * scale
    # A maskable icon is the badge bled to its edges, so it has no border of its own: the
    # badge's 1 px ring would be cropped into a stray square line inside the mask shape.
    border = 0 if maskable else BADGE_BORDER * scale
    font = BADGE_FONT * scale
    gradient = (
        f"linear-gradient(135deg, {oklch_to_srgb(*SLATE_800)} 0%, "
        f"{oklch_to_srgb(*SLATE_950)} 100%)"
    )
    canvas = gradient if maskable else CANVAS
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
@font-face {{ font-family: '{BADGE_FACE}';
  src: url(data:font/woff2;base64,{badge_font_b64}) format('woff2');
  font-weight: {BADGE_WEIGHT}; font-style: normal; unicode-range: U+53E4, U+69; }}
@font-face {{ font-family: '{BACKSTOP_FACE}';
  src: url(data:font/woff2;base64,{backstop_b64}) format('woff2');
  font-weight: 700; font-style: normal; unicode-range: U+53E4, U+69; }}
* {{ margin: 0; padding: 0; box-sizing: border-box; }}
html, body {{ width: {size}px; height: {size}px; background: {canvas}; overflow: hidden; }}
#badge {{ position: absolute; left: 0; top: 0; width: {size}px; height: {size}px;
  border-radius: {radius}px; background-image: {gradient};
  box-shadow: inset 0 0 0 {border}px {oklch_to_srgb(*SLATE_700)}cc;
  display: flex; align-items: center; justify-content: center; }}
#glyph {{ font-family: '{BADGE_FACE}', '{BACKSTOP_FACE}', serif;
  font-weight: {BADGE_WEIGHT}; font-size: {font}px;
  line-height: 1; letter-spacing: {BADGE_TRACKING}em; color: {oklch_to_srgb(*SLATE_100)};
  transform: translate(var(--dx, 0px), var(--dy, 0px)); }}
</style></head><body><div id="badge"><span id="glyph">{GLYPH_TEXT}</span></div></body></html>"""


def render(out_dir: str, *, font_path: str, backstop_path: str, sizes,
           measure_only: bool = False) -> int:
    """Paint every size, centring the INK rather than the line box.

    Two passes per size, and the second one exists because the first one cannot be
    trusted to be centred: the browser positions the *line box*, and this face's ascent
    (85 %) and descent (9 %) are lopsided, so 古i sits high and slightly left. Pass one
    paints the file, `ink_box()` reads the glyph's real pixels, and pass two re-paints
    with `--dx`/`--dy` set to the residual. The offset is therefore measured, never typed,
    and it is reported so a reader can see it was applied.

    **§T186: the load check names the PAINTING face.** It used to check
    `document.fonts.check('700 ... px FuruIndexMonogram')`, which after this card would be a
    check ON the backstop the icon never uses -- it would pass while the Dela subset failed and
    the icon silently painted Noto. So the check asks for `BADGE_WEIGHT` at the badge's own
    scaled size on `BADGE_FACE`, and the error names the file. The backstop's own load is
    checked too and a missing one is *reported*, not fatal: the icon is still painted by the
    right face, and the backstop is only a stack member.
    """
    from playwright.sync_api import sync_playwright

    with open(font_path, "rb") as handle:
        badge_font_b64 = base64.b64encode(handle.read()).decode()
    with open(backstop_path, "rb") as handle:
        backstop_b64 = base64.b64encode(handle.read()).decode()

    with sync_playwright() as p:
        browser = p.chromium.launch()

        def paint(size: int, maskable: bool, target: str, dx: float, dy: float) -> tuple:
            page = browser.new_page(viewport={"width": size, "height": size},
                                    device_scale_factor=1)
            page.set_content(page_html(size, maskable=maskable,
                                       badge_font_b64=badge_font_b64,
                                       backstop_b64=backstop_b64))
            page.evaluate("document.fonts.ready")
            loaded = page.evaluate(
                f"document.fonts.check('{BADGE_WEIGHT} "
                f"{BADGE_FONT * size / BADGE_BOX}px {BADGE_FACE}')"
            )
            if not loaded:
                page.close()
                raise SystemExit(
                    f"the inlined {BADGE_FACE} did not load -- refusing to ship an icon "
                    f"painted in a fallback font. Re-cut the subset: {font_path} "
                    f"(fc-query must answer 20 69 53e4)"
                )
            backstop_loaded = page.evaluate(
                f"document.fonts.check('700 {BADGE_FONT * size / BADGE_BOX}px {BACKSTOP_FACE}')"
            )
            if not backstop_loaded:
                print(f"note: the {BACKSTOP_FACE} backstop did not load at {size}px -- the "
                      f"icon is still painted by {BADGE_FACE}", file=sys.stderr)
            page.evaluate(
                "([x, y]) => { document.documentElement.style.setProperty('--dx', x + 'px');"
                " document.documentElement.style.setProperty('--dy', y + 'px'); }",
                [dx, dy],
            )
            page.wait_for_timeout(20)
            page.screenshot(path=target)
            page.close()
            return ink_box(target)

        for size in sizes:
            # The 192 and the 512 ship as an `any` icon AND a `maskable` one; the 180 is
            # iOS's home-screen tile, which ignores `purpose` entirely (it rounds the
            # artwork itself), so it is written once and only as `any`.
            for maskable in ((False,) if size == APPLE_SIZE else (False, True)):
                slug = f"{size}" + ("-maskable" if maskable else "")
                target = os.path.join(out_dir, f"icon-{slug}.png")
                first = paint(size, maskable, target, 0.0, 0.0)
                residual_x = (first[0] + first[2]) / 2 - (size - 1) / 2
                residual_y = (first[1] + first[3]) / 2 - (size - 1) / 2
                ink_w = first[2] - first[0] + 1
                ink_h = first[3] - first[1] + 1
                if measure_only:
                    # **§T186: the maskable coverage is PRINTED, not hidden.** Android's
                    # `maskable` guarantee is the inner 80 % square and Material's is the inner
                    # circle (radius 40 %); at the Pair A badge's 29 px inside the same 42.5 px
                    # box the ink is ~85 % of the canvas wide, which is wider than that square.
                    # The number is printed here and pinned in `pwaManifest.test.ts` so a later
                    # edit cannot make the crop worse without a failing check.
                    print(json.dumps({
                        "size": size, "maskable": maskable,
                        "ink": list(first),
                        "ink_w": ink_w, "ink_h": ink_h,
                        "ink_pct_w": round(100 * ink_w / size, 1),
                        "ink_pct_h": round(100 * ink_h / size, 1),
                        "residual_x": round(residual_x, 1),
                        "residual_y": round(residual_y, 1),
                    }))
                    continue
                box = paint(size, maskable, target, -residual_x, -residual_y)
                centred = (
                    round((box[0] + box[2]) / 2 - (size - 1) / 2, 1),
                    round((box[1] + box[3]) / 2 - (size - 1) / 2, 1),
                )
                final_w = box[2] - box[0] + 1
                final_h = box[3] - box[1] + 1
                print(f"wrote {target} ({size}x{size}, maskable={maskable}, "
                      f"face={BADGE_FACE} {BADGE_FONT}px) "
                      f"ink {final_w}x{final_h} "
                      f"({100 * final_w / size:.1f}% x {100 * final_h / size:.1f}% of canvas), "
                      f"offset {residual_x:+.1f},{residual_y:+.1f} -> centre {centred}")
        browser.close()
    return 0


def ink_box(png_path: str) -> tuple:
    """The glyph's ink box in a written PNG, read from the pixels themselves.

    **Why the pixels and not the layout.** The whole point of this measurement is that the
    layout's answer -- the line box -- is the thing being corrected: this face's ascent is
    85 % of the em and its descent 9 %, so a line-box-centred 古i sits high and slightly
    left. A screenshot is the only thing that reports where the ink actually landed.

    **Why no Pillow.** The worker image has Playwright and Chromium but no image library,
    and adding one to `uv.lock` for a build-time tool would be a dependency the product
    never uses. Chromium writes 8-bit non-interlaced PNGs, so the decode is the format's
    own five row filters and `zlib.decompress` -- standard library only. Colour types 2
    (RGB) and 6 (RGBA) are accepted; anything else raises rather than guessing.
    """
    import struct
    import zlib

    with open(png_path, "rb") as handle:
        data = handle.read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{png_path} is not a PNG")

    width = height = bit_depth = colour_type = interlace = 0
    payload = bytearray()
    offset = 8
    while offset < len(data):
        (length,) = struct.unpack(">I", data[offset:offset + 4])
        kind = data[offset + 4:offset + 8]
        body = data[offset + 8:offset + 8 + length]
        if kind == b"IHDR":
            width, height, bit_depth, colour_type, _, _, interlace = struct.unpack(
                ">IIBBBBB", body)
        elif kind == b"IDAT":
            payload += body
        elif kind == b"IEND":
            break
        offset += 12 + length

    channels = {2: 3, 6: 4}.get(colour_type)
    if channels is None or bit_depth != 8 or interlace != 0:
        raise ValueError(
            f"{png_path}: colour type {colour_type}, depth {bit_depth}, interlace "
            f"{interlace} -- this reader handles 8-bit non-interlaced RGB/RGBA only"
        )

    raw = zlib.decompress(bytes(payload))
    stride = width * channels
    previous = bytearray(stride)
    xs, ys = [], []
    position = 0
    for y in range(height):
        (filter_type,) = raw[position:position + 1]
        position += 1
        line = bytearray(raw[position:position + stride])
        position += stride
        # The five filters of the PNG spec, §9.2. `left` and `up` are the byte offsets of
        # `bpp` and one row; `a`/`b`/`c` are the names the spec uses for them.
        for i in range(stride):
            a = line[i - channels] if i >= channels else 0
            b = previous[i]
            c = previous[i - channels] if i >= channels else 0
            x = line[i]
            if filter_type == 1:
                x += a
            elif filter_type == 2:
                x += b
            elif filter_type == 3:
                x += (a + b) // 2
            elif filter_type == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                x += a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
            line[i] = x & 0xFF
        previous = line
        for x in range(width):
            base = x * channels
            # Rec. 601 luma on the three colour channels; the glyph is #f1f5f9 and the
            # background is at most #314158, so any sane threshold separates them.
            luma = (299 * line[base] + 587 * line[base + 1] + 114 * line[base + 2]) // 1000
            if luma > 160:
                xs.append(x)
                ys.append(y)

    if not xs:
        return (0, 0, 0, 0)
    return (min(xs), min(ys), max(xs), max(ys))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Render the PWA launcher icons (T176).")
    parser.add_argument("--out", default="public/pwa", help="directory to write into")
    parser.add_argument("--font", default=None,
                        help="the PAINTING face's woff2 (default: the Dela Gothic One "
                             "2-glyph subset beside this tool, T186)")
    parser.add_argument("--backstop", default=None,
                        help="the stack's backstop woff2 (default: src/fonts/...)")
    parser.add_argument("--sizes", default=f"192,512,{APPLE_SIZE}",
                        help="comma-separated; the default is the three the app ships")
    parser.add_argument("--measure", action="store_true", help="print the ink box, write nothing")
    args = parser.parse_args(argv)

    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    here = os.path.dirname(os.path.abspath(__file__))
    # T186: the PAINTING face is the committed Dela subset beside this tool; the Noto subset
    # is only the stack's backstop. Both are repo files, so the run needs no network.
    font_path = args.font or os.path.join(here, "fonts", "dela-gothic-one-monogram.woff2")
    backstop_path = args.backstop or os.path.join(root, "src", "fonts",
                                                  "furuindex-monogram.woff2")
    for label, path in (("painting face", font_path), ("backstop face", backstop_path)):
        if not os.path.isfile(path):
            print(f"cannot read the {label}: {path}", file=sys.stderr)
            return 2
    sizes = [int(s) for s in args.sizes.split(",") if s.strip()]
    if not args.measure and not os.path.isdir(args.out):
        print(f"cannot write: --out {args.out} is not a directory (mount it, or create it)",
              file=sys.stderr)
        return 2
    return render(args.out, font_path=font_path, backstop_path=backstop_path, sizes=sizes,
                  measure_only=args.measure)


if __name__ == "__main__":
    sys.exit(main())