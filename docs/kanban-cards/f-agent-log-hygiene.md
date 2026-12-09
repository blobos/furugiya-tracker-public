# Card F — the agent's own logs are 3.8 GB and nobody is watching them

**STATUS:** CONSUMED BY T117 — merged 2026-12-03 as `ed8db5a` (the monitor, the rotation cap, the runbook). This file is kept in place as the brief, not moved; the durable write-up is `docs/tasks/T117.md`.

**PRE-ASSIGNED NUMBER:** T117 (allocated by the Kanban agent per `CONTRIBUTING.md` §10)

**PRIORITY:** P3 (machine + repo tooling: one script, one timer, one runbook; **no product change**)

**TASK TYPE:** TOOLING + DOCS

**FOLLOWS:** §T94 (git is the source of truth) and the T104 investigation of 2026-12-01, which could
only be done by hand over three log files. Reads with card E (`docs/kanban-cards/e-task-log-index.md`),
which removes the *cause* of the slow turns this card makes visible.

---

## What is wrong, measured

Three logs record everything forever, and none of them is watched:

| Log | Size | Why |
| --- | --- | --- |
| `journalctl --user -u litellm` | **3.6 GB** | the unit sets `Environment="LITELLM_LOG=DEBUG"`, so every streamed token delta, every cost calculation and a `hanging_request_check` every 2.5 min is written down |
| `~/.cline/data/logs/hooks.jsonl` | **241 MB / 36 538 lines** | one line per `tool_call` / `tool_result` / `agent_error`, since 2026-11-05, never trimmed |
| `/home/a/litellm.log` | 1.8 MB, last written 2026-11-18 | a stale manual redirect that nothing rotates and nothing reads |

**What that cost, measured:** Volcengine's plan quota died at **2026-11-23 17:22**
(`AccountQuotaExceeded … reset at 2026-12-02 23:59:59 +0800`, 848 hits by 2026-12-01). Nothing said
so. The first symptom anyone acted on was **2026-11-30**, a card that would not finish — **seven days
later** — and the diagnosis then needed a 3.6 GB journal whose per-request lines had already rotated
out for the failing window (journald kept only the periodic checks for 03:00–10:00 on 11-30). The
`hooks.jsonl` file is the one that *did* keep the evidence, and it is the one with no rotation at all.

## What is already in place (machine-level, 2026-12-01 — no repo change yet)

Half of this card was done by hand on 2026-12-01 so the next incident is visible; the card's job is to
**own, test and document** it, not to re-invent it. Do not re-do these:

| Already done | Where | Notes |
| --- | --- | --- |
| `LITELLM_LOG=DEBUG` → `INFO` | `~/.config/systemd/user/litellm.service` | takes effect on the **next** `litellm` restart — the last one was 2026-11-27, which is why the 3.5 G accumulated |
| `litellm-alert` + a 15-minute timer | `~/.local/bin/litellm-alert`, `~/.config/systemd/user/litellm-alert.{service,timer}` | the four patterns below **plus a fifth, derived signal**, because setting the journal to `INFO` stops LiteLLM printing the DEBUG stack traces those four match. The fifth reads the one line `INFO` keeps per request — `LiteLLM completion() model= X; provider = Y` — and alerts when traffic is flowing while the **primary serves none of it** (the 2026-11-23 shape: every card silently on the fallback). Exit `0`/`1`/`2`; `SuccessExitStatus=0 1` so a finding is an alert, not a failed unit. **Tested 2026-12-01:** `completion_split` returns `(6,6)` quiet on a healthy log, `(6,0)` alerting on a fully-fallen-back one, `(7,6)` quiet on a mixed one; first live run 13:04 named 604 quota / 347 cooldown / 408 timeout / 250 connection errors in one hour. Re-checked after the repair: **0** error patterns since `13:31:19`, `5 provider = volcengine` vs `40 provider = openai` completions |
| `cline-log-rotate` + a weekly timer | `~/.local/bin/cline-log-rotate`, `~/.config/systemd/user/cline-log-rotate.{service,timer}` | `Sun 04:00`, keeps 3 `.gz`; `--dry-run` verified against the live 241 791 419-byte file |
| the evidence, extracted before any deletion | `~/.local/state/litellm-errors-2026-11-23_2026-12-01.log.gz` | 7 067 lines of quota / timeout / cooldown / connection errors, 4.3 MB |
| **the journal cap — FAILED, needs root** | — | `journalctl --user --vacuum-size=1G` → `Failed to delete archived journal … Permission denied` (the files are in `/var/log/journal`, root-owned). Needs either one `sudo journalctl --vacuum-size=1G` or a root drop-in `SystemMaxUse=1G`. **`sudo` needs a password on this box, so this is the user's one step.** The disk was at **99% (14 G free)** when this was measured. |

## What to build

1. **`scripts/agent-log-alert.py` + `scripts/agent-log-alert` wrapper** — read the last *N* minutes of
   `journalctl --user -u litellm` (and `hooks.jsonl`) and exit non-zero with a one-line summary when a
   named pattern crosses a threshold. Patterns that would have caught this one:

   | Pattern | Threshold | Message |
   | --- | --- | --- |
   | `AccountQuotaExceeded` | > 20 / hour | *"the ark plan quota is exhausted — every ark call is falling back to ds"* |
   | `No deployments available for selected model` | > 5 / hour | *"every deployment for <model> is in cooldown"* |
   | `Headers Timeout Error` (from `hooks.jsonl`) | any in 24 h | *"a card died on a 3 × 300 s client timeout"* |
   | `litellm.Timeout` | > 20 / hour | *"the upstream is not answering"* |

   Exit codes: `0` quiet, `1` threshold crossed, `2` an input could not be read (the §T76 lesson: a
   check that cannot see its input must never report "all clear").
2. **`scripts/task-log-rotate`** (or a `--rotate` flag on the above) — `hooks.jsonl` is append-only and
   opened per write, so `mv` + `gzip` once a week and keep 3 generations is safe; the alert script then
   reads `.gz` and the live file. Do **not** delete: the 241 MB file is the only record of what the
   agents did.
3. **A runbook, `docs/runbooks/agent-log-hygiene.md`**, recording the machine-level half so it is not
   folklore: `LITELLM_LOG=DEBUG` → `INFO` in `~/.config/systemd/user/litellm.service`,
   `journalctl --user --vacuum-size=1G` once plus a weekly timer, and the two `systemd --user` timers
   for the alert and the rotation. **Every command in the runbook must be copy-pasteable and
   verified**, in `RUNNING.md`'s style.
4. **`RUNNING.md`** gains one line pointing at the runbook, and the alert timers.

## Out of scope

- The CLI's own logging (`kanban` is a global npm package; its `hooks.jsonl` writer is not ours).
- Central/shipped logging, log parsing beyond the four patterns, dashboards.
- Changing `LITELLM_LOG` for a *single* debugging session — that stays a manual, temporary choice and
  the runbook says how to put it back.
- Any change to `python_app/`, `src/` or the API.

## Tests — write these FIRST, watch each one fail

| Test | Proves |
| --- | --- |
| `test_quiet_below_threshold` | a fixture journal with 19 quota hits in an hour exits 0 |
| `test_alerts_above_threshold` | 21 hits exits 1 and the message names the quota |
| `test_unreadable_input_exits_2` | a missing `hooks.jsonl` is never reported as "all clear" |
| `test_it_counts_only_the_window` | 30 hits from yesterday do not fire today |
| `test_rotation_keeps_three_generations` | four rotations leave exactly three `.gz` files and an empty live file |

## Acceptance — the evidence table to fill in

| # | Criterion | Evidence |
| --- | --- | --- |
| (a) | the alert fires on the real 2026-11-30 window (`AccountQuotaExceeded`, 676 hits) and stays quiet on a healthy hour | |
| (b) | it exits 2, never 0, when an input is unreadable | |
| (c) | the timers are installed, `systemctl --user list-timers` shows them, and one has fired | |
| (d) | `journalctl --user --disk-usage` is under the documented budget after the vacuum | |
| (e) | four rotations leave three generations and a live file | |
| (f) | the runbook's commands were all run, in order, and the output pasted back | |
| (g) | gates green; pytest rises by the five cases; `check` flat | |

## Constraints

- **No `sudo`, with one exception: the journal cap.** Journal storage lives in `/var/log/journal`
  and is root-owned — measured, `journalctl --user --vacuum-size=1G` prints `Permission denied`. That
  one step is either `sudo journalctl --vacuum-size=1G` (the user's, since `sudo` needs a password
  here) or a root drop-in with `SystemMaxUse=1G`. Everything else is `systemctl --user`.
- The alert is **read-only** over the journal and `hooks.jsonl`; only the rotation moves files, and it
  keeps three generations.
- `docker`, never `sudo docker`.
- Do not restart `litellm` while a card is mid-turn: the agent runs through it. Say in the card which
  restart you did and when.
