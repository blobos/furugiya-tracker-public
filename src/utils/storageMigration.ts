/**
 * §T148: move every stored preference from the `jdf_` prefix to `fi_`.
 *
 * The owner's words (2026-12-14): *"1 Yes, rename it with the migration."* and *"You need to make
 * 100000% sure that nothing is lost or screwed during migration so be as careful as you can."*
 *
 * This module is pure (it takes a `Storage`-like object and returns a report) so the discipline can
 * be pinned in `storageMigration.test.ts` without a DOM — the check image has no `localStorage`.
 *
 * ## The rules, and why each one exists
 *
 * 1. **Never overwrite.** If `fi_<name>` already exists, both keys are left alone and the pair is
 *    *skipped*. A newer `fi_` value must never be clobbered by a stale `jdf_` one on a later load.
 * 2. **Copy first, verify second, delete third.** `fi_<name>` is written, read back, and compared
 *    with the `jdf_<name>` value byte-for-byte. Only on an exact match is the old key removed — the
 *    same verify-then-delete discipline `seenState.clearLegacySeen()` applies to `clear_local_key`.
 * 3. **A failure leaves the old key intact.** If `setItem` throws (quota, private mode, a hostile
 *    browser) or the read-back differs, `jdf_<name>` stays and the pair is reported *failed*. The old
 *    key is the user's only copy until the copy is proven.
 * 4. **Never `clear()`.** Not here, not in a fallback, not "just to be safe".
 * 5. **Idempotent.** A second run finds no `jdf_` keys and changes nothing.
 * 6. **Enumeration, not a typed list.** The copy walks the storage's own keys, so a versioned or
 *    dynamic key this module was never told about (`fi_fx_rate_v2:<pair>`, `fi_only_detailed_v2`)
 *    migrates too — a hand-maintained list is exactly how a preference gets stranded.
 *
 * Belt and braces (rule 8 of the card): `readStorageValue()` is the read-both fallback readers use
 * for one release — `getItem('fi_x') ?? getItem(old prefix + 'x')` — so even a copy that silently
 * failed cannot strand a value the old key still holds. The prefix literals live here, once.
 */

/** The new prefix. **One** spelling: every `fi_` key is `FI_PREFIX` + the old suffix. */
export const FI_PREFIX = "fi_";

/** The old prefix. Named here — and only here — so the rename has exactly one place to look back. */
export const JDF_PREFIX = "jdf_";

/** A `Storage`-like view: the seam `localStorage` answers, and the seam the test's fake stands in for. */
export interface MigratableStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export interface StorageMigrationReport {
  migrated: string[];
  skipped: string[];
  failed: string[];
}

/** `jdf_seen_items` -> `fi_seen_items`; `jdf_fx_rate_v2:JPY->HKD` -> its `fi_` twin. */
export function migratedKeyName(oldKey: string): string {
  return FI_PREFIX + oldKey.slice(JDF_PREFIX.length);
}

/**
 * Snapshot the storage's old-prefixed keys **before** writing anything. Enumerating while mutating
 * would skip entries (`removeItem` renumbers `key(i)`), which is how a migration moves 11 of 15 keys.
 */
export function legacyStorageKeys(storage: MigratableStorage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null && key.startsWith(JDF_PREFIX)) keys.push(key);
  }
  return keys;
}

/**
 * Move every old-prefixed key in `storage` to its `fi_` twin, under the rules at the top. Never
 * throws: a storage that refuses at any point reports the pair *failed* and keeps the old key, so
 * the caller can boot on the old prefix still present (the read-both fallback then serves the
 * value until a later boot retries the copy).
 */
export function migrateStorageKeys(storage: MigratableStorage): StorageMigrationReport {
  const report: StorageMigrationReport = { migrated: [], skipped: [], failed: [] };
  for (const oldKey of legacyStorageKeys(storage)) {
    const newKey = migratedKeyName(oldKey);
    try {
      // Rule 1: never overwrite. The `fi_` value is the newer one by construction.
      if (storage.getItem(newKey) !== null) {
        report.skipped.push(newKey);
        continue;
      }
      const value = storage.getItem(oldKey);
      if (value === null) {
        // Enumerated a moment ago and already gone (another tab): nothing to move.
        report.skipped.push(newKey);
        continue;
      }
      // Rules 2-3: copy, verify byte-for-byte, and only then delete.
      storage.setItem(newKey, value);
      if (storage.getItem(newKey) !== value) {
        report.failed.push(newKey);
        continue;
      }
      storage.removeItem(oldKey);
      report.migrated.push(newKey);
    } catch {
      // Quota, private mode, a hostile browser: the old key is untouched and stays the only copy.
      report.failed.push(newKey);
    }
  }
  return report;
}

/**
 * The read-both fallback: the `fi_` value if present, else the old-prefix one, else `null`. One
 * release of this is the safety net that makes the migration non-destructive even if a copy
 * silently failed — a *failed* pair above still serves its value from the old key.
 */
export function readStorageValue(
  storage: { getItem(key: string): string | null } | null | undefined,
  newKey: string
): string | null {
  if (!storage) return null;
  try {
    const current = storage.getItem(newKey);
    if (current !== null) return current;
    if (!newKey.startsWith(FI_PREFIX)) return null;
    return storage.getItem(JDF_PREFIX + newKey.slice(FI_PREFIX.length));
  } catch {
    return null;
  }
}

/**
 * Remove a key under **both** prefixes: the `fi_` twin this build reads, and the old key a
 * read-once-delete reader may still meet on a browser the migration never reached.
 */
export function removeStorageValue(
  storage: { removeItem(key: string): void } | null | undefined,
  newKey: string
): void {
  if (!storage) return;
  const keys = [newKey];
  if (newKey.startsWith(FI_PREFIX)) keys.push(JDF_PREFIX + newKey.slice(FI_PREFIX.length));
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch {
      // Cleanup, not a preference: a failed removal leaves a key a later boot re-reads harmlessly.
    }
  }
}
