<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<!--
  One leaf of a combination, whatever its kind (FEAT-0813): a header that
  names it, the editor for that kind, the remove button, and the refusals the
  core anchored to this leaf's path -- so a refusal still points at the row
  that caused it once rows can sit inside groups.

  FEAT-0843: the kind is fixed once the row exists. It was chosen in the add
  menu, together with the indicator or pattern itself; switching a row's kind
  would throw its settings away anyway, so the honest control is remove and
  add again. The header shows the kind instead of offering it.
-->

<script lang="ts">
    import { _ } from "../../../../locales/i18n";
    import type { ComboLeaf, ComboLeafPatch } from "../../../../lib/alerts/comboConditionForm";
    import type { RuleRefusal } from "../../../../lib/rules/types";
    import { refusalText } from "../../../../lib/alerts/refusalFieldLabel";
    import type { TranslationKey } from "../../../../locales/schema";
    import ComboFeedLeaf from "./ComboFeedLeaf.svelte";
    import ComboIndicatorLeaf from "./ComboIndicatorLeaf.svelte";
    import ComboPatternLeaf from "./ComboPatternLeaf.svelte";
    import ComboPriceLeaf from "./ComboPriceLeaf.svelte";
    import ComboRegimeLeaf from "./ComboRegimeLeaf.svelte";
    import ComboSessionLeaf from "./ComboSessionLeaf.svelte";

    let {
        leaf,
        index,
        label,
        removeLabel,
        refusals,
        onpatch,
        onremove,
        symbol,
    }: {
        leaf: ComboLeaf;
        /** The row's position as shown: "2", or "3.1" inside a group. */
        index: string;
        /** The row's accessible name, e.g. "Condition 2". */
        label: string;
        removeLabel: string;
        refusals: readonly RuleRefusal[];
        onpatch: (patch: ComboLeafPatch) => void;
        onremove: () => void;
        /** The rule's market, for a price row's last-price hint. */
        symbol?: string;
    } = $props();

    const key = (raw: string): TranslationKey => raw as TranslationKey;

    // FEAT-0981 — the row points at its refusals, so a screen reader names
    // what is wrong with the row when focus enters it.
    const uid = $props.id();
    let refusalIds = $derived(refusals.map((_refusal, i) => `${uid}-refusal-${i}`));
</script>

<fieldset
    class="row"
    class:refused={refusals.length > 0}
    data-testid="combo-leaf"
    data-leaf-kind={leaf.kind}
    aria-describedby={refusalIds.length > 0 ? refusalIds.join(" ") : undefined}
>
    <legend class="visually-hidden">{label}</legend>
    <div class="row-head">
        <span class="index" aria-hidden="true">{index}</span>
        <span class="kind">{$_(key(`dashboard.alerts.combo.leafKind.${leaf.kind}`))}</span>
        <span class="spacer"></span>
        <button
            type="button"
            class="remove"
            aria-label={removeLabel}
            title={removeLabel}
            data-testid="combo-leaf-remove"
            onclick={onremove}
        >
            ✕
        </button>
    </div>

    <div class="row-body">
        {#if leaf.kind === "indicator"}
            <ComboIndicatorLeaf {leaf} {onpatch} />
        {:else if leaf.kind === "price"}
            <ComboPriceLeaf {leaf} {onpatch} {symbol} />
        {:else if leaf.kind === "feed"}
            <ComboFeedLeaf {leaf} {onpatch} />
        {:else if leaf.kind === "regime"}
            <ComboRegimeLeaf {leaf} {onpatch} />
        {:else if leaf.kind === "session"}
            <ComboSessionLeaf {leaf} {onpatch} />
        {:else}
            <ComboPatternLeaf {leaf} {onpatch} />
        {/if}
    </div>

    {#each refusals as refusal, i (refusal.field + refusal.code)}
        <p class="refusal" role="alert" id={refusalIds[i]}>{refusalText(refusal, $_)}</p>
    {/each}
</fieldset>

<style>
    .row {
        container-type: inline-size;
        min-width: 0;
        margin: 0;
        padding: var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-primary);
    }
    .row.refused {
        border-color: var(--danger-ink);
    }
    .row-head {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        margin-bottom: var(--space-2);
    }
    .index {
        min-width: 1.1rem;
        padding: 0 0.3rem;
        border-radius: var(--radius-sm);
        background: var(--bg-tertiary);
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        font-weight: var(--font-bold);
        text-align: center;
        font-variant-numeric: tabular-nums;
    }
    .kind {
        color: var(--text-primary);
        font-size: var(--text-xs);
        font-weight: var(--font-semibold, 600);
    }
    .spacer {
        flex: 1 1 auto;
    }
    .remove {
        display: inline-grid;
        place-items: center;
        width: 1.4rem;
        height: 1.4rem;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-secondary);
        cursor: pointer;
    }
    .remove:hover {
        border-color: var(--danger-ink);
        color: var(--danger-ink);
    }
    .remove:focus-visible {
        outline: 2px solid var(--focus-ring-color);
    }
    /*
      The leaf editors are a flowing grid of label-over-control cells. Two
      columns where the row is wide enough, one where it is not — measured on
      the row, not the viewport, because the same row sits in a 340 px
      composer and in the desk's wide inspector.
    */
    .row-body {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
        gap: var(--space-2) var(--space-3);
        align-items: end;
    }
    .row-body :global(.field) {
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
        min-width: 0;
    }
    .row-body :global(.field > span) {
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }
    .row-body :global(select),
    .row-body :global(input:not([type="checkbox"]):not([type="radio"])) {
        width: 100%;
        min-width: 0;
        padding: var(--space-1) 0.4rem;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
        color: var(--text-primary);
        font-size: var(--text-sm);
    }
    /* Explanations and the leaf's own notes span the row, under the controls. */
    .row-body :global(.hint) {
        grid-column: 1 / -1;
        margin: 0;
        font-size: var(--text-xs);
    }
    .refusal {
        margin: var(--space-2) 0 0;
        color: var(--danger-ink);
        font-size: var(--text-xs);
    }
    .visually-hidden {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
    }
</style>
