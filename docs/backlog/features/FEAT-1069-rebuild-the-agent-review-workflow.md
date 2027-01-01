---
id: FEAT-1069
title: Rebuild the agent workflow on the current CLI without a pushable token
type: feature
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ci
data_class: none
adr: none
depends_on: []
---

# FEAT-1069 — Rebuild the agent workflow on the current CLI without a pushable token

## Problem

Since the old workflow was removed (BUG-1068), GitHub no longer offers an agent
review on pull requests, `/oc` comments, the weekly maintenance scan or a manual
agent run.

## Proposal

Rebuild what is still wanted on the current CLI. The repository is public, so
start from the review job and add the rest only when asked for.

## Acceptance criteria

- [ ] A run on a pull request produces model output as one comment
- [ ] The CLI version is pinned
- [ ] The agent cannot edit files, run commands or access the web
- [ ] PR text and file contents are treated as untrusted in the prompt
- [ ] Fork pull requests are excluded on every trigger
- [ ] The token cannot push

## Out of scope

Agents that change code or push from GitHub.

## Open questions

- Which of the removed jobs are still wanted?

## Links

- BUG-1068, BUG-0945, PR #5221
