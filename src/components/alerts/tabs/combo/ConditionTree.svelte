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
  The condition tree as an edit surface (FEAT-0813), shared by the trigger
  (the inspector's Signal section) and the veto (FEAT-0814): operator,
  leaves, groups as cards, and the add menus. It owns no document -- the
  caller holds the form, writes it where it belongs and says which refusals
  land on which leaf.

  FEAT-0843: the join is a segmented ALL/ANY in the toolbar and is repeated
  as a word between the rows, so the logic of the list is on screen rather
  than implied — the old builder tabs ANDed their conditions without saying
  so. Conditions are added from one menu, already set to what was picked.
-->

<script lang="ts">
    import { _ } from "../../../../locales/i18n";
    import {
        COMBO_LEAF_KINDS,
        COMBO_OPS,
        MAX_COMBO_CONDITIONS,
        canAddGroup,
        canAddRow,
        leafCount,
        removeRow,
        replaceRow,
        setLogicOp,
        type ComboForm,
        type ComboLeaf,
        type ComboLeafKind,
        type ComboLeafPatch,
    } from "../../../../lib/alerts/comboConditionForm";
    import { addPick, type ConditionPick } from "../../../../lib/alerts/conditionMenu";
    import type { LogicOp, RuleRefusal } from "../../../../lib/rules/types";
    import type { TranslationKey } from "../../../../locales/schema";
    import { generateId } from "../../../../utils/utils";
    import AddConditionMenu from "../../inspector/AddConditionMenu.svelte";
    import Segmented from "../../inspector/Segmented.svelte";
    import ComboLeafRow from "./ComboLeafRow.svelte";

    let {
        form,
        onchange,
        refusalsAt,
        kinds = COMBO_LEAF_KINDS,
        symbol,
        testid = "condition-tree",
    }: {
        form: ComboForm;
        onchange: (next: ComboForm) => void;
        /** The refusals the core anchored to the leaf at this position. */
        refusalsAt: (rootIndex: number, memberIndex?: number) => RuleRefusal[];
        kinds?: readonly ComboLeafKind[];
        /** The rule's market, for a price row's last-price hint. */
        symbol?: string;
        /** Prefix for the add menus' test hooks, so two trees stay apart. */
        testid?: string;
    } = $props();

    /** "Group 1", "Group 2" by groups, not by root position. */
    let groupNumbers = $derived.by(() => {
        const numbers = new Map<string, number>();
        for (const node of form.rows) if (node.kind === "group") numbers.set(node.id, numbers.size + 1);
        return numbers;
    });

    let count = $derived(leafCount(form));
    let full = $derived(!canAddRow(form));
    const treeId = generateId();
    const helpId = `condition-help-${treeId}`;
    let limitReason = $derived($_("dashboard.alerts.combo.limitHint", { values: { max: MAX_COMBO_CONDITIONS } }));

    function patch(leaf: ComboLeaf, next: ComboLeafPatch): void {
        onchange(replaceRow(form, leaf.id, next));
    }

    function pick(choice: ConditionPick, target: { groupId?: string; asGroup?: boolean } = {}): void {
        onchange(addPick(form, choice, target));
    }

    const key = (raw: string): TranslationKey => raw as TranslationKey;

    function opOptions(): { value: LogicOp; label: string; title: string }[] {
        return COMBO_OPS.map((op) => ({
            value: op,
            label: $_(key(`dashboard.alerts.inspector.op.${op}`)),
            title: $_(key(`dashboard.alerts.combo.opHint.${op}`)),
        }));
    }

    /** The word between two rows of a list joined by `op`. */
    const joinWord = (op: LogicOp): string => $_(key(`dashboard.alerts.inspector.join.${op}`));
</script>

<div class="tree" data-testid={testid}>
    <div class="toolbar">
        <span class="toolbar-label">{$_("dashboard.alerts.inspector.triggerWhen")}</span>
        <Segmented
            label={$_("dashboard.alerts.combo.logicLabel")}
            options={opOptions()}
            value={form.op}
            onchange={(op) => onchange(setLogicOp(form, op))}
            testid="{testid}-op"
            describedby={helpId}
        />
        <span class="count">{count}/{MAX_COMBO_CONDITIONS}</span>
        <span class="spacer"></span>
        <AddConditionMenu
            {kinds}
            label={$_("dashboard.alerts.inspector.addCondition")}
            onpick={(choice) => pick(choice)}
            disabled={full}
            disabledReason={limitReason}
            testid="{testid}-add"
        />
        <AddConditionMenu
            {kinds}
            label={$_("dashboard.alerts.inspector.addGroup")}
            onpick={(choice) => pick(choice, { asGroup: true })}
            disabled={!canAddGroup(form)}
            disabledReason={limitReason}
            testid="{testid}-add-group"
            variant="quiet"
        />
    </div>

    <p class="help" id={helpId}>{$_(key(`dashboard.alerts.combo.opHint.${form.op}`))} {limitReason}</p>

    {#if form.rows.length === 0}
        <p class="empty">{$_("dashboard.alerts.inspector.emptyConditions")}</p>
    {/if}

    {#each form.rows as node, index (node.id)}
        {#if index > 0}
            <div class="join" aria-hidden="true">{joinWord(form.op)}</div>
        {/if}
        {#if node.kind === "group"}
            {@const number = groupNumbers.get(node.id) ?? 0}
            <section class="group" data-testid="combo-group" aria-label={$_("dashboard.alerts.combo.groupLabel", { values: { index: number } })}>
                <header class="group-head">
                    <span class="group-title">{$_("dashboard.alerts.combo.groupLabel", { values: { index: number } })}</span>
                    <Segmented
                        label={$_("dashboard.alerts.combo.groupLogicLabel")}
                        options={opOptions()}
                        value={node.op}
                        onchange={(op) => onchange(setLogicOp(form, op, node.id))}
                        describedby={`${helpId}-${number}`}
                    />
                    <span class="spacer"></span>
                    <AddConditionMenu
                        {kinds}
                        label={$_("dashboard.alerts.inspector.addCondition")}
                        onpick={(choice) => pick(choice, { groupId: node.id })}
                        disabled={full}
                        disabledReason={limitReason}
                        testid="{testid}-group-add-{number}"
                        variant="quiet"
                    />
                    <button
                        type="button"
                        class="icon-btn"
                        aria-label={$_("dashboard.alerts.combo.removeGroup", { values: { index: number } })}
                        title={$_("dashboard.alerts.combo.removeGroup", { values: { index: number } })}
                        onclick={() => onchange(removeRow(form, node.id))}
                    >
                        ✕
                    </button>
                </header>
                <p class="help" id={`${helpId}-${number}`}>{$_(key(`dashboard.alerts.combo.opHint.${node.op}`))}</p>
                {#each node.members as leaf, memberIndex (leaf.id)}
                    {#if memberIndex > 0}
                        <div class="join join--inner" aria-hidden="true">{joinWord(node.op)}</div>
                    {/if}
                    <ComboLeafRow
                        {leaf}
                        {symbol}
                        index={`${index + 1}.${memberIndex + 1}`}
                        label={$_("dashboard.alerts.combo.rowLabel", {
                            values: { index: `${index + 1}.${memberIndex + 1}` },
                        })}
                        removeLabel={$_("dashboard.alerts.combo.removeRow", {
                            values: { index: `${index + 1}.${memberIndex + 1}` },
                        })}
                        refusals={refusalsAt(index, memberIndex)}
                        onpatch={(next) => patch(leaf, next)}
                        onremove={() => onchange(removeRow(form, leaf.id))}
                    />
                {/each}
            </section>
        {:else}
            <ComboLeafRow
                leaf={node}
                {symbol}
                index={`${index + 1}`}
                label={$_("dashboard.alerts.combo.rowLabel", { values: { index: index + 1 } })}
                removeLabel={$_("dashboard.alerts.combo.removeRow", { values: { index: index + 1 } })}
                refusals={refusalsAt(index)}
                onpatch={(next) => patch(node, next)}
                onremove={() => onchange(removeRow(form, node.id))}
            />
        {/if}
    {/each}
</div>

<style>
    .tree {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
    }
    .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-2);
    }
    .toolbar-label {
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }
    .help {
        margin: 0;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        line-height: 1.4;
    }
    .count {
        color: var(--text-secondary);
        font-size: var(--text-xs);
        font-variant-numeric: tabular-nums;
    }
    .spacer {
        flex: 1 1 auto;
    }
    .join {
        align-self: flex-start;
        margin-left: var(--space-3);
        padding: 0 0.4rem;
        border-left: 2px solid var(--accent-ink);
        color: var(--accent-ink);
        font-size: var(--text-2xs);
        font-weight: var(--font-bold);
        letter-spacing: 0.08em;
        text-transform: uppercase;
    }
    .group {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        padding: var(--space-2);
        border: 1px solid var(--border-color);
        border-left: 3px solid var(--accent-ink);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
    }
    .group-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-2);
    }
    .group-title {
        color: var(--text-primary);
        font-size: var(--text-xs);
        font-weight: var(--font-bold);
    }
    .icon-btn {
        display: inline-grid;
        place-items: center;
        width: 1.5rem;
        height: 1.5rem;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-secondary);
        cursor: pointer;
    }
    .icon-btn:hover {
        border-color: var(--danger-ink);
        color: var(--danger-ink);
    }
    .icon-btn:focus-visible {
        outline: 2px solid var(--focus-ring-color);
    }
    .empty {
        margin: 0;
        padding: var(--space-3);
        border: 1px dashed var(--border-color);
        border-radius: var(--radius-sm);
        color: var(--text-secondary);
        font-size: var(--text-xs);
        text-align: center;
    }
</style>
