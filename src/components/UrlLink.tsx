/**
 * The one external-URL link (§T100, extracted from §T75's `PlatformRow`).
 *
 * A target URL appears in three places now — the Brands edit form (`BrandForm.tsx`), the
 * add form's preview, and the brand page's per-platform rows (`App.tsx`) — and the card
 * for the third one says so: *"do not duplicate the per-platform row component a third
 * time … three copies WILL drift."* The row cannot be reused verbatim (the form's row
 * owns override boxes; this page's row owns a PULL button), but the **link** can, and
 * this is it: the markup that was `BrandForm.tsx`'s inline `<a href={url} target="_blank"
 * rel="noreferrer">`, moved rather than copied.
 *
 * `rel="noreferrer"` and `target="_blank"` are not decoration: an archive-store search
 * page handed a referrer header is how a store learns the aggregator exists, and the same
 * pair already protects every listing link in the feed.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  COPY_CONFIRMATION,
  COPY_CONFIRMATION_MS,
  copyButtonLabel,
  copyableUrl,
} from '../utils/brandsPage';

export const UrlLink: React.FC<{
  url: string;
  /** Visible text. Defaults to the URL itself — the §T75 row's shape. */
  label?: string;
  /** DOM id, so a test (or a bookmarklet) can reach one row's link. */
  id?: string;
  /** Extra classes for callers that want a one-line truncation instead of `break-all`. */
  className?: string;
  title?: string;
}> = ({ url, label, id, className, title }) => (
  <a
    id={id}
    href={url}
    target="_blank"
    rel="noreferrer"
    title={title ?? url}
    className={
      className ??
      'block font-mono text-[11px] text-blue-300 hover:text-blue-200 break-all underline decoration-blue-800'
    }
  >
    {label ?? url}
  </a>
);

/**
 * Put a derived URL on the clipboard (§T103).
 *
 * This is the ONE capability the Query Builder had that the Brands page did not, and
 * the card that collapsed the two pages moved it here rather than re-creating the
 * builder. It sits beside {@link UrlLink} in the same module for the reason §T100's
 * card gives verbatim — *"do not duplicate the per-platform row component a third
 * time … three copies WILL drift"*. The row stays the caller's; the **link** and its
 * **copy control** are the two small pieces every row needs, so they are shared.
 *
 * It renders **nothing** when `copyableUrl()` says there is no URL (a blocked row's
 * `reason`, a `not_scanned` row): a dead button is worse than an absent one.
 *
 * `navigator.clipboard` is absent on an insecure origin (plain `http://` on a LAN IP,
 * which is exactly how this app is often opened), so a refused write is caught and
 * the control says **"Copy failed"** rather than silently claiming success. That is
 * the same honest-answer rule the PULL button follows: a state is reported by the
 * thing that owns it, never assumed by the click.
 *
 * `label` is the accessible name and defaults to `copyButtonLabel(platform)`, which
 * names the platform so six buttons in one form are distinguishable.
 */
export const CopyUrlButton: React.FC<{
  /** The server's own `target.url`. Empty or non-absolute renders nothing. */
  url: string;
  /** The platform the row is for — part of the accessible name. */
  platform?: string | null;
  /** DOM id, so a test (or a bookmarklet) can reach one row's button. */
  id?: string;
  /** Extra classes, for a caller that wants the control flush right in the row. */
  className?: string;
}> = ({ url, platform, id, className }) => {
  const target = copyableUrl({ url });
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | null>(null);

  // A row can be re-used (the preview list re-renders on every keystroke), so clear
  // the timer on unmount rather than setting state on a component that has gone.
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );

  if (!target) return null;

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(target);
      setState('copied');
    } catch {
      setState('failed');
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), COPY_CONFIRMATION_MS);
  };

  const accessible = copyButtonLabel(platform);
  return (
    <button
      type="button"
      id={id}
      onClick={() => void onCopy()}
      data-copy-state={state}
      title={target}
      aria-label={accessible}
      className={
        className ??
        'shrink-0 self-start inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#181e2b] hover:bg-[#232b3d] border border-[#2b354c] text-slate-300'
      }
    >
      {state === 'copied' ? (
        <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
      ) : (
        <Copy className="w-3 h-3" aria-hidden="true" />
      )}
      <span aria-live="polite">
        {state === 'copied' ? COPY_CONFIRMATION : state === 'failed' ? 'Copy failed' : 'Copy'}
      </span>
    </button>
  );
};