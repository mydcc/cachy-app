# Documentation

The map. Every other document in `docs/` is listed here with what it is for and
who it is for — if you are an agent starting a task, start here.

---

## Start here

| I want to… | Read |
| --- | --- |
| Install and run Cachy myself | [`INSTALL.md`](INSTALL.md) |
| Understand what Cachy is and why | [`VISION.md`](VISION.md) |
| Know where the code lives | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| See the long-term plan | [`MILESTONES.md`](MILESTONES.md) |
| Know what to build next | [`ROADMAP.md`](ROADMAP.md) |
| Pick up a specific piece of work | `docs/backlog/` and `npm run backlog:index` |
| Know what I am not allowed to change | [`adr/`](adr/README.md) |
| Find something waiting on a human | [`TODO.md`](TODO.md) |

---

## The four planning documents, and how they differ

They are easy to confuse. The difference is what each one answers.

| Document | Answers | Changes |
| --- | --- | --- |
| [`VISION.md`](VISION.md) | *Why* | Rarely. When it does, everything below is re-checked |
| [`MILESTONES.md`](MILESTONES.md) | *What, in what order, and when is it done* | When a milestone completes or the plan shifts |
| [`ROADMAP.md`](ROADMAP.md) | *Which release* | Every planning pass |
| [`backlog/`](backlog/README.md) | *Exactly what to build* | Constantly |

Plus [`TODO.md`](TODO.md), which is none of these: it holds **decisions waiting
on a person**. An item there is not work anyone can pick up — it is a choice
that has to be made before work exists. When the decision is made, it becomes a
backlog item that links back.

**The rule that keeps all of this true: link, never duplicate.** One fact lives
in one file. Two copies of a rationale is how documentation stops being true,
and this repository has already paid for that once — see
[`REPO-AUDIT.md`](REPO-AUDIT.md).

---

## Reference

| Document | What |
| --- | --- |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Directory-by-directory map, the data classes, the rules that have enforcement |
| [`architecture/`](architecture/README.md) | Visual architecture overview as a dataflow diagram (`cachy-architecture.dataflow.html`, generated from JSON; regenerate with `npm run arch`) |
| [`verification/invariants.md`](verification/invariants.md) | Formal verification & invariant catalog (PBT, Z3 SMT proofs, Quint state-machine specs, static architecture guards) |
| [`academy/`](academy/README.md) | Academy lesson cards — interpretation and limits per indicator |
| [`testing/bug-property-matrix.md`](testing/bug-property-matrix.md) | Bug-to-property traceability matrix (generated from done backlog bugs) and the Phase-0 performance baseline (`phase0-performance-baseline.json`) |
| [`adr/`](adr/README.md) | Architecture Decision Records — the boundaries |
| [`BRAND.md`](BRAND.md) | Palette, typography, logo. Verified against `src/themes.css` |
| [`alert-system.md`](alert-system.md) | The alert and rule system: the consequence ladder, evaluation on candle close, where a trader arms a rule; bots and promotion in [ADR-0020](adr/0020-automation-envelope-promotion-and-simulate-bots.md) |
| [`alert-glossary.md`](alert-glossary.md) | The words the alert composer and automation desk use in both locales (alarm, bot, grid, rule, arm) and what each promises |
| [`bot-parity.md`](bot-parity.md) | The manual trade form vs. bot protection parity matrix, guarded by a test so a manual protection cannot ship without its bot equivalent |
| [`GLOBAL-CHAT.md`](GLOBAL-CHAT.md) | What the chat stores, how tokens are issued, retention and erasure |
| [`wire-format.md`](wire-format.md) | GCX1 compact wire format referenced by the generated gortex skill docs |
| [`calculation-engine.md`](calculation-engine.md), [`calculation-engine-dev.md`](calculation-engine-dev.md) | The technicals indicator engine: engine selection, degradation, and how to add an indicator |
| [`blood-inventory-step1.md`](blood-inventory-step1.md) | Blood evaluation step 1 — current-state inventory of Cachy areas at `8b6844484` (point-in-time snapshot) |
| [`blood-step2-abgleich.md`](blood-step2-abgleich.md) | Blood evaluation step 2 — per-area match against Blood v0.0.30 building blocks, with source citations |
| [`blood-step3-einordnung.md`](blood-step3-einordnung.md) | Blood evaluation step 3 — one category per area (`replace`, `stays`, `mixed`) under the money-first gate |
| [`blood-step4-zielbild-plan.md`](blood-step4-zielbild-plan.md) | Blood evaluation step 4 — desktop and browser target-picture plan with open human decisions D1–D5 (no decision made) |
| [`blood-step5-backlog.md`](blood-step5-backlog.md) | Blood evaluation step 5 — historical record of the draft backlog items created and later removed |
| [`blood-step6-spike.md`](blood-step6-spike.md) | Blood evaluation step 6 — outside-repo spike results for three Decimal kernels and decimal money examples |
| [`bitunix-api/`](bitunix-api/README.md) | Bitunix API notes and quick reference |
| [`bitget-api/`](bitget-api/README.md) | Bitget Classic Futures API reference — all 67 endpoints, and the V1 decommission (BUG-0576) |
| [`backlog/ideas/IDEA-0326-feedback-system.md`](backlog/ideas/IDEA-0326-feedback-system.md) | The in-app feedback path |
| [`REPO-AUDIT.md`](REPO-AUDIT.md) | July 2026 audit — what was found wrong and what was done. Historical, still worth reading |
| [`archive/`](archive/README.md) | Documents that were true once. Not maintained |

---

## For agents

Read in this order for any non-trivial task:

1. [`../AGENTS.md`](../AGENTS.md) — the non-negotiable rules. Svelte 5 runes
   only, `decimal.js` for money, CSS variables for colour, verify before
   reporting done.
2. The relevant [ADR](adr/README.md). If your change moves user data, adds a
   server dependency, or touches the calculation core, an ADR governs it.
3. Your [backlog item](backlog/README.md) and everything under its `Links`.
4. [`ARCHITECTURE.md`](ARCHITECTURE.md) if you do not already know where the
   code lives.

Then follow the working procedure in
[`backlog/README.md`](backlog/README.md#working-an-item-as-an-agent).

Four things this repository will reject work for, all of them learned the hard
way and documented in [`REPO-AUDIT.md`](REPO-AUDIT.md) and the
[archived engineering log](archive/engineering-log-2026-h1.md):

- **Claiming a fix without proof.** *A fix that compiles is not a bug that
  existed.* If you fixed a bug, a test failed before your change and passes
  after. If you cannot demonstrate the bug, say the fix is unverified — that is
  an acceptable answer and a false claim is not.
- **Deleting code whose purpose is unclear.** Record it in the backlog instead.
  Several "obviously dead" files turned out to be reachable.
- **Duplicating a rationale into a second document.** Link to it.
- **Widening the data boundary for convenience.** Class A data does not leave
  the device, including as metadata, including as a derived statistic. This has
  been violated once already and had to be removed end to end.

---

## Adding to the documentation

- A new **decision** that constrains future work → an [ADR](adr/README.md).
  Copy `adr/template.md`, open it as `Proposed`.
- A new **thing to build** → a [backlog item](backlog/README.md). The index is
  generated on demand (`npm run backlog:index`) and is not committed.
- A new **choice for a human** → [`TODO.md`](TODO.md), with the "why it is here"
  line intact.
- Anything else: ask whether it belongs in a document that already exists. It
  usually does.
