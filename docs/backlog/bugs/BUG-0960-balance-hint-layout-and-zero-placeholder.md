---
id: BUG-0960
title: "Balance state hint shifts the layout; 0 USDT shows before the first read"
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0960 — Balance hint shifts the layout; `0 USDT` before the first read

## Symptom

Reported by the account holder, 2026-12-13:

- "Wird bestätigt …" under Account Balance appears on its own line and moves
  everything below it.
- After switching Paper → Live, Market Activity shows `0 USDT` available
  until the account read lands.

## Fix

The hint sits in the label's line and cannot be squeezed. The sidebar passes no
balance, margin or frozen value until a read lands, so they show `-`. The
disclosure (`AccountTooltip`) renders a dash and omits the margin level while
the account is unread instead of computing a zero equity with a green bar. A
read is stamped with the account epoch, so a rotation invalidates the old
snapshot without a second flag write from another effect.

## Acceptance criteria

- [x] The hint is adjacent to the label, above the field (component test)
- [x] No `0 USDT` before the first account read; a released read with `"0"`
      still shows `0 USDT` (component tests)
- [x] An epoch rotation drops the previous figure (component test)
- [x] The disclosure shows no fabricated zero and no margin level while
      pending (component test)
- [ ] Visual layout across widths (browser check, not covered by happy-dom)
