/**
 * Condition helpers for listing display.
 *
 * Used items are the default/assumed state for secondhand marketplaces, so the UI
 * only surfaces a condition badge for items that are EXPLICITLY new or unused.
 * Returns false for empty conditions and for anything that describes used/graded
 * stock (e.g. "Rank B", "Barely used", "Like new", "Worn twice").
 */
export function isNewCondition(condition: string): boolean {
  const c = (condition || '').trim().toLowerCase();
  if (!c) return false;
  // Qualifiers like "Like new" / "almost new" still describe used items — exclude them.
  if (/\b(?:like|almost|nearly|virtually|practically|as good as)\s+new\b/.test(c)) return false;
  return /\b(?:new|unused)\b/.test(c);
}