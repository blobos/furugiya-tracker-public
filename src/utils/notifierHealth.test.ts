/**
 * Offline assertions for the "enabled but cannot send" signal (TASKS.md §T95).
 *
 * Same shape as `seenAction.test.ts` / `navigation.test.ts` — pure data in, pure data out,
 * no DOM, no test runner, no new dependency:
 *
 *     npm run test:utils        # npx tsx src/utils/notifierHealth.test.ts
 *
 * Throws (non-zero exit) if any assertion fails, so it is usable as a gate. What it pins is
 * what the user can see:
 *
 * - the banner appears for an enabled channel with a missing field and **names both**;
 * - a **disabled** channel produces no banner and no badge (the deliberate choice stays quiet);
 * - the badge counts exactly the enabled-and-unconfigured channels;
 * - the dismissal is a session rule — the banner returns on a fresh read, because nothing
 *   is persisted (the module is also checked for any storage access).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BANNER_STANDS,
  bannerLineFor,
  bannerVisible,
  channelListLabel,
  describeMissingFields,
  menuBadgeHint,
  notifierBadgeCount,
  notificationsFor,
  readNotifierHealth,
} from "./notifierHealth";
import type { NotifierSettingsPayload } from "../types";

let checks = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail = "") => {
  checks += 1;
  if (!condition) failures.push(`${label}${detail ? ` -- ${detail}` : ""}`);
};

const equal = (label: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
};

/* ---------------------------------------------------------------------------
 * Fixtures — the shapes `GET /api/notifier/settings` answers (§T95)
 * -------------------------------------------------------------------------*/

const card = (
  label: string,
  enabled: boolean,
  state: "live" | "off" | "unconfigured",
  missing: Array<{ field: string; label: string }> = []
) => ({
  label,
  enabled,
  configured: state === "live",
  health: {
    state,
    problem: state === "unconfigured" ? "enabled_without_credential" : null,
    missing,
  },
});

/** The measured live state 2026-11-25: discord ON with no webhook; ntfy and telegram off. */
const LIVE_STATE: NotifierSettingsPayload = {
  channels: {
    discord: card("Discord webhook", true, "unconfigured", [{ field: "webhook_url", label: "Webhook URL" }]),
    ntfy: card("ntfy push", false, "off"),
    telegram: card("Telegram bot", false, "off"),
  },
  supported: ["discord", "ntfy", "telegram"],
  health: { unconfigured: ["discord"], unconfigured_count: 1 },
};

/** Two enabled-and-unconfigured channels — Discord with no webhook, ntfy with no topic. */
const TWO_BROKEN: NotifierSettingsPayload = {
  channels: {
    discord: card("Discord webhook", true, "unconfigured", [{ field: "webhook_url", label: "Webhook URL" }]),
    ntfy: card("ntfy push", true, "unconfigured", [{ field: "topic", label: "Topic (or a full https://ntfy.sh/<topic> URL)" }]),
    telegram: card("Telegram bot", false, "off"),
  },
  health: { unconfigured: ["discord", "ntfy"], unconfigured_count: 2 },
};

/** Everything on and fully configured. */
const ALL_LIVE: NotifierSettingsPayload = {
  channels: {
    discord: card("Discord webhook", true, "live"),
    ntfy: card("ntfy push", true, "live"),
    telegram: card("Telegram bot", true, "live"),
  },
  health: { unconfigured: [], unconfigured_count: 0 },
};
/** A backend from before §T95: the same payload, no `health` key anywhere. */
const PRE_T95: NotifierSettingsPayload = {
  channels: {
    discord: { label: "Discord webhook", enabled: true, configured: false, fields: {} },
  },
  supported: ["discord", "ntfy", "telegram"],
};

/* ---------------------------------------------------------------------------
 * 1. The signal is read, never invented
 * -------------------------------------------------------------------------*/

{
  const reading = readNotifierHealth(LIVE_STATE);
  check("(a) a §T95 payload reports health", reading.reported);
  equal("(a) the unconfigured channel is the one the server listed", reading.channels.map((c) => c.channel), ["discord"]);
  equal("(a) it carries the channel's label", reading.channels[0].label, "Discord webhook");
  equal("(a) it carries the missing field", reading.channels[0].missing, [{ field: "webhook_url", label: "Webhook URL" }]);
}

{
  const reading = readNotifierHealth(null);
  check("an absent payload is not reported", reading.reported === false);
  equal("an absent payload has no channels", reading.channels, []);
  equal("an absent payload counts 0", reading.count, 0);
}

{
  const reading = readNotifierHealth(PRE_T95);
  check("(e) a pre-§T95 backend is 'not reported', never 'fine'", reading.reported === false);
  equal("(e) a pre-§T95 backend produces no banner", bannerVisible(reading, false), false);
  equal("(e) a pre-§T95 backend produces no badge", notifierBadgeCount(reading), 0);
}

{
  // The server's list is the authority; a block that disagrees does not remove the channel.
  const contradictory: NotifierSettingsPayload = {
    channels: { discord: { label: "Discord webhook", enabled: true, health: { state: "live" } } },
    health: { unconfigured: ["discord"], unconfigured_count: 1 },
  };
  const reading = readNotifierHealth(contradictory);
  equal("the server's list wins over a contradictory per-channel block", reading.channels.map((c) => c.channel), ["discord"]);
  equal("a listed channel with no field description still gets a phrase", describeMissingFields(reading.channels[0]), "a required credential is not set");
}

{
  // A duplicate id cannot be counted twice by one payload.
  const duplicated: NotifierSettingsPayload = {
    channels: { discord: { label: "Discord webhook", health: { missing: [{ field: "webhook_url" }] } } },
    health: { unconfigured: ["discord", "discord", " "], unconfigured_count: 3 },
  };
  equal("the count is the de-duped list's length", readNotifierHealth(duplicated).count, 1);
}

{
  // A partial payload: listed, but no `channels` block at all. Still reported.
  const sparse = readNotifierHealth({ health: { unconfigured: ["telegram"] } } as NotifierSettingsPayload);
  equal("a sparse payload still reports its channel", sparse.channels.map((c) => c.channel), ["telegram"]);
  equal("a sparse payload falls back to the channel id as its label", sparse.channels[0].label, "telegram");
}
/* ---------------------------------------------------------------------------
 * 2. The banner names the channel AND the field (acceptance b)
 * -------------------------------------------------------------------------*/

{
  const reading = readNotifierHealth(LIVE_STATE);
  const line = bannerLineFor(reading.channels[0], 0, reading.count);
  check("(b) the line names the channel", line.includes("Discord"), line);
  check("(b) the line names the missing field", line.includes("Webhook URL"), line);
  check("(b) the line says nothing will be sent", /nothing will be sent/.test(line), line);
  equal(
    "(b) the sentence reads as the card's example",
    line,
    "Discord notifications are ON but no Webhook URL is set, so nothing will be sent."
  );
  equal("a single channel carries no position marker", /\(\d+ of \d+\)/.test(line), false);
}

{
  const reading = readNotifierHealth(TWO_BROKEN);
  equal(
    "(b) two broken channels each get a named sentence with a position",
    reading.channels.map((entry, index) => bannerLineFor(entry, index, reading.count)),
    [
      "Discord notifications are ON but no Webhook URL is set, so nothing will be sent. (1 of 2)",
      "ntfy push notifications are ON but no Topic (or a full https://ntfy.sh/<topic> URL) is set, so nothing will be sent. (2 of 2)",
    ]
  );
}

equal(
  "two missing fields are joined with 'and'",
  describeMissingFields({
    channel: "telegram",
    label: "Telegram bot",
    missing: [
      { field: "bot_token", label: "Bot token" },
      { field: "chat_id", label: "Chat ID" },
    ],
  }),
  "no Bot token and no Chat ID are set"
);
equal(
  "a field with only an API name falls back to the name",
  describeMissingFields({ channel: "discord", label: "Discord webhook", missing: [{ field: "webhook_url", label: "" }] }),
  "no webhook_url is set"
);
equal(
  "an unknown channel still gets a sentence from its label",
  notificationsFor({ channel: "gotify", label: "Gotify", missing: [] }),
  "Gotify notifications"
);

/* ---------------------------------------------------------------------------
 * 3. A disabled channel produces no banner and no badge (acceptance e)
 * -------------------------------------------------------------------------*/

{
  // The measured state with all three channels OFF: the payload's list is empty.
  const allOff: NotifierSettingsPayload = {
    channels: {
      discord: card("Discord webhook", false, "off"),
      ntfy: card("ntfy push", false, "off"),
      telegram: card("Telegram bot", false, "off"),
    },
    health: { unconfigured: [], unconfigured_count: 0 },
  };
  const reading = readNotifierHealth(allOff);
  equal("(e) an all-off payload reports health", reading.reported, true);
  equal("(e) no disabled channel is listed", reading.channels, []);
  equal("(e) no disabled channel raises a banner", bannerVisible(reading, false), false);
  equal("(e) no disabled channel raises a badge", notifierBadgeCount(reading), 0);
}

{
  const reading = readNotifierHealth(ALL_LIVE);
  equal("(e) a fully configured payload raises no banner", bannerVisible(reading, false), false);
  equal("(e) a fully configured payload raises no badge", notifierBadgeCount(reading), 0);
  equal("a clean menu hint says so", menuBadgeHint(reading), "Every switched-on channel has its credentials.");
}

/* ---------------------------------------------------------------------------
 * 4. The badge counts exactly the enabled-and-unconfigured channels (acceptance d)
 * -------------------------------------------------------------------------*/

equal("(d) the live state counts 1", notifierBadgeCount(readNotifierHealth(LIVE_STATE)), 1);
equal("(d) two broken channels count 2", notifierBadgeCount(readNotifierHealth(TWO_BROKEN)), 2);
equal(
  "(d) the hint names the channels",
  menuBadgeHint(readNotifierHealth(TWO_BROKEN)),
  "2 channels are switched on without the credential needed to send: Discord webhook, ntfy push. Open Notifier to fix it."
);
equal("(d) the hint is singular for one", menuBadgeHint(readNotifierHealth(LIVE_STATE)).startsWith("1 channel is switched on"), true);
equal("(d) the list label joins the channel names", channelListLabel(readNotifierHealth(TWO_BROKEN)), "Discord webhook, ntfy push");

/* ---------------------------------------------------------------------------
 * 5. The dismissal is for the session, never persisted (acceptance c)
 * -------------------------------------------------------------------------*/

{
  const reading = readNotifierHealth(LIVE_STATE);
  equal("(c) the banner shows until dismissed", bannerVisible(reading, false), true);
  equal("(c) the banner hides once dismissed this session", bannerVisible(reading, true), false);
  // "Reload" = a fresh read and fresh component state; nothing carried the dismissal over.
  const afterReload = readNotifierHealth(LIVE_STATE);
  equal("(c) the banner returns after a reload", bannerVisible(afterReload, false), true);
}

{
  // The rule is a component-state predicate. Persisting the dismissal would need a storage
  // read here (or a stored flag passed in), so the module is checked for storage access:
  // there is none, by design (see BANNER_STANDS).
  const source = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "notifierHealth.ts"),
    "utf8"
  );
  check("(c) the signal module touches no storage", !/localStorage|sessionStorage/.test(source));
  check("(c) the session rule is written down next to it", /session only/.test(BANNER_STANDS));
}

/* ---------------------------------------------------------------------------
 * Report
 * -------------------------------------------------------------------------*/

if (failures.length > 0) {
  console.error(`\nnotifierHealth: ${failures.length} of ${checks} checks FAILED`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  throw new Error(`${failures.length} notifierHealth assertion(s) failed`);
}

console.log(`notifierHealth: ${checks} checks passed`);
