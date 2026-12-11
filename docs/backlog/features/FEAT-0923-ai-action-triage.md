---
id: FEAT-0923
title: Run the AI action safety chain as one pure triage step
type: feature
status: done
shipped: unreleased
priority: P3
milestone: none
editions: [community, pro, private]
area: ai
data_class: none
adr: none
depends_on: []
---

# FEAT-0923 — Run the AI action safety chain as one pure triage step

## Problem

`aiState.sendMessage()` in `src/stores/ai.svelte.ts` was a 354-line method
with a cyclomatic complexity of 52. Besides the transcript and the provider
call it held the whole safety chain between the model's proposed actions and
the trade form: shape check, tool schema (BUG-0474), permission policy
(BUG-0472), price check against the context (BUG-0704), the reward-to-risk
guard that forces a confirmation, and the dropped-action notice. None of those
steps could be tested without streaming a mocked provider response.

## Proposal

Split deciding from acting, without changing what reaches the trade form.

- `src/lib/ai/actionTriage.ts` (new, pure): `triageAiActions(actions, allowed,
  context)` sorts every entry into malformed / invalid / blocked / permitted,
  runs the price check on `permitted` and reports a reward-to-risk ratio below
  1.5. `droppedActionNames()` builds the list the notice shows.
- `aiState.applyModelActions()` (new, private) keeps parsing, the warn logs,
  hiding the action JSON, the confirm-or-apply decision and the notice.
  `sendMessage()` calls it where the inline block was.

## Acceptance criteria

- [x] For 600 generated model answers (malformed entries, schema-invalid values, blocked and permitted actions, complete entry/stop/target setups, priced and unpriced context, confirmation toggle on and off), transcript, pending batches, trade form, warn log calls, error and streaming state are byte-identical before and after
- [x] Changing the 1.5 floor, the first-target rule, the price-check input or the dropped count makes that comparison differ
- [x] `actionTriage.test.ts` pins each bucket, the price check on permitted actions only, the reward-to-risk edges and the notice list; six mutations of the module each turn it red
- [x] `sendMessage()` drops from complexity 52 / 354 lines to 18 / 158 lines
- [x] All AI tests pass unchanged

## Out of scope

- `executeAction()` (complexity 43): the per-action writes into the trade form.
- Any change to which actions are allowed, confirmed, or applied.

## Open questions

None.

## Links

- `src/lib/ai/actionTriage.ts`
- `src/lib/ai/actionPolicy.ts`, `src/lib/ai/actionValidation.ts`, `src/lib/ai/actionContextCheck.ts`
