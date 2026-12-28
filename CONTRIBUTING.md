# Contributing

Thanks for considering a contribution to `@mucklorna/opencode-model-schedule`.

## Prerequisites

- [Bun](https://bun.sh) 1.4 or newer for tests.
- Node 20+ and TypeScript (via `bun install` in this repository) for
  typechecking.
- OpenCode 2.6+ for live verification; the matching `@opencode/plugin`
  version comes from `bun install`.

## Setup

```bash
git clone https://github.com/mucklorna/opencode-model-schedule.git
cd opencode-model-schedule
bun install
bun test
bun run typecheck
bun run typecheck:gui
```

## Layout

| Path | What |
|---|---|
| `src/jsonc.ts` | JSONC stripping (comments, trailing commas). No I/O. |
| `src/parse.ts` | Schedule parsing and validation; produces rules + diagnostics. No I/O. |
| `src/match.ts` | Pure scheduling: `pickModel`, `zonedParts`, `nextBoundary` via `Intl`. No I/O. |
| `src/types.ts` | Shared schedule types and small helpers. |
| `src/status.ts` | `ScheduleStatus` (pure, shared with TUI/GUI). |
| `src/holidays.ts` | Nager.Date client, holiday cache, overrides. The only network speaker. |
| `src/scheduleFile.ts` | Directory watcher with debounce. |
| `src/options.ts` | Plugin options normalization. |
| `src/diagnostics.ts` | Log prefix helper. |
| `src/engine.ts` | Snapshot building, model validation, timers, holiday sync, status. |
| `src/wiring.ts` | Model validator from `ctx.model.list()` / `ctx.provider.list()`. |
| `src/rpc.ts` | The `model-schedule` RPC contract shared with clients. |
| `src/tui.ts` | TUI part: the `/schedule` status command. |
| `src/index.ts` | Server part: registration, reload triggers, status publisher. |
| `gui/` | GUI part (OpenCode Desktop, experimental contract 1.22). |
| `test/` | Bun tests for every module. |

Dependencies flow one way: `index.ts → engine.ts → match.ts/parse.ts/holidays.ts`.
Pure modules never import `@opencode/plugin`; the adapter owns every side
effect and every injected dependency stays injectable for tests.

## Live verification

The repository does not track the dev-machine OpenCode config. Create a local
`opencode.json(c)` in the repository root (gitignored) pointing the plugin at
the sources:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{ "package": "." }]
}
```

Then reload the location and check the applied default:

```bash
opencode api post /api/location/reload
opencode api get /api/model/default
```

In the TUI, `/schedule` shows the same status.

## Commits and releases

Commit subjects follow [Conventional Commits](https://www.conventionalcommits.org)
— `feat:` bumps the minor version, `fix:` the patch; CI validates subjects
(`test/workflows.test.ts` covers the pipeline invariants).

Release PRs are maintained by
[release-please](https://github.com/googleapis/release-please-action): merging
the release PR tags the version and dispatches the publish workflow, which
verifies the tag, publishes the npm package (Trusted Publishing with an
optional `NPM_TOKEN` fallback), signs the tarball with cosign, and creates the
GitHub Release. Pushing a `v*` tag triggers the same pipeline.

## Issues and pull requests

Use the issue templates; for pull requests keep the title a clean conventional
subject — the squash merge uses it, and release-please derives versions and
changelog entries from these subjects.
