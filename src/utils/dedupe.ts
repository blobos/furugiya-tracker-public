import { ListingItem, PlatformType } from "../types";

// Consignment-chain platforms are the "source of truth"; marketplace platforms
// (mercari/rakuten) restock the same second-hand items and should be dropped
// when they duplicate the consignment listing.
const CONSIGNMENT_PLATFORMS: PlatformType[] = ["2ndstreet", "ragtag", "kindal", "trefac", "vector_park", "bazzstore"];
const MARKETPLACE_PLATFORMS: PlatformType[] = ["mercari", "rakuten"];

const isConsignment = (p: PlatformType) => CONSIGNMENT_PLATFORMS.includes(p);
const isMarketplace = (p: PlatformType) => MARKETPLACE_PLATFORMS.includes(p);

// Lightweight normalization: lowercase, collapse whitespace, strip punctuation
// (including full-width and Japanese punctuation) while keeping alphanumerics
// and kana/kanji.
const normalize = (s: string) =>
  (s || "")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, " ")
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf ]/gi, "")
    .trim();

/**
 * Product identity key used to detect the same physical item listed on
 * different platforms. Brand + title are the core of the match; the size is
 * appended only when it is actually present (free/empty sizes are ignored so
 * missing consignment sizes don't prevent a match).
 */
export const dedupeKey = (item: ListingItem): string => {
  const brand = normalize(item.brandName);
  const title = normalize(item.title);
  const size = normalize(item.size);
  const sizePart = size && size !== "free" ? `|size:${size}` : "";
  return `${brand}|${title}${sizePart}`;
};

/**
 * If a marketplace (mercari/rakuten) listing duplicates a consignment-chain
 * listing (2nd street / RAGTAG / Kindal / Trefac Style) for the same product,
 * drop the marketplace copy and keep the consignment one. Non-duplicate and
 * non-marketplace listings are returned untouched, preserving original order.
 */
export const dedupeMarketplaceDuplicates = (listings: ListingItem[]): ListingItem[] => {
  // Only apply when at least one consignment listing exists to dedupe against.
  const consignmentKeys = new Set<string>();
  listings.forEach(it => {
    if (isConsignment(it.platform)) consignmentKeys.add(dedupeKey(it));
  });
  if (consignmentKeys.size === 0) return listings;

  return listings.filter(it => {
    if (!isMarketplace(it.platform)) return true;
    return !consignmentKeys.has(dedupeKey(it));
  });
};