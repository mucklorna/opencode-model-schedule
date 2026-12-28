# Architecture

`@mucklorna/opencode-model-schedule` is an OpenCode plugin that changes the
default OpenCode model from a time-based schedule: time windows, weekdays, time
zones, date ranges, and public holidays. It ships four parts in one package:
the server part (the scheduler), an RPC contract, a TUI command, and a Desktop
GUI panel.

## Layout

```text
src/
  index.ts          # OpenCode adapter: transform, RPC, registry events, timers, status publisher
  rpc.ts            # The model-schedule RPC contract: status + refresh + updated event
  status.ts         # ScheduleStatus (pure, shared with TUI/GUI/clients)
  tui.ts            # TUI part: the /schedule slash command and status dialog
  engine.ts         # The scheduler: snapshot building, model validation, timers, holiday sync
  wiring.ts         # Model validator from ctx.model.list() / ctx.provider.list()
  holidays.ts       # Nager.Date client, holiday cache (atomic writes), overrides. The only network speaker
  scheduleFile.ts   # Directory watcher with debounce
  parse.ts          # Schedule parsing and validation -> rules + diagnostics
  jsonc.ts          # JSONC stripping (comments, trailing commas)
  match.ts          # Pure scheduling: pickModel, zonedParts, zonedWallToUtc, nextBoundary
  options.ts        # Plugin options normalization
  types.ts          # Shared schedule types and helpers
  diagnostics.ts    # Log prefix helper
gui/
  plugin.toml       # GUI manifest (Desktop contract 1.22, experimental)
  init.ts           # The Model Schedule side panel
  tsconfig.json     # GUI typecheck config (extends the plugin's gui-experimental base)
test/
  *.test.ts         # Bun tests for every module plus CI/release invariants
```

Dependencies flow one way:

```text
index.ts -> engine.ts -> match.ts / parse.ts / holidays.ts
```

`jsonc.ts`, `parse.ts`, `match.ts`, `types.ts`, `status.ts` and `options.ts`
have no network or filesystem I/O. `holidays.ts` is the only module that
speaks HTTP (exactly one host: `date.nager.at`). `engine.ts` owns every timer,
watcher and the abort controller; `index.ts` owns the OpenCode adapter and
never schedules by itself.

## Plugin wiring

- `defineModelSchedule(deps)` returns `Plugin.define({ id: "model-schedule" })`;
  the default export is what OpenCode loads. `deps` injects the clock, timers,
  fetch, file readers and the watcher for tests.
- `ctx.model.transform(editor => ...)` registers the default-model transform:
  a cheap synchronous read of the latest snapshot
  (`editor.default.set(providerID, modelID)`), re-applied on every reload.
- `ctx.rpc.register(ModelSchedule, ...)` exposes `status`, `refresh` and the
  `updated` event for the TUI, the GUI and external clients.
- `ctx.event.subscribe({ types: ["provider.updated", "model.updated",
  "config.updated"] })` revalidates models when the registry changes:
  providers from `opencode.json(c)` can appear after `setup`.
- The engine serializes every refresh through one promise chain and commits
  the new snapshot atomically after all awaits, so a disposed engine never
  applies half a schedule.

## Scheduling

- `parseSchedule` turns JSONC into normalized rules plus diagnostics; invalid
  rules (and unknown keys) are skipped with warnings; an unparsable file keeps
  the last valid schedule.
- `pickModel(now, rules, holidays)` is pure: the first matching rule wins, a
  rule without `when` is the fallback.
- `nextBoundary(now, rules, holidays)` scans minute-by-minute (up to 8 days,
  ~11 520 `Intl` calls) and returns `undefined` when no change is possible —
  the timer then re-arms itself every 12 hours instead of trusting a fake date.
- Holiday data flows only through the background sync; transforms never touch
  the network. `hasHoliday` returns `true | false | undefined` — `undefined`
  (unknown) fails safe: a rule with that `holidays` condition does not match
  and a warning is logged.

## Status and diagnostics

- `engine.status()` returns the `ScheduleStatus` (current model + rule, counts,
  next boundary, warnings, blocking error, structured `issues`, `state`,
  `lastGoodKept`, `schedule` summaries, `updatedAt`). Each issue has a stable
  `code` (`file-missing`, `file-unreadable`, `invalid-json`,
  `invalid-schedule`, `no-valid-rules`, `refresh-failed`); TUI and GUI map
  codes to short hints.
- `describeSchedule` turns valid rules into human-readable summaries
  (`Mon–Fri 01:00–04:00 (UTC)`, `Daily 22:00–02:00 (next day) (Asia/Shanghai)`,
  `Except CN holidays`, `Always`) and marks the rule that currently selects the
  model.
- `parseJsoncFriendly` reports JSON syntax errors as `Invalid JSON at line L,
  column C: ...` instead of the engine's raw message.
- A missing or invalid schedule file keeps the last valid schedule active
  (`lastGoodKept: true`) and never changes the default model.
- Warnings shown in the status are rebuilt on every refresh; each distinct
  message is logged once and logged again only if it clears and later returns.
- The RPC publisher deduplicates by content (minus `updatedAt`), so heartbeats
  do not spam `updated` events.

## Releases

Merging the release-please PR tags the version and dispatches `publish.yml`,
which verifies `package.json` and `gui/plugin.toml` against the tag, runs the
tests, publishes with Trusted Publishing (OIDC, optional `NPM_TOKEN` fallback),
signs the tarball with cosign, attests the build, and uploads the artifacts to
the GitHub Release. See [SECURITY.md](SECURITY.md) for verifying the
artifacts.