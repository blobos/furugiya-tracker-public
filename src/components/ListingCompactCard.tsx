import React, { useState } from 'react';
import { ListingItem, Currency } from '../types';
import { formatCurrency } from '../utils/formatters';
import { isNewCondition } from '../utils/conditions';
import { PLATFORM_CONFIGS } from '../data/platforms';
import {
  SOLD_BADGE_HINT,
  SOLD_IMAGE_CLASSES,
  SOLD_PRICE_CLASSES,
  SOLD_SURFACE_CLASSES,
  isSoldListing,
  soldPriceLabel,
} from '../utils/soldState';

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

export const ListingCompactCard: React.FC<ListingCompactCardProps> = ({
  item,
  currency,
  exchangeRate,
  rateKnown,
  isSeen,
  onToggleSeen,
  onOpenDetail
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

  const fallbackSvg = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500" viewBox="0 0 400 500" fill="%2311141b"><rect width="400" height="500" fill="%2311141b"/><text x="50%" y="45%" dominant-baseline="middle" text-anchor="middle" fill="%23475569" font-family="sans-serif" font-size="14" font-weight="600" letter-spacing="2">ARCHIVE</text><text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" fill="%23334155" font-family="sans-serif" font-size="12">${item.brandName.toUpperCase()}</text></svg>`;

  return (
    <a
      id={`compact-card-${item.id}`}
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
      className={`group relative block aspect-[3/4] w-full rounded-xl overflow-hidden bg-[#0d1017] border transition-all duration-300 shadow-md hover:shadow-2xl hover:shadow-black/70 cursor-pointer select-none ${
        isSeen
          ? 'border-[#232a3b] opacity-85 hover:opacity-100'
          : 'border-blue-500/50 hover:border-blue-400 ring-1 ring-blue-500/20'
      } ${isSold ? `border-slate-600 ${SOLD_SURFACE_CLASSES}` : ''}`}
      data-sold={isSold ? 'true' : undefined}
    >
      {/* Full-bleed Product Image */}
      <img
        src={imageError || !item.imageUrl ? fallbackSvg : item.imageUrl}
        alt={item.japaneseTitle || item.title}
        onError={() => setImageError(true)}
        className={`absolute inset-0 w-full h-full object-cover object-center group-hover:scale-108 transition-transform duration-500 ease-out ${isSold ? SOLD_IMAGE_CLASSES : ''}`}
        loading="lazy"
      />

      {/* Platform initial — far right edge of the image, mirroring the brand on the far left */}
      <div className="absolute top-2.5 right-2.5 z-20 max-w-[25%]">
        <span
          className={`inline-flex items-center justify-center min-w-[1.25rem] px-1.5 py-0.5 rounded border text-xs font-bold font-mono uppercase shadow-sm backdrop-blur-md ${platformConfig.badgeBg} ${platformConfig.badgeBorder} ${platformConfig.badgeText}`}
          title={platformConfig.name}
        >
          {platformInitial}
        </span>
      </div>

      {/* Brand name — top-left of the image (blue when new/unseen, purple when viewed), truncated to 1 line */}
      <div className="absolute top-2.5 left-2.5 z-20 max-w-[70%]">
        <span className={`block truncate text-stroke-thin font-bold tracking-wider uppercase font-mono text-sm ${
          isSeen ? 'text-purple-400' : 'text-blue-400'
        }`}>
          {item.brandName}
        </span>
      </div>

      {/* §T61: the SOLD ribbon that used to run across the middle of this photograph is gone.
          On a card this dense it covered more of the picture than the item, which is the
          complaint the card answers ("the label is blocking too much of the picture"). A
          photograph-only card cannot carry a textual marker without covering the photo, so
          `SOLD_STRUCK_PRICE_SURFACES` puts `compact` in the struck-price-only group: the price
          below is struck through, the thumbnail is desaturated and the surface is muted, and
          `data-sold` + the price's `aria-label` carry the state to assistive tech. */}

      {/* Compact Overlay on the Image (NO gradient — readable via thin text stroke) */}
      <div className="absolute inset-x-0 bottom-0 z-10 pb-3 px-3 flex flex-col justify-end gap-1.5">
        {/* Price & Specs Row: Price placed strictly BEFORE Condition & Size */}
        <div className="flex items-end justify-between gap-1.5 pt-1 border-t border-white/10 whitespace-nowrap">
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
    </a>
  );
};
