import React, { useState } from 'react';
import { ListingItem, PlatformType, Currency } from '../types';
import { PLATFORM_CONFIGS } from '../data/platforms';
import { formatCurrency, calculateDiscount, formatRelativeTime, formatFullDateTime } from '../utils/formatters';
import { isNewCondition } from '../utils/conditions';
import {
  SOLD_BADGE_HINT,
  SOLD_CONTENT_CLASSES,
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
import { 
  ExternalLink, 
  Clock, 
  Tag, 
  Bookmark, 
  Copy, 
  Check, 
  Eye, 
  EyeOff,
  Sparkles,
  TrendingDown,
  ShoppingBag,
  Layers,
  Store,
  Compass
} from 'lucide-react';

interface ListingCardProps {
  item: ListingItem;
  currency: Currency;
  exchangeRate?: number;
  /**
   * §T126: the rate's provenance (`LiveRateResult.rateKnown`). `false` marks every converted
   * price with `FX_FALLBACK_MARKER`, so the card says what the banner above the feed says. Passed
   * straight into `formatCurrency()` — one place decides, four renderers print.
   */
  rateKnown?: boolean;
  isWatchlisted: boolean;
  /**
   * §T183: this row is SAVED but the rescan could not find it (owner, 2026-12-27: *"can we add an
   * overlay on which of these saved listings are no longer there, desaturate it fully"*).
   * A separate state from `SOLD` — see `REMOVED_*` in `utils/watchlist.ts`.
   */
  isRemoved?: boolean;
  onToggleWatchlist: (id: string) => void;
  onOpenDetail: (item: ListingItem) => void;
  isSeen?: boolean;
  onToggleSeen?: (id: string, e?: React.MouseEvent) => void;
}

/**
 * §T190: **memoised.** Every prop is a primitive or a stable identity (`App` passes one
 * `useCallback` per handler and the row objects survive every non-turn re-render), so the default
 * shallow compare is the whole rule — a count answer, a seen flip or a star no longer re-renders
 * the 600 cards whose props did not move. A page turn still renders the new page: its `item`
 * objects are new.
 */
export const ListingCard: React.FC<ListingCardProps> = React.memo(({
  item,
  currency,
  exchangeRate,
  rateKnown,
  isWatchlisted,
  isRemoved,
  onToggleWatchlist,
  onOpenDetail,
  isSeen,
  onToggleSeen
}) => {
  const [copied, setCopied] = useState(false);
  const [imageError, setImageError] = useState(false);

  const platformConfig = PLATFORM_CONFIGS[item.platform] || PLATFORM_CONFIGS.mercari;
  const discount = calculateDiscount(item.originalPrice, item.price);
  // §T54: a sold listing stays in the grid (its price is still useful) but must read as
  // not-purchasable at a glance. The word SOLD carries the meaning; the reduced opacity and
  // the desaturated thumbnail are the non-colour reinforcement (§T54 acceptance b).
  const isSold = isSoldListing(item);

  const handleCopyLink = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(item.itemUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleWatchlistClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleWatchlist(item.id);
  };

  const handleSeenClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleSeen?.(item.id, e);
  };

  const handleCardOpen = () => {
    onOpenDetail(item);
    if (!isSeen) {
      onToggleSeen?.(item.id);
    }
  };

  const getPlatformIcon = (platform: PlatformType) => {
    switch (platform) {
      case 'mercari':
        return <ShoppingBag className="w-3 h-3" />;
      case 'rakuten':
        return <Layers className="w-3 h-3" />;
      case '2ndstreet':
        return <Store className="w-3 h-3" />;
      case 'ragtag':
      case 'kindal':
      case 'trefac':
      case 'vector_park':
      case 'bazzstore':
        return <Store className="w-3 h-3" />;
      default:
        return <Tag className="w-3 h-3" />;
    }
  };

  // Fallback stylish image if remote URL fails
  const fallbackSvg = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500" viewBox="0 0 400 500" fill="%2311141b"><rect width="400" height="500" fill="%2311141b"/><text x="50%" y="45%" dominant-baseline="middle" text-anchor="middle" fill="%23475569" font-family="sans-serif" font-size="14" font-weight="600" letter-spacing="2">ARCHIVE ITEM</text><text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" fill="%23334155" font-family="sans-serif" font-size="12">${item.brandName.toUpperCase()}</text></svg>`;

  return (
    <div 
      id={`listing-card-${item.id}`}
      className={`group relative bg-[#131722] rounded-xl border transition-all duration-200 overflow-hidden flex flex-col justify-between hover:shadow-xl hover:shadow-black/40 cursor-pointer ${
        isSeen 
          ? 'border-[#232a3b] opacity-85 hover:opacity-100' 
          : 'border-blue-500/40 hover:border-blue-400 ring-1 ring-blue-500/20 shadow-blue-900/10'
      } ${isSold ? `border-slate-600 ${SOLD_SURFACE_CLASSES}` : ''}`}
      onClick={handleCardOpen}
      data-sold={isSold ? 'true' : undefined}
      data-removed={isRemoved ? 'true' : undefined}
    >
      {/* Top Image Container - Square Aspect Ratio */}
      {/* `@container` is load-bearing: the on-photo SOLD is sized in `cqw`, and with no container
          ancestor a container-relative length silently resolves against the VIEWPORT instead
          of this box (so the word would stop scaling with the tile). */}
      <div className="@container relative aspect-square w-full bg-[#0d1017] overflow-hidden">
        <img
          src={imageError || !item.imageUrl ? fallbackSvg : item.imageUrl}
          alt={item.title}
          onError={() => setImageError(true)}
          className={`w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-500 ease-out ${isRemoved ? REMOVED_IMAGE_CLASSES : isSold ? SOLD_IMAGE_CLASSES : ''}`}
          loading="lazy"
        />

        {/* §T168 (owner, 2026-12-24): the word SOLD **on** the picture — thin, red, no plate.
            §T61 removed the on-photo label to keep the product visible; the owner has reversed
            that for this surface with a different brief: *"just need to recognize from distance
            without delay."* `role="status"` so it is announced, and `pointer-events-none` so the
            card stays one big click target. */}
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

        {/* §T183: the saved-item overlay. REMOVED, not SOLD: the STORE marked the other one, our
            own re-check marked this one, and the fully-desaturated picture plus the amber word
            says which. Same inert overlay shape (§T33: the word carries the meaning). */}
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

        {/* Top Badges Bar (gradient overlay removed — badges keep their own chip backgrounds) */}
        <div className="absolute top-2.5 inset-x-2.5 flex items-center justify-between pointer-events-auto">
          {/* Platform Tag & Unseen Indicator */}
          <div className="flex items-center gap-1.5">
            <span 
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold tracking-wide border shadow-sm backdrop-blur-md ${platformConfig.badgeBg} ${platformConfig.badgeBorder} ${platformConfig.badgeText}`}
            >
              {getPlatformIcon(item.platform)}
              {platformConfig.shortName}
            </span>
            {!isSeen && (
              <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white text-[11px] font-bold tracking-wider uppercase shadow-sm">
                NEW
              </span>
            )}
            {/* §T61 removed the on-photo sold marker here to keep the product visible; §T168
                (2026-12-24) restores it as the thin red word BESIDE this row, not in it — see
                `SOLD_ON_PHOTO_CLASSES` above the badges bar. `SOLD_MARKER_SURFACES` records that
                `grid` is a marker surface again, as a deliberate reversal. */}
          </div>

          {/* Seen Toggle & Watchlist */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              id={`btn-seen-${item.id}`}
              onClick={handleSeenClick}
              aria-label={isSeen ? "Mark as unseen" : "Mark as seen"}
              title={isSeen ? "Already Seen (click to mark as unseen)" : "Unseen (click to mark as seen)"}
              className={`w-8 h-8 rounded-full flex items-center justify-center backdrop-blur-md border transition-colors ${
                isSeen 
                  ? 'bg-purple-900/50 border-purple-500/40 text-purple-300 hover:bg-purple-800/60' 
                  : 'bg-black/50 border-white/15 text-slate-300 hover:text-white hover:bg-black/80'
              }`}
            >
              {isSeen ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              id={`btn-watch-${item.id}`}
              onClick={handleWatchlistClick}
              aria-label={isWatchlisted ? "Remove from watchlist" : "Save to watchlist"}
              className={`w-8 h-8 rounded-full flex items-center justify-center backdrop-blur-md border transition-colors ${
                isWatchlisted 
                  ? 'bg-amber-500/20 border-amber-500/50 text-amber-400' 
                  : 'bg-black/50 border-white/10 text-slate-300 hover:text-white hover:bg-black/80'
              }`}
            >
              <Bookmark className={`w-3.5 h-3.5 ${isWatchlisted ? 'fill-current' : ''}`} />
            </button>
          </div>
        </div>

        {/* Price Drop Notification Pill */}
        {discount && (
          <div className="absolute bottom-2.5 left-2.5 flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/80 border border-emerald-500/40 text-emerald-300 text-[11px] font-mono font-medium backdrop-blur-sm">
            <TrendingDown className="w-3 h-3" />
            <span>-{discount}% Drop</span>
          </div>
        )}

        {/* Condition Tag on Bottom Right — only for explicitly new/unused items */}
        {isNewCondition(item.condition) && (
          <div className="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded bg-black/60 border border-white/10 text-slate-300 text-[11px] font-medium backdrop-blur-sm">
            {item.condition.split(' ')[0]}
          </div>
        )}
      </div>

      {/* Item Information Body — dimmed while the row is sold, so the whole card reads at a
          glance as unavailable even before a single word is parsed (§T54 acceptance b). */}
      <div className={`p-4 flex-1 flex flex-col justify-between gap-3 ${isSold ? SOLD_CONTENT_CLASSES : ''}`}>
        <div>
          {/* Brand & Date Added Row */}
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="font-semibold text-blue-400 tracking-wide truncate max-w-[65%] uppercase text-[11px]">
              {item.brandName}
            </span>
            
            {/* DATE ADDED - Primary Requirement (only when a real posted date exists) */}
            {item.postedAt && (
              <div
                className="flex items-center gap-1 text-[11px] font-medium text-slate-400"
                title={`Posted: ${formatFullDateTime(item.postedAt)}`}
              >
                <Clock className="w-3 h-3 text-slate-500" />
                <span>{formatRelativeTime(item.postedAt)}</span>
              </div>
            )}
          </div>

          {/* Title */}
          <h3 className="text-sm font-medium text-slate-100 line-clamp-2 leading-snug group-hover:text-blue-300 transition-colors">
            {item.title}
          </h3>

          {/* Japanese Subtitle if present */}
          {item.japaneseTitle && (
            <p className="text-[11px] text-slate-400 line-clamp-1 mt-1 font-mono">
              {item.japaneseTitle}
            </p>
          )}

          {/* Condition prominently displayed in description (only for explicitly new/unused) */}
          {isNewCondition(item.condition) && (
            <div className="mt-2 text-xs text-slate-300 flex items-center gap-1.5">
              <span className="text-slate-400 font-medium text-[11px]">Condition:</span>
              <span className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] font-medium">
                {item.condition}
              </span>
            </div>
          )}

          {/* Size & Spec Tags */}
          <div className="flex items-center gap-1.5 mt-2 flex-wrap">
            {item.size && (
              <span className="text-[11px] px-2 py-0.5 rounded bg-[#1e2433] text-slate-300 border border-[#2d364a] font-mono">
                Size: {item.size}
              </span>
            )}
          </div>
        </div>

        {/* Price & Direct Link Action Footer. `relative` hosts §T168's red rule, which spans this
            row (`inset-x-0`, out of flow) without moving anything. */}
        <div className="relative pt-3 border-t border-[#1f2638] flex items-end justify-between gap-2 mt-auto">
          {isSold && <span aria-hidden="true" data-sold-rule className={SOLD_PRICE_RULE_CLASSES} />}
          {/* PRICE - Primary Requirement */}
          <div>
            <div className="flex items-baseline gap-2">
              {/* §T61: the sold state is carried by the price itself — struck through, so it
                  reads as history without covering a pixel of the photograph. `line-through` is
                  a visual cue only, so the accessible name says "… sold" out loud; a live row
                  gets no `aria-label` at all, exactly as before this card. */}
              <span
                className={`text-lg font-bold font-mono tracking-tight text-slate-100 ${
                  isSold ? SOLD_PRICE_CLASSES : ''
                }`}
                aria-label={isSold ? soldPriceLabel(formatCurrency(item.price, currency, exchangeRate, rateKnown)) : undefined}
                title={isSold ? SOLD_BADGE_HINT : undefined}
              >
                {formatCurrency(item.price, currency, exchangeRate, rateKnown)}
              </span>
              {item.originalPrice && item.originalPrice > item.price && (
                <span className="text-xs font-mono line-through text-slate-400">
                  {formatCurrency(item.originalPrice, currency, exchangeRate, rateKnown)}
                </span>
              )}
            </div>
          </div>

          {/* DIRECT LINK & COPY ACTIONS - Primary Requirement */}
          <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              id={`btn-copy-${item.id}`}
              onClick={handleCopyLink}
              aria-label="Copy listing URL"
              title="Copy direct URL"
              className="p-2 rounded-lg bg-[#1a202e] hover:bg-[#252d40] border border-[#2b354c] text-slate-300 hover:text-white transition-colors"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            </button>

            {/* §T54: the primary action stops advertising a purchase. The link still works —
                the source page is where a buyer confirms availability — but it no longer reads
                as "View [and buy]", which is what a sold row must not imply. */}
            <a
              href={item.itemUrl}
              target="_blank"
              rel="noopener noreferrer"
              id={`btn-link-${item.id}`}
              title={isSold ? SOLD_BADGE_HINT : `Open on ${platformConfig.shortName}`}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors shadow-sm ${
                isSold
                  ? 'bg-slate-700 hover:bg-slate-600 text-slate-200 shadow-slate-900/30'
                  : 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-900/30'
              }`}
            >
              <span>{isSold ? 'Sold' : 'View'}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
});
