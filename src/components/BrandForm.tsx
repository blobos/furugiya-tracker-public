/**
 * The brand form's reusable pieces (TASKS.md §T74, refactored by §T75).
 *
 * §T74 built the add form inline in `BrandsPage.tsx`. §T75 needs the *same* form for
 * ADD and for EDIT, and the card is explicit: "reuse the component, do not build a
 * second one". So the form's parts moved here as three components with no state of
 * their own — {@link BrandFormFields}, {@link PlatformPreview} and
 * {@link KeywordFindingBlock} — and `BrandsPage.tsx` owns every piece of state and every
 * request. The markup was MOVED, not copied: one platform row, one field renderer, one
 * validation block, used by both modes.
 *
 * Nothing here holds a URL rule or a validation rule. Every string it shows comes either
 * from the user's own draft or from the API's answer (`target.url`, `target.reason`,
 * `keyword_review.message`).
 */
import React from 'react';
import { AlertTriangle, ExternalLink, Loader2, Sparkles, Undo2 } from 'lucide-react';
import {
  BRAND_FORM_FIELDS,
  BrandFormKey,
  BrandRow,
  DerivedTarget,
  KeywordFinding,
  OverrideStatus,
  TargetTally,
  deriveButtonUrl,
  describeOverrideStatus,
  describeParentChoice,
  describeTargetRow,
  describeTargetTally,
  isChildBrand,
  isHandWritten,
  overrideStatus,
  overrideStatusLabel,
  parentOptions,
} from '../utils/brandsPage';
import { filterBrandOptions, BrandOption } from '../utils/brandPicker';
// §T103: the copy control shared with the brand page's per-platform rows.
import { CopyUrlButton } from './UrlLink';

/** Words carry the meaning; colour only agrees with it. One map, every call site. */
export const STATUS_PILL: Record<OverrideStatus, string> = {
  derived: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300',
  overridden: 'bg-blue-500/10 border-blue-500/40 text-blue-200',
  editing: 'bg-sky-500/10 border-sky-500/40 text-sky-200',
  clearing: 'bg-amber-500/10 border-amber-500/40 text-amber-200',
  blocked: 'bg-amber-500/10 border-amber-500/40 text-amber-300',
  // §T80's three states. Grey for "not scanned" (an absence, not a problem), blue for a
  // pasted URL (hand-written, like the override it generalises), rose for a mismatch —
  // the one state that stops a save, so it gets the danger colour rose already means.
  not_scanned: 'bg-slate-700/40 border-slate-600/50 text-slate-400',
  pasted: 'bg-blue-500/10 border-blue-500/40 text-blue-200',
  invalid: 'bg-rose-500/10 border-rose-500/50 text-rose-200',
};

/**
 * (d) The keyword finding, inline beside the field being typed into — never a toast.
 *
 * `idPrefix` lets the add form and the edit form each own unique element ids while sharing
 * one renderer, so neither duplicates this block nor fights the other for a DOM id.
 */
export const KeywordFindingBlock: React.FC<{
  finding: KeywordFinding;
  idPrefix: string;
  force: boolean;
  onForce: (next: boolean) => void;
}> = ({ finding, idPrefix, force, onForce }) => (
  <div
    id={`${idPrefix}-keyword-finding`}
    role={finding.tone === 'error' ? 'alert' : 'status'}
    className={`mt-1.5 px-3 py-2 rounded-lg border text-[11px] space-y-1 ${
      finding.tone === 'error'
        ? 'bg-rose-950/40 border-rose-600/50 text-rose-200'
        : 'bg-amber-950/40 border-amber-600/50 text-amber-200'
    }`}
  >
    <p className="font-semibold flex items-center gap-1.5">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      {finding.headline}
    </p>
    {finding.detail && <p className="leading-relaxed">{finding.detail}</p>}
    <p className="leading-relaxed opacity-90">{finding.reason}</p>
    {finding.blocks && (
      <label className="flex items-start gap-2 pt-1 cursor-pointer">
        <input
          id={`${idPrefix}-check-force-keyword`}
          type="checkbox"
          checked={force}
          onChange={(event) => onForce(event.target.checked)}
          className="mt-0.5 accent-rose-500"
        />
        <span>
          Save it anyway. The keyword becomes every platform’s search term, so other
          brands’ stock will be filed under this one.
        </span>
      </label>
    )}
  </div>
);

/**
 * The six text fields, in the one order the API also accepts them.
 *
 * Moved verbatim out of T74's add form, with `idPrefix` added so add and edit can coexist
 * on the page without duplicate DOM ids (`brand-field-*` vs `brand-edit-field-*`).
 */
export const BrandFormFields: React.FC<{
  idPrefix: string;
  draft: Record<BrandFormKey, string>;
  onChange: (key: BrandFormKey, value: string) => void;
  finding: KeywordFinding | null;
  previewing: boolean;
  force: boolean;
  onForce: (next: boolean) => void;
}> = ({ idPrefix, draft, onChange, finding, previewing, force, onForce }) => (
  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
    {BRAND_FORM_FIELDS.map((field) => {
      // The keyword field is where both findings live, so it carries its own border
      // tone and the warning block underneath.
      const isKeyword = field.key === 'keyword';
      const tone =
        isKeyword && finding
          ? finding.tone === 'error'
            ? 'border-rose-600/60 focus:border-rose-500'
            : 'border-amber-600/60 focus:border-amber-500'
          : 'border-[#273146] focus:border-blue-500';
      return (
        <div key={field.key} className={isKeyword ? 'md:col-span-2' : ''}>
          <label
            htmlFor={`${idPrefix}-field-${field.key}`}
            className="block text-[11px] font-semibold text-slate-300 mb-1"
          >
            {field.label}
            {field.key === 'name' && <span className="text-rose-400 ml-0.5">*</span>}
          </label>
          <input
            id={`${idPrefix}-field-${field.key}`}
            type="text"
            value={draft[field.key]}
            onChange={(event) => onChange(field.key, event.target.value)}
            placeholder={field.placeholder}
            aria-describedby={`${idPrefix}-hint-${field.key}`}
            aria-invalid={isKeyword && finding?.tone === 'error' ? true : undefined}
            className={`w-full px-3 py-2 bg-[#0f131c] border rounded-lg text-xs text-slate-100 placeholder-slate-600 focus:outline-none ${tone}`}
          />
          <p id={`${idPrefix}-hint-${field.key}`} className="mt-1 text-[10px] text-slate-500">
            {field.hint}
          </p>

          {isKeyword && finding && (
            <KeywordFindingBlock
              finding={finding}
              idPrefix={idPrefix}
              force={force}
              onForce={onForce}
            />
          )}

          {/* An `ok` review says nothing — but while the preview is in flight the field
              should not look like it has been judged. */}
          {isKeyword && !finding && previewing && (
            <p className="mt-1 text-[10px] text-slate-500 flex items-center gap-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              Checking the keyword…
            </p>
          )}
        </div>
      );
    })}
  </div>
);

/**
 * One platform row: its state, the URL that will be searched, and — §T75 — the override
 * affordance.
 *
 * `target.url` is the string the server produced, override included; nothing here builds
 * one. The row is *visibly* different when hand-written: the pill reads **Overridden** (or
 * "Override (unsaved)" / "Clearing override"), the state is on `data-state` for a test to
 * read, and the row carries a left border in the override colour. A different URL string
 * alone would not be a marker — two derived URLs differ from each other just as much.
 */
const PlatformRow: React.FC<{
  target: DerivedTarget;
  status: OverrideStatus;
  index: number;
  idPrefix: string;
  overrideDraft: string;
  onOverrideChange: (platform: string, value: string) => void;
  onClearOverride: (platform: string) => void;
}> = ({ target, status, index, idPrefix, overrideDraft, onOverrideChange, onClearOverride }) => {
  const platform = String(target.platform ?? `platform ${index + 1}`);
  const url = String(target.url ?? '').trim();
  const handWritten = isHandWritten(status);
  const inputId = `${idPrefix}-override-${platform}`;
  const deriveUrl = deriveButtonUrl(target);
  const notScanned = status === 'not_scanned';
  const invalid = status === 'invalid';
  return (
    <li
      className={`px-3 py-2 space-y-1.5 border-l-2 ${
        handWritten
          ? 'border-l-blue-500/70'
          : status === 'clearing'
            ? 'border-l-amber-500/70'
            : 'border-l-transparent'
      }`}
      data-platform={platform}
      data-state={status}
    >
      <div className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3">
        <div className="flex items-center gap-2 sm:w-40 shrink-0">
          <span className="font-mono text-[11px] text-slate-200">{platform}</span>
          <span
            className={`text-[10px] px-1.5 py-0.5 rounded border font-mono ${STATUS_PILL[status]}`}
          >
            {overrideStatusLabel(status)}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          {url ? (
            // §T103: the copy control sits beside the link, so a derived URL can be taken
            // out of the preview before the brand is saved. Nothing is built here.
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="block font-mono text-[11px] text-blue-300 hover:text-blue-200 break-all underline decoration-blue-800"
                  title={url}
                >
                  {url}
                </a>
              </div>
              <CopyUrlButton url={url} platform={platform} id={`${inputId}-copy`} />
            </div>
          ) : (
            <p className="text-[11px] text-slate-400">{describeTargetRow(target)}</p>
          )}
          <p className="text-[10px] text-slate-500 mt-0.5">{describeOverrideStatus(status)}</p>
        </div>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="shrink-0 self-start p-1 rounded text-slate-500 hover:text-slate-200"
            title="Open this search"
            aria-label={`Open the ${platform} search`}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </div>

      {/* §T80's primary input: THE pasted URL for this platform. One line per platform so
          a six-platform brand stays scannable, labelled with the platform because six
          identical "URL" fields would be unreadable to a screen reader.

          Blank is not "derive" any more — it is **not scanned**, which is the user's own
          model ("a brand that only lives on one site"). Derivation is still one click away:
          the Derive button fills this box from the server's own `target.url`
          (`deriveButtonUrl()`), never from a URL computed here. */}
      <div className="flex flex-wrap items-center gap-2 sm:pl-[10.75rem]">
        <label htmlFor={inputId} className="sr-only">
          {platform} search URL — paste one to scan this platform, leave it blank to skip it
        </label>
        <input
          id={inputId}
          type="text"
          inputMode="url"
          value={overrideDraft}
          onChange={(event) => onOverrideChange(platform, event.target.value)}
          placeholder={
            notScanned
              ? `Paste a ${platform} search URL to scan this site (blank = not scanned)`
              : `Paste the ${platform} search URL — the exclusions live in it`
          }
          aria-describedby={`${inputId}-hint`}
          aria-invalid={invalid ? true : undefined}
          className={`w-full max-w-xl px-2 py-1 bg-[#0f131c] border rounded text-[11px] font-mono text-slate-100 placeholder-slate-600 focus:outline-none ${
            invalid
              ? 'border-rose-600/60 focus:border-rose-500'
              : handWritten
                ? 'border-blue-600/60 focus:border-blue-500'
                : status === 'clearing'
                  ? 'border-amber-600/60 focus:border-amber-500'
                  : 'border-[#273146] focus:border-blue-500'
          }`}
        />
        {/* The derive button. It is DISABLED when the server has no derived URL to offer
            (a blocked row, a not-scanned row) rather than writing a guessed one — see
            `deriveButtonUrl()`'s note. `data-derive-url` carries the server's string so a
            test can prove the button copies the API's answer and invents nothing. */}
        <button
          type="button"
          onClick={() => onOverrideChange(platform, deriveUrl)}
          disabled={!deriveUrl}
          data-derive-url={deriveUrl}
          title={
            deriveUrl
              ? `Fill this row with the URL the backend derives: ${deriveUrl}`
              : 'The backend has no derived URL for this platform yet — give the brand a name or keyword first.'
          }
          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold bg-[#181e2b] hover:bg-[#232b3d] disabled:opacity-40 disabled:cursor-not-allowed border border-[#2b354c] text-slate-300"
          aria-label={`Derive the ${platform} URL from the brand and fill this row`}
        >
          <Sparkles className="w-3 h-3" />
          Derive
        </button>
        {(overrideDraft.trim() !== '' || status === 'overridden' || status === 'clearing') && (
          <button
            type="button"
            onClick={() => onClearOverride(platform)}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold bg-[#181e2b] hover:bg-[#232b3d] border border-[#2b354c] text-slate-300"
            aria-label={`Clear the ${platform} URL — the platform stops being scanned`}
          >
            <Undo2 className="w-3 h-3" />
            Not scanned
          </button>
        )}
        <span id={`${inputId}-hint`} className="sr-only">
          A pasted URL is scanned exactly as written, with its own filters and exclusions.
          Leave this blank and this platform is not scanned for the brand at all.
        </span>
      </div>

      {/* (e) The mismatch, stated in the row rather than only on submit. The server owns
          the rule (`platform_host_mismatch()`); this renders its sentence verbatim. */}
      {invalid && url && (
        <p
          role="alert"
          className="text-[10px] text-rose-300 sm:pl-[10.75rem] leading-relaxed"
        >
          {String(target.reason ?? 'This URL belongs to a different store.')}
        </p>
      )}
      {notScanned && (
        <p className="text-[10px] text-slate-500 sm:pl-[10.75rem]">
          Not scanned: leaving this row blank means no target is created for {platform}.
        </p>
      )}
    </li>
  );
};

/**
 * (T88) The parent picker — one `<select>` over the brands that may legally be a parent.
 *
 * **Why a `<select>` and not the checkbox picker from `brandPicker.ts`.** That picker
 * answers a many-value question ("which brands fire this rule"); an umbrella is a
 * single-value one, and a checkbox list would let a user tick two. The *catalogue rule* is
 * still `brandPicker.ts`'s — `parentOptions()` is `brandOptionsFromCatalogue()` filtered to
 * the legal candidates, and the search box uses its `filterBrandOptions()` — so there is
 * one matcher and one option shape, not a second implementation. A `<select>` is also the
 * only control that can express the third state the API accepts: "no parent" (`null`).
 *
 * The options are `parentOptions()`, so the brand being edited and every brand that is
 * already somebody's child are absent rather than offered-then-refused: the control cannot
 * produce a 400. `describeParentChoice()` under it says what the choice means — including
 * that a child **inherits nothing** (acceptance f), which is the one thing a user could
 * reasonably get wrong here.
 */
export const ParentPicker: React.FC<{
  idPrefix: string;
  rows: BrandRow[] | undefined;
  current: BrandRow | null;
  parentId: number | null;
  onChange: (next: number | null) => void;
  disabled?: boolean;
}> = ({ idPrefix, rows, current, parentId, onChange, disabled }) => {
  const options: BrandOption[] = parentOptions(rows, current);
  const selectId = `${idPrefix}-parent`;
  const hintId = `${idPrefix}-parent-hint`;
  // A parent the option list does not carry (a retired one, or a backend that predates
  // this card) must stay SELECTED rather than silently reading as "no parent" — §T55's
  // "keep an unknown selection visible" rule, applied to a single-value control.
  const currentName = current?.parent_name ?? '';
  const currentId = parentId === null ? null : String(parentId);
  const missing = currentId !== null && !options.some(
    (option) => option.value === currentName
  );
  return (
    <div>
      <label
        htmlFor={selectId}
        className="block text-[11px] font-semibold text-slate-300 mb-1"
      >
        Umbrella (parent brand)
      </label>
      <select
        id={selectId}
        value={parentId === null ? '' : String(parentId)}
        disabled={disabled || (options.length === 0 && parentId === null)}
        onChange={(event) => {
          const raw = event.target.value;
          onChange(raw === '' ? null : Number(raw));
        }}
        aria-describedby={hintId}
        className="w-full px-3 py-2 bg-[#0f131c] border border-[#273146] rounded-lg text-xs text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-50"
      >
        <option value="">Top level (no parent)</option>
        {missing && parentId !== null && (
          <option value={String(parentId)}>
            {currentName || `brand ${parentId}`} (not offered)
          </option>
        )}
        {options.map((option) => (
          <option key={option.value} value={String(
            (rows ?? []).find((row) => String(row.name ?? '').trim() === option.value)?.id ?? ''
          )}>
            {option.value}
          </option>
        ))}
      </select>
      <p id={hintId} className="mt-1 text-[10px] text-slate-500">
        {describeParentChoice(rows, parentId)}
      </p>
      {parentId !== null && isChildBrand(current) && (
        <p className="mt-1 text-[10px] text-slate-500">
          One level only: this brand cannot itself hold children.
        </p>
      )}
      {options.length === 0 && parentId === null && (
        <p className="mt-1 text-[10px] text-slate-500">
          No other brand can be a parent yet — add a top-level brand first.
        </p>
      )}
    </div>
  );
};

/**
 * (b)/(c) The platform rows, with their live URLs and their override boxes.
 *
 * Same contract as §T74, one level richer. Every URL is `target.url` from the API; every
 * blocked row shows the server's own `reason`. The only thing computed here is which
 * *label* a row gets, and that classifier (`overrideStatus`) is unit-tested.
 */
export const PlatformPreview: React.FC<{
  idPrefix: string;
  targets: DerivedTarget[];
  tally: TargetTally;
  overrideDraft: Record<string, string>;
  savedOverrides: Record<string, string>;
  hasDerivableInput: boolean;
  previewing: boolean;
  previewError: string;
  emptyHint: string;
  onOverrideChange: (platform: string, value: string) => void;
  onClearOverride: (platform: string) => void;
}> = ({
  idPrefix,
  targets,
  tally,
  overrideDraft,
  savedOverrides,
  hasDerivableInput,
  previewing,
  previewError,
  emptyHint,
  onOverrideChange,
  onClearOverride,
}) => (
  <div
    id={`${idPrefix}-target-preview`}
    className="rounded-lg border border-[#232a3b] overflow-hidden"
  >
    <div className="px-3 py-2 bg-[#0f131c] border-b border-[#232a3b] flex flex-wrap items-center gap-2">
      <span className="text-[10px] uppercase tracking-wider font-mono text-slate-500">
        What each platform will search
      </span>
      {targets.length > 0 && (
        <span id={`${idPrefix}-target-tally`} className="text-[10px] font-mono text-slate-400">
          {describeTargetTally(tally)}
        </span>
      )}
      {previewing && (
        <span className="ml-auto text-[10px] text-slate-500 flex items-center gap-1">
          <Loader2 className="w-3 h-3 animate-spin" />
          deriving…
        </span>
      )}
    </div>

    {previewError && (
      <p className="px-3 py-2 text-[11px] text-amber-200 bg-amber-950/30 border-b border-amber-700/30">
        {previewError}
      </p>
    )}

    {!hasDerivableInput && !previewError && (
      <p className="px-3 py-3 text-[11px] text-slate-500">{emptyHint}</p>
    )}

    {hasDerivableInput && targets.length === 0 && !previewError && (
      <p className="px-3 py-3 text-[11px] text-slate-500 flex items-center gap-1.5">
        <Loader2 className="w-3 h-3 animate-spin" />
        Waiting for the backend…
      </p>
    )}

    <ul className="divide-y divide-[#191f2c]">
      {hasDerivableInput &&
        targets.map((target, index) => {
          const platform = String(target.platform ?? '').toLowerCase();
          return (
            <PlatformRow
              key={`${platform}-${index}`}
              target={target}
              index={index}
              idPrefix={idPrefix}
              status={overrideStatus(
                target,
                // `savedOverrides` is the map the EDIT form seeded its boxes from, so an
                // untouched row has `saved === draft` and reads `overridden`. The add form
                // passes `{}` and therefore never claims an stored override.
                savedOverrides[platform] ?? '',
                overrideDraft[platform] ?? ''
              )}
              overrideDraft={overrideDraft[platform] ?? ''}
              onOverrideChange={onOverrideChange}
              onClearOverride={onClearOverride}
            />
          );
        })}
    </ul>
  </div>
);