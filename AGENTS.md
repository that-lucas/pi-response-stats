# AGENTS.md

## What this is

Single-file pi extension (`response-stats.ts`) that renders a stats line in pi's footer: TPS and response time per agent run (agent_start → agent_end) plus session averages. Zero runtime dependencies; loaded by pi via jiti.

## Key facts

- **Installed copy**: `~/.pi/agent/extensions/response-stats.ts` must stay in sync with the repo copy (`cp` both ways). `/reload` picks up changes.
- **Config**: optional `~/.pi/agent/response-stats.json` with `{ "format": "...", "charsPerToken": 4 }`. Default: `\n⚡{runTps}/{avgTps} ⏱{runDuration}/{totalDuration}` (leading `\n` = own line). `charsPerToken` controls the live token estimate while a message streams; final provider usage wins at `message_end`.
- **Format engine**: named placeholders (`{runTps}`, `{avgTps}`, `{runDuration}`, `{totalDuration}`, raw components, `IfAny` conditional family), .NET-style number specs (`0`, `0.0`, `0.##`), whitespace collapse + trim after substitution, unknown placeholders stay literal. A leading `\n` in the format renders the stats on their own line; without it they append inline to pi's stats line after a single hardcoded space. Full reference in README "Format" section; keep it in sync.
- **TPS**: output tokens / active generation time (first streamed delta, or `message_start` when a provider sends no deltas, → `message_end`; thinking included, tool calls excluded). Held steady between messages. Durations stay wall-clock. State snapshots are version 3 and add `totalDecodeTokens`, `totalDecodeMs`, `lastDecodeTokens`, `lastDecodeMs`; v1/v2 snapshots restore with wall time as the decode fallback.
- **Icons**: `⚡` (U+26A1) and `⏱` (U+23F1) MUST be followed by U+FE0E (VS15) or they render as emoji. Thin space U+2009 between `⏱` and the duration. These invisible chars are load-bearing; editors may strip them from the JSON config.
- **No-data semantics**: `0` / `0s` (no dashes). Durations use `m`.

## Testing

- `test-format.ts` asserts the format engine against every documented case: `node --experimental-strip-types test-format.ts`.
- `test-lifecycle.mjs` covers persistence, live streaming TPS, and the tool-call gap. It isolates config by setting `PI_CODING_AGENT_DIR` to a test-local directory.
- It contains **copies** of the pure functions, not imports (the extension can't be imported standalone; pi-tui only resolves inside pi's loader). Drift risk after edits; re-copy the functions when changing them, or prefer the refactor: extract the engine to a dependency-free module the test can import.
- Always smoke test the real extension: `pi -e <path> -p "..."`.

## Release

Bump `version` in `package.json`, commit, push, then `npm publish --otp <code>` (2FA required). No AI attribution in commits/PRs.
