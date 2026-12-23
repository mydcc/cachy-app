---
id: FEAT-1013
title: Define an explicit markdown math contract separate from prices
type: feature
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# FEAT-1013 — Define an explicit markdown math contract separate from prices

## Problem

Inline `$…$` is genuinely ambiguous in this app's content: a `$` followed by a
digit is a price in prose (`$5 and $6`, `$5k`, `$5–$10`) and a formula opener
elsewhere (`$5x$`, `$2^10$`). `src/utils/markdownUtils.ts` resolves the
ambiguity with a maximal-amount price heuristic (`PRICE_LIKE_DOLLAR`, landed
in PR #5116), which pins the currently known cases but is lossy by
construction: every prose shape that can follow an amount wins over a
digit-led inline formula followed by the same character (`$5-$x$`, `$5/2$`
read as prose). Extending the boundary list per new prose shape keeps trading
one misclassification for the next, and users have no documented rule for
which form they should write.

## Proposal

Replace the ever-growing boundary heuristic with an explicit, documented
contract for authors and users:

- `$$…$$` (display math) is the form for anything calculational, including
  digit-led formulas.
- `$…$` (inline math) is reserved for unambiguously non-price content.
- Prose prices (`$5`, `$5.50`, `$5k`, ranges) are never math.

Once the contract is documented, shrink the tokenizer to what the contract
states instead of matching prose shapes one boundary at a time. The display
form already renders every case the inline form loses, so nothing calculational
becomes impossible — only its spelling changes.

## Acceptance criteria

- [ ] The contract is written down in exactly one user-facing place (academy /
      guide documentation), linked rather than duplicated elsewhere.
- [ ] The tokenizer behaviour in `src/utils/markdownUtils.ts` matches the
      written contract, not a boundary list.
- [ ] The parity corpus in `src/utils/markdownUtils.test.ts` pins each
      contract case: prose prices stay prose, digit-led display math renders,
      inline math renders for unambiguous content.
- [ ] Existing in-repo content that relied on a now-prose inline spelling is
      migrated to the contract spelling, or explicitly listed as accepted
      breakage.
- [ ] No corpus case is classified by a boundary that has no test.

## Out of scope

- Adding further prose shapes to the current `PRICE_LIKE_DOLLAR` boundary
  list (that is the workaround this item replaces).
- Loading the mhchem extension (`\ce`) — deliberately not loaded.
- Changing block/display math rendering.

## Open questions

- Is dropping digit-led *inline* math entirely an acceptable breaking change
  for existing user prompts and saved content, or must the tokenizer keep
  recognising e.g. `$5x$` inline?
- Where does the user-facing contract live so it is discoverable where
  markdown is written (chat/journal/academy authoring surfaces)?
- Does the contract need a German and English user-facing text (locale files
  in `src/locales/locales/{de,en}.json`)?

## Links

- `src/utils/markdownUtils.ts` — `PRICE_LIKE_DOLLAR`, documented trade-off at
  the pattern.
- `src/utils/markdownUtils.test.ts` — parity corpus.
- PR #5116 — price heuristic this item supersedes.
- [FEAT-0641](FEAT-0641-upgrade-katex-to-019-when-peer-allows.md) — direct
  KaTeX route that put the tokenizer in-house.
