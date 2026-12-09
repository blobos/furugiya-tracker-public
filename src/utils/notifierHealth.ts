/**
 * "Notifications are ON but they cannot send" — the signal, its words, and when it may be
 * silenced (§T95).
 *
 * The report (2026-11-25), verbatim: *"i just noticed that the webhook was missing so
 * notifications didn't work... i reentered it so that's why it's working."* The channel was
 * **enabled**; the credential was **empty**; nothing on screen said so and the user found
 * out days later because pushes stopped.
 *
 * Backend first: `alerts/settings.py` derives `health` per channel from the same
 * `resolve()` the transports use and serves it on `GET /api/notifier/settings` (`state`
 * `live` / `off` / `unconfigured`, plus the `missing` field). This module never decides
 * that answer — it **reads** it and does the three things a client still has to decide:
 *
 * 1. **Does this build report health at all?** A backend older than §T95 answers the same
 *    payload without `health`. That is "not reported", not "fine" (the §T22 rule) and not
 *    "broken": no banner, no badge, and nothing claiming notifications work.
 * 2. **What does a banner say?** It must name the channel *and* the missing field — a
 *    banner reading "notifications are misconfigured" is the one the user learns to
 *    dismiss, which is the failure this card exists to avoid.
 * 3. **When may it be silenced?** The banner is dismissible **for the session only** — a
 *    page reload brings it back, because an enabled channel with no credential is a
 *    standing condition, not a one-time toast. The dismissal is deliberately **not**
 *    written to storage: a persisted one would be silenced forever by one click,
 *    which is the same silent failure with an extra step.
 *
 * Pure data in / data out, no DOM and no React, so `notifierHealth.test.ts` pins it inside
 * `docker build --target check .` — the same reason `seenAction.ts` lives here.
 */
import {
  NotifierChannelHealth,
  NotifierSettingsPayload,
} from '../types';

/* ---------------------------------------------------------------------------
 * What the server said
 * -------------------------------------------------------------------------*/

/** One enabled channel the server says cannot send, with the field it is missing. */
export interface UnconfiguredChannel {
  channel: string;
  /** The channel's own label (`Discord webhook`), from the payload. */
  label: string;
  /** `[{field, label}]` — whatever the server named; `[]` when it named nothing. */
  missing: Array<{ field: string; label: string }>;
}

/** What `GET /api/notifier/settings` told us about enabled-but-unconfigured channels. */
export interface NotifierHealthReading {
  /**
   * `false` when the payload carries no health signal at all (a pre-§T95 backend).
   * Callers must not render a banner or a badge in that case — an absence is not fault.
   */
  reported: boolean;
  /** Enabled and missing a required field, in the server's order. Empty when reported. */
  channels: UnconfiguredChannel[];
  /** The burger menu's number — **always** `channels.length`, never a second count. */
  count: number;
}

const isObjectLike = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const text = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value).trim();

/**
 * Read §T95's health out of a settings payload.
 *
 * The server's top-level `health.unconfigured` + `unconfigured_count` are the authority
 * (both the banner and the badge read them), and the per-channel `health` is where the
 * **missing field's** label comes from. If a channel appears in the server's list but has
 * no per-channel block to describe it (a partial/older payload), it is still reported —
 * missing a description is not a reason to lose an enabled channel that cannot send — and
 * the banner falls back to the channel's own label for the field.
 *
 * `count` is `channels.length` rather than the server's `unconfigured_count`, on purpose:
 * two numbers from one payload must never be able to disagree, and the list is the thing
 * the banner renders.
 */
export const readNotifierHealth = (
  payload?: NotifierSettingsPayload | null
): NotifierHealthReading => {
  const summary = isObjectLike(payload?.health)
    ? (payload!.health as { unconfigured?: unknown; unconfigured_count?: unknown })
    : null;
  const listed = Array.isArray(summary?.unconfigured) ? summary!.unconfigured! : null;
  if (!listed) return { reported: false, channels: [], count: 0 };

  const settingsChannels = isObjectLike(payload?.channels) ? payload!.channels! : {};
  const channels: UnconfiguredChannel[] = [];
  const seen = new Set<string>();

  listed.forEach((raw) => {
    const channel = text(raw);
    if (!channel || seen.has(channel)) return;
    seen.add(channel);
    const card = (settingsChannels as Record<string, unknown>)[channel];
    const cardObject = isObjectLike(card) ? card : {};
    const health = isObjectLike(cardObject.health) ? (cardObject.health as NotifierChannelHealth) : null;
    // A channel the server listed is unconfigured **even when its own block says
    // `live`**: the list is the authority and the block is a description. Only the fields
    // are taken from the block.
    const missing = Array.isArray(health?.missing)
      ? health!.missing!
          .map((entry) => ({
            field: text((entry as { field?: unknown })?.field),
            label: text((entry as { label?: unknown })?.label),
          }))
          .filter((entry) => entry.field || entry.label)
      : [];
    channels.push({ channel, label: text(cardObject.label) || channel, missing });
  });

  return { reported: true, channels, count: channels.length };
};
/* ---------------------------------------------------------------------------
 * The banner's words
 * -------------------------------------------------------------------------*/

/**
 * `discord` → `Discord notifications`: the banner talks about notifications, the payload
 * talks about transports. Kept in one place so the two never drift.
 *
 * Falls back to the channel's own label for a channel this build has never met, so a new
 * transport still gets a sentence instead of a blank.
 */
const NOTIFICATION_NOUN: Record<string, string> = {
  discord: 'Discord notifications',
  ntfy: 'ntfy push notifications',
  telegram: 'Telegram notifications',
};

/** The noun a banner uses for a channel: `Discord notifications`. */
export const notificationsFor = (entry: UnconfiguredChannel): string =>
  NOTIFICATION_NOUN[entry.channel] || `${entry.label} notifications`;

/**
 * The missing field in a phrase: `no **Webhook URL** is set`.
 *
 * The label is the server's own (`Webhook URL`, `Chat ID`, `Topic…`); the field name is the
 * fallback when a payload named no label. Two or more are joined with `and`, in the
 * server's order, so Telegram with nothing set reads *"no Bot token and no Chat ID are
 * set"*.
 */
export const describeMissingFields = (entry: UnconfiguredChannel): string => {
  const names = entry.missing.map((field) => field.label || field.field).filter(Boolean);
  if (names.length === 0) return 'a required credential is not set';
  if (names.length === 1) return `no ${names[0]} is set`;
  // Each name keeps its own `no`, so the list is also correct for one element reached
  // through the join: `no Bot token and no Chat ID are set`.
  return `${names.map((name) => `no ${name}`).join(' and ')} are set`;
};

/**
 * One sentence for one channel — **names the channel and the field**, and says what the
 * consequence is (nothing will arrive). Nothing here says "misconfigured": a sentence the
 * reader has to decode is a sentence they dismiss.
 *
 *     Discord notifications are ON but no Webhook URL is set, so nothing will be sent.
 *
 * `(2 of 3)` is appended when there is more than one, so three problems in one banner do
 * not read as three copies of one line.
 */
export const bannerLineFor = (entry: UnconfiguredChannel, index = 0, total = 1): string => {
  const where = total > 1 ? ` (${index + 1} of ${total})` : '';
  return `${notificationsFor(entry)} are ON but ${describeMissingFields(entry)}, so nothing will be sent.${where}`;
};

/**
 * The paragraph above the per-channel lines. It says the one thing the lines cannot: this is
 * a **standing** condition, and a channel that is deliberately off is not in this list.
 */
export const BANNER_HEADLINE = 'Notifications are switched on but cannot send';

export const BANNER_DETAIL =
  'A channel below is switched on with a required credential missing, so it is not delivering. ' +
  'Add it on the Notifier page. Channels switched off on purpose are left alone and never appear here.';

/* ---------------------------------------------------------------------------
 * Dismissal — for the session, never persisted
 * -------------------------------------------------------------------------*/

/**
 * Is the banner hidden right now? `dismissed` is **component state**, so it is `false`
 * again after a reload by construction.
 *
 * This function exists so the rule is one statement rather than a reading of the code: the
 * banner is shown whenever there is something to report **and** it has not been dismissed
 * this session. There is deliberately no persisted branch — see `BANNER_STANDS`.
 */
export const bannerVisible = (reading: NotifierHealthReading, dismissed: boolean): boolean =>
  reading.reported && reading.count > 0 && !dismissed;

/**
 * Why the dismissal is not persisted (§T95 acceptance (c)), in words, next to the code that
 * would break it.
 *
 * A toast is dismissed once because the event is over. An enabled channel with no
 * credential is **not** over: every sweep it stays silent and every listing it should have
 * pushed is lost. Persisting the dismissal would turn one click into permanent silence —
 * the same failure as the bug, with an extra step and no way to notice.
 */
export const BANNER_STANDS =
  'Dismissal lasts for the session only. The banner returns on reload until the credential is saved, ' +
  'because a channel that is ON without a credential stays silently off.';

/* ---------------------------------------------------------------------------
 * The burger menu's badge
 * -------------------------------------------------------------------------*/

/**
 * The badge's number: enabled-and-unconfigured channels. `0` means render no badge at all —
 * a `0` pill on a menu entry reads as a count of something.
 *
 * A disabled channel contributed nothing to this number on the server, so it contributes
 * nothing here: that is the whole distinction the card is about (§T95 acceptance (e)).
 */
export const notifierBadgeCount = (reading: NotifierHealthReading): number =>
  reading.reported ? reading.count : 0;

/** The channel labels, for a tooltip that names them: `Discord webhook, ntfy push`. */
export const channelListLabel = (reading: NotifierHealthReading): string =>
  reading.channels.map((entry) => entry.label || entry.channel).join(', ');

/**
 * The menu row's tooltip — what the number means, not just the number. A bare `2` next to
 * "Notifier" is a mystery; this sentence is the explanation a hovering user needs.
 */
export const menuBadgeHint = (reading: NotifierHealthReading): string => {
  if (reading.count === 0) return 'Every switched-on channel has its credentials.';
  const names = channelListLabel(reading);
  const channels = reading.count === 1 ? '1 channel is' : `${reading.count} channels are`;
  return `${channels} switched on without the credential needed to send: ${names}. Open Notifier to fix it.`;
};