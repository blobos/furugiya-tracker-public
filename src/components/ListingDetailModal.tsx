import React, { useState } from 'react';
import { ListingItem, Currency } from '../types';
import { PLATFORM_CONFIGS } from '../data/platforms';
import { formatCurrency, calculateDiscount, formatFullDateTime, formatRelativeTime } from '../utils/formatters';
import { isNewCondition } from '../utils/conditions';
import {
  SOLD_BADGE_HINT,
  SOLD_BADGE_LABEL,
  SOLD_DETAIL_IMAGE_CLASSES,
  SOLD_DETAIL_NOTE,
  SOLD_PRICE_CLASSES,
  SOLD_PRICE_RULE_CLASSES,
  isSoldListing,
  soldPriceLabel,
} from '../utils/soldState';
import {
  REMOVED_BADGE_HINT,
  REMOVED_BADGE_LABEL,
  REMOVED_IMAGE_CLASSES,
} from '../utils/watchlist';
import { 
  X, 
  ExternalLink, 
  Copy, 
  Check, 
  Eye,
  EyeOff,
  Clock, 
  Bookmark, 
  Tag, 
  ShieldCheck, 
  TrendingDown, 
  Store, 
  Share2, 
  Sparkles,
  ArrowUpRight
} from 'lucide-react';

interface ListingDetailModalProps {
  item: ListingItem | null;
  currency: Currency;
  exchangeRate?: number;
  /**
   * §T126: the rate's provenance (`LiveRateResult.rateKnown`). `false` marks every converted
   * price here with `FX_FALLBACK_MARKER` — the modal is where a reader decides whether a price is
   * worth acting on, so it is the surface on which an unlabelled constant is most expensive.
   */
  rateKnown?: boolean;
  isWatchlisted: boolean;
  /** §T183: saved but the rescan could not find it — the full-desaturate REMOVED marker. */
  isRemoved?: boolean;
  onToggleWatchlist: (id: string) => void;
  isSeen?: boolean;
  onToggleSeen?: (id: string, e?: React.MouseEvent) => void;
  onClose: () => void;
}

export const ListingDetailModal: React.FC<ListingDetailModalProps> = ({
  item,
  currency,
  exchangeRate,
  rateKnown,
  isWatchlisted,
  isRemoved,
  onToggleWatchlist,
  isSeen,
  onToggleSeen,
  onClose
}) => {
  const [copied, setCopied] = useState(false);
  const [imageError, setImageError] = useState(false);

  if (!item) return null;

  const platformConfig = PLATFORM_CONFIGS[item.platform] || PLATFORM_CONFIGS.mercari;
  const discount = calculateDiscount(item.originalPrice, item.price);
  // §T54: the modal is where a buyer decides, so it gets the fullest explanation — a badge on
  // the photo, a sentence saying what "sold" means here, and an action that no longer claims a
  // purchase is possible. The price and the history stay: that is why the row is kept at all.
  const isSold = isSoldListing(item);

  const handleCopyLink = () => {
    navigator.clipboard.writeText(item.itemUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const fallbackSvg = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800" fill="%2311141b"><rect width="600" height="800" fill="%2311141b"/><text x="50%" y="45%" dominant-baseline="middle" text-anchor="middle" fill="%23475569" font-family="sans-serif" font-size="18" font-weight="600" letter-spacing="2">ARCHIVE ITEM</text><text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" fill="%23334155" font-family="sans-serif" font-size="14">${item.brandName.toUpperCase()}</text></svg>`;

  return (
    <div 
      id="listing-detail-overlay"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div 
        id="listing-detail-content"
        className="bg-[#11141d] border border-[#262f44] rounded-2xl max-w-4xl w-full max-h-[90dvh] overflow-y-auto shadow-2xl flex flex-col md:flex-row relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close Button */}
        <button
          type="button"
          id="btn-close-modal"
          onClick={onClose}
          aria-label="Close details"
          className="absolute top-4 right-4 z-10 w-9 h-9 rounded-full bg-black/60 hover:bg-black/90 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Left Side: Photo Frame */}
        <div className="md:w-1/2 bg-[#090b10] flex items-center justify-center p-6 border-b md:border-b-0 md:border-r border-[#222a3d] relative">
          <div className="w-full aspect-[3/4] max-h-[520px] rounded-xl overflow-hidden bg-black/40 border border-white/5 relative shadow-inner">
            {/* §T168 (the owner's first ask): **the expanded photo is not greyed.**
                *"for sold items, when expanded, don't make it grayscale, have the sold overlay
                panel is good enough."* The modal already states the state twice — the `SOLD` bar
                over the photo below (`#badge-sold-modal-<id>`, `role="status"`) and the dashed
                note panel under the title — and this is the surface where a buyer is inspecting
                the one thing they chose, so the photograph keeps its colour. The class comes from
                `SOLD_DETAIL_IMAGE_CLASSES` (today the empty string) rather than from nothing, so
                the decision lives with the other sold treatments in `utils/soldState.ts`. */}
            <img 
              src={imageError || !item.imageUrl ? fallbackSvg : item.imageUrl} 
              alt={item.title} 
              onError={() => setImageError(true)}
              className={`w-full h-full object-cover object-center ${isRemoved ? REMOVED_IMAGE_CLASSES : isSold ? SOLD_DETAIL_IMAGE_CLASSES : ''}`}
            />
            {/* §T54, kept by §T61 on purpose: this badge stays. The card removes the on-image
                marker from the two *grid* surfaces because a label there hides a product the
                user is scanning past; the modal shows exactly one item, already chosen, and the
                bar sits on a photograph that is the largest surface on screen. `SOLD_MARKER_SURFACES`
                records `detail` as one of the two surfaces allowed a visible marker. */}
            {isSold && (
              <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 flex justify-center pointer-events-none">
                <span
                  id={`badge-sold-modal-${item.id}`}
                  role="status"
                  aria-label={`${SOLD_BADGE_LABEL}: ${SOLD_BADGE_HINT}`}
                  title={SOLD_BADGE_HINT}
                  className="px-5 py-2 rounded bg-black/80 border border-slate-300/70 text-slate-100 text-sm font-bold tracking-[0.35em] uppercase shadow-xl backdrop-blur-sm"
                >
                  {SOLD_BADGE_LABEL}
                </span>
              </div>
            )}

            {/* §T183: the saved-item marker in the modal. REMOVED, amber, and the photo is fully
                desaturated — the same two signals as the card, never confused with SOLD. */}
            {isRemoved && (
              <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 flex justify-center pointer-events-none">
                <span
                  id={`badge-removed-modal-${item.id}`}
                  role="status"
                  aria-label={`${REMOVED_BADGE_LABEL}: ${REMOVED_BADGE_HINT}`}
                  title={REMOVED_BADGE_HINT}
                  className="px-5 py-2 rounded bg-black/80 border border-amber-400/70 text-amber-200 text-sm font-bold tracking-[0.35em] uppercase shadow-xl backdrop-blur-sm"
                >
                  {REMOVED_BADGE_LABEL}
                </span>
              </div>
            )}
            {discount && (
              <div className="absolute top-3 left-3 px-3 py-1 rounded-md bg-emerald-950/90 border border-emerald-500/40 text-emerald-300 text-xs font-mono font-medium flex items-center gap-1.5 backdrop-blur-md">
                <TrendingDown className="w-3.5 h-3.5" />
                <span>Price Drop -{discount}%</span>
              </div>
            )}
          </div>
        </div>

        {/* Right Side: Detailed Metadata, Price, Date Added, Direct Link */}
        <div className="md:w-1/2 p-6 md:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            {/* Header: Platform & Brand */}
            <div className="flex items-center justify-between gap-2">
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border ${platformConfig.badgeBg} ${platformConfig.badgeBorder} ${platformConfig.badgeText}`}>
                {platformConfig.name}
              </span>

              <div className="flex items-center gap-2">
              <button
                type="button"
                id="btn-modal-seen"
                onClick={(e) => onToggleSeen?.(item.id, e)}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium border transition-colors ${ 
                  isSeen
                    ? 'bg-purple-500/20 border-purple-400/50 text-purple-300'
                    : 'bg-[#181e2b] border-[#2b354c] text-slate-300 hover:text-white'
                }`}
                title={isSeen ? "Mark as unseen" : "Mark as seen"}
              >
                {isSeen ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>{isSeen ? 'Seen' : 'Unseen'}</span>
              </button>

              <button
                type="button"
                id="btn-modal-watchlist"
                onClick={() => onToggleWatchlist(item.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium border transition-colors ${
                  isWatchlisted
                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                    : 'bg-[#181e2b] border-[#2b354c] text-slate-300 hover:text-white'
                }`}
              >
                <Bookmark className={`w-3.5 h-3.5 ${isWatchlisted ? 'fill-current text-amber-400' : ''}`} />
                <span>{isWatchlisted ? 'Saved' : 'Save'}</span>
              </button>
              </div>
            </div>

            {/* Brand Name */}
            <div>
              <p className="text-xs uppercase tracking-wider font-mono font-medium text-blue-400">
                {item.brandName}
              </p>
              <h2 className="text-lg md:text-xl font-semibold text-slate-100 mt-1 leading-snug">
                {item.title}
              </h2>
              {item.japaneseTitle && (
                <p className="text-xs text-slate-400 font-mono mt-1.5 bg-[#171b26] p-2 rounded-lg border border-[#232a3b]">
                  {item.japaneseTitle}
                </p>
              )}
            </div>

            {/* §T54: say what "sold" means here, in words, where a buyer is deciding. This is
                the one place with room for the sentence the cards only imply. */}
            {isSold && (
              <div
                id={`note-sold-${item.id}`}
                className="p-3 rounded-lg bg-slate-900/70 border border-dashed border-slate-500/70 text-xs text-slate-200 flex items-start gap-2"
              >
                <span className="px-1.5 py-0.5 rounded bg-black/70 border border-slate-300/70 text-[11px] font-bold tracking-widest uppercase shrink-0">
                  {SOLD_BADGE_LABEL}
                </span>
                <span>{SOLD_DETAIL_NOTE}</span>
              </div>
            )}

            {/* Price Showcase. `relative` hosts §T168's red rule, which spans this panel and is
                out of flow, so the panel's height does not change. */}
            <div className="relative p-4 rounded-xl bg-[#151924] border border-[#252e42] flex items-center justify-between">
              {isSold && <span aria-hidden="true" data-sold-rule className={SOLD_PRICE_RULE_CLASSES} />}
              <div>
                <span className="text-xs text-slate-400 font-mono block">Current Price</span>
                <div className="flex items-baseline gap-3 mt-0.5">
                  {/* §T61: struck through while sold, like every other surface — the badge and
                      the note above are this surface's textual marker, the price is what carries
                      the state, and the `aria-label` makes it audible. */}
                  <span
                    className={`text-2xl md:text-3xl font-bold font-mono text-slate-100 ${
                      isSold ? SOLD_PRICE_CLASSES : ''
                    }`}
                    aria-label={isSold ? soldPriceLabel(formatCurrency(item.price, currency, exchangeRate, rateKnown)) : undefined}
                  >
                    {formatCurrency(item.price, currency, exchangeRate, rateKnown)}
                  </span>
                  {item.originalPrice && item.originalPrice > item.price && (
                    <span className="text-sm font-mono line-through text-slate-400">
                      {formatCurrency(item.originalPrice, currency, exchangeRate, rateKnown)}
                    </span>
                  )}
                </div>
              </div>

              {/* §T126: these two cross-checks are deliberately NOT marked. `exchangeRate` here is
                  the *target* pair's rate (JPY -> `currencyTarget`), and neither number below is
                  necessarily converted with it — the "HKD Live Approx." line names HKD whatever
                  the target is, which is a separate, pre-existing question. Marking them would
                  assert a provenance for a pair this component cannot see, which is the "a second
                  place a rate is invented" trap §T126 names. The marked prices are the ones the
                  rate actually produced. */}
              {currency === 'JPY' ? (
                <div className="text-right">
                  <span className="text-[11px] text-slate-400 block font-mono">HKD Live Approx.</span>
                  <span className="text-sm font-mono text-slate-300 font-semibold">
                    {formatCurrency(item.price, 'HKD', exchangeRate)}
                  </span>
                  {exchangeRate && (
                    <span className="text-[11px] text-slate-400 block font-mono">
                      @ {exchangeRate.toFixed(4)}
                    </span>
                  )}
                </div>
              ) : (
                <div className="text-right">
                  <span className="text-[11px] text-slate-400 block font-mono">JPY Original</span>
                  <span className="text-sm font-mono text-slate-300 font-semibold">
                    {formatCurrency(item.price, 'JPY', exchangeRate)}
                  </span>
                </div>
              )}
            </div>

            {/* Specifications Grid */}
            <div className="grid grid-cols-2 gap-3 text-xs">
              {/* Condition Rating — only surfaced for explicitly new/unused items */}
            {isNewCondition(item.condition) && (
              <div className="p-3 rounded-lg bg-[#141824] border border-[#222b3d]">
                <span className="text-slate-400 block text-[11px] mb-0.5">Condition Rating</span>
                <span className="text-slate-200 font-medium">{item.condition || '—'}</span>
              </div>
            )}

              <div className="p-3 rounded-lg bg-[#141824] border border-[#222b3d]">
                <span className="text-slate-400 block text-[11px] mb-0.5">Size / Tag</span>
                <span className="text-slate-200 font-mono font-medium">{item.size}</span>
              </div>

              {/* DATE ADDED - Primary Requirement (only when a real posted date exists) */}
              {item.postedAt && (
                <div className="p-3 rounded-lg bg-[#141824] border border-[#222b3d]">
                  <span className="text-slate-400 block text-[11px] mb-0.5">Date Added</span>
                  <div className="flex items-center gap-1.5 text-slate-200 font-medium">
                    <Clock className="w-3.5 h-3.5 text-blue-400" />
                    <span>{formatRelativeTime(item.postedAt)}</span>
                  </div>
                  <span className="text-[11px] text-slate-400 block mt-0.5 font-mono">
                    {formatFullDateTime(item.postedAt)}
                  </span>
                </div>
              )}

              <div className="p-3 rounded-lg bg-[#141824] border border-[#222b3d]">
                <span className="text-slate-400 block text-[11px] mb-0.5">Seller / Location</span>
                <span className="text-slate-200 truncate block">
                  {item.sellerName || 'Verified Japanese Consignment Store'}
                </span>
                {item.storeLocation && (
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    {item.storeLocation}
                  </span>
                )}
              </div>
            </div>

            {/* Item Curator Notes if any */}
            {item.notes && (
              <div className="p-3 rounded-lg bg-[#161b27] border border-[#273146] text-xs text-slate-300">
                <span className="text-slate-400 font-medium block mb-1">Archival Notes:</span>
                {item.notes}
              </div>
            )}
          </div>

          {/* Bottom Action Buttons: DIRECT LINK & URL COPY */}
          <div className="pt-4 border-t border-[#232b3f] flex items-center gap-3">
            <button
              type="button"
              id="btn-modal-copy-link"
              onClick={handleCopyLink}
              className="px-4 py-3 rounded-xl bg-[#1d2332] hover:bg-[#273045] border border-[#2e3a54] text-slate-300 hover:text-white text-xs font-medium flex items-center gap-2 transition-colors"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              <span>{copied ? 'Link Copied!' : 'Copy Link'}</span>
            </button>

            {/* DIRECT EXTERNAL LINK - Primary Requirement */}
            <a
              href={item.itemUrl}
              target="_blank"
              rel="noopener noreferrer"
              id="btn-modal-open-external"
              title={isSold ? SOLD_BADGE_HINT : `Open on ${platformConfig.shortName}`}
              className={`flex-1 py-3 px-5 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 shadow-lg transition-all hover:translate-y-[-1px] ${
                isSold
                  ? 'bg-slate-700 hover:bg-slate-600 text-slate-100 shadow-slate-900/40'
                  : 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-900/30'
              }`}
            >
              {/* §T54: still a working link — the source page is where a buyer confirms — but
                  it no longer promises "View On Mercari" as if the item were for sale. */}
              <span>{isSold ? `Check On ${platformConfig.shortName}` : `View On ${platformConfig.shortName}`}</span>
              <ExternalLink className="w-4 h-4" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
