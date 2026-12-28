---
name: Bug report
about: Something does not work as documented
labels: bug
---

## What happened

A clear description of the problem.

## What you expected

The behavior you expected instead.

## Environment

- OpenCode version (`opencode --version`):
- OS:
- Plugin version (npm tag, git ref, or local path):
- `scheduleFile` value and a **sanitized** excerpt of the schedule (no secrets
  are involved, but keep it short):
- Time zone of the machine and of the rule that misbehaved:

## Reproduction

Minimal schedule excerpt and the exact time (with the zone) when the pick was
wrong. `opencode api get /api/model/default` output helps.

## Diagnostics

- What does `/schedule` (TUI) or the Model Schedule panel show in
  `Warnings` / `Error`?
- Does the problem persist after a heartbeat (default 15 minutes)?
