---
id: BUG-1068
title: The opencode workflow calls a command the current CLI no longer has
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ci
data_class: none
adr: none
depends_on: []
---

# BUG-1068 — The opencode workflow calls a command the current CLI no longer has

## Symptom

The agent jobs in `.github/workflows/opencode.yml` fail before any model runs.

## Evidence

*Observed* in the log of the scheduled run 50872912512 (2026-12-21): the action
runs `opencode github run` and the CLI answers
`Unexpected positional argument: "run"`.

*Observed* in the pinned action's `action.yml` (`2c14fc5`): it installs the
latest opencode release at run time, so pinning the action does not pin the CLI.

*Derived*: the review and interactive jobs use the same action and would fail the
same way.

## Cause

The installed CLI no longer offers the `github run` command.

## Fix

Decide first: repair the workflow or remove it. A repaired review job runs on a
public repository, so it must also:

1. Deny the agent editing and web access, not only `bash`.
2. Treat PR text and file contents as untrusted in the prompt.
3. Exclude fork PRs on the comment-triggered path too, or say that it does not.
4. Use a token that cannot push.

Decided 2026-12-28 by the trader: remove the workflow now. Rebuilding it is
FEAT-1069.

## Acceptance criteria

- [x] The workflow is repaired or removed
- [x] Not applicable, the workflow is removed: a kept workflow has a green run that produced model output
- [x] Not applicable, the workflow is removed: a kept review job meets the four points under Fix

## Out of scope

The permission assertion recorded in BUG-0945.

## Links

- FEAT-1069, BUG-0945, PR #5221
