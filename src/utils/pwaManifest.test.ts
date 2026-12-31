/**
 * Offline assertions for the installable app (TASKS.md §T176, PWA tier 1).
 *
 * Same shape as `brandLockup.test.ts` / `theme.test.ts` — reads of the source files, no DOM
 * and no build:
 *
 *     npm run test:utils        # npx tsx src/utils/pwaManifest.test.ts
 *
 * ## What this suite exists to stop
 *
 * An installable app fails **silently**, and that is the whole reason for these checks. A
 * manifest the browser cannot fetch, a manifest served as `text/plain`, or an icon listed in
 * the manifest but absent from the build produces no error anywhere the app can see: no
 * console message, no failing request the UI reacts to — only an install button that never
 * appears. So the things that can only be judged by reading are pinned here:
 *
 * 1. **The name cannot drift from the product.** `manifest.name` / `short_name` are compared
 *    against `index.html`'s `<title>` and `og:title`, the two places §T149/§T150 fixed the
 *    name. A PWA that installs as something other than the app it opens is a rename nobody
 *    meant to make.
 * 2. **The installability contract is complete**: `display: standalone`, an origin-relative
 *    `start_url` and `scope`, and at least a 192 and a 512 icon with one of them `maskable`.
 * 3. **Every URL resolves inside this repo.** The `<link rel="manifest">` href, and every
 *    `icons[].src`, must name a file that exists under `public/` — which is what Vite copies
 *    to `dist/`, and therefore what `/app/web` holds in the image. A declared icon with no
 *    file is a 404 the install prompt shrugs off.
 * 4. **The declared `sizes` are the file's real size.** The load-bearing one: `sizes` is a
 *    string a hand-edit can change to anything, and Android picks an icon BY that string. The
 *    PNG's own IHDR is read here, so a 512 renamed to 192x192 fails.
 * 5. **The address bar follows the app's theme, not the OS's** (the card's "theme problem").
 *    `index.html` carries no `prefers-color-scheme` variant — which would track the operating
 *    system and contradict the in-app toggle — and `theme.ts` exports the same three colours
 *    the inline script writes, so the first paint and a later toggle agree.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LOCKUP_STACKS } from "./brandLockup";
import { DEFAULT_THEME, THEME_CHROME_COLORS, THEME_STORAGE_KEY } from "./theme";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

// ---------------------------------------------------------------------------
// The files, read once
// ---------------------------------------------------------------------------

const manifestPath = resolve(repoRoot, "public", "manifest.webmanifest");
const indexPath = resolve(repoRoot, "index.html");

check("public/manifest.webmanifest exists", existsSync(manifestPath), manifestPath);
check("index.html exists", existsSync(indexPath), indexPath);

const manifestText = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : "{}";
const indexHtml = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";

/** The manifest, or a failure that names the file rather than crashing at parse time. */
let manifest: Record<string, any> = {};
try {
  manifest = JSON.parse(manifestText);
  check("manifest parses as JSON", true);
} catch (error) {
  check("manifest parses as JSON", false, String(error));
}

// ---------------------------------------------------------------------------
// 1. The name, pinned to the two places the product's name already lives
// ---------------------------------------------------------------------------

const titleMatch = indexHtml.match(/<title>([^<]*)<\/title>/);
const ogTitleMatch = indexHtml.match(/<meta\s+property="og:title"\s+content="([^"]*)"/);
const title = titleMatch ? titleMatch[1] : "";
const ogTitle = ogTitleMatch ? ogTitleMatch[1] : "";

check(
  "index.html still has a <title>",
  title !== "",
  "the name is pinned in three places; none may vanish"
);
check("index.html still has an og:title", ogTitle !== "");
equal("index.html's <title> and og:title agree", title, ogTitle);

equal("manifest.name is index.html's <title>", manifest.name, title);
equal("manifest.short_name is index.html's <title>", manifest.short_name, title);
check(
  "manifest.name is FuruIndex (§T149/§T150's name)",
  manifest.name === "FuruIndex",
  `got ${JSON.stringify(manifest.name)} -- a PWA that installs under another name is a rename nobody made`
);
check(
  "manifest.short_name fits a launcher label",
  typeof manifest.short_name === "string" &&
    manifest.short_name.length > 0 &&
    manifest.short_name.length <= 12,
  `got ${JSON.stringify(manifest.short_name)} -- Android truncates past ~12 characters`
);
check(
  "manifest.description matches the page's meta description",
  manifest.description ===
    (indexHtml.match(/<meta\s+name="description"\s+content="([^"]*)"/) || [])[1],
  "the two descriptions are one sentence; read one, not two"
);

// ---------------------------------------------------------------------------
// 2. The installability contract
// ---------------------------------------------------------------------------

equal("manifest.display is standalone", manifest.display, "standalone");
check(
  "manifest.start_url is origin-relative",
  typeof manifest.start_url === "string" && manifest.start_url.startsWith("/"),
  `got ${JSON.stringify(manifest.start_url)} -- an absolute URL with a host bakes one deployment in`
);
/**
 * **`/` and not `/?view=feed`.** Navigation is query-string based (§T142: `/?view=brands`,
 * deliberately, because `/brands` would 404 behind a single `@app.get("/")`), and a query
 * string survives a PWA launch untouched — so `start_url: "/"` restores whatever view the
 * URL names, and the feed is the one view a bare origin promises.
 */
equal("manifest.start_url is the bare origin", manifest.start_url, "/");
equal("manifest.scope is the bare origin", manifest.scope, "/");

check(
  "manifest.theme_color is a hex colour",
  /^#[0-9a-fA-F]{6}$/.test(String(manifest.theme_color)),
  `got ${JSON.stringify(manifest.theme_color)}`
);
check(
  "manifest.background_color is a hex colour",
  /^#[0-9a-fA-F]{6}$/.test(String(manifest.background_color)),
  `got ${JSON.stringify(manifest.background_color)}`
);
/**
 * The one `theme_color` a manifest can carry is the DARK one, because dark is the default.
 * Pinned against `theme.ts`'s table rather than against a literal, so moving the palette
 * moves both or fails here.
 */
equal(
  "manifest.theme_color is the DARK chrome colour (the default theme)",
  String(manifest.theme_color).toLowerCase(),
  THEME_CHROME_COLORS[DEFAULT_THEME].toLowerCase()
);
check(
  "DEFAULT_THEME is dark, which is what makes one theme_color defensible",
  DEFAULT_THEME === "dark"
);

// ---------------------------------------------------------------------------
// 3. Icons: declared sizes, maskable coverage, and the files on disk
// ---------------------------------------------------------------------------

const icons = Array.isArray(manifest.icons) ? (manifest.icons as any[]) : [];
check(
  "manifest.icons is a non-empty array",
  icons.length > 0,
  `got ${JSON.stringify(manifest.icons)}`
);

const sizesOf = (icon: any): string[] => String(icon.sizes || "").split(/\s+/).filter(Boolean);
const hasSize = (size: string, purpose?: string): boolean =>
  icons.some(
    (icon) =>
      sizesOf(icon).includes(size) &&
      (purpose === undefined || String(icon.purpose || "any") === purpose)
  );

check("an icon declares 192x192", hasSize("192x192"));
check("an icon declares 512x512", hasSize("512x512"));
check(
  "a maskable icon is declared (Android's adaptive shape)",
  icons.some((icon) => String(icon.purpose || "").includes("maskable")),
  "without one, Android puts the artwork in a white pill"
);
check("the 192 has a maskable variant", hasSize("192x192", "maskable"), "the maskable set must cover both sizes; Android picks by DPI");
check("the 512 has a maskable variant", hasSize("512x512", "maskable"));
check(
  "every icon declares image/png",
  icons.every((icon) => icon.type === "image/png"),
  JSON.stringify(icons.map((icon) => icon.type))
);

/**
 * **Every `src` resolves to a file in this repo**, resolved the way Vite does: `public/` is
 * the root of the served URLs, so `/pwa/icon-192.png` is `public/pwa/icon-192.png`. That
 * directory is what `COPY public ./public` puts in the Node stage and what `vite build`
 * copies into `dist/` (which becomes `/app/web`), so a hit here is a hit in the image.
 */
const publicFile = (url: string): string => resolve(repoRoot, "public", url.replace(/^\//, ""));

for (const icon of icons) {
  const src = String(icon.src || "");
  check(`icon src is root-relative (${src})`, src.startsWith("/"), `got ${JSON.stringify(icon.src)}`);
  const path = publicFile(src);
  check(`icon file exists on disk (${src})`, existsSync(path), `missing ${path}`);
  if (!existsSync(path)) continue;
  // The declared size is what Android selects BY, so it is compared to the PNG's own IHDR
  // rather than trusted. No image library: the signature is the first 8 bytes, then the
  // IHDR's length and type, and width/height are big-endian uint32 at offsets 16 and 20.
  const header = readFileSync(path).subarray(0, 24);
  const isPng = header
    .subarray(0, 8)
    .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  check(`icon file is a PNG (${src})`, isPng, "not the PNG signature");
  if (!isPng) continue;
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  for (const size of sizesOf(icon)) {
    const [w, h] = size.split("x").map(Number);
    check(
      `declared ${size} is the file's real size (${src})`,
      width === w && height === h,
      `file is ${width}x${height}`
    );
  }
}

// ---------------------------------------------------------------------------
// 4. index.html points at the manifest, and at the files it names
// ---------------------------------------------------------------------------

const manifestLink = indexHtml.match(/<link\s+rel="manifest"\s+href="([^"]*)"/);
check("index.html links the manifest", manifestLink !== null, "without it nothing is installable");
if (manifestLink) {
  equal("the manifest href is /manifest.webmanifest", manifestLink[1], "/manifest.webmanifest");
  /**
   * **The href resolves to something the server actually serves**, checked in two halves
   * because either alone can lie: the file must exist in `public/` (what the build carries),
   * and `python_app/app.py` must have a route for that exact path — a file with no route is
   * still a 404.
   */
  const served = manifestLink[1];
  check(
    "the manifest file exists in public/",
    existsSync(publicFile(served)),
    `${publicFile(served)} missing -- the link would 404`
  );
  /**
   * **The server half needs `python_app/`, and says which mode it is in.** The Dockerfile's
   * `check` stage copies only the front end (`index.html`, `src/`, `public/`, the configs),
   * so `python_app/app.py` is genuinely absent inside `docker build --target check`.
   *
   * - **no `python_app/app.py`** -> this is the check stage; the route cannot be read here,
   *   so the suite prints `SKIPPED` and counts nothing. Failing would be a gate nobody can
   *   turn green from inside the image, which is how a gate gets switched off — the same
   *   reasoning `feedLabels.test.ts` records for `docs/`.
   * - **`python_app/` present but the route missing** -> a local run, and this is the case
   *   the check is actually asserting.
   *
   * The file-in-`public/` half above runs in BOTH modes, so the build still proves the link
   * resolves to a file the image carries.
   */
  const serverPath = resolve(repoRoot, "python_app", "app.py");
  const canSeeServer = existsSync(serverPath);
  if (!canSeeServer) {
    console.log(
      "pwa:   server half: SKIPPED -- python_app/ is not in this stage, so the route and " +
        "its media type are NOT CHECKED HERE"
    );
  } else {
    const serverSource = readFileSync(serverPath, "utf8");
    check(
      `python_app/app.py serves ${served}`,
      serverSource.includes(`@app.get("${served}")`),
      `no @app.get("${served}") -- a file with no route is a 404`
    );
    // The media type is pinned because the spec names it, NOT because a browser here
    // punished another one: Chromium 159 and Firefox both accepted this manifest served as
    // text/plain (measured 2026-12-26, recorded in the §T176 card). The pin keeps the
    // response correct-by-spec even though today's browsers are forgiving -- and the comment
    // says so, so the next reader does not inherit a claim this card did not measure.
    check(
      "the manifest route states application/manifest+json",
      serverSource.includes('media_type="application/manifest+json"'),
      "the spec names this type; the route should not rely on a host mime table's guess"
    );
    check(
      "the /pwa icon mount exists",
      serverSource.includes('app.mount("/pwa"'),
      "the icons live in public/pwa/, which nothing else mounts"
    );
  }
}

const appleLink = indexHtml.match(/<link\s+rel="apple-touch-icon"[^>]*href="([^"]*)"/);
check(
  "index.html links an apple-touch-icon",
  appleLink !== null,
  "iOS ignores the manifest's icons for its home-screen tile"
);
if (appleLink) {
  check(
    "the apple-touch-icon file exists in public/",
    existsSync(publicFile(appleLink[1])),
    `${publicFile(appleLink[1])} missing`
  );
  check(
    "the apple-touch-icon is declared at 180x180",
    /sizes="180x180"/.test(indexHtml),
    "current iOS reads the 180 tile; that is why it is not the 192"
  );
  const header = existsSync(publicFile(appleLink[1]))
    ? readFileSync(publicFile(appleLink[1])).subarray(0, 24)
    : Buffer.alloc(0);
  check(
    "the apple-touch-icon really is 180x180",
    header.length === 24 && header.readUInt32BE(16) === 180 && header.readUInt32BE(20) === 180,
    header.length === 24 ? `${header.readUInt32BE(16)}x${header.readUInt32BE(20)}` : "unreadable"
  );
}

// ---------------------------------------------------------------------------
// 5. The theme problem: chrome follows the APP, never the OS
// ---------------------------------------------------------------------------

const themeMeta = indexHtml.match(/<meta\s+name="theme-color"\s+content="([^"]*)"\s*\/?>/);
check("index.html declares a theme-color meta", themeMeta !== null);
/**
 * **No `prefers-color-scheme` variant anywhere in `index.html`.** That media query tracks
 * the operating system, and this app's theme is a stored preference (`fi_theme`) the reader
 * toggles inside the app. The two disagree the moment a reader picks OLED on a light
 * desktop, and a `(prefers-color-scheme: dark)` meta would paint light chrome over a black
 * window. The inline script writes the app's own theme instead; that is the decision.
 */
check(
  "index.html has NO prefers-color-scheme theme-color variant",
  !/theme-color[^>]*prefers-color-scheme/.test(indexHtml) &&
    !/prefers-color-scheme[^>]*theme-color/.test(indexHtml),
  "it tracks the OS, not the in-app toggle -- the card rejects it on purpose"
);
check(
  "the theme-color meta's first-paint value is the DARK chrome colour",
  themeMeta !== null && themeMeta[1].toLowerCase() === THEME_CHROME_COLORS.dark.toLowerCase(),
  `got ${JSON.stringify(themeMeta && themeMeta[1])}`
);
check(
  "index.html's inline script reads the same fi_theme key",
  indexHtml.includes(`localStorage.getItem("${THEME_STORAGE_KEY}")`)
);
for (const theme of ["light", "dark", "oled"] as const) {
  check(
    `index.html's inline script writes the ${theme} chrome colour`,
    indexHtml.includes(`"${THEME_CHROME_COLORS[theme]}"`),
    `missing ${THEME_CHROME_COLORS[theme]} for ${theme}`
  );
}
check(
  "theme.ts and index.html share one table of chrome colours",
  Object.values(THEME_CHROME_COLORS).every((colour) => indexHtml.includes(`"${colour}"`)),
  "two copies of the palette drift; the suite compares them"
);

// ---------------------------------------------------------------------------
// 6. Tier 1 means NO service worker, and the suite says so out loud
// ---------------------------------------------------------------------------

const publicEntries = existsSync(resolve(repoRoot, "public"))
  ? (readdirSync(resolve(repoRoot, "public"), { recursive: true }) as string[]).map(String)
  : [];
check(
  "public/ carries no service worker (§T176 is tier 1 by decision)",
  !publicEntries.some((name) => /(^|\/)sw\.js$|service-worker|serviceworker/i.test(name)),
  "an offline cache is a separate card with its own rule about /api/*"
);
check(
  "index.html registers no service worker",
  !/serviceWorker\s*\.\s*register/.test(indexHtml) &&
    !/navigator\.serviceWorker/.test(indexHtml)
);
check(
  "the manifest declares no service-worker or offline field",
  !Object.keys(manifest).some((key) => /serviceworker|cache/i.test(key)),
  JSON.stringify(Object.keys(manifest))
);

// ---------------------------------------------------------------------------
// 7. T186 - the icons follow the Pair A badge, and the boot shell carries the title
//
// T184 gave the header badge its final sizes and deliberately did NOT regenerate the
// launcher art (T176), so the icons kept painting the OLD badge: a 20 px glyph in the Noto
// subset. T186 moves the generator to the Pair A badge's own numbers and adds the in-page
// boot shell the owner asked for. Both halves are pinned here, because both can drift
// silently: a constant inside a Python tool is invisible to `tsc`, and a shell inside
// `index.html` is invisible to every component test.
// ---------------------------------------------------------------------------

/**
 * **T186: the maskable safe-zone coverage, measured off the shipped pixels.**
 *
 * §T176's card asserted the ink was "inside Material's inner circle (radius 40 %)". §T186 moved
 * the glyph to Pair A's 29 px inside the same 42.5 px box, and it is now *wider* than the 80 %
 * safe square. That is a consequence of the owner's instruction ("consistent with Pair A
 * badge"), and it is shipped — but a number that was true before and is not true now must be
 * *pinned at its new value*, so a later edit cannot make the crop worse without a failing check.
 *
 * Decoded here with `node:zlib` and the PNG spec's own five row filters — the same
 * standard-library-only approach the generator uses (no image library, no new dependency).
 */
/** Decode an 8-bit non-interlaced RGB/RGBA PNG into per-row byte arrays. */
const decodePng = (path: string): { w: number; h: number; ch: number; rows: Buffer[] } | null => {
  const data = readFileSync(path);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!data.subarray(0, 8).equals(sig)) return null;
  let w = 0, h = 0, bitDepth = 0, colourType = 0, interlace = 0;
  const chunks: Buffer[] = [];
  let off = 8;
  while (off < data.length) {
    const len = data.readUInt32BE(off);
    const kind = data.subarray(off + 4, off + 8).toString("latin1");
    const body = data.subarray(off + 8, off + 8 + len);
    if (kind === "IHDR") {
      w = body.readUInt32BE(0);
      h = body.readUInt32BE(4);
      bitDepth = body[8];
      colourType = body[9];
      interlace = body[12];
    } else if (kind === "IDAT") chunks.push(body);
    else if (kind === "IEND") break;
    off += 12 + len;
  }
  const ch = colourType === 6 ? 4 : colourType === 2 ? 3 : 0;
  if (!ch || bitDepth !== 8 || interlace !== 0) return null;
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = w * ch;
  const prev = Buffer.alloc(stride);
  const rows: Buffer[] = [];
  let pos = 0;
  for (let y = 0; y < h; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const line = Buffer.from(raw.subarray(pos, pos + stride));
    pos += stride;
    for (let i = 0; i < stride; i += 1) {
      const a = i >= ch ? line[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      let x = line[i];
      if (filter === 1) x += a;
      else if (filter === 2) x += b;
      else if (filter === 3) x += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        x += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = x & 0xff;
    }
    prev.set(line);
    rows.push(line);
  }
  return { w, h, ch, rows };
};

/** The fraction of ink pixels outside a maskable safe region (0 = none). */
const inkOutside = (
  decoded: { w: number; h: number; ch: number; rows: Buffer[] },
  region: "circle" | "square"
): { total: number; outside: number; pct: number } => {
  const { w, h, ch, rows } = decoded;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const rCircle = 0.4 * w;
  const lo = 0.1 * w;
  const hi = w - 0.1 * w;
  let total = 0;
  let outside = 0;
  for (let y = 0; y < h; y += 1) {
    const row = rows[y];
    for (let x = 0; x < w; x += 1) {
      const b = x * ch;
      const luma = (299 * row[b] + 587 * row[b + 1] + 114 * row[b + 2]) / 1000;
      if (luma <= 160) continue;
      total += 1;
      if (region === "circle") {
        if (Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) > rCircle) outside += 1;
      } else if (!(lo - 0.5 <= x && x <= hi - 0.5 && lo - 0.5 <= y && y <= hi - 0.5)) {
        outside += 1;
      }
    }
  }
  return { total, outside, pct: total ? (100 * outside) / total : 0 };
};

check(
  "T186 the maskable 512 PNG decodes (the safe-zone numbers below are measured, not asserted)",
  decodePng(resolve(repoRoot, "public", "pwa", "icon-512-maskable.png")) !== null
);
{
  const maskablePath = resolve(repoRoot, "public", "pwa", "icon-512-maskable.png");
  const decoded = decodePng(maskablePath);
  if (decoded) {
    const circle = inkOutside(decoded, "circle");
    const square = inkOutside(decoded, "square");
    check(
      "T186 the maskable 512 ink is the Pair A 29 px glyph (wider than the 80 % safe square)",
      circle.total > 0 && circle.pct > 0,
      `ink is ${circle.total} px and ${circle.pct.toFixed(1)} % of it is outside the inner circle -- ` +
        "a 0 here means the glyph is back at the old 20 px size, or shrank to fit the safe zone"
    );
    check(
      "T186 NOT MORE than 13.5 % of the maskable 512 ink falls outside Material's inner circle",
      circle.pct <= 13.6,
      `measured ${circle.pct.toFixed(1)} % (${circle.outside} of ${circle.total} ink px) -- a `
        + "smaller glyph or more maskable padding is the fix; this pin fails when the crop gets worse"
    );
    check(
      "T186 NOT MORE than 4.6 % of the maskable 512 ink falls outside the inner 80 % square",
      square.pct <= 4.7,
      `measured ${square.pct.toFixed(1)} % (${square.outside} of ${square.total} ink px)`
    );
  }
}

/**
 * **The generator's token equals the badge's rendered class.** The two live in different
 * languages (`python_app/tools/make_pwa_icons.py` and `src/utils/brandLockup.ts`), so this
 * suite is the only place they can be compared. The Pair A size is read off the class list
 * that actually renders (`LOCKUP_STACKS.A.badge`) rather than off a literal, so the next
 * T184-style edit to the lockup fails here until the icons are regenerated.
 */
const generatorPath = resolve(repoRoot, "python_app", "tools", "make_pwa_icons.py");
/**
 * **The generator half needs `python_app/`, which is NOT in the Docker `check` stage.** The
 * Dockerfile's `check` stage copies only the front end (`index.html`, `src/`, `public/`, the
 * configs), so `python_app/tools/make_pwa_icons.py` is genuinely absent inside
 * `docker build --target check`. The reasoning is the server-half block's above, and it is
 * the same judgement `feedLabels.test.ts` records for `docs/`: a check nobody can turn green
 * from inside the image is a check that gets switched off. So it prints `SKIPPED` there and
 * counts nothing; run locally, it checks every token.
 */
const canSeeGenerator = existsSync(generatorPath);
const generatorSource = canSeeGenerator ? readFileSync(generatorPath, "utf8") : "";
if (!canSeeGenerator) {
  console.log(
    "pwa:   T186 generator half: SKIPPED -- python_app/ is not in this stage, so the icon " +
      "generator's tokens and the Dela subset are NOT CHECKED HERE"
  );
}
if (canSeeGenerator) {
  check(
    "T186 the icon generator still exists (the art is generated, never hand-drawn)",
    generatorSource !== "",
    `${generatorPath} missing -- the PNGs would have no source of truth (T176)`
  );
}

/** One `NAME = <number>` line out of the generator, or null when the line is gone. */
const generatorNumber = (name: string): number | null => {
  const match = generatorSource.match(new RegExp(`^${name}\\s*=\\s*(-?[0-9.]+)\\s*$`, "m"));
  return match ? Number(match[1]) : null;
};

if (generatorSource) {
  const pairABadge = LOCKUP_STACKS.A.badge;
  const pairASizeMatch = pairABadge.match(/text-\[(\d+(?:\.\d+)?)px\]/);
  const pairASize = pairASizeMatch ? Number(pairASizeMatch[1]) : null;
  check(
    "T184 Pair A's badge still declares its size as text-[<n>px]",
    pairASize !== null,
    `could not read a px size off LOCKUP_STACKS.A.badge: ${pairABadge.slice(0, 160)}`
  );
  equal(
    "T186 the generator's BADGE_FONT IS the Pair A badge's text-[29px]",
    generatorNumber("BADGE_FONT"),
    pairASize
  );
  equal("T186 BADGE_FONT is 29.0 (was 20.0 before this card)", generatorNumber("BADGE_FONT"), 29);
  equal(
    "T186 BADGE_BOX stays 42.5 - T184's bare box with its 1 px transparent border",
    generatorNumber("BADGE_BOX"),
    42.5
  );
  equal("T186 BADGE_RADIUS stays 7.5", generatorNumber("BADGE_RADIUS"), 7.5);
  equal("T186 BADGE_TRACKING stays -0.02", generatorNumber("BADGE_TRACKING"), -0.02);
  equal(
    "T186 BADGE_BORDER stays 1.0 (the 40.5 px content box depends on it)",
    generatorNumber("BADGE_BORDER"),
    1
  );
  equal(
    "T186 the icon paints Pair A's weight, 400 (font-normal)",
    generatorNumber("BADGE_WEIGHT"),
    400
  );
}

// ---------------------------------------------------------------------------
// 8. T186 - WHICH FACE paints the icon, and the committed subset that makes it offline
//
// The owner asked for "consistent with Pair A badge": Dela Gothic One 400 at text-[29px].
// Dela is a NETWORK face in the app (T169) and the icon generator must run with no network,
// so the choice was between (a) committing a 2-glyph subset beside the tool and painting
// with it, or (b) keeping T149/T175's Noto backstop and shipping an icon that is not the
// badge. (a) was taken, and this block is what keeps it true: the face name, the stack
// order, and the file's own bytes. The subset is a GENERATOR INPUT - it is not in src/, not
// imported by the app, not in the bundle and not served; the PNG is the artefact.
// ---------------------------------------------------------------------------

if (generatorSource) {
  check(
    "T186 the painting face is Dela Gothic One (BADGE_FACE = DelaGothicOne)",
    /^BADGE_FACE\s*=\s*"DelaGothicOne"\s*$/m.test(generatorSource),
    "without this the icon paints T149's Noto backstop, not the Pair A badge"
  );
  check(
    "T186 the generator's stack is Dela first, FuruIndexMonogram second, generic serif last",
    generatorSource.includes("font-family: '{BADGE_FACE}', '{BACKSTOP_FACE}', serif"),
    "the icon's stack must be the badge's stack: display face, backstop, serif"
  );
  // The docstring DOCUMENTS the Google Fonts recipe the two subsets were cut with, so the
  // check is over the executable lines only: strip the module docstring and the `#` comments
  // first (the T51/T112 rule - a claim in a comment is a substring).
  const generatorCode = generatorSource
    .replace(/"""[\s\S]*?"""/, "")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  check(
    "T186 the generator's CODE names no font CDN - both faces are data: URIs",
    !/fonts\.(googleapis|gstatic)\.com/.test(generatorCode),
    "a generator that reaches the network fails on a machine with none"
  );
  check(
    "T186 the generator embeds BOTH font files (the painting face and the backstop)",
    generatorSource.includes("badge_font_b64") && generatorSource.includes("backstop_b64"),
    "one of the two @font-face blocks lost its source"
  );
}

if (canSeeGenerator) {
  const delaFontPath = resolve(
    repoRoot,
    "python_app",
    "tools",
    "fonts",
    "dela-gothic-one-monogram.woff2"
  );
  const delaFont = existsSync(delaFontPath) ? readFileSync(delaFontPath) : Buffer.alloc(0);
  check(
    "T186 the Dela Gothic One 2-glyph subset is committed beside the generator",
    delaFont.byteLength > 0,
    `${delaFontPath} missing -- the generator would refuse to run or paint a fallback face`
  );
  check(
    "T186 the Dela subset is a WOFF2 (the wOF2 signature), not a TTF or a WOFF",
    delaFont.byteLength > 4 && delaFont.subarray(0, 4).toString("latin1") === "wOF2",
    `signature was ${JSON.stringify(delaFont.subarray(0, 4).toString("latin1"))}`
  );
  equal(
    "T186 the Dela subset is 872 bytes - a 2-glyph cut, not the whole face",
    delaFont.byteLength,
    872
  );
  check(
    "T186 the Dela subset lives under python_app/tools/, NOT in src/ (it does not ship)",
    !existsSync(resolve(repoRoot, "src", "fonts", "dela-gothic-one-monogram.woff2")) &&
      !existsSync(resolve(repoRoot, "public", "dela-gothic-one-monogram.woff2")),
    "a generator input must not become a runtime font request"
  );
}
const notoFontPath = resolve(repoRoot, "src", "fonts", "furuindex-monogram.woff2");
const notoFont = existsSync(notoFontPath) ? readFileSync(notoFontPath) : Buffer.alloc(0);
equal(
  "T186 the Noto backstop is untouched at T175's 1,068 bytes",
  notoFont.byteLength,
  1068
);

// ---------------------------------------------------------------------------
// 9. T186 - the BOOT SHELL: the icon and FuruIndex under it, inside #root
//
// The owner's second sentence: "add the full title under the icon when opening the pwa up?
// i.e. the short loading screen". Chrome's splash paints manifest.name BELOW the 512 icon
// already (nothing for this manifest to add) and iOS's launch screen ignores the manifest.
// The deterministic lever on every platform is the in-page shell inside #root, which paints
// from an inline rule in the head before the bundle arrives and is REPLACED by React on
// mount (React 19 clears the container's children; measured, pageerror []). This block pins
// the markup, the theme keying and the fact that React, not the shell, owns the page after
// mount.
// ---------------------------------------------------------------------------

const MARK_GLYPH = "\u53e4i";
const bootShellMatch = indexHtml.match(/<div id="boot-shell"[^>]*>[\s\S]*?<\/div>/);
check(
  "T186 index.html carries the boot shell inside #root",
  bootShellMatch !== null,
  "no #boot-shell markup -- the owner's title-under-the-icon is missing"
);
const bootShell = bootShellMatch ? bootShellMatch[0] : "";
check(
  "T186 the boot shell holds the lockup's own glyph as its mark",
  bootShell.includes(MARK_GLYPH),
  `the shell's mark was: ${bootShell.slice(0, 160)}`
);
check(
  "T186 the boot shell holds the full title FuruIndex under the icon",
  /class="boot-wordmark">FuruIndex</.test(bootShell),
  "the wordmark is missing the app's own name"
);
check(
  "T186 the boot shell is aria-hidden (the h1 aria-label already says FuruIndex)",
  /<div id="boot-shell"[^>]*aria-hidden="true"/.test(indexHtml),
  "an unmarked shell would announce the name twice"
);
check(
  "T186 #root holds the boot shell and nothing else before React mounts",
  /<div id="root">\s*<div id="boot-shell"/.test(indexHtml) &&
    /<\/div>\s*<script type="module" src="\/src\/main\.tsx"><\/script>/.test(indexHtml),
  "something else in <body> would sit beside or after the shell"
);
check(
  "T186 the shell is painted from an inline <style> in the head (before the bundle)",
  /#boot-shell \{[\s\S]*?\}/.test(indexHtml) && /#boot-shell \.boot-mark \{/.test(indexHtml),
  "without the inline rule the shell would wait for the CSS bundle and flash un-styled"
);
check(
  "T186 the shell's mark is Pair A's badge (Dela Gothic One, 29 px, weight 400)",
  /#boot-shell \.boot-mark \{[\s\S]*?'Dela Gothic One'[\s\S]*?font-weight: 400;[\s\S]*?font-size: 29px;/.test(
    indexHtml
  ),
  "the shell's mark must be the header badge so the two agree on screen"
);
check(
  "T186 the shell's wordmark is Pair A's wordmark (Zilla Slab 700, 31.5 px)",
  /#boot-shell \.boot-wordmark \{[\s\S]*?'Zilla Slab'[\s\S]*?font-weight: 700;[\s\S]*?font-size: 31\.5px;/.test(
    indexHtml
  ),
  "the shell's wordmark must be the header wordmark"
);
check(
  "T186 the shell follows all three themes through the data-theme attribute",
  indexHtml.includes('html[data-theme="oled"] #boot-shell') &&
    indexHtml.includes('html[data-theme="light"] #boot-shell'),
  "the shell would fight the theme the existing script sets"
);
check(
  "T186 the shell covers the viewport so React's first paint cannot shift it",
  /#boot-shell \{[\s\S]*?position: fixed;[\s\S]*?inset: 0;/.test(indexHtml),
  "an in-flow shell would move the page the moment React replaces it"
);
check(
  "T186 the shell is hidden on a URL that names a destination other than the feed",
  indexHtml.includes('html[data-boot="off"] #boot-shell') &&
    indexHtml.includes('dataset.boot = "off"') &&
    indexHtml.includes("new URLSearchParams(location.search"),
  "without the switch a bookmarked /?view=brands would flash the feed's splash"
);
check(
  "T186 the shell is replaced by React: main.tsx mounts App into #root",
  (() => {
    const mainPath = resolve(repoRoot, "src", "main.tsx");
    const mainSrc = existsSync(mainPath) ? readFileSync(mainPath, "utf8") : "";
    return (
      mainSrc.includes("createRoot(document.getElementById('root')!)") &&
      mainSrc.includes("<App />")
    );
  })(),
  "if main.tsx stopped mounting into #root the shell would never be replaced"
);
check(
  "T186 the shell adds no non-standard manifest field (no splash_screen)",
  !Object.keys(manifest).some((key) => /splash/i.test(key)),
  `manifest keys: ${JSON.stringify(Object.keys(manifest))}`
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`\npwa: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((f) => console.error(`  - ${f}`));
  throw new Error(`${failures.length} pwa assertion(s) failed`);
}

console.log(`pwa: ${checks} checks passed`);