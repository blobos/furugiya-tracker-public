import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Database, Loader2, RefreshCw, Save, Trash2, Undo2 } from 'lucide-react';
import {
  RETENTION_FIELD_ORDER,
  describeImpact,
  describePendingImpact,
  envDefaultLine,
  formatCount,
  formatWindow,
  liveBadge,
  parseDayInput,
  pendingPayload,
  previewPayload,
  sourceBadge,
  type ReservedField,
  type RetentionField,
  type RetentionFieldName,
  type RetentionPreview,
  type SettingsPayload,
} from '../utils/retentionSettings';
import { getSettings, previewRetention, pruneRetention, saveSettings } from '../utils/settingsApi';

/**
 * The Options page's Retention card (TASKS.md §T66).
 *
 * This is the shell card 2 grows into (`scan.*` is already declared and listed by
 * `GET /api/settings`), so it is deliberately a set of small pieces — a card, a row per
 * field, an impact line, a footer — rather than one blob.
 *
 * Four things every field does, and all four are acceptance criteria:
 *
 * - shows the **effective** value, its unit, and what it deletes;
 * - shows the `.env` default beside it, with an **overridden** badge when they differ;
 * - says whether the field is **live** or needs a restart (all five are live; the page
 *   asks rather than assumes, because "silently does nothing" is the failure §T45 fixed);
 * - previews the **cost** of a change — *"180 days -> 90 days would delete 12,341
 *   listings"* — in a DANGER style, before the user presses Save.
 *
 * Nothing on this page deletes anything except the explicit **Prune now** button, which
 * asks before it acts and reports what it actually removed.
 */

interface Draft {
  /** The text in each day field, keyed by field, so a half-typed value is not lost. */
  [name: string]: string;
}

const DANGER_BOX =
  'rounded-lg border border-red-500/50 bg-red-950/40 text-red-200 px-3 py-2 text-xs flex items-start gap-2';
const QUIET_BOX = 'rounded-lg border border-[#232a3b] bg-[#0f131b] px-3 py-2 text-[11px] text-slate-400';
const CARD_CLASS = 'p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-4';
const BUTTON_CLASS =
  'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-[#181e2b] hover:bg-[#232b3d] disabled:opacity-40 border border-[#2b354c] text-slate-200 transition-colors';

const draftFromFields = (fields: Record<string, RetentionField>): Draft => {
  const draft: Draft = {};
  for (const name of RETENTION_FIELD_ORDER) {
    const field = fields[name];
    if (!field) continue;
    draft[name] =
      typeof field.value === 'boolean' ? (field.value ? 'on' : 'off') : String(field.value);
  }
  return draft;
};

/** The pending matrix as values: a bool field is a bool, a day field is a number. */
const pendingFromDraft = (
  fields: Record<string, RetentionField>,
  draft: Draft
): Record<string, number | boolean> => {
  const pending: Record<string, number | boolean> = {};
  for (const name of RETENTION_FIELD_ORDER) {
    const field = fields[name];
    if (!field) continue;
    if (field.kind === 'bool') {
      pending[name] = draft[name] === 'on';
      continue;
    }
    const parsed = parseDayInput(draft[name] ?? '');
    pending[name] = parsed === null ? Number(field.value) : parsed;
  }
  return pending;
};

export const RetentionSettings = () => {
  const [payload, setPayload] = useState<SettingsPayload | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [preview, setPreview] = useState<RetentionPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirmPrune, setConfirmPrune] = useState(false);
  const [removed, setRemoved] = useState<Record<string, number> | null>(null);
  const previewTimer = useRef<number | null>(null);

  const fields = payload?.fields ?? {};

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const answer = await getSettings();
    if (answer.data) {
      setPayload(answer.data);
      setDraft(draftFromFields(answer.data.fields));
    } else {
      setError(answer.error || answer.networkError || 'Could not read the settings.');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const pending = useMemo(() => pendingFromDraft(fields, draft), [fields, draft]);
  /** The *diff* — what `POST /api/settings` writes, so a save never touches an untouched field. */
  const savePayload = useMemo(() => pendingPayload(fields, pending), [fields, pending]);
  /** The whole matrix — what a preview and a prune are asked about (see `previewPayload`). */
  const valuesOnScreen = useMemo(() => previewPayload(fields, pending), [fields, pending]);
  const changed = Object.keys(savePayload).length > 0;
  const summary = useMemo(
    () => describePendingImpact(fields, pending, preview),
    [fields, pending, preview]
  );

  // Re-preview on every edit, debounced: each one is a handful of COUNTs, but a user typing
  // "180" would otherwise fire three. The preview is the only source of the "would delete
  // N" number — nothing on this page guesses one.
  useEffect(() => {
    if (!payload) return undefined;
    if (previewTimer.current !== null) window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      void previewRetention(valuesOnScreen).then((answer) => {
        if (answer.data) setPreview(answer.data);
      });
    }, 350);
    return () => {
      if (previewTimer.current !== null) window.clearTimeout(previewTimer.current);
    };
  }, [payload, valuesOnScreen]);

  const handleSave = async () => {
    if (!changed) return;
    setSaving(true);
    setError('');
    setMessage('');
    const answer = await saveSettings(savePayload);
    if (answer.data) {
      setPayload(answer.data);
      setDraft(draftFromFields(answer.data.fields));
      setMessage('Saved. The next prune uses these values — no restart needed.');
    } else {
      setError(answer.error || answer.networkError || 'The save was refused.');
    }
    setSaving(false);
  };

  const handleRevert = (name: RetentionFieldName) => {
    const field = fields[name];
    if (!field) return;
    setDraft((current) => ({
      ...current,
      [name]:
        typeof field.env_default === 'boolean'
          ? field.env_default
            ? 'on'
            : 'off'
          : String(field.env_default),
    }));
  };

  const handleDryRun = async () => {
    setMessage('');
    setError('');
    const answer = await previewRetention(valuesOnScreen);
    if (answer.data) {
      setPreview(answer.data);
      setMessage(
        answer.data.total === 0
          ? 'A prune with these values would delete nothing.'
          : `A prune with these values would delete ${formatCount(answer.data.total)} rows. Nothing was deleted.`
      );
    } else {
      setError(answer.error || answer.networkError || 'The dry run failed.');
    }
  };

  const handlePrune = async () => {
    if (!confirmPrune) {
      setConfirmPrune(true);
      return;
    }
    setPruning(true);
    setConfirmPrune(false);
    setError('');
    setMessage('');
    // The whole pending matrix, for the same reason as the dry run: "Prune now" must prune
    // with the values on screen, not with a diff that may be empty.
    const answer = await pruneRetention(valuesOnScreen);
    if (answer.data) {
      const counts = answer.data.removed;
      const total = Object.entries(counts)
        .filter(([key]) => key !== 'compacted')
        .reduce((sum, [, value]) => sum + Number(value), 0);
      setRemoved(counts);
      setMessage(
        total === 0
          ? 'The prune ran and removed nothing — every row is inside the window.'
          : `The prune removed ${formatCount(total)} rows.`
      );
      await load();
    } else {
      setError(answer.error || answer.networkError || 'The prune failed.');
    }
    setPruning(false);
  };

  /** The editor for one field: a checkbox for `vacuum`, a day box for everything else. */
  const rowControls = (name: RetentionFieldName) => {
    const field = fields[name];
    if (!field) return null;
    const envDraft =
      typeof field.env_default === 'boolean'
        ? field.env_default
          ? 'on'
          : 'off'
        : String(field.env_default);
    return (
      <div className="flex flex-wrap items-center gap-2">
        {field.kind === 'bool' ? (
          <label className="inline-flex items-center gap-2 text-xs text-slate-300">
            <input
              id={`input-retention-${name}`}
              type="checkbox"
              checked={draft[name] === 'on'}
              onChange={(e) =>
                setDraft((current) => ({ ...current, [name]: e.target.checked ? 'on' : 'off' }))
              }
              className="accent-blue-500"
            />
            {draft[name] === 'on' ? 'on' : 'off'}
          </label>
        ) : (
          <>
            <input
              id={`input-retention-${name}`}
              type="text"
              inputMode="numeric"
              value={draft[name] ?? ''}
              onChange={(e) => setDraft((current) => ({ ...current, [name]: e.target.value }))}
              className="w-20 bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-lg px-2 py-1 font-mono focus:outline-none focus:border-blue-500"
              aria-label={`${field.label} in days`}
            />
            <span className="text-xs text-slate-400">{field.unit || 'days'}</span>
            {field.zero_means_forever && (
              <span className="text-[10px] font-mono text-slate-500">0 = keep forever</span>
            )}
            <span className="text-[11px] text-slate-500">
              min {field.minimum}
              {field.maximum !== null ? ` · max ${field.maximum}` : ''}
            </span>
          </>
        )}
        <span className="text-[11px] font-mono text-slate-300">
          now: {formatWindow(field.value, field)}
        </span>
        {draft[name] !== envDraft && (
          <button
            type="button"
            id={`btn-retention-revert-${name}`}
            onClick={() => handleRevert(name)}
            className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
            title={`Use the .env default (${formatWindow(field.env_default, field)})`}
          >
            <Undo2 className="w-3 h-3" /> use .env default
          </button>
        )}
      </div>
    );
  };

  return (
    <div id="retention-settings" className={CARD_CLASS}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-3 min-w-0">
          <Database className="w-5 h-5 text-red-300 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
              Retention
            </h3>
            <p className="text-xs text-slate-400 mt-1 max-w-3xl">
              The only settings here that <strong className="text-red-300">delete data</strong>. A
              value saved here overrides the <code className="text-slate-300">.env</code> default
              and is read at call time, so it takes effect at the next prune — API boot, daemon
              start or after every scan — and survives a restart. Every field below is{' '}
              <span className="text-emerald-300">live</span>.
            </p>
          </div>
        </div>
        <button
          type="button"
          id="btn-retention-refresh"
          onClick={() => void load()}
          disabled={loading}
          className={BUTTON_CLASS}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {loading && !payload && (
        <p className="text-xs text-slate-500 inline-flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Reading the stored settings…
        </p>
      )}

      {error && (
        <div id="retention-error" className={DANGER_BOX}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {payload && (
        <div className="space-y-3">
          {RETENTION_FIELD_ORDER.map((name) => {
            const field = fields[name];
            if (!field) return null;
            const impact = describeImpact(field, pending[name], preview);
            const envDraft =
              typeof field.env_default === 'boolean'
                ? field.env_default
                  ? 'on'
                  : 'off'
                : String(field.env_default);
            return (
              <div
                key={name}
                id={`retention-row-${name}`}
                className="rounded-lg border border-[#232a3b] bg-[#10141d] p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-slate-200">{field.label}</span>
                  <span
                    id={`retention-live-${name}`}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                      field.live
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                        : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                    }`}
                    title={field.scope}
                  >
                    {liveBadge(field)}
                  </span>
                  <span
                    id={`retention-source-${name}`}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                      field.overridden
                        ? 'bg-blue-500/10 border-blue-500/30 text-blue-300'
                        : 'bg-slate-700/30 border-slate-600/40 text-slate-400'
                    }`}
                  >
                    {sourceBadge(field)}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500">
                    {envDefaultLine(field)}
                  </span>
                </div>

                <p className="text-[11px] text-slate-400">Deletes: {field.deletes}</p>

                {rowControls(name)}

                {impact.sentence && (
                  <div id={`retention-impact-${name}`} className={impact.danger ? DANGER_BOX : QUIET_BOX}>
                    {impact.danger && <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
                    <span>{impact.sentence}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {payload && (
        <div className="border-t border-[#232a3b] pt-3 space-y-3">
          {summary.danger && (
            <div id="retention-impact-summary" className={DANGER_BOX}>
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{summary.sentence}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="btn-retention-save"
              onClick={() => void handleSave()}
              disabled={!changed || saving}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white transition-colors"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              Save retention
            </button>
            <button
              type="button"
              id="btn-retention-dry-run"
              onClick={() => void handleDryRun()}
              className={BUTTON_CLASS}
              title="Report what would be deleted for these values, without deleting"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Dry run
            </button>
            <button
              type="button"
              id="btn-retention-prune"
              onClick={() => void handlePrune()}
              disabled={pruning}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors border ${
                confirmPrune
                  ? 'bg-red-600 hover:bg-red-500 border-red-400 text-white'
                  : 'bg-red-950/50 hover:bg-red-900/60 border-red-700/60 text-red-200'
              }`}
            >
              {pruning ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              {confirmPrune ? 'Really prune now?' : 'Prune now'}
            </button>
            {confirmPrune && (
              <span className="text-[11px] text-red-300">
                This deletes the rows counted above. Click again to confirm.
              </span>
            )}
          </div>

          {message && (
            <p id="retention-message" className="text-[11px] text-slate-300">
              {message}
            </p>
          )}

          {removed && (
            <div id="retention-removed" className="text-[11px] font-mono text-slate-400">
              {Object.entries(removed)
                .filter(([key]) => key !== 'compacted')
                .map(([key, value]) => (
                  <span key={key} className="mr-3">
                    {key}={formatCount(Number(value))}
                  </span>
                ))}
              {removed.compacted ? <span className="text-emerald-300">compacted</span> : null}
            </div>
          )}

          {Object.keys(payload.reserved ?? {}).length > 0 && (
            <p className="text-[11px] text-slate-500">
              Reserved for a later card:{' '}
              <span className="font-mono">
                {Object.values(payload.reserved)
                  .map((entry: ReservedField) => `${entry.name} (${entry.owner})`)
                  .join(', ')}
              </span>
              . Not editable yet — saving one is refused, not silently ignored.
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default RetentionSettings;