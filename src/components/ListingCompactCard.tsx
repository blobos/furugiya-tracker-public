import React, { useState } from 'react';
import { ListingItem, Currency } from '../types';
import { formatCurrency } from '../utils/formatters';
import { isNewCondition } from '../utils/conditions';
import { PLATFORM_CONFIGS } from '../data/platforms';
import {
  SOLD_BADGE_HINT,
  SOLD_BADGE_LABEL,
  SOLD_IMAGE_CLASSES,
  SOLD_ON_PHOTO_CLASSES,
  SOLD_ON_PHOTO_LABEL,
  SOLD_PRICE_CLASSES,
  SOLD_PRICE_RULE_CLASSES,
  SOLD_SURFACE_CLASSES,
  isSoldListing,
  soldPriceLabel,
} from '../utils/soldState';
import {
  REMOVED_BADGE_HINT,
  REMOVED_BADGE_LABEL,
  REMOVED_IMAGE_CLASSES,
  REMOVED_ON_PHOTO_CLASSES,
  REMOVED_ON_PHOTO_ID,
} from '../utils/watchlist';
import { Bookmark } from 'lucide-react';

interface ListingCompactCardProps {
  item: ListingItem;
  currency: Currency;
  exchangeRate?: number;
  /**
   * §T126: the rate's provenance (`LiveRateResult.rateKnown`). `false` makes every converted
   * price carry `FX_FALLBACK_MARKER`, so a price built on the built-in constant says so on the
   * card itself — the same `formatCurrency()` argument, not a second rule. `undefined` (no
   * verdict to hand) renders exactly what it always rendered.
   */
  rateKnown?: boolean;
  isSeen?: boolean;
  onToggleSeen?: (id: string, e?: React.MouseEvent) => void;
  onOpenDetail?: (item: ListingItem) => void;
  /**
   * §T159: the restored save button. `App` threads the same pair ListingCard /
   * ListingRow already take, plus `showSave` — `!compactOnly`, so a phone renders
   * exactly what it rendered before this card (no button) and a desktop tile
   * carries the pre-`0dae09b` `#btn-compact-watch-<id>` again.
   */
  isWatchlisted: boolean;
  /** §T183: saved but the rescan could not find it — the fully-desaturated REMOVED overlay. */
  isRemoved?: boolean;
  onToggleWatchlist: (id: string) => void;
  showSave: boolean;
}

// Extracts letter grade only (e.g., S, A, B+, B, C)
const formatRankGrade = (condition: string): string => {
  if (!condition) return 'A';
  const rankMatch = condition.match(/Rank\s*([SABCD][\+\-]?)/i);
  if (rankMatch) return rankMatch[1].toUpperCase();

  const gradeMatch = condition.match(/\b([SABCD][\+\-]?)\b/i);
  if (gradeMatch) return gradeMatch[1].toUpperCase();

  if (/new|unused|新品|未使用/i.test(condition)) return 'S';
  if (/mint|目立った傷や汚れなし/i.test(condition)) return 'A';
  if (/good|やや傷や汚れあり/i.test(condition)) return 'B';

  return condition.charAt(0).toUpperCase();
};

// Extracts either number or letter for size, removing any "Size" text
const formatSize = (rawSize: string): string => {
  if (!rawSize) return '';
  const cleaned = rawSize.replace(/size:?\s*/gi, '').trim();

  // Word-based sizes (small/medium/large, +/- extra) → S/M/L/XS/XL etc.
  const wordMatch = cleaned.match(/^(?:(x{1,3}|extra)\s*)?(small|medium|large)/i);
  if (wordMatch) {
    const prefixMap: Record<string, string> = { x: 'X', xx: 'XX', xxx: 'XXX', extra: 'X' };
    const prefix = prefixMap[(wordMatch[1] || '').toLowerCase()] || '';
    const letterMap: Record<string, string> = { small: 'S', medium: 'M', large: 'L' };
    return prefix + letterMap[wordMatch[2].toLowerCase()];
  }

  const numMatch = cleaned.match(/^(\d+(?:\.\d+)?(?:\s*cm)?)/i);
  if (numMatch) return numMatch[1];
  const letterMatch = cleaned.match(/^([A-Za-z]+)/);
  if (letterMatch) return letterMatch[1].toUpperCase();
  return cleaned;
};

/**
 * §T190: **memoised.** A page turn replaces every row, so the cards of the new page must render
 * — but every OTHER re-render of `App` (a count answer, a seen flip, a star, the menu opening)
 * used to re-run this component 600 times for rows whose props had not moved. All nine props are
 * primitives or stable identities (`App` hands it one `useCallback` per handler), so the default
 * shallow compare is the whole rule and there is no custom comparator to drift.
 */
export const ListingCompactCard: React.FC<ListingCompactCardProps> = React.memo(({
  item,
  currency,
  exchangeRate,
  rateKnown,
  isSeen,
  onToggleSeen,
  onOpenDetail,
  isWatchlisted,
  isRemoved,
  onToggleWatchlist,
  showSave
}) => {
  const [imageError, setImageError] = useState(false);

  const hasPriceDrop = Boolean(item.originalPrice && item.originalPrice > item.price);
  // §T54: the compact card is a photograph with three chips on it, so there is no room for
  // prose — the marking is the word SOLD across the image plus a desaturated, dimmed thumbnail.
  // It stays a link (the source page is where availability is confirmed) but reads as an
  // archived item rather than live stock.
  const isSold = isSoldListing(item);

  const platformConfig = PLATFORM_CONFIGS[item.platform] || PLATFORM_CONFIGS.mercari;
  // Single letter (Mercari -> M, Rakuten -> R, 2nd Street -> 2, ...) so the source
  // platform stays readable even on a dense 2-column phone card.
  const platformInitial = platformConfig.initial || platformConfig.shortName.charAt(0).toUpperCase();

  // Plain click opens the in-app detail modal (same as ListingCard / ListingRow) and lets
  // App mark the item as seen. Modified clicks (ctrl / cmd / shift / alt) fall through to
  // the browser, so those still open a real tab.
  const handleCardClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpenDetail?.(item);
  };

  // The middle button is handled by the anchor itself (background tab); the item should
  // still count as seen.
  const handleCardAuxClick = (e: React.MouseEvent) => {
    if (e.button === 1 && !isSeen) {
      onToggleSeen?.(item.id);
    }
  };

  // §T159: save/unsave. stopPropagation is belt-and-braces only — the button is a
  // sibling of the inset anchor (see the return below), so its click cannot reach
  // the anchor's handlers at all: no navigation, no detail modal.
  const handleWatchlistClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleWatchlist(item.id);
  };

  const fallbackSvg = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500" viewBox="0 0 400 500" fill="%2311141b"><rect width="400" height="500" fill="%2311141b"/><text x="50%" y="45%" dominant-baseline="middle" text-anchor="middle" fill="%23475569" font-family="sans-serif" font-size="14" font-weight="600" letter-spacing="2">ARCHIVE</text><text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" fill="%23334155" font-family="sans-serif" font-size="12">${item.brandName.toUpperCase()}</text></svg>`;

  return (
    <div
      id={`compact-card-${item.id}`}
      className={`group @container relative block aspect-[3/4] w-full rounded-xl overflow-hidden bg-[#0d1017] border transition-all duration-300 shadow-md hover:shadow-2xl hover:shadow-black/70 cursor-pointer select-none ${
        isSeen
          ? 'border-[#232a3b] opacity-85 hover:opacity-100'
          : 'border-blue-500/50 hover:border-blue-400 ring-1 ring-blue-500/20'
      } ${isSold ? `border-slate-600 ${SOLD_SURFACE_CLASSES}` : ''}`}
      data-sold={isSold ? 'true' : undefined}
      data-removed={isRemoved ? 'true' : undefined}
    >
      {/* §T159: the clickable area is an inset anchor SIBLING of the photograph and the
          save button below — never their parent. A <button> inside an <a> is invalid
          HTML (interactive content nested in a link) and can navigate instead of
          saving; as siblings the anchor is simply under the chips/overlay/button,
          so a click on empty tile still opens the detail modal (modified clicks
          fall through to a real tab) while a click on save toggles the watchlist
          and cannot reach the anchor at all. */}
      <a
        href={item.itemUrl}
        target="_blank"
        rel="noopener noreferrer"
        draggable={false}
        onClick={handleCardClick}
        onAuxClick={handleCardAuxClick}
        title={
          isSold
            ? `Sold — ${SOLD_BADGE_HINT} Click for details · middle-click opens ${item.brandName} in a background tab.`
            : `Click for details · middle-click opens ${item.brandName} in a background tab`
        }
        className="absolute inset-0"
        aria-label={item.japaneseTitle || item.title}
      ></a>
      {/* Full-bleed Product Image */}
      <img
        src={imageError || !item.imageUrl ? fallbackSvg : item.imageUrl}
        alt={item.japaneseTitle || item.title}
        onError={() => setImageError(true)}
        className={`pointer-events-none absolute inset-0 w-full h-full object-cover object-center group-hover:scale-108 transition-transform duration-500 ease-out ${isRemoved ? REMOVED_IMAGE_CLASSES : isSold ? SOLD_IMAGE_CLASSES : ''}`}
        loading="lazy"
      />

      {/* §T168 (owner, 2026-12-24): the word SOLD **on** the picture — thin, red, no plate.
          *"just need to recognize from distance without delay."* Sits below the chips' `z-20`
          (see `SOLD_ON_PHOTO_CLASSES`), above the photo, and never intercepts a click. */}
      {isSold && (
        <span
          id={`badge-sold-photo-${item.id}`}
          role="status"
          aria-label={`${SOLD_BADGE_LABEL}: ${SOLD_BADGE_HINT}`}
          className={SOLD_ON_PHOTO_CLASSES}
        >
          {SOLD_ON_PHOTO_LABEL}
        </span>
      )}

      {/* §T183: saved but not found by the re-check — the fully-desaturated REMOVED overlay. */}
      {isRemoved && (
        <span
          id={REMOVED_ON_PHOTO_ID(item.id)}
          role="status"
          aria-label={`${REMOVED_BADGE_LABEL}: ${REMOVED_BADGE_HINT}`}
          className={REMOVED_ON_PHOTO_CLASSES}
        >
          {REMOVED_BADGE_LABEL}
        </span>
      )}

      {/* Platform initial — far right edge of the image, mirroring the brand on the far left */}
      <div className="pointer-events-none absolute top-2.5 right-2.5 z-20 max-w-[25%]">
        <span
          className={`inline-flex items-center justify-center min-w-[1.25rem] px-1.5 py-0.5 rounded border text-xs font-bold font-mono uppercase shadow-sm backdrop-blur-md ${platformConfig.badgeBg} ${platformConfig.badgeBorder} ${platformConfig.badgeText}`}
          title={platformConfig.name}
        >
          {platformInitial}
        </span>
      </div>

      {/* Brand name — top-left of the image (blue when new/unseen, purple when viewed), truncated to 1 line */}
      <div className="pointer-events-none absolute top-2.5 left-2.5 z-20 max-w-[70%]">
        <span className={`block truncate text-stroke-thin font-bold tracking-wider uppercase font-mono text-sm ${
          isSeen ? 'text-purple-400' : 'text-blue-400'
        }`}>
          {item.brandName}
        </span>
      </div>

      {/* §T61 removed the SOLD ribbon from the middle of this photograph because it covered more
          of the picture than the item. §T168 (2026-12-24) puts a **thin red word** back in the
          same place on purpose: the owner's brief changed from *"the label is blocking too much
          of the picture"* to *"just need to recognize from distance without delay"*, and a
          borderless word hides far less than the ribbon did. `SOLD_MARKER_SURFACES` records
          `compact` as a marker surface again — a deliberate reversal. */}

      {/* Compact Overlay on the Image (NO gradient — readable via thin text stroke) */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 pb-3 px-3 flex flex-col justify-end gap-1.5">
        {/* Price & Specs Row: Price placed strictly BEFORE Condition & Size. `relative` hosts
            §T168's red rule, which spans this row without moving anything. */}
        <div className="relative flex items-end justify-between gap-1.5 pt-1 border-t border-white/10 whitespace-nowrap">
          {isSold && <span aria-hidden="true" data-sold-rule className={SOLD_PRICE_RULE_CLASSES} />}
          {/* Price (Green on price drop). §T61: struck through while sold — the sold state is
              carried here because there is no longer a ribbon on the photograph. The condition /
              size chips below are unchanged, and a live row renders exactly as before. */}
          <span 
            className={`text-stroke-thin text-base sm:text-lg font-bold font-mono tracking-tight ${
              hasPriceDrop ? 'text-emerald-400 font-extrabold' : 'text-white'
            } ${isSold ? SOLD_PRICE_CLASSES : ''}`}
            aria-label={isSold ? soldPriceLabel(formatCurrency(item.price, currency, exchangeRate, rateKnown)) : undefined}
            title={isSold ? SOLD_BADGE_HINT : undefined}
          >
            {formatCurrency(item.price, currency, exchangeRate, rateKnown)}
          </span>

          {/* Condition & Size chips — condition chip only for explicitly new/unused
              items (used/blank conditions are hidden so no fake "A"/"Free" data shows). */}
          <div className="flex items-center gap-1.5 shrink-0">
            {isNewCondition(item.condition) && (
              <span 
                className="text-xs font-bold font-mono px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40"
                title={`Condition: ${item.condition}`}
              >
                {formatRankGrade(item.condition)}
              </span>
            )}
            {formatSize(item.size) && (
              <span 
                className="text-stroke-thin text-xs font-mono px-2 py-0.5 rounded bg-white/10 text-slate-200 border border-white/15"
                title={`Size: ${item.size}`}
              >
                {formatSize(item.size)}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* §T159: the restored save button (desktop only — `showSave` is `!compactOnly`
          from App, so a phone tile is byte-identical to before this card). It sits in
          the free top-right strip BELOW the platform initial, at z-20 over the inset
          anchor, and copies ListingCard: w-8 h-8 (32 px), aria-label flips with the
          saved state, Bookmark filled only when saved. It is a SIBLING of the anchor,
          so clicking it toggles the watchlist and cannot navigate or open the modal. */}
      {showSave && (
        <div className="absolute top-10 right-2.5 z-20">
          <button
            type="button"
            id={`btn-compact-watch-${item.id}`}
            onClick={handleWatchlistClick}
            aria-label={isWatchlisted ? "Remove from watchlist" : "Save to watchlist"}
            title={isWatchlisted ? "Remove from watchlist" : "Save to watchlist"}
            className={`w-8 h-8 rounded-full flex items-center justify-center backdrop-blur-md border transition-colors ${
              isWatchlisted
                ? 'bg-amber-500/20 border-amber-500/50 text-amber-400'
                : 'bg-black/50 border-white/10 text-slate-300 hover:text-white hover:bg-black/80'
            }`}
          >
            <Bookmark className={`w-3.5 h-3.5 ${isWatchlisted ? 'fill-current' : ''}`} />
          </button>
        </div>
      )}
    </div>
  );
});
