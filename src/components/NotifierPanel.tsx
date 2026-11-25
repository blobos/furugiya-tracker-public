import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Save,
  Send,
  FlaskConical,
  ScrollText,
  ListChecks,
  Trash2,
  Plus,
  Power,
  HelpCircle,
  ExternalLink,
  Eye,
} from 'lucide-react';
import {
  NotifierChannel,
  NotifierLogEntry,
  NotifierRule,
  NotifierSettingsPayload,
  NotifierTriggerKind,
} from '../types';
import {
  NOTIFIER_CHANNELS,
  NOTIFIER_TRIGGERS,
  ChannelDraft,
  NotifierDraft,
  TestOutcome,
  describeRuleKnobs,
  describeRuleTrigger,
  describeStoredCredential,
  describeTargetSource,
  describeTestResult,
  draftFromListItems,
  draftFromSettings,
  listItemsFromDraft,
  logRows,
  newRuleFor,
  previewFromLog,
  readLog,
  readRules,
  RULE_COLUMN_KNOBS,
  QUIET_HOURS_HELP,
  ruleKnobs,
  ruleTrigger,
  testRequestFromDraft,
  triggerSpec,
} from '../utils/notifier';
import { notifierApi } from '../utils/notifierApi';
import {
  BrandOption,
  brandOptionsFromCatalogue,
  brandSlug,
  brandsFromPicker,
  describeBrandSelection,
  filterBrandOptions,
  selectedBrandEntries,
  setBrandSelected,
} from '../utils/brandPicker';

/** How many dispatch records the log view asks for. */
const LOG_LIMIT = 50;

type Banner = { kind: 'ok' | 'error' | 'info'; text: string } | null;

/**
 * The Notifier tab (TASKS.md §T19 — the UI half of the notifier stack; §T12 owns
 * `/api/notifier/settings` + `/test`, §T18 owns `/api/notifier/rules` + `/log`).
 *
 * Three surfaces, in the order the user needs them:
 *
 * 1. **Channel cards** — one form per transport. Every card saves through
 *    `POST /api/notifier/settings` and tests through `POST /api/notifier/test` *without
 *    saving first*, which is the whole reason §T12's transports take an explicit target.
 * 2. **Rule matrix** — the §T18 triggers, rendered from whatever the API returns (a rule
 *    added with `curl` appears without a rebuild), each row toggling enabled/channels and
 *    editing its own knobs.
 * 3. **Dispatch log** — `GET /api/notifier/log`, with **suppressed** kept visually
 *    distinct from **refused**: quiet hours and the dedupe window log without sending, and
 *    that difference is the answer to "why did nothing arrive?".
 *
 * Nothing here is persisted in `localStorage`: every value comes from the API, so a page
 * refresh shows what the database holds (§T19 acceptance a). The only client state is the
 * in-flight form draft, which deliberately starts **empty for every secret** — see
 * `draftFromSettings()`.
 */
export const NotifierPanel: React.FC = () => {
  const [settings, setSettings] = useState<NotifierSettingsPayload | null>(null);
  const [draft, setDraft] = useState<NotifierDraft>(() => draftFromSettings(null));
  const [settingsError, setSettingsError] = useState('');
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsBanner, setSettingsBanner] = useState<Banner>(null);

  const [testing, setTesting] = useState<NotifierChannel | null>(null);
  const [outcomes, setOutcomes] = useState<Partial<Record<NotifierChannel, TestOutcome>>>({});

  /** `null` means "this backend does not report rules" (§T22), not "there are none". */
  const [rules, setRules] = useState<NotifierRule[] | null>(null);
  const [rulesError, setRulesError] = useState('');
  const [savingRules, setSavingRules] = useState(false);
  const [rulesBanner, setRulesBanner] = useState<Banner>(null);
  const [newTrigger, setNewTrigger] = useState<NotifierTriggerKind>('new_brand_item');

  const [log, setLog] = useState<NotifierLogEntry[] | null>(null);
  const [logError, setLogError] = useState('');
  const [loadingLog, setLoadingLog] = useState(true);

  /**
   * The brand catalogue, for the `brands` knob's picker (§T55).
   *
   * `[]` means "the backend answered with no brands"; `null` means "it could not be read",
   * and the picker says so instead of rendering an empty list that looks like an empty
   * catalogue (the §T22 present-but-empty rule, applied to a second endpoint).
   */
  const [brandCatalogue, setBrandCatalogue] = useState<BrandOption[] | null>(null);
  const [brandsError, setBrandsError] = useState('');

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * Load the masked settings and reseed every card.
   *
   * The reseed is what keeps acceptance (a) honest: the form is rebuilt from the server's
   * answer after each save, so what is on screen is what was stored (a secret comes back as
   * its mask, and its input stays empty).
   */
  const loadSettings = useCallback(async () => {
    setLoadingSettings(true);
    const answer = await notifierApi.getSettings();
    if (!mounted.current) return;
    setLoadingSettings(false);

    if (answer.networkError) {
      setSettingsError(`Could not reach the backend: ${answer.networkError}`);
      return;
    }
    if (!answer.data || typeof answer.data !== 'object') {
      setSettingsError(
        `GET /api/notifier/settings answered HTTP ${answer.status ?? '?'} without a body. ` +
          'A build from before §T12 has no settings endpoint.'
      );
      return;
    }
    setSettingsError('');
    setSettings(answer.data);
    setDraft(draftFromSettings(answer.data));
  }, []);

  const loadRules = useCallback(async () => {
    const answer = await notifierApi.getRules();
    if (!mounted.current) return;
    if (answer.networkError) {
      setRulesError(`Could not reach the backend: ${answer.networkError}`);
      return;
    }
    const parsed = readRules(answer.data, answer.status);
    if (parsed === null) {
      setRules(null);
      setRulesError(
        answer.status === 404 || answer.status === 405
          ? 'This backend has no /api/notifier/rules yet (TASKS.md §T18 is not merged), so the matrix cannot load.'
          : `GET /api/notifier/rules answered HTTP ${answer.status ?? '?'} in a shape this build does not recognise.`
      );
      return;
    }
    setRulesError('');
    setRules(parsed);
  }, []);

  const loadLog = useCallback(async () => {
    setLoadingLog(true);
    const answer = await notifierApi.getLog(LOG_LIMIT);
    if (!mounted.current) return;
    setLoadingLog(false);
    if (answer.networkError) {
      setLogError(`Could not reach the backend: ${answer.networkError}`);
      return;
    }
    const parsed = readLog(answer.data, answer.status);
    if (parsed === null) {
      setLog(null);
      setLogError(
        answer.status === 404 || answer.status === 405
          ? 'This backend has no /api/notifier/log yet (TASKS.md §T18 is not merged).'
          : `GET /api/notifier/log answered HTTP ${answer.status ?? '?'} in a shape this build does not recognise.`
      );
      return;
    }
    setLogError('');
    setLog(parsed);
  }, []);

  /**
   * `GET /api/brands` → the picker's options (§T55).
   *
   * Read through the *same* `database.get_brands()` the scrapers and `?brand=` read, so the
   * picker cannot offer a spelling the database does not store (§T52 made the catalogue the
   * stored spelling, and this keeps the two in step without a second list).
   */
  const loadBrands = useCallback(async () => {
    const answer = await notifierApi.getBrands();
    if (!mounted.current) return;
    if (answer.networkError) {
      setBrandCatalogue(null);
      setBrandsError(`Could not reach the backend: ${answer.networkError}`);
      return;
    }
    if (answer.status === null || answer.status >= 400 || !Array.isArray(answer.data)) {
      setBrandCatalogue(null);
      setBrandsError(
        `GET /api/brands answered HTTP ${answer.status ?? '?'}. The brand picker needs it; ` +
          'the free-text field below still works.'
      );
      return;
    }
    setBrandsError('');
    setBrandCatalogue(brandOptionsFromCatalogue(answer.data));
  }, []);

  useEffect(() => {
    loadSettings();
    loadRules();
    loadLog();
    loadBrands();
  }, [loadSettings, loadRules, loadLog, loadBrands]);

  const refreshAll = () => {
    loadSettings();
    loadRules();
    loadLog();
    loadBrands();
  };

  /* --- channel card handlers ---------------------------------------------- */

  const setField = (channel: NotifierChannel, field: string, value: string) => {
    setDraft((prev) => ({
      ...prev,
      [channel]: {
        ...prev[channel],
        fields: {
          ...prev[channel]?.fields,
          [field]: { ...prev[channel]?.fields?.[field], value },
        },
      },
    }));
  };

  const setEnabled = (channel: NotifierChannel, enabled: boolean) => {
    setDraft((prev) => ({ ...prev, [channel]: { ...prev[channel], enabled } }));
  };

  const saveSettings = async () => {
    setSavingSettings(true);
    setSettingsBanner(null);
    const answer = await notifierApi.saveSettings(draft);
    if (!mounted.current) return;
    setSavingSettings(false);

    if (answer.networkError) {
      setSettingsBanner({ kind: 'error', text: `Could not reach the backend: ${answer.networkError}` });
      return;
    }
    if (answer.status === null || answer.status >= 400) {
      // The API's own message is the useful one here (it names the bad channel/field).
      const detail =
        (answer.data as { error?: string } | null)?.error ||
        `POST /api/notifier/settings answered HTTP ${answer.status ?? '?'}`;
      setSettingsBanner({ kind: 'error', text: detail });
      return;
    }
    setSettingsBanner({ kind: 'ok', text: 'Saved. Credentials are read at send time — no restart needed.' });
    // Reload from the server: what is on screen must be what was stored, not what was typed.
    await loadSettings();
  };

  /**
   * Test one channel **with the values currently in the form**, saving nothing.
   *
   * The verdict comes from `describeTestResult()`, which renders the provider's own error
   * text (§T19 acceptance b) — a Discord 401 shows Discord's message, a missing route shows
   * "no endpoint" rather than blaming the provider.
   */
  const testChannel = async (channel: NotifierChannel) => {
    setTesting(channel);
    setOutcomes((prev) => ({ ...prev, [channel]: undefined }));
    const answer = await notifierApi.testChannel(testRequestFromDraft(channel, draft[channel]));
    if (!mounted.current) return;
    setTesting(null);
    setOutcomes((prev) => ({
      ...prev,
      [channel]: answer.networkError
        ? {
            kind: 'unreachable',
            ok: false,
            headline: `Could not reach the backend: ${answer.networkError}`,
            providerError: '',
            detail: '',
            status: null,
            latencyMs: null,
            targetSource: null,
          }
        : describeTestResult(answer.data, answer.status),
    }));
  };

  /* --- rule matrix handlers ---------------------------------------------- */

  const updateRule = (index: number, patch: Partial<NotifierRule>) => {
    setRules((prev) => (prev ?? []).map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  };

  const updateKnob = (index: number, knob: string, value: unknown) => {
    setRules((prev) =>
      (prev ?? []).map((rule, i) => {
        if (i !== index) return rule;
        const knobs = { ...ruleKnobs(rule) };
        if (value === '' || value === null || value === undefined) {
          delete knobs[knob];
        } else {
          knobs[knob] = value;
        }
        return { ...rule, knobs };
      })
    );
  };

  const updateChannels = (index: number, channel: NotifierChannel, on: boolean) => {
    setRules((prev) =>
      (prev ?? []).map((rule, i) => {
        if (i !== index) return rule;
        const current = Array.isArray(rule.channels) ? rule.channels.map(String) : [];
        const next = on
          ? Array.from(new Set([...current, channel]))
          : current.filter((entry) => entry !== channel);
        return { ...rule, channels: next };
      })
    );
  };

  const addRule = () => {
    setRules((prev) => [...(prev ?? []), newRuleFor(newTrigger)]);
    setRulesBanner({ kind: 'info', text: 'Added a disabled row — set its knobs, then Save the matrix.' });
  };

  const removeRule = (index: number) => {
    setRules((prev) => (prev ?? []).filter((_, i) => i !== index));
  };

  /**
   * Save the matrix (§T19), with §T48's one guard: an **empty** matrix clears every rule,
   * so the user has to say so.
   *
   * The backend refuses an unconfirmed `{"rules": []}` with 409. Rather than post it and
   * show the refusal, the panel asks first and then sends `confirm_clear: true` — which is
   * the same decision, made by the only party who can make it. A non-empty matrix takes the
   * ordinary path, including one that removes some rows, because omitting a row *is* how a
   * row is removed.
   */
  const saveRules = async () => {
    if (rules === null) return;
    const isEmpty = rules.length === 0;
    if (isEmpty) {
      const confirmed =
        typeof window === 'undefined' ||
        window.confirm(
          'This matrix is empty: saving it will DELETE every notification rule you have. ' +
            'Save anyway?'
        );
      if (!confirmed) {
        setRulesBanner({
          kind: 'info',
          text: 'Nothing was saved — the empty matrix was not confirmed, so every rule is still in place.',
        });
        return;
      }
    }
    setSavingRules(true);
    setRulesBanner(null);
    const answer = await notifierApi.saveRules(rules, isEmpty);
    if (!mounted.current) return;
    setSavingRules(false);

    if (answer.networkError) {
      setRulesBanner({ kind: 'error', text: `Could not reach the backend: ${answer.networkError}` });
      return;
    }
    if (answer.status === null || answer.status >= 400) {
      // The API's own words lead (it names whether the refusal was the empty matrix, an
      // unknown trigger, or something else), so a refusal is never a silent no-op.
      const detail =
        (answer.data as { error?: string } | null)?.error ||
        `POST /api/notifier/rules answered HTTP ${answer.status ?? '?'}`;
      setRulesBanner({
        kind: 'error',
        text:
          answer.status === 409
            ? `Refused, nothing was deleted — ${detail}`
            : detail,
      });
      return;
    }
    setRulesBanner({
      kind: 'ok',
      text: isEmpty
        ? 'Cleared: the matrix is now empty (confirmed).'
        : `Saved ${rules.length} rule${rules.length === 1 ? '' : 's'}.`,
    });
    // Round-trip: what the matrix now shows is what the server stored (ids included).
    await loadRules();
  };

  const rows = logRows(log, LOG_LIMIT);
  const enabledCount = (rules ?? []).filter((rule) => rule.enabled !== false).length;
  const configuredChannels = NOTIFIER_CHANNELS.filter(
    (channel) => settings?.channels?.[channel.id]?.configured
  ).length;

  return (
    <div className="space-y-6" id="notifier-view">
      {/* Header: what this tab is, and how much of it is actually wired up. */}
      <div className="p-6 rounded-xl bg-[#141824] border border-[#232a3b]">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
              <Bell className="w-5 h-5 text-amber-400" />
              Notifier
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-3xl">
              One card per channel, a Test button that reports what the provider actually said, the
              trigger matrix the worker dispatches through, and the dispatch log. Credentials are
              read at send time, so saving here needs no container restart.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
            <span className="px-2.5 py-1 rounded-lg border border-[#2b354c] bg-[#0d1017] text-slate-300">
              {configuredChannels}/{NOTIFIER_CHANNELS.length} channels configured
            </span>
            <span className="px-2.5 py-1 rounded-lg border border-[#2b354c] bg-[#0d1017] text-slate-300">
              {rules === null ? 'rules not reported' : `${enabledCount}/${rules.length} rules enabled`}
            </span>
            <button
              type="button"
              onClick={refreshAll}
              className="px-3 py-1.5 rounded-lg bg-[#1a2333] hover:bg-[#25324a] text-slate-200 border border-[#2b354c] flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSettings || loadingLog ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>
      </div>

      {/* =================== 1. Channel cards =================== */}
      <section className="space-y-3">
        <SectionHeading
          icon={<Send className="w-4 h-4 text-blue-400" />}
          title="Channels"
          hint="Saved per credential, not per restart. Test uses the value in the form without saving it."
        />

        {settingsError && <InfoPanel kind="error" text={settingsError} />}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {NOTIFIER_CHANNELS.map((channel) => (
            <ChannelCard
              key={channel.id}
              spec={channel}
              card={draft[channel.id]}
              outcome={outcomes[channel.id]}
              testing={testing === channel.id}
              onEnabledChange={(on) => setEnabled(channel.id, on)}
              onFieldChange={(field, value) => setField(channel.id, field, value)}
              onTest={() => testChannel(channel.id)}
            />
          ))}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-lg bg-[#0d1017] border border-[#202738]">
          <p className="text-[11px] text-slate-400">
            Saving sends only the fields you typed — a stored secret is never echoed back from the
            browser, and clearing a field hands that value back to <code className="font-mono text-slate-300">.env</code>.
          </p>
          <button
            type="button"
            onClick={saveSettings}
            disabled={savingSettings}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 shrink-0"
          >
            <Save className={`w-3.5 h-3.5 ${savingSettings ? 'animate-pulse' : ''}`} />
            {savingSettings ? 'Saving…' : 'Save all channels'}
          </button>
        </div>

        {settingsBanner && <InfoPanel kind={settingsBanner.kind} text={settingsBanner.text} />}
      </section>

      {/* =================== 2. Rule matrix =================== */}
      <section className="space-y-3">
        <SectionHeading
          icon={<ListChecks className="w-4 h-4 text-purple-400" />}
          title="What should notify you"
          hint="One row per rule. A disabled rule never dispatches; an empty rule matches nothing. Credentials live in the cards above."
        />

        {rulesError && <InfoPanel kind="error" text={rulesError} />}

        {rules !== null && rules.length === 0 && (
          <InfoPanel
            kind="info"
            text="The backend reports zero rules — nothing will be dispatched until you add one below. That is a real answer from the server, not a missing endpoint."
          />
        )}

        {rules !== null && rules.length > 0 && (
          <div className="rounded-xl border border-[#232a3b] bg-[#141824] divide-y divide-[#1f2638]">
            {rules.map((rule, index) => (
              <RuleRow
                key={`${ruleTrigger(rule) || 'rule'}-${index}`}
                rule={rule}
                brandCatalogue={brandCatalogue}
                brandsError={brandsError}
                onToggle={(enabled) => updateRule(index, { enabled })}
                onChannelChange={(channel, on) => updateChannels(index, channel, on)}
                onKnobChange={(knob, value) => updateKnob(index, knob, value)}
                onRuleChange={(patch) => updateRule(index, patch)}
                onRemove={() => removeRule(index)}
              />
            ))}
          </div>
        )}

        {rules !== null && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-lg bg-[#0d1017] border border-[#202738]">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={newTrigger}
                onChange={(event) => setNewTrigger(event.target.value as NotifierTriggerKind)}
                className="px-2.5 py-2 bg-[#141824] border border-[#273146] rounded-lg text-xs text-slate-100"
                aria-label="Trigger to add"
              >
                {NOTIFIER_TRIGGERS.map((spec) => (
                  <option key={spec.trigger} value={spec.trigger}>
                    {spec.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={addRule}
                className="px-3 py-2 rounded-lg bg-[#1a2333] hover:bg-[#25324a] border border-[#2b354c] text-slate-100 text-xs font-semibold flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Add rule
              </button>
            </div>

            <button
              type="button"
              onClick={saveRules}
              disabled={savingRules}
              className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 shrink-0"
            >
              <Save className={`w-3.5 h-3.5 ${savingRules ? 'animate-pulse' : ''}`} />
              {savingRules ? 'Saving…' : 'Save matrix'}
            </button>
          </div>
        )}

        {rulesBanner && <InfoPanel kind={rulesBanner.kind} text={rulesBanner.text} />}
      </section>

      {/* =================== 2b. Message preview =================== */}
      {/*
        The rendered message, from the newest real dispatch — never a mock sample.
        §T19 deferred this panel until §T18's `rules.render()` existed: a preview
        built independently would sooner or later disagree with what is actually
        sent, and that is the one thing a preview must never do. With nothing
        dispatched yet it says so, rather than inventing an item.
      */}
      <section className="space-y-3">
        <SectionHeading
          icon={<Eye className="w-4 h-4 text-blue-400" />}
          title="Message preview"
          hint="The exact first line the backend renders, taken from the newest dispatch in the log. Nothing is fabricated here."
        />
        {log === null ? (
          <InfoPanel
            kind="info"
            text="This backend does not report a dispatch log, so there is nothing to preview from."
          />
        ) : (
          <div className="grid grid-cols-1 gap-2">
            {NOTIFIER_TRIGGERS.filter((trigger) => trigger.dispatchable !== false).map((trigger) => {
              const preview = previewFromLog(log, trigger.trigger);
              return (
                <div
                  key={trigger.trigger}
                  className="rounded-lg border border-[#232a3b] bg-[#0d1017] px-3 py-2"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[10px] font-semibold text-slate-400">{trigger.label}</span>
                    <code className="text-[10px] font-mono text-slate-600">{trigger.trigger}</code>
                  </div>
                  {preview ? (
                    <p className="mt-1 font-mono text-[11px] text-slate-200 break-words">
                      {preview.headline}
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] text-slate-500">
                      No message yet — enable this rule and wait for a matching listing. The first one
                      will appear here, exactly as it was sent.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* =================== 3. Dispatch log =================== */}
      <section className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <SectionHeading
            icon={<ScrollText className="w-4 h-4 text-emerald-400" />}
            title="Dispatch log"
            hint="Newest first. A suppressed row (quiet hours, dedupe window) was logged without sending — that distinction is the answer to “why did nothing arrive?”."
          />
          <button
            type="button"
            onClick={loadLog}
            disabled={loadingLog}
            className="shrink-0 px-3 py-1.5 rounded-lg bg-[#1a2333] hover:bg-[#25324a] disabled:opacity-50 border border-[#2b354c] text-slate-200 text-[11px] flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3 h-3 ${loadingLog ? 'animate-spin' : ''}`} />
            Reload
          </button>
        </div>

        {logError && <InfoPanel kind="error" text={logError} />}

        {log !== null && rows.length === 0 && !logError && (
          <InfoPanel
            kind="info"
            text="The log is empty: no dispatch has been recorded yet. That is the server's answer, not a failed request."
          />
        )}

        {rows.length > 0 && (
          <div className="overflow-x-auto rounded-xl border border-[#232a3b] bg-[#141824]">
            <table className="w-full text-left text-[11px]">
              <thead className="text-slate-400 border-b border-[#1f2638]">
                <tr>
                  <th className="px-3 py-2 font-semibold">When</th>
                  <th className="px-3 py-2 font-semibold">Status</th>
                  <th className="px-3 py-2 font-semibold">Channel</th>
                  <th className="px-3 py-2 font-semibold">Trigger</th>
                  <th className="px-3 py-2 font-semibold">Item</th>
                  <th className="px-3 py-2 font-semibold">Why</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1f2638]">
                {rows.map((row) => (
                  <tr key={row.id} className="align-top">
                    <td className="px-3 py-2 text-slate-400 whitespace-nowrap font-mono">{row.at || '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <LogStatusChip status={row.status} label={row.statusLabel} httpStatus={row.httpStatus} />
                    </td>
                    <td className="px-3 py-2 text-slate-300 font-mono">{row.channel || '—'}</td>
                    <td className="px-3 py-2 text-slate-300">
                      {row.trigger ? describeTriggerId(row.trigger) : '—'}
                    </td>
                    <td className="px-3 py-2 text-slate-300 max-w-[22rem]">
                      {row.itemUrl ? (
                        <a
                          href={row.itemUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-blue-300 hover:underline break-words"
                        >
                          {[row.brand, row.title].filter(Boolean).join(' — ') || row.itemUrl}
                          <ExternalLink className="w-3 h-3 inline ml-1" />
                        </a>
                      ) : (
                        [row.brand, row.title].filter(Boolean).join(' — ') || '—'
                      )}
                      {row.price !== null && (
                        <span className="block text-[10px] text-slate-500 font-mono">
                          ¥{row.price.toLocaleString('en-US')}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-400 max-w-[20rem] break-words">{row.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};

/** A trigger id in words, from the same table the matrix renders (no second vocabulary). */
const describeTriggerId = (trigger: string): string => triggerSpec(trigger)?.label || trigger;

/** The log's status cell. Words carry the claim; colour only reinforces it. */
const LogStatusChip: React.FC<{
  status: 'sent' | 'rejected' | 'suppressed' | 'unknown';
  label: string;
  httpStatus: number | null;
}> = ({ status, label, httpStatus }) => {
  const style =
    status === 'sent'
      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
      : status === 'rejected'
        ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
        : status === 'suppressed'
          ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
          : 'bg-slate-700/40 border-slate-600 text-slate-300';
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-mono ${style}`}>
      {label}
      {httpStatus !== null && <span className="opacity-75">· {httpStatus}</span>}
    </span>
  );
};

/* =========================================================================
 * Small presentational pieces — local to this file on purpose: the tab is the
 * only consumer, and its card/row layout is not reused anywhere else.
 * =======================================================================*/

const SectionHeading: React.FC<{ icon: React.ReactNode; title: string; hint: string }> = ({
  icon,
  title,
  hint,
}) => (
  <div className="flex items-start gap-2">
    <span className="mt-0.5">{icon}</span>
    <div>
      <h3 className="text-sm font-bold text-slate-100">{title}</h3>
      <p className="text-[11px] text-slate-400">{hint}</p>
    </div>
  </div>
);

const InfoPanel: React.FC<{ kind: 'ok' | 'error' | 'info'; text: string }> = ({ kind, text }) => {
  const style =
    kind === 'error'
      ? 'bg-rose-500/10 border-rose-500/40 text-rose-200'
      : kind === 'ok'
        ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
        : 'bg-blue-500/10 border-blue-500/40 text-blue-200';
  const Icon = kind === 'error' ? XCircle : kind === 'ok' ? CheckCircle2 : HelpCircle;
  return (
    <div className={`flex items-start gap-2 px-3 py-2 rounded-lg border text-[11px] ${style}`}>
      <Icon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
      <span className="break-words">{text}</span>
    </div>
  );
};

interface ChannelCardProps {
  spec: (typeof NOTIFIER_CHANNELS)[number];
  card: ChannelDraft | undefined;
  outcome: TestOutcome | undefined;
  testing: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onFieldChange: (field: string, value: string) => void;
  onTest: () => void;
}

/**
 * One transport's form.
 *
 * The secret inputs are `type="password"` with an **empty** starting value: the mask the
 * API reports is printed underneath as `saved: ••••4f2a · settings`, so the user can see
 * that a credential exists and where it came from without the credential ever reaching a
 * DOM value the browser could autofill, copy or send back.
 */
const ChannelCard: React.FC<ChannelCardProps> = ({
  spec,
  card,
  outcome,
  testing,
  onEnabledChange,
  onFieldChange,
  onTest,
}) => {
  const enabled = card?.enabled ?? true;
  const configured = !!card?.configured;

  return (
    <div
      id={`notifier-channel-${spec.id}`}
      className={`flex flex-col rounded-xl bg-[#141824] border p-4 gap-3 ${
        enabled ? 'border-[#232a3b]' : 'border-[#232a3b]/60 opacity-80'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-slate-100 flex flex-wrap items-center gap-2">
            {spec.label}
            {configured ? (
              <span className="px-1.5 py-0.5 text-[10px] rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono">
                configured
              </span>
            ) : (
              <span className="px-1.5 py-0.5 text-[10px] rounded bg-slate-700/40 border border-slate-600 text-slate-300 font-mono">
                not set
              </span>
            )}
          </h4>
          <p className="text-[11px] text-slate-400 mt-1">{spec.blurb}</p>
        </div>
        {/* The on/off flag is a *channel* setting (§T12), not a rule: it silences the
            transport for every rule that routes to it. */}
        <button
          type="button"
          onClick={() => onEnabledChange(!enabled)}
          title={enabled ? 'Channel is on — click to silence it' : 'Channel is off — click to turn it on'}
          className={`shrink-0 px-2 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1 transition-colors ${
            enabled
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
              : 'bg-[#0d1017] border-[#2b354c] text-slate-400 hover:text-slate-200'
          }`}
        >
          <Power className="w-3 h-3" />
          {enabled ? 'On' : 'Off'}
        </button>
      </div>

      <div className="space-y-2">
        {spec.fields.map((field) => {
          const entry = card?.fields?.[field.name];
          const stored = describeStoredCredential(entry);
          return (
            <div key={field.name}>
              <label
                htmlFor={`notifier-${spec.id}-${field.name}`}
                className="block text-[11px] font-semibold text-slate-300 mb-1"
              >
                {entry?.label || field.label}
              </label>
              <input
                id={`notifier-${spec.id}-${field.name}`}
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={entry?.value ?? ''}
                placeholder={field.secret && entry?.set ? 'unchanged — type to replace' : field.placeholder}
                onChange={(event) => onFieldChange(field.name, event.target.value)}
                className="w-full px-2.5 py-1.5 bg-[#0d1017] border border-[#273146] rounded-lg text-xs text-slate-100 font-mono focus:outline-none focus:border-blue-500"
              />
              <p className="text-[10px] text-slate-500 mt-1">{stored ? `saved: ${stored}` : field.help}</p>
            </div>
          );
        })}
      </div>

      <div className="mt-auto space-y-2">
        <button
          type="button"
          onClick={onTest}
          disabled={testing}
          className="w-full px-3 py-2 rounded-lg bg-[#1a2333] hover:bg-[#25324a] disabled:opacity-50 border border-[#2b354c] text-slate-100 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
        >
          <FlaskConical className={`w-3.5 h-3.5 ${testing ? 'animate-pulse' : ''}`} />
          {testing ? 'Sending test…' : 'Test'}
        </button>

        {outcome && <TestOutcomeView outcome={outcome} />}
      </div>
    </div>
  );
};

/**
 * The Test verdict (§T19 acceptance b).
 *
 * `providerError` is rendered **verbatim** in its own block — not paraphrased, not hidden
 * in a `title` tooltip — because the card exists to stop a Discord 401 from reading like a
 * success. The origin line says which value was tested: after a save, "was that the old
 * webhook or the new one?" is the next question, and `target_source` answers it.
 */
const TestOutcomeView: React.FC<{ outcome: TestOutcome }> = ({ outcome }) => {
  const style =
    outcome.kind === 'delivered'
      ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
      : outcome.kind === 'rejected'
        ? 'bg-rose-500/10 border-rose-500/40 text-rose-200'
        : outcome.kind === 'unsupported'
          ? 'bg-slate-700/30 border-slate-600 text-slate-300'
          : 'bg-amber-500/10 border-amber-500/40 text-amber-200';
  const Icon =
    outcome.kind === 'delivered' ? CheckCircle2 : outcome.kind === 'rejected' ? XCircle : AlertTriangle;
  const origin = describeTargetSource(outcome.targetSource);

  return (
    <div className={`rounded-lg border px-3 py-2 text-[11px] space-y-1 ${style}`}>
      <div className="flex items-start gap-1.5 font-semibold">
        <Icon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
        <span className="break-words">{outcome.headline}</span>
      </div>
      {outcome.providerError && (
        <p className="font-mono text-[11px] break-words pl-5 leading-snug">{outcome.providerError}</p>
      )}
      {origin && <p className="text-[10px] opacity-80 pl-5">tested {origin}</p>}
      {outcome.detail && outcome.detail !== outcome.providerError && (
        <details className="pl-5">
          <summary className="cursor-pointer text-[10px] opacity-80">provider response body</summary>
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] opacity-90">
            {outcome.detail}
          </pre>
        </details>
      )}
    </div>
  );
};

interface RuleRowProps {
  rule: NotifierRule;
  /** The brand catalogue for the `brands` picker; `null` = it could not be read (§T55). */
  brandCatalogue: BrandOption[] | null;
  /** Why the catalogue is missing, when it is. */
  brandsError: string;
  onToggle: (enabled: boolean) => void;
  onChannelChange: (channel: NotifierChannel, on: boolean) => void;
  onKnobChange: (knob: string, value: unknown) => void;
  /** The rule's own columns (`dedupe_hours`, `quiet_hours`), which are not knobs. */
  onRuleChange: (patch: Partial<NotifierRule>) => void;
  onRemove: () => void;
}

/**
 * One row of the matrix: trigger, on/off, its own knobs, and which channels it routes to.
 *
 * The knobs are rendered **from the trigger table**, not from the rule object, so a rule
 * the backend returns with only a subset of its knobs still shows every knob it could have
 * (a blank input means "unset", which is what §T18 stores). A trigger this build does not
 * know stays visible and labelled rather than disappearing — the matrix must reflect the
 * API, not this file's vocabulary (§T19 acceptance c).
 */
const RuleRow: React.FC<RuleRowProps> = ({
  rule,
  brandCatalogue,
  brandsError,
  onToggle,
  onChannelChange,
  onKnobChange,
  onRuleChange,
  onRemove,
}) => {
  const trigger = ruleTrigger(rule);
  const spec = triggerSpec(trigger);
  const knobs = ruleKnobs(rule);
  const enabled = rule.enabled !== false;
  const routes = Array.isArray(rule.channels) ? rule.channels.map(String) : [];
  const summary = describeRuleKnobs(rule);
  /**
   * §T55: a `brands` knob is rendered as a picker; the other `list` knobs (keywords,
   * include/exclude) genuinely need free text and keep `ListKnobInput`. Decided by the
   * knob's declared `type`, so a new trigger declares `type: 'brands'` and gets the picker
   * with no change here.
   */
  const pickerKnob = spec?.knobs.find((knob) => knob.type === 'brands') ?? null;

  return (
    <div className={`p-4 space-y-3 ${enabled ? '' : 'bg-[#0d1017]/40'}`}>
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {/* Disabled rows are dimmed *and* labelled: colour alone is not a claim. */}
          <button
            type="button"
            onClick={() => onToggle(!enabled)}
            role="switch"
            aria-checked={enabled}
            aria-label={`${describeRuleTrigger(rule)}: ${enabled ? 'enabled' : 'disabled'}`}
            title={enabled ? 'Enabled — click to disable' : 'Disabled — click to enable'}
            className={`mt-0.5 w-9 h-5 rounded-full border transition-colors shrink-0 relative ${
              enabled ? 'bg-emerald-500/70 border-emerald-400' : 'bg-slate-700 border-slate-600'
            }`}
          >
            <span
              className={`absolute top-0.5 w-3.5 h-3.5 rounded-full bg-white transition-all ${
                enabled ? 'left-[1.15rem]' : 'left-0.5'
              }`}
            />
          </button>
          <div>
            <h4 className="text-xs font-bold text-slate-100 flex flex-wrap items-center gap-2">
              {describeRuleTrigger(rule)}
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                  enabled
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-700/40 border-slate-600 text-slate-400'
                }`}
              >
                {enabled ? 'on' : 'off'}
              </span>
              <code className="text-[10px] font-mono text-slate-500">{trigger || 'no trigger field'}</code>
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {spec?.description ||
                rule.description ||
                'This trigger is not in this build’s table — its settings are shown raw below.'}
            </p>
            {/*
              §T18 limit, said out loud. These two triggers are stored and round-trip
              fine, but the per-listing matcher cannot fire them — so an `on` row here
              would look identical to a working one and never send. Saying "not sent
              yet" is the difference between a known gap and a silent one.
            */}
            {spec?.dispatchable === false && (
              <p className="text-[10px] text-amber-300/90 mt-1 flex items-start gap-1.5">
                <span aria-hidden="true">⚠</span>
                <span>{spec.pending || 'Stored but not sent yet.'}</span>
              </p>
            )}
            {summary && <p className="text-[10px] text-slate-500 font-mono mt-0.5 break-words">{summary}</p>}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 md:ml-auto">
          {NOTIFIER_CHANNELS.map((channel) => {
            const on = routes.includes(channel.id);
            return (
              <button
                key={channel.id}
                type="button"
                onClick={() => onChannelChange(channel.id, !on)}
                title={
                  on
                    ? `Routed to ${channel.label} — click to remove`
                    : `Not routed to ${channel.label} — click to add`
                }
                className={`px-2 py-1 rounded border text-[10px] font-mono transition-colors ${
                  on
                    ? 'bg-blue-500/15 border-blue-500/50 text-blue-200'
                    : 'bg-[#0d1017] border-[#2b354c] text-slate-500 hover:text-slate-300'
                }`}
              >
                {channel.id}
              </button>
            );
          })}
          <button
            type="button"
            onClick={onRemove}
            title="Remove this rule (Save the matrix to apply)"
            className="p-1.5 rounded border border-[#2b354c] text-slate-500 hover:text-rose-300 hover:border-rose-500/50"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/*
        §T55 — the brand picker. It sits above the knob grid and spans the row, because a
        checkbox list is not a one-line input.
      */}
      {pickerKnob && (
        <div className="pl-12">
          <BrandPicker
            knob={pickerKnob}
            value={knobs[pickerKnob.name]}
            options={brandCatalogue}
            catalogueError={brandsError}
            onChange={(value) => onKnobChange(pickerKnob.name, value)}
          />
        </div>
      )}

      {spec && spec.knobs.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pl-12">
          {spec.knobs
            // The picker knob is rendered above; the `list` ones stay free text.
            .filter((knob) => knob.type !== 'brands')
            .map((knob) => (
              <KnobInput
                key={knob.name}
                knob={knob}
                value={knobs[knob.name]}
                onChange={(value) => onKnobChange(knob.name, value)}
              />
            ))}
        </div>
      )}

      {/*
        §T55 — the two per-rule columns. They existed, they round-tripped, and the matrix
        never showed them: `dedupe_hours` in particular decides whether an item can notify
        again on the next scan, and rule 4 has held `0` since it was created.
      */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pl-12">
        {RULE_COLUMN_KNOBS.map((column) => (
          <KnobInput
            key={column.name}
            knob={column}
            value={rule[column.name]}
            onChange={(value) => onRuleChange({ [column.name]: value })}
          />
        ))}
        <QuietHoursInput
          value={rule.quiet_hours}
          onChange={(quiet_hours) => onRuleChange({ quiet_hours })}
        />
      </div>

      {!spec && (
        <p className="text-[10px] text-amber-300/80 pl-12">
          Unknown trigger for this build — kept visible so nothing is silently dropped. Edit it through
          the API, then Refresh.
        </p>
      )}
    </div>
  );
};

/** One knob input, chosen by the knob's declared type. */
const KnobInput: React.FC<{
  knob: (typeof NOTIFIER_TRIGGERS)[number]['knobs'][number];
  value: unknown;
  onChange: (value: unknown) => void;
}> = ({ knob, value, onChange }) => {
  const id = `knob-${knob.name}-${knob.type}`;
  const inputClass =
    'w-full px-2 py-1 bg-[#0d1017] border border-[#273146] rounded text-[11px] text-slate-100 font-mono focus:outline-none focus:border-blue-500';
  const label = (
    <label htmlFor={id} className="block text-[10px] font-semibold text-slate-300 mb-0.5">
      {knob.label}
      {knob.unit && <span className="text-slate-500 font-mono ml-1">({knob.unit})</span>}
    </label>
  );
  const hint = <p className="text-[10px] text-slate-500 mt-0.5">{knob.help}</p>;

  if (knob.type === 'number' || knob.type === 'percent') {
    return (
      <div>
        {label}
        <input
          id={id}
          type="number"
          min={0}
          step={knob.type === 'percent' ? 1 : 100}
          value={typeof value === 'number' ? String(value) : typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value === '' ? '' : Number(event.target.value))}
          className={inputClass}
        />
        {hint}
        {/* §T55 (e): `0` is a real choice with a consequence, so it is named when chosen. */}
        {knob.zeroHelp && (value === 0 || value === '0') && (
          <p className="text-[10px] text-amber-300/90 mt-0.5">{knob.zeroHelp}</p>
        )}
      </div>
    );
  }

  if (knob.type === 'multi') {
    const selected = Array.isArray(value) ? value.map(String) : [];
    return (
      <div>
        {label}
        <div className="flex flex-wrap gap-1">
          {(knob.options ?? []).map((option) => {
            const on = selected.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                onClick={() =>
                  onChange(
                    on ? selected.filter((entry) => entry !== option.value) : [...selected, option.value]
                  )
                }
                className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                  on
                    ? 'bg-purple-500/20 border-purple-500/50 text-purple-200'
                    : 'bg-[#0d1017] border-[#2b354c] text-slate-500 hover:text-slate-300'
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {hint}
      </div>
    );
  }

  if (knob.type === 'time') {
    return (
      <div>
        {label}
        <input
          id={id}
          type="time"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
          className={inputClass}
        />
        {hint}
      </div>
    );
  }

  if (knob.type === 'list') {
    return (
      <ListKnobInput
        knob={knob}
        value={value}
        onChange={onChange}
        id={id}
        label={label}
        hint={hint}
        inputClass={inputClass}
      />
    );
  }

  // `text` edits a plain string, typed straight through — nothing to lose on a keystroke.
  const asText = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
  return (
    <div>
      {label}
      <input
        id={id}
        type="text"
        value={asText}
        placeholder={knob.placeholder}
        onChange={(event) => onChange(event.target.value)}
        className={inputClass}
      />
      {hint}
    </div>
  );
};

/**
 * The `brands` knob (§T55): a searchable checkbox list of the **catalogue**, plus a
 * free-text escape hatch.
 *
 * Why a picker and not the field it replaces: the reported symptom was *"i'm getting
 * notification through test, but not getting real notifications, specifically new item in
 * brands"*, and the rule was in fact correct — it listed the four brands the sweep produced and
 * fired once, because a free-text field invites a spelling (`Mihara`, `Mihara Yasuhiro␠`) that
 * nothing and tells nobody. A checkbox cannot misspell.
 *
 * Three deliberate properties, one per acceptance criterion:
 *
 * - **(b) the value is the catalogue's spelling**, stored as-is. The server's
 *   `_brand_selected()` folds case, so no transformation here could add anything.
 * - **(c) a brand that is not in the catalogue is still typeable** — added as an unknown
 *   entry. A picker with no escape hatch is a different trap.
 * - **(d) an unknown entry is shown struck through, never dropped**, so a rule that can never
 *   match says so on its own row instead of going quiet.
 *
 * The pure half (`brandOptionsFromCatalogue`, `filterBrandOptions`, `setBrandSelected`,
 * `brandsFromPicker`, `describeBrandSelection`) is `utils/brandPicker.ts` and is pinned by
 * `npm run test:utils`; this component is the wiring.
 */
const BrandPicker: React.FC<{
  knob: (typeof NOTIFIER_TRIGGERS)[number]['knobs'][number];
  value: unknown;
  options: BrandOption[] | null;
  catalogueError: string;
  onChange: (value: unknown) => void;
}> = ({ knob, value, options, catalogueError, onChange }) => {
  const catalogue = options ?? [];
  const selected = selectedBrandEntries(value, catalogue);
  const chosen = new Set(selected.map((entry) => entry.value.toLowerCase()));
  const [query, setQuery] = useState('');
  const [manual, setManual] = useState('');
  const visible = filterBrandOptions(catalogue, query);
  const id = `knob-${knob.name}`;

  const toggle = (brand: string, on: boolean) =>
    onChange(brandsFromPicker(setBrandSelected(value, brand, on)));

  /** The escape hatch: add whatever was typed, unchanged. Nothing is corrected silently. */
  const addManual = () => {
    const typed = manual.trim();
    if (!typed) return;
    onChange(brandsFromPicker(setBrandSelected(value, typed, true)));
    setManual('');
  };

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="block text-[10px] font-semibold text-slate-300">{knob.label}</span>
        {/* (d), in one line: what this rule can and cannot ever match. */}
        <span
          className={`text-[10px] ${
            selected.some((entry) => entry.unknown) ? 'text-amber-300/90' : 'text-slate-500'
          }`}
        >
          {describeBrandSelection(value, catalogue)}
        </span>
      </div>

      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1" id={`${id}-selected`}>
          {selected.map((entry) => (
            <span
              key={entry.value}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] ${
                entry.unknown
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                  : 'bg-blue-500/10 border-blue-500/40 text-blue-200'
              }`}
              title={
                entry.unknown
                  ? 'Not in the catalogue — kept so you can see it, but no stored listing is filed under this name, so it will never match.'
                  : 'In the catalogue — stored listings are filed under this spelling.'
              }
            >
              <span className={entry.unknown ? 'line-through decoration-amber-400/70' : ''}>
                {entry.value}
              </span>
              {entry.unknown && <span aria-hidden="true">⚠</span>}
              <button
                type="button"
                onClick={() => toggle(entry.value, false)}
                title={`Remove ${entry.value}`}
                aria-label={`Remove ${entry.value}`}
                className="text-slate-400 hover:text-rose-300"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="mt-1 rounded border border-[#273146] bg-[#0d1017]">
        <input
          id={`${id}-search`}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search the catalogue…"
          aria-label="Search brands"
          className="w-full px-2 py-1 bg-transparent border-b border-[#273146] text-[11px] text-slate-100 focus:outline-none"
        />
        <div className="max-h-40 overflow-y-auto p-1 space-y-0.5" id={`${id}-list`}>
          {options === null && (
            <p className="text-[10px] text-amber-300/90 px-1 py-0.5">
              {catalogueError || 'The brand catalogue could not be loaded.'} Add a brand by hand below.
            </p>
          )}
          {options !== null && catalogue.length === 0 && (
            <p className="text-[10px] text-slate-500 px-1 py-0.5">
              The catalogue is empty — add a brand by hand below.
            </p>
          )}
          {options !== null && catalogue.length > 0 && visible.length === 0 && (
            <p className="text-[10px] text-slate-500 px-1 py-0.5">
              No catalogue brand contains “{query.trim()}”. Use the field below to add it anyway.
            </p>
          )}
          {visible.map((option) => {
            const on = chosen.has(option.folded);
            return (
              <label
                key={option.value}
                className={`flex items-center gap-1.5 px-1 py-0.5 rounded text-[11px] cursor-pointer ${
                  on ? 'text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <input
                  id={`${id}-${brandSlug(option.value)}`}
                  type="checkbox"
                  checked={on}
                  onChange={(event) => toggle(option.value, event.target.checked)}
                  className="accent-blue-500"
                />
                <span>{option.value}</span>
                {option.japanese && (
                  <span className="text-slate-600 text-[10px]">{option.japanese}</span>
                )}
              </label>
            );
          })}
        </div>
      </div>

      {/* The escape hatch. It says what it is for — and that a wrong spelling is reported. */}
      <div className="flex items-center gap-1 mt-1">
        <input
          id={`${id}-manual`}
          type="text"
          value={manual}
          onChange={(event) => setManual(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              addManual();
            }
          }}
          placeholder="Add a brand not in the list…"
          aria-label="Add a brand not in the catalogue"
          className="flex-1 min-w-0 px-2 py-1 bg-[#0d1017] border border-[#273146] rounded text-[11px] text-slate-100 font-mono focus:outline-none focus:border-blue-500"
        />
        <button
          type="button"
          onClick={addManual}
          disabled={!manual.trim()}
          className="px-2 py-1 rounded border border-[#2b354c] text-slate-300 hover:text-slate-100 disabled:opacity-40 text-[10px] shrink-0"
        >
          Add
        </button>
      </div>
      <p className="text-[10px] text-slate-500 mt-0.5">{knob.help}</p>
    </div>
  );
};

/**
 * A `list` knob (§T48): a comma-separated **draft string** that commits to the array.
 *
 * The bug this replaces is the classic controlled-input round-trip: the field's `value` was
 * rebuilt from the array on every render (`value.map(String).join(', ')`) while `onChange`
 * split and filtered that array on every keystroke. Typing `Mihara Yasuhiro,` split to
 * `["Mihara Yasuhiro", ""]`, the empty entry was dropped, the field re-rendered as
 * `Mihara Yasuhiro` — so
 * the comma was destroyed by the keypress that typed it and a second brand could never be
 * entered. "I can't add commas to new brands" was exactly this.
 *
 * The shape is §T21's `ColumnCountInput`, deliberately: a local draft; one `commit()` on
 * blur and on Enter; Escape reverts to the last committed value (and the blur Escape causes
 * must not re-commit); a `value` change from outside — a Refresh, or the matrix reloading
 * after a Save — reseeds the draft unless the user is typing into it right then, so a poll
 * cannot eat half-typed input either.
 *
 * The pure half (`draftFromListItems()` / `listItemsFromDraft()`) lives in
 * `utils/notifier.ts` and is pinned by `npm run test:utils`; this component is the wiring.
 */
const ListKnobInput: React.FC<{
  knob: (typeof NOTIFIER_TRIGGERS)[number]['knobs'][number];
  value: unknown;
  onChange: (value: unknown) => void;
  id: string;
  label: React.ReactNode;
  hint: React.ReactNode;
  inputClass: string;
}> = ({ knob, value, onChange, id, label, hint, inputClass }) => {
  const committed = draftFromListItems(value);
  const [draft, setDraft] = useState<string>(committed);
  // True while the field owns the keyboard; an outside `value` change then leaves it alone.
  const focused = useRef(false);
  // The value this component last handed upstream, so its echo is not mistaken for outside news.
  const sent = useRef<string | null>(null);

  useEffect(() => {
    if (focused.current) return; // never overwrite what is being typed
    if (sent.current !== null && committed === sent.current) return; // our own echo
    sent.current = null;
    setDraft(committed);
  }, [committed]);

  /**
   * Commit the draft to the array. `[]` means "no filter", which `updateKnob` stores as an
   * absent knob — the same shape clearing the field had before.
   */
  const commit = () => {
    const items = listItemsFromDraft(draft);
    if (items.length === 0) {
      setDraft('');
      if (committed !== '') {
        sent.current = '';
        onChange('');
      }
      return;
    }
    // Normalise the display to what will be stored (`"a,b"` → `"a, b"`),
    // and skip the round trip when the commit changes nothing.
    const next = draftFromListItems(items);
    setDraft(next);
    if (next !== committed) {
      sent.current = next;
      onChange(items);
    }
  };

  return (
    <div className="sm:col-span-2">
      {label}
      <input
        id={id}
        type="text"
        value={draft}
        placeholder={knob.placeholder}
        onFocus={() => {
          focused.current = true;
        }}
        // Typing only moves the draft. Splitting here is what lost the comma.
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          focused.current = false;
          commit();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            // Discard the draft. The blur this causes commits the reverted string,
            // which equals `committed`, so the commit is a no-op — no flag needed.
            event.preventDefault();
            setDraft(committed);
            event.currentTarget.blur();
          }
        }}
        title="Separate entries with a comma, then Enter or click away"
        className={inputClass}
      />
      {hint}
    </div>
  );
};

/**
 * The quiet-hours window as one string (`22:00-08:00`, JST) — §T55.
 *
 * A per-rule **column** (`notifier_rules.quiet_hours`), not a knob, so it is rendered beside
 * `dedupe_hours` rather than in the trigger's knob list. It had the same problem the dedupe
 * window had: it was stored and round-tripped, and the matrix never showed it, so a rule
 * that would go silent every night looked exactly like one that would not.
 *
 * The parse is lenient and lossless: `22:00-08:00`, `22:00–08:00` and `22.00-8.00` are all a
 * window; anything else leaves the stored value **alone** (kept on screen for correction) so
 * a hand-made `curl` value is never destroyed by rendering the row.
 */
const quietWindowText = (value: unknown): string => {
  if (!value || typeof value !== 'object') return '';
  const window = value as { enabled?: boolean; start?: unknown; end?: unknown };
  if (window.enabled === false) return '';
  const start = (window.start ?? '').toString().trim();
  const end = (window.end ?? '').toString().trim();
  if (!start || !end) return '';
  return `${start}-${end}`;
};

/** `22:00-08:00` → the stored object, `null` for blank, `undefined` for "not a window". */
const quietWindowValue = (
  text: string
): { enabled: boolean; start: string; end: string; tz: string } | null | undefined => {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const match = /^(\d{1,2}[:.]?\d{0,2})\s*[-–]\s*(\d{1,2}[:.]?\d{0,2})$/.exec(trimmed);
  if (!match) return undefined;
  return { enabled: true, start: match[1], end: match[2], tz: 'Asia/Tokyo' };
};

const QuietHoursInput: React.FC<{
  value: NotifierRule['quiet_hours'];
  onChange: (value: NotifierRule['quiet_hours']) => void;
}> = ({ value, onChange }) => {
  const committed = quietWindowText(value);
  const [draft, setDraft] = useState(committed);
  const focused = useRef(false);

  useEffect(() => {
    // The §T21/§T48 rule: never overwrite what is being typed.
    if (focused.current) return;
    setDraft(committed);
  }, [committed]);

  const commit = () => {
    const next = quietWindowValue(draft);
    if (next === undefined) return; // not a window: keep what is stored
    if (quietWindowText(next) === committed) return;
    onChange(next);
  };

  return (
    <div>
      <label
        htmlFor="rule-quiet-hours-text"
        className="block text-[10px] font-semibold text-slate-300 mb-0.5"
      >
        Quiet hours
      </label>
      <input
        id="rule-quiet-hours-text"
        type="text"
        value={draft}
        placeholder="22:00-08:00"
        onFocus={() => {
          focused.current = true;
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          focused.current = false;
          commit();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            setDraft(committed);
            event.currentTarget.blur();
          }
        }}
        title="JST window, e.g. 22:00-08:00. Blank means no quiet hours."
        className="w-full px-2 py-1 bg-[#0d1017] border border-[#273146] rounded text-[11px] text-slate-100 font-mono focus:outline-none focus:border-blue-500"
      />
      <p className="text-[10px] text-slate-500 mt-0.5">{QUIET_HOURS_HELP}</p>
    </div>
  );
};
