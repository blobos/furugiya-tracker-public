import { PlatformType } from '../types';
import { PLATFORM_CONFIGS } from './platforms';

/**
 * Platforms whose scans are parked, mirroring `python_app/config.py` ->
 * `DISABLED_PLATFORMS` (2nd Street + RAGTAG both sit behind the Akamai edge that
 * answers this host with HTTP 403 -- TASKS.md section T1). Rows can still exist in the
 * seed data, in a stale localStorage cache or behind a one-off `DISABLED_PLATFORMS=""`
 * probe, so every feed view filters them out client-side as well as on the backend.
 *
 * This constant is the offline fallback only: `hydrateDisabledPlatforms()` adopts the
 * authoritative list from `/api/stats` (`disabled_platforms`) at boot, so the frontend
 * cannot drift from `config.py`. Drop an entry once the T1 egress work makes the
 * platform reachable again.
 */
export const DISABLED_PLATFORMS: PlatformType[] = ['2ndstreet', 'ragtag'];

let parked = new Set<PlatformType>(DISABLED_PLATFORMS);

/**
 * Adopt the backend's list. Unknown names are ignored. Only skip calling this when the
 * field is missing from the response: an empty array is meaningful (`DISABLED_PLATFORMS=""`
 * means the scanners reach everything again).
 */
export const hydrateDisabledPlatforms = (platforms: readonly string[]): void => {
  const known = new Set<string>(Object.keys(PLATFORM_CONFIGS));
  parked = new Set(platforms.filter((name): name is PlatformType => known.has(name)));
};

export const isPlatformDisabled = (platform: PlatformType): boolean => parked.has(platform);

/**
 * The parked platforms, as the list the backend published (§T100).
 *
 * The brand page's row classifier is *told* which platforms are parked rather than importing
 * this set, so the rule stays in one place (here, hydrated from `GET /api/stats`) and the
 * classifier carries no boot-order dependency. An empty list is meaningful — `DISABLED_PLATFORMS=""`
 * on the backend means everything is scanned again — so this never falls back to the constant.
 */
export const parkedPlatformNames = (): string[] => [...parked];
