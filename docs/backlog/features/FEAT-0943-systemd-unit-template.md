---
id: FEAT-0943
title: Ship a systemd unit template for self-hosting without aaPanel
type: feature
status: done
priority: P3
assignee: opencode
branch: docs/feat-0943-systemd-unit
milestone: none
editions: [community, pro, private]
area: deploy
data_class: none
adr: none
depends_on: []
---

# FEAT-0943 — Ship a systemd unit template for self-hosting without aaPanel

Filed from GitHub issue #4691 (2026-12-02), which carries the full draft
(unit template, docs section sketch, alternatives) — this file is the
backlog home of that issue; the issue itself closes as superseded once the
mirror sync has created this item's issue.

## Problem

`DEPLOYMENT.md` documents exactly one way to run Cachy on a server:
aaPanel's *Website → Node project*. `docs/INSTALL.md` stops at starting the
process in the foreground. Nothing describes a supervised setup for hosts
without aaPanel, and nothing keeps the process alive across reboots.

Observed twice on production instances: after a reboot or crash nothing
restarts Cachy, the reverse proxy answers `502`, and because `/api/klines`
is served by the same Node process the UI reports a market-data/API-key
failure that is really just a dead upstream. Recovery needs SSH plus a
documented manual restart step ("Restart the process — NOT optional").

## Proposal

Three small additions, no runtime code changes:

| File | Change |
| --- | --- |
| `deploy/systemd/cachy.service.example` | New unit template with placeholders (`<APP_USER>`, `<APP_DIR>`), no host-specific paths; starts `server.js` via `node --env-file=.env`, `Restart=on-failure` |
| `DEPLOYMENT.md` | New section "Alternative: systemd instead of aaPanel's Node project" after §2: install, `enable --now`, restart after every build, `journalctl` |
| `docs/INSTALL.md` | One line in §4 linking to that section |

`Restart=on-failure`, not `always`: `deploy.sh` stops the process with
`SIGTERM` before swapping the build, then restarts it itself — with
`always` systemd would re-bind the port inside that window. Verified on a
two-app host (SIGTERM → inactive, port free; SIGKILL → auto-restart),
recorded in #4691.

## Acceptance criteria

- [x] `systemd-analyze verify` passes on a copy with placeholders replaced
- [x] Template contains no absolute path of a specific host, no username, no domain
- [x] `DEPLOYMENT.md` explains `enable --now`, `restart` after a build, and `journalctl`
- [x] `docs/INSTALL.md` links to the new section
- [x] No change to `deploy.sh`, `server.js` or any runtime behaviour

## Out of scope

- Runtime code changes of any kind (docs + template only).
- pm2 as a second supervisor, and containerising the app — alternatives
  considered in #4691, deliberately not chosen.

## Links

- GitHub #4691 — originating issue with the full unit draft and rationale
- `DEPLOYMENT.md` §2 (aaPanel) and §6 (manual updates)
- `docs/INSTALL.md` §4
