# pi-response-stats

A lightweight Pi extension that tracks and displays LLM response performance in the footer: tokens per second and response time, per agent run and cumulative across the session.

The footer shows the current run's TPS and duration alongside session averages:

```
⚡123/99 ⏱32s/1m 54s/2d 4h 5m 6s
```

## What it shows

- **Current run**: decode TPS and wall-clock duration of the most recent agent run, live while running. TPS divides output tokens by active generation time (thinking + streaming), excluding tool calls and idle gaps
- **Session totals**: average decode TPS and total wall time across all runs in the current session; the total time ticks live during a run
- **Session runtime**: wall-clock time since the current session started, updating every second regardless of activity (agent runs, typing, or idle)

Statistics are stored per session and branch:

| Mode | Run statistics | Session timer |
|---|---|---|
| New session | Resets to zero | Starts at 0 |
| `/resume` | Restores that session's active-branch statistics | Restored, continues |
| `/reload` | Restores the current statistics | Continues |
| `/fork` | Inherits statistics from the selected branch | Inherits the source session's start time |
| `/tree` | Restores statistics for the branch you navigate to | Continues (same session) |

If a session or branch has no stored snapshot, it starts at `⚡0/0 ⏱0s/0s/0s`.

## Format

The stats line is configurable. Set `format` in `~/.pi/agent/response-stats.json`. A leading `\n` renders the stats on their own line below pi's stats (the default); without the prefix they append inline to pi's stats line, after a single hardcoded space:

```json
{ "format": "\n⚡{runTps}/{avgTps} ⏱{runDuration}/{totalDuration}/{sessionDuration}" }
```

Some providers (including opencode-go) report `usage.output` as `0` until the message ends. The line
therefore estimates live tokens from streamed characters at `charsPerToken` characters per token and
uses the final provider count when the message completes. Set `charsPerToken` in the same config file
to tune the estimate (default `4`; lower for code-heavy output):

```json
{ "format": "\n⚡{runTps}/{avgTps} ⏱{runDuration}/{totalDuration}/{sessionDuration}", "charsPerToken": 4 }
```

### Placeholders

| Placeholder | Kind | No-data / zero behavior | Example (run: 1h 2m 3s · total: 0h 1m 54s · session: 2d 4h 5m 6s · TPS 123 · 421 tok) |
|---|---|---|---|
| `{runTps}` | int | `0` | 123 |
| `{avgTps}` | int | `0` | 99 |
| `{runTokens}` | int | `0` | 421 |
| `{totalTokens}` | int | `0` | 3842 |
| `{runDuration}` | string, pre-formatted | `0s` | 1h 2m |
| `{totalDuration}` | string, pre-formatted | `0s` | 1m 54s |
| `{sessionDuration}` | string, pre-formatted | `0s` | 2d 4h 5m 6s |
| `{runHours}` `{runMinutes}` `{runSeconds}` | int | always renders, incl. 0 | 1, 2, 3 |
| `{totalHours}` `{totalMinutes}` `{totalSeconds}` | int | always renders, incl. 0 | 0, 1, 54 |
| `{sessionDays}` `{sessionHours}` `{sessionMinutes}` `{sessionSeconds}` | int | always renders, incl. 0 | 2, 4, 5, 6 |
| `{runHoursIfAny}` | string, conditional | `` (empty) | 1h |
| `{runMinutesIfAny}` | string, conditional | `` (empty) | 2m |
| `{runSecondsIfAny}` | string, conditional | `` (empty) | 3s |
| `{totalHoursIfAny}` | string, conditional | `` (empty) | `` (empty) |
| `{totalMinutesIfAny}` | string, conditional | `` (empty) | 1m |
| `{totalSecondsIfAny}` | string, conditional | `` (empty) | 54s |
| `{sessionDaysIfAny}` | string, conditional | `` (empty) | 2d |
| `{sessionHoursIfAny}` | string, conditional | `` (empty) | 4h |
| `{sessionMinutesIfAny}` | string, conditional | `` (empty) | 5m |
| `{sessionSecondsIfAny}` | string, conditional | `` (empty) | 6s |

### Logic

1. Substitute every `{name}` (and optional `{name:spec}` for numbers) with its value.
2. `IfAny` placeholders expand to `value + unit` when non-zero, empty string when zero.
3. Collapse consecutive spaces to one, trim ends (this removes the gaps left by vanished `IfAny` segments).
4. Unknown placeholders stay literal so typos are visible.

Number specs follow .NET style: `0` (integer), `0.0` (one decimal), `0.##` (up to two, no trailing zeros).

### Examples (run: 32s · total: 1m 54s · session: 2d 4h 5m 6s · TPS 123/99)

| Format string | Result |
|---|---|
| `⚡{runTps}/{avgTps} ⏱{runDuration}/{totalDuration}/{sessionDuration}` (default) | `⚡123/99 ⏱32s/1m 54s/2d 4h 5m 6s` |
| `⚡{runTps}/{avgTps}` (no `\n` prefix) | appended inline to pi's stats line, after one space |
| same, before first run | `⚡0/0 ⏱0s/0s/0s` |
| `⏱{runHoursIfAny} {runMinutesIfAny} {runSecondsIfAny}` | `⏱ 32s` |
| `⏱{runHours}h {runMinutes}m {runSeconds}s` | `⏱0h 0m 32s` |
| `{runHoursIfAny} {runMinutesIfAny} {runSecondsIfAny} / {totalHoursIfAny} {totalMinutesIfAny} {totalSecondsIfAny}` | `32s / 1m 54s` |
| `{sessionDaysIfAny} {sessionHoursIfAny} {sessionMinutesIfAny} {sessionSecondsIfAny}` | `2d 4h 5m 6s` |
| `{runTps:0.0}/{avgTps}` | `123.0/99` |
| `{runTokens} tok` | `421 tok` |

## Install

```bash
# From npm (published releases)
pi install npm:pi-response-stats

# From git (unpinned; updates with `pi update --extensions`)
pi install git:github.com/that-lucas/pi-response-stats
```

Or copy `response-stats.ts` to `~/.pi/agent/extensions/` and run `/reload`.

## Behavior

Works automatically, no commands or shortcuts. The line is always visible; values fill in as runs complete. TPS measures model generation speed: tool execution time never lowers the displayed rate, while the three duration placeholders continue to report wall-clock time. Messages without streamed deltas use `message_start` as the window start.
