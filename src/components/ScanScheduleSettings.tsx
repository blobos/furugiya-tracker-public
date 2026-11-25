import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, Save, Timer, Undo2 } from 'lucide-react';
import {
  SCAN_FIELD_ORDER,
  SCAN_GROUPS,
  applyWords,
  describeCadence,
  describePreferredHour,
  draftFor,
  envLine,
  scanPayload,
  sourceWords,
  validateScanValue,
  type ScanField,
  type ScanFieldName,
  type ScanSettings,
} from '../utils/scanSettings';
import { getScanSettings, saveScanSettings } from '../utils/settingsApi';

/**
 * The Options page's Scan schedule card (TASKS.md §T78).
 *
 * This is the answer to *"did i bring up the issue of the last pulled pill saying 1d ago
 * 09:38am yet? i thought we had scheduled automated pulls."* — the daemon swept daily and
 * nothing said so. The card shows the cadence in one sentence with the arithmetic in it,
 * then two groups, because the user asked for the cheap sweep and the full sweep to be
 * **separately** configurable:
 *
 *   Cheap (incremental) sweep   every N hours   + optional preferred local hour
 *   Full resweep                every M days    + optional preferred local hour
 *
 * Every control is live (`applyWords()`): the daemon re-reads the dials at every sweep, so
 * a save takes effect after the current wait and a restart changes nothing. Nothing on
 * this page sets a wall-clock sweep; the interval is anchored to the last finished sweep,
 * and the card says so, because that is what makes a restart harmless.
 */
export const ScanScheduleSettings = () => {
  const [fields, setFields] = useState<ScanSettings | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<ScanFieldName, string>>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const seedDrafts = useCallback((scan: ScanSettings) => {
    const next: Partial<Record<ScanFieldName, string>> = {};
    for (const name of SCAN_FIELD_ORDER) {
      if (scan[name]) next[name] = draftFor(scan[name]);
    }
    setDrafts(next);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const answer = await getScanSettings();
    if (answer.data?.scan) {
      setFields(answer.data.scan);
      seedDrafts(answer.data.scan);
    } else {
      setError(answer.error || answer.networkError || 'Could not read the scan settings.');
    }
    setLoading(false);
  }, [seedDrafts]);

  useEffect(() => {
    void load();
  }, [load]);

  /** What the form would save: only changed fields, `null` for a cleared preference. */
  const payload = useMemo(
    () => (fields ? scanPayload(fields, drafts) : {}),
    [fields, drafts]
  );
  /** Per-field errors, so the Save button can name the reason it is disabled. */
  const problems = useMemo(() => {
    const found: Partial<Record<ScanFieldName, string>> = {};
    if (!fields) return found;
    for (const name of SCAN_FIELD_ORDER) {
      const field = fields[name];
      const draft = drafts[name];
      if (!field || draft === undefined) continue;
      const problem = validateScanValue(field, draft);
      if (problem) found[name] = problem;
    }
    return found;
  }, [fields, drafts]);
  const changed = Object.keys(payload).length > 0;
  const blocked = Object.keys(problems).length > 0;

  /**
   * The cadence *as edited* — a valid pending value replaces the saved one, so the
   * sentence moves with the boxes rather than describing only what is stored.
   */
  const cadence = useMemo(() => {
    if (!fields) return null;
    const pending: Partial<ScanSettings> = { ...fields };
    for (const name of SCAN_FIELD_ORDER) {
      const draft = drafts[name];
      const field = fields[name];
      if (!field || draft === undefined) continue;
      if (validateScanValue(field, draft)) continue;
      pending[name] = { ...field, value: draft.trim() ? Number(draft) : null };
    }
    return describeCadence(pending);
  }, [fields, drafts]);

  const handleSave = async () => {
    if (!changed || blocked) return;
    setSaving(true);
    setError('');
    setMessage('');
    const answer = await saveScanSettings(payload as Record<string, number | null>);
    if (answer.data?.scan) {
      setFields(answer.data.scan);
      seedDrafts(answer.data.scan);
      setMessage('Saved. The daemon uses it after the current wait — no restart needed.');
    } else {
      setError(answer.error || answer.networkError || 'The save was refused.');
    }
    setSaving(false);
  };

  const revert = (name: ScanFieldName) => {
    const field = fields?.[name];
    if (!field) return;
    setDrafts((current) => ({
      ...current,
      [name]: draftFor({ ...field, value: field.env_default }),
    }));
  };

  /** One field: a box, its unit and bounds, its provenance, and why it is refused. */
  const row = (field: ScanField) => {
    const name = field.name;
    const problem = problems[name];
    const isHour = field.kind === 'hour';
    return (
      <div
        key={name}
        id={`scan-row-${name}`}
        className="rounded-lg border border-[#232a3b] bg-[#10141d] p-3 space-y-1.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-slate-200">{field.label}</span>
          <span
            id={`scan-live-${name}`}
            className="px-1.5 py-0.5 rounded text-[10px] font-mono border bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
            title={field.scope}
          >
            {field.live ? 'live' : 'needs restart'}
          </span>
          <span
            id={`scan-source-${name}`}
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
              field.overridden
                ? 'bg-blue-500/10 border-blue-500/30 text-blue-300'
                : 'bg-slate-700/30 border-slate-600/40 text-slate-400'
            }`}
          >
            {sourceWords(field)}
          </span>
          <span className="text-[11px] font-mono text-slate-500">{envLine(field)}</span>
        </div>

        <p className="text-[11px] text-slate-400">{field.affects}</p>

        <div className="flex flex-wrap items-center gap-2">
          <input
            id={`input-scan-${name}`}
            type="text"
            inputMode={isHour ? 'numeric' : 'decimal'}
            value={drafts[name] ?? ''}
            onChange={(e) => setDrafts((current) => ({ ...current, [name]: e.target.value }))}
            placeholder={isHour ? 'no preference' : undefined}
            className="w-24 bg-[#131722] border border-[#232a3b] text-slate-200 text-xs rounded-lg px-2 py-1 font-mono focus:outline-none focus:border-blue-500"
            aria-label={field.label}
          />
          {field.unit && <span className="text-xs text-slate-400">{field.unit}</span>}
          <span className="text-[11px] text-slate-500">
            min {field.minimum}
            {field.maximum !== null ? ` · max ${field.maximum}` : ''}
            {isHour ? ' · 0-23 local' : ''}
          </span>
          {drafts[name] !== draftFor(field) && (
            <button
              type="button"
              id={`btn-scan-revert-${name}`}
              onClick={() => revert(name)}
              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
              title="Use the .env default"
            >
              <Undo2 className="w-3 h-3" /> use .env default
            </button>
          )}
        </div>

        {isHour && (
          <p id={`scan-hour-${name}`} className="text-[11px] text-slate-500">
            {describePreferredHour(drafts[name]?.trim() ? Number(drafts[name]) : null)}
          </p>
        )}

        {problem && (
          <div
            id={`scan-error-${name}`}
            className="text-[11px] text-red-300 inline-flex items-center gap-1"
          >
            <AlertTriangle className="w-3 h-3" /> {problem}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      id="scan-schedule-settings"
      className="p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-4"
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-3 min-w-0">
          <Timer className="w-5 h-5 text-blue-300 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider font-mono">
              Scan schedule
            </h3>
            <p className="text-xs text-slate-400 mt-1 max-w-3xl">
              How often the daemon sweeps. The interval is measured from the <em>end</em> of
              the last sweep, so a restart neither skips a sweep nor postpones one, and a run
              missed while the daemon was down is caught up once on boot.
            </p>
          </div>
        </div>
        <button
          type="button"
          id="btn-scan-refresh"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-[#181e2b] hover:bg-[#232b3d] disabled:opacity-40 border border-[#2b354c] text-slate-200 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {loading && !fields && (
        <p className="text-xs text-slate-500 inline-flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Reading the schedule…
        </p>
      )}

      {error && (
        <div
          id="scan-schedule-error"
          className="rounded-lg border border-red-500/50 bg-red-950/40 text-red-200 px-3 py-2 text-xs flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {cadence && (
        <p id="scan-cadence-summary" className="text-xs text-slate-300">
          {cadence.sentence}
        </p>
      )}

      {fields && (
        <div className="space-y-3">
          {SCAN_GROUPS.map((group) => (
            <div key={group.id} id={`scan-group-${group.id}`} className="space-y-2">
              <div>
                <h4 className="text-[11px] font-bold text-slate-300 uppercase tracking-wider font-mono">
                  {group.title}
                </h4>
                <p className="text-[11px] text-slate-500">{group.summary}</p>
              </div>
              {row(fields[group.frequency])}
              {row(fields[group.hour])}
            </div>
          ))}
        </div>
      )}

      {fields && (
        <div className="border-t border-[#232a3b] pt-3 space-y-2">
          <p className="text-[11px] text-slate-500">{applyWords()}</p>
          <button
            type="button"
            id="btn-scan-save"
            onClick={() => void handleSave()}
            disabled={!changed || blocked || saving}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white transition-colors"
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            Save schedule
          </button>
          {message && (
            <p id="scan-schedule-message" className="text-[11px] text-slate-300">
              {message}
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default ScanScheduleSettings;