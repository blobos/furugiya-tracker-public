import { readStorageValue } from "./storageMigration";

export type ThemeMode = "light" | "dark" | "oled";

export const THEME_STORAGE_KEY = "fi_theme";
export const DEFAULT_THEME: ThemeMode = "dark";

export interface ThemeOption {
  id: ThemeMode;
  label: string;
  description: string;
  buttonId: string;
}

export const THEME_OPTIONS: readonly ThemeOption[] = [
  {
    id: "light",
    label: "Light",
    description: "Bright surfaces for daytime browsing",
    buttonId: "btn-theme-light",
  },
  {
    id: "dark",
    label: "Dark (Current)",
    description: "Default midnight slate palette",
    buttonId: "btn-theme-dark",
  },
  {
    id: "oled",
    label: "OLED Dark",
    description: "True #000000 black background for OLED screens",
    buttonId: "btn-theme-oled",
  },
];

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "oled";
}

export function toThemeMode(value: unknown): ThemeMode {
  return isThemeMode(value) ? value : DEFAULT_THEME;
}

export function readTheme(
  storage?: { getItem(key: string): string | null } | null
): ThemeMode {
  return toThemeMode(readStorageValue(storage, THEME_STORAGE_KEY));
}

export function saveTheme(
  theme: ThemeMode,
  storage?: { setItem(key: string, value: string): void } | null
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(THEME_STORAGE_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

/**
 * **§T176: the address bar's colour, per theme.** The manifest can carry exactly ONE
 * `theme_color` (the dark one, since dark is the default), so the colour a reader
 * actually sees while the installed window is open comes from the `theme-color` meta
 * tag — and that tag has to follow the IN-APP theme, not the OS.
 *
 * The values are what the header actually renders, sampled rather than picked:
 * `#10131a` is `bg-[#11141b]/90` composited over the `#0b0c10` canvas (dark), `#fefeff`
 * is `rgba(255,255,255,.92)` over `#f4f6f9` (light, `src/index.css`), and `#000000` is
 * the OLED canvas. `index.html`'s inline script writes the same three from the same
 * `fi_theme` value, so the first paint and every later toggle can never disagree.
 */
export const THEME_CHROME_COLORS: Readonly<Record<ThemeMode, string>> = {
  light: "#fefeff",
  dark: "#10131a",
  oled: "#000000",
};

export function applyTheme(
  theme: ThemeMode,
  doc?:
    | {
        documentElement: { dataset: Record<string, string | undefined> };
        querySelector?: (selector: string) => { setAttribute(name: string, value: string): void } | null;
      }
    | null
): void {
  const target = doc ?? (typeof document !== "undefined" ? document : null);
  if (!target) return;
  target.documentElement.dataset.theme = theme;
  // Optional on the duck-typed parameter on purpose: the suite's fake document is a
  // dataset and nothing else, and a missing query method must not make a theme change
  // throw. Absent tag, no update -- the inline script already wrote the first paint.
  const meta = target.querySelector?.('meta[name="theme-color"]');
  meta?.setAttribute("content", THEME_CHROME_COLORS[theme]);
}
