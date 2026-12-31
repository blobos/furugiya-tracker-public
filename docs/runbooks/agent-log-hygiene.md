# Agent log hygiene — watch the logs, cap the logs (T117)

**What this is:** the machine-level half of `docs/kanban-cards/f-agent-log-hygiene.md`,
written down so it is not folklore, plus the two repo tools that own the alert and the
cap. It is the runbook for the instrument that would have caught **2026-11-23**.

**Why it exists.** The primary model provider's plan quota died at **2026-11-23 17:22**
(`AccountQuotaExceeded … reset at 2026-12-02 23:59:59 +0800`, 848 hits by 2026-12-01) and
**nothing said so**. It was found on **2026-11-30 -- seven days later --** by a human
tripping over a card that would not finish. The diagnosis then needed a **3.6 GB**
journal whose per-request lines had already rotated out for the failing window.

- **Related:** `TASKS.md` §T76 (a check that cannot see its input must never report
  "all clear" — the exit-code rule below), §T94/§T107/§T109 (a check that cannot fail is
  worse than no check), §T57 (*always red, so never read* — why the derived rules have
  floors), §T12/§T18 (the transport this alert reuses).
- **Time:** ~15 minutes, of which one step needs **you** (`sudo`, §3).

---

## 0. What is watched, and its measured size before the cap

Measured on 2026-12-03:

| Log | Size | Why it grows | Capped by |
| --- | --- | --- | --- |
| `journalctl --user -u litellm` | **925.3M** (893.3M earlier the same day; was **3.6 GB** on 2026-12-01) | `Environment="LITELLM_LOG=DEBUG"` in the unit writes every token delta, every cost calculation and a periodic check | a `SystemMaxUse` budget — **currently UNSET**; §3 |
| `~/.cline/data/logs/hooks.jsonl` | **259,544,413 bytes** (241 MB reported 2026-12-01) | one line per `tool_call` / `tool_result` / `agent_error` since 2026-09-15, append-only, never trimmed | `--rotate`, **keep 3 generations** — §4 |
| `~/litellm.log` | 1.8 MB, last written 2026-11-18 | a stale manual redirect nothing reads | **not capped on purpose** — it stopped growing six weeks ago; deleting it is your call, not ours to make |

`hooks.jsonl` is the file that **kept** the evidence when the 3.6 GB journal had already
rotated the failing window out — and the one with no rotation at all. That is why the cap
below is rotation and not truncation.

---

## 1. The monitor, in one command

```bash
cd ~/projects/furugiya_cross-site_aggregator
python3 scripts/agent-log-alert.py --dry-run
```

Verified 2026-12-03 on this machine, exit **1**:

```
[2026-12-03 08:33] agent-log-alert: 1 finding(s) at 2026-12-03 08:33
- 19 Headers Timeout Error in the last 24h -- a card died on a 3 x 300 s client timeout
dry run -- would dispatch to nowhere -- no NTFY_TOPIC configured, so the finding is journal-only
payload: {"title": "agent-log-alert: 1 finding(s) at 2026-12-03 08:33", "body": "- 19 Headers Timeout Error in the last 24h -- a card died on a 3 x 300 s client timeout", "platform": "agent-log"}
```

That finding is **real, not a fixture**: `grep -c 'Headers Timeout Error'
~/.cline/data/logs/hooks.jsonl` → **65**, and 19 fall inside the last 24 h. It is the
instrument working — a card did die on a `3 × 300 s` client timeout today.

**Exit codes are the interface:**

| Code | Meaning | What to do |
| --- | --- | --- |
| `0` | quiet — nothing crossed a threshold, nothing is missing | nothing |
| `1` | a finding — **an alert, not a failure** | read the lines; they name the pattern and the count |
| `2` | **an input could not be read** | the monitor is blind. Fix the input; do not read this as "all clear" |

`2` is deliberately not `0`. §T76's lesson, and the reason this runbook exists: a check
that cannot see its input must never report that everything is fine, because that is
exactly the report the week-long outage produced.

### The rules, and what each would have caught

| Rule | Threshold | Catches |
| --- | --- | --- |
| `AccountQuotaExceeded` | > 20 / hour | **2026-11-23.** The quota dying |
| `No deployments available for selected model` | > 5 / hour | every deployment in cooldown |
| `litellm.Timeout` | > 20 / hour | the upstream not answering |
| `Headers Timeout Error` (`hooks.jsonl`) | any in **24 h** | a card killed by the `3 × 300 s` client timeout |
| **the primary served none of the traffic** | ≥ 5 completions, `provider = volcengine` = 0 | the silent fallback — every card slow, no error string |
| **the chain wrote nothing at all** | ≥ 1 hook line, 0 completion lines | **silence itself** — the one no error pattern can see |

The last two are the brief's *"fifth, derived signal"*. They exist because the brief
already lowered `LITELLM_LOG` from `DEBUG` to `INFO`, which stops LiteLLM printing the
`DEBUG` stack traces the first three patterns match — so a monitor built only from those
three would go quiet at the exact moment it was needed. That is the "check that cannot
fail" shape again.

### Prove acceptance (a): the real outage, and a healthy hour

The evidence extracted before any deletion
(`~/.local/state/litellm-errors-2026-11-23_2026-12-01.log.gz`, 7,067 lines) is a saved
journal window, so the monitor can be run against the outage itself:

```bash
cd ~/projects/furugiya_cross-site_aggregator
zcat ~/.local/state/litellm-errors-2026-11-23_2026-12-01.log.gz > /tmp/evidence.log
python3 scripts/agent-log-alert.py --journal-source /tmp/evidence.log --hooks-recent 0 --dry-run
```

Verified 2026-12-03, exit **1**, **four findings in ONE alert**:

```
[2026-12-03 08:32] agent-log-alert: 4 finding(s)
- 2983x AccountQuotaExceeded in the window -- the ark plan quota is exhausted -- every ark call is falling back to ds
- 2663x No deployments available for selected model in the window -- every deployment for the requested model is in cooldown
- 1344x litellm\.Timeout in the window -- the upstream is not answering (LiteLLM timeouts)
- 20 Headers Timeout Error in the last 24h -- a card died on a 3 x 300 s client timeout
```

That is the card's *"exactly ONE alert is dispatched (not one per line)"* rule: 2,983
quota lines are **one** line of output, not 2,983 notifications.

And the same command on a healthy hour — the journal half quiet, the primary serving two
thirds of the traffic:

```bash
journalctl --user -u litellm --since '-60 min' --no-pager > /tmp/healthy.log
: > /tmp/emptyhooks.jsonl          # so the hooks rule is not the thing answering
python3 scripts/agent-log-alert.py --journal-source /tmp/healthy.log --hooks /tmp/emptyhooks.jsonl --dry-run
# -> agent-log-alert: quiet        (exit 0)
```

Verified 2026-12-03: `grep -c AccountQuotaExceeded /tmp/healthy.log` → **0**, and the
split that hour was **257 `volcengine` / 134 `openai`**, so the derived fallback rule
correctly said nothing. Clean up with
`rm -f /tmp/evidence.log /tmp/healthy.log /tmp/emptyhooks.jsonl`.

---

## 2. Install the two timers (`systemctl --user`, no `sudo`)

The alert every 15 minutes, the rotation once a week. Both are ordinary user units —
nothing here needs root, because both write only to files this user owns or to the
user's own journal.

```bash
mkdir -p ~/.config/systemd/user

cat > ~/.config/systemd/user/agent-log-alert.service <<'UNIT'
[Unit]
Description=Alert on the agent's own log failures, and on the logs falling silent (T117)
Documentation=file://~/projects/furugiya_cross-site_aggregator/docs/runbooks/agent-log-hygiene.md

[Service]
Type=oneshot
ExecStart=~/projects/furugiya_cross-site_aggregator/scripts/agent-log-alert
# 0 = quiet, 1 = a finding (an alert, not a failure), 2 = the monitor itself is blind.
# `2` is deliberately NOT listed, so a blind monitor still shows as a failed unit.
SuccessExitStatus=0 1
UNIT

cat > ~/.config/systemd/user/agent-log-alert.timer <<'UNIT'
[Unit]
Description=Run the agent-log monitor every 15 minutes (T117)

[Timer]
OnCalendar=*:0/15
Persistent=true
AccuracySec=1min

[Install]
WantedBy=timers.target
UNIT

cat > ~/.config/systemd/user/agent-log-rotate.service <<'UNIT'
[Unit]
Description=Rotate the kanban CLI hook log, keeping 3 gzipped generations (T117)
Documentation=file://~/projects/furugiya_cross-site_aggregator/docs/runbooks/agent-log-hygiene.md

[Service]
Type=oneshot
ExecStart=~/projects/furugiya_cross-site_aggregator/scripts/agent-log-alert --rotate
UNIT

cat > ~/.config/systemd/user/agent-log-rotate.timer <<'UNIT'
[Unit]
Description=Weekly rotation of ~/.cline/data/logs/hooks.jsonl (T117)

[Timer]
OnCalendar=Sun *-*-* 04:00:00
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now agent-log-alert.timer agent-log-rotate.timer
systemctl --user list-timers agent-log-alert.timer agent-log-rotate.timer
```

`list-timers` must show both with a future `NEXT` and a real `LAST`. A timer with `n/a`
in `LAST` has never fired; force one to prove the unit wiring:

```bash
systemctl --user start agent-log-alert.service
systemctl --user status agent-log-alert.service --no-pager | head -20
```

> **On 2026-12-01 the same two behaviours were installed by hand** as
> `~/.local/bin/litellm-alert` and `~/.local/bin/cline-log-rotate`, with 15-minute and
> weekly timers. The units above are the repo-owned replacement. If both are enabled you
> get two alerts per incident — check with
> `systemctl --user list-timers --all | grep -E 'litellm-alert|cline-log-rotate'` and
> `systemctl --user disable --now litellm-alert.timer cline-log-rotate.timer` on the old
> pair once you have seen this one fire.

---

## 3. The journal cap — **the one step that needs you**

This is the only step in this runbook that is not `systemctl --user`, and the only one
that needs a password. Measured 2026-12-01: `journalctl --user --vacuum-size=1G` prints
`Failed to delete archived journal … Permission denied`, because the files live in
`/var/log/journal` and are **root-owned**.

Current usage (verified 2026-12-03): **925.3M** for the user journal -- already under the
1G budget below -- and **1.0G** for *all* journals (`journalctl --disk-usage`). The budget
is currently **not configured**: `systemd-analyze cat-config systemd/journald.conf`
reports `#SystemMaxUse=` (commented out), so journald runs on its default and will grow
past 1G again rather than being held there.

```bash
journalctl --user --disk-usage
```

No action is required to satisfy the size check today. Pick **one** of these only if you
want the budget to be **enforced** rather than merely observed:

```bash
# (a) the one-off vacuum, applied now
sudo journalctl --vacuum-size=1G

# (b) a permanent budget, applied at every journald restart
sudo mkdir -p /etc/systemd/journald.conf.d
sudo tee /etc/systemd/journald.conf.d/99-agent-logs.conf >/dev/null <<'CONF'
[Journal]
SystemMaxUse=1G
CONF
sudo systemctl restart systemd-journald
```

**(b) is the better choice:** (a) fixes today, (b) fixes the next 3.6 GB. With the user
journal already at 925.3M, (a) alone would be a snapshot, not a cap. Both are safe
while the agent is mid-turn — journald rotates files, it does not drop the active one.

Verify after either:

```bash
journalctl --user --disk-usage      # must read under 1,024.0M
```

**The vacuum is lossy, and that is the point:** it deletes the *oldest* archived files.
The evidence for 2026-11-23 was extracted to
`~/.local/state/litellm-errors-2026-11-23_2026-12-01.log.gz` **before** any deletion, and
§1 runs the monitor against that copy — so the incident stays reproducible after the
vacuum. **Do not vacuum a window you have not read.**

---

## 4. The `hooks.jsonl` cap — rotation, never truncation

```bash
cd ~/projects/furugiya_cross-site_aggregator
python3 scripts/agent-log-alert.py --rotate --dry-run   # says what it would do, touches nothing
python3 scripts/agent-log-alert.py --rotate             # gzip + keep 3 generations
```

Verified 2026-12-03 on a **copy** of the live file (**259,566,216 bytes**), four
rotations:

```
agent-log-alert: rotated … -> hooks.jsonl.20261203-083350.gz
agent-log-alert: rotated … -> hooks.jsonl.20261203-083354.gz
agent-log-alert: rotated … -> hooks.jsonl.20261203-083354-1.gz
agent-log-alert: rotated … -> hooks.jsonl.20261203-083354-2.gz
agent-log-alert: deleted … -> hooks.jsonl.20261203-083350.gz      <- the 4th, named
---
-rw-rw-r--    0 bytes  hooks.jsonl
-rw-rw-r--  102 bytes  hooks.jsonl.20261203-083354.gz
-rw-rw-r--  104 bytes  hooks.jsonl.20261203-083354-1.gz
-rw-rw-r--  104 bytes  hooks.jsonl.20261203-083354-2.gz
```

**Why rotation and not truncation**, which is the obvious-but-wrong fix: truncating the
live file to a byte budget enforces a size cap and destroys the **newest** lines — the
exact ones you read when debugging, and the ones that held the 2026-11-23 evidence. The
card's acceptance says so in words: *"nothing is silently truncated in a way that
destroys the newest entries (newest must survive)"*. So:

* the generation is written **completely** before the live file is emptied — a crash
  between the two leaves a duplicate, never a hole;
* only the 4th-oldest generation is ever deleted, and it is **printed by name** (the
  output above);
* an empty live file is not rotated, so a quiet week cannot fill the ring with empties
  and push real evidence out;
* the monitor reads the `.gz` generations too, so a mid-incident rotation does not blind it.

The CLI opens `hooks.jsonl` per append, so a move is safe — it recreates the file on the
next write. **This is the brief's own reason** for the shape: *"Do not delete: the 241 MB
file is the only record of what the agents did."*

---

## 5. `LITELLM_LOG` — already done, and how to put it back

The unit at `~/.config/systemd/user/litellm.service` was changed from `DEBUG` to `INFO`
on 2026-12-01. It takes effect on the **next** `litellm` restart (the last one before
that was 2026-11-27 — which is why 3.5 GB accumulated).

```bash
grep -n 'LITELLM_LOG' ~/.config/systemd/user/litellm.service     # -> Environment="LITELLM_LOG=INFO"
```

To debug one session at `DEBUG` — a **manual, temporary** choice, never the default:

```bash
# stop the unit, run by hand at DEBUG, Ctrl-C, restart the unit
systemctl --user stop litellm
LITELLM_LOG=DEBUG litellm --config ~/.config/litellm/config.yaml
systemctl --user start litellm
```

> **Do not restart `litellm` while a card is mid-turn:** the agent runs *through* it, so a
> restart kills every in-flight request and every card in the instance fails on a
> `Headers Timeout Error`. The alert will tell you if you did (rule 4).

---

## 6. Checklist, and what "done" looks like

```bash
cd ~/projects/furugiya_cross-site_aggregator

# 1. the repo's own gate for this tool (no sudo, no network)
docker build --target test -t furugiya-test . && docker run --rm furugiya-test
#    expect the five named cases plus the absence and cap cases; see TASKS.md §T117

# 2. the monitor is quiet on a healthy hour, and exits 0
python3 scripts/agent-log-alert.py --journal-source /tmp/healthy.log --hooks /tmp/emptyhooks.jsonl

# 3. both timers are installed and one has fired
systemctl --user list-timers agent-log-alert.timer agent-log-rotate.timer

# 4. the journal is under budget
journalctl --user --disk-usage

# 5. the hook log has at most three generations, plus a live file
ls -1 ~/.cline/data/logs/hooks.jsonl* | wc -l    # <= 4 (live + 3 .gz)
```

Anything that answers exit code `2` means the monitor is **blind**, and blind is not
clear. That distinction is the whole card.