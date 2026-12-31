import React, { useState } from 'react';
import { ListingItem, Currency } from '../types';
import { PLATFORM_CONFIGS } from '../data/platforms';
import { formatCurrency, calculateDiscount, formatRelativeTime, formatFullDateTime } from '../utils/formatters';
import { isNewCondition } from '../utils/conditions';
import {
  SOLD_BADGE_HINT,
  SOLD_BADGE_LABEL,
  SOLD_CONTENT_CLASSES,
  SOLD_IMAGE_CLASSES,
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
} from '../utils/watchlist';
import { 
  ExternalLink, 
  Copy, 
  Check, 
  Clock, 
  Bookmark, 
  TrendingDown,
  Eye,
  EyeOff
} from 'lucide-react';

interface ListingRowProps {
  item: ListingItem;
  currency: Currency;
  exchangeRate?: number;
  /**
   * §T126: the rate's provenance (`LiveRateResult.rateKnown`). `false` marks every converted
   * price with `FX_FALLBACK_MARKER`. The dense list view is where the most prices are on screen at
   * once, so it is the surface where an unlabelled constant does the most damage.
   */
  rateKnown?: boolean;
  isWatchlisted: boolean;
  /** §T183: saved but the rescan could not find it — the thumbnail goes fully grey + a word. */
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
 * every visible row whose props did not move.
 */
export const ListingRow: React.FC<ListingRowProps> = React.memo(({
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
  // §T54/§T61: a list row is mostly text, so the SOLD word sits inline with the platform/brand
  // chips (where the eye scans for state) — never on the 64x80 thumbnail — and the price is
  // struck through, which is the marking every surface shares. The price stays exactly where it
  // was: it is the reason the row is kept. `SOLD_MARKER_SURFACES` records that `list` is one of
  // the two surfaces allowed a visible marker, because it has no photograph to block.
  const isSold = isSoldListing(item);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(item.itemUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleRowClick = () => {
    onOpenDetail(item);
    if (!isSeen) {
      onToggleSeen?.(item.id);
    }
  };

  const fallbackSvg = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100" fill="%2311141b"><rect width="100" height="100" fill="%2311141b"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="%23475569" font-family="sans-serif" font-size="10">ARCHIVE</text></svg>`;

  return (
    <div 
      id={`listing-row-${item.id}`}
      onClick={handleRowClick}
      className={`group relative bg-[#131722] hover:bg-[#181d2a] border rounded-xl p-3 flex items-center justify-between gap-4 transition-all duration-150 cursor-pointer ${
        isSeen
          ? 'border-[#232a3b] opacity-85 hover:opacity-100'
          : 'border-blue-500/40 hover:border-blue-400 ring-1 ring-blue-500/20'
      } ${isSold ? `${SOLD_CONTENT_CLASSES} border-slate-600 border-dashed` : ''}`}
      data-sold={isSold ? 'true' : undefined}
      data-removed={isRemoved ? 'true' : undefined}
    >
      {/* §T168 follow-up: on the list surface "the row" is literally this whole row, so the red
          rule spans it (`relative` above + `inset-x-0` in the constant). Out of flow, so the
          row's height and every child's position are unchanged. */}
      {isSold && <span aria-hidden="true" data-sold-rule className={SOLD_PRICE_RULE_CLASSES} />}
      {/* Left: Thumbnail & Badges */}
      <div className="flex items-center gap-3.5 min-w-0 flex-1">
        <div className="w-16 h-20 rounded-lg overflow-hidden bg-[#0d1017] border border-[#232a3b] shrink-0 relative">
          <img 
            src={imageError || !item.imageUrl ? fallbackSvg : item.imageUrl} 
            alt={item.title}
            onError={() => setImageError(true)}
            className={`w-full h-full object-cover group-hover:scale-105 transition-transform ${isRemoved ? REMOVED_IMAGE_CLASSES : isSold ? SOLD_IMAGE_CLASSES : ''}`}
            loading="lazy"
          />
          {/* §T127: the discount percentage — 9px was below even the old 10px floor and it is a
              NUMBER a shopper compares. 11px minimum. */}
          {discount && (
            <div className="absolute bottom-0 inset-x-0 bg-emerald-950/90 text-emerald-300 text-[11px] font-mono text-center font-bold">
              -{discount}%
            </div>
          )}
          {/* §T61: no marker on this 64x80 thumbnail any more — a label on the image is
              exactly what the card removes. The row keeps its textual marker, but in the chip
              row below, which is where `SOLD_MARKER_SURFACES` says it belongs. */}
        </div>

        {/* Info Column */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <span className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${platformConfig.badgeBg} ${platformConfig.badgeBorder} ${platformConfig.badgeText}`}>
              {platformConfig.shortName}
            </span>
            {!isSeen && (
              <span className="px-1.5 py-0.2 rounded bg-blue-600 text-white text-[11px] font-bold font-mono tracking-wider uppercase">
                NEW
              </span>
            )}
            {/* §T61: the list row keeps a visible textual marker — this is a text row, there is
                no photograph to block here (the 64x80 thumbnail stays unlabelled) — and it is
                the only surface besides the detail modal that does. The struck price is the
                label that does the work; this chip only says the same thing in a word. */}
            {isSold && (
              <span
                id={`badge-sold-${item.id}`}
                role="status"
                aria-label={`${SOLD_BADGE_LABEL}: ${SOLD_BADGE_HINT}`}
                title={SOLD_BADGE_HINT}
                className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-400/70 text-slate-100 text-[11px] font-bold tracking-widest uppercase"
              >
                {SOLD_BADGE_LABEL}
              </span>
            )}

            {/* §T183: the saved-item chip. REMOVED, not SOLD (§T33: the word, not the hue). */}
            {isRemoved && (
              <span
                id={`badge-removed-${item.id}`}
                role="status"
                aria-label={`${REMOVED_BADGE_LABEL}: ${REMOVED_BADGE_HINT}`}
                title={REMOVED_BADGE_HINT}
                className="px-1.5 py-0.5 rounded bg-amber-950 border border-amber-400/70 text-amber-200 text-[11px] font-bold tracking-widest uppercase"
              >
                {REMOVED_BADGE_LABEL}
              </span>
            )}
            <span className="text-xs font-semibold text-blue-400 uppercase tracking-wide">
              {item.brandName}
            </span>
            <span className="text-[11px] px-1.5 py-0.2 rounded bg-[#1e2535] text-slate-300 font-mono">
              {item.size}
            </span>
            {isNewCondition(item.condition) ? (
              <span className="text-[11px] text-slate-400 hidden sm:inline">
                • {item.condition.split(' ')[0]}
              </span>
            ) : null}
          </div>

          <h4 className="text-sm font-medium text-slate-100 truncate group-hover:text-blue-300 transition-colors">
            {item.title}
          </h4>

          <div className="flex items-center gap-2 mt-1 text-xs text-slate-400 flex-wrap">
            {isNewCondition(item.condition) && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] font-medium">
                Condition: {item.condition}
              </span>
            )}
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
            {item.sellerName && (
              <span className="hidden md:inline truncate max-w-[200px] text-[11px] text-slate-500">
                Via {item.sellerName}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Right: Price & Outbound Action */}
      <div className="flex items-center gap-4 shrink-0" onClick={(e) => e.stopPropagation()}>
        {/* PRICE. §T61: struck through while sold — the price is the label, wherever a sold row
            is marked; the chip in the info column is the row's textual reinforcement and the
            `aria-label` says it out loud. */}
        <div className="text-right">
          <div
            className={`text-base font-bold font-mono text-slate-100 ${isSold ? SOLD_PRICE_CLASSES : ''}`}
            aria-label={isSold ? soldPriceLabel(formatCurrency(item.price, currency, exchangeRate, rateKnown)) : undefined}
          >
            {formatCurrency(item.price, currency, exchangeRate, rateKnown)}
          </div>
          {item.originalPrice && item.originalPrice > item.price && (
            <div className="text-xs font-mono line-through text-slate-500">
              {formatCurrency(item.originalPrice, currency, exchangeRate, rateKnown)}
            </div>
          )}
        </div>

        {/* Seen Toggle */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSeen?.(item.id, e);
          }}
          className={`p-2 rounded-lg border transition-colors ${
            isSeen 
              ? 'bg-purple-900/50 border-purple-500/50 text-purple-300' 
              : 'bg-[#1a202e] border-[#2b354c] text-slate-400 hover:text-white'
          }`}
          title={isSeen ? "Already Seen (click to mark as unseen)" : "Unseen (click to mark as seen)"}
        >
          {isSeen ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
        </button>

        {/* Watchlist Star */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleWatchlist(item.id);
          }}
          className={`p-2 rounded-lg border transition-colors ${
            isWatchlisted 
              ? 'bg-amber-500/20 border-amber-500/50 text-amber-300' 
              : 'bg-[#1a202e] border-[#2b354c] text-slate-400 hover:text-white'
          }`}
          title={isWatchlisted ? "Remove from watchlist" : "Save to watchlist"}
        >
          <Bookmark className={`w-4 h-4 ${isWatchlisted ? 'fill-current' : ''}`} />
        </button>

        {/* Copy Link */}
        <button
          type="button"
          onClick={handleCopy}
          className="p-2 rounded-lg bg-[#1a202e] hover:bg-[#252d40] border border-[#2b354c] text-slate-300 hover:text-white transition-colors hidden sm:block"
          title="Copy direct link"
        >
          {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
        </button>

        {/* DIRECT LINK */}
        <a
          href={item.itemUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            if (!isSeen) onToggleSeen?.(item.id);
          }}
          title={isSold ? SOLD_BADGE_HINT : `Open on ${platformConfig.shortName}`}
          className={`inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium transition-colors shadow-sm ${
            isSold
              ? 'bg-slate-700 hover:bg-slate-600 text-slate-200 shadow-slate-900/30'
              : 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-900/30'
          }`}
        >
          <span>{isSold ? 'Sold' : 'Open'}</span>
          <ExternalLink className="w-3 h-3" />
        </a>
      </div>
    </div>
  );
});
