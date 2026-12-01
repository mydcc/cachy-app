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
  FEAT-0747 — one Manage row.

  The row answers the question the old one could not: what is this alarm? A
  type, the symbol, the rule's own name, a plain-language sentence, a status
  with text, and the lifecycle at a glance. The `<details>` block keeps
  FEAT-0543's full configuration one click away and repeats the full sentence
  there so complex conditions remain readable without the table truncation.

  Presentational only: every action is a callback, so the row has no opinion
  about the store and the tab keeps the toasts and the version bumps.
-->
<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import type { TranslationKey } from "../../../locales/schema";
    import {
        EVALUATION_KEYS,
        FREQUENCY_KEYS,
        channelsLabel,
    } from "../../../lib/alerts/lifecycleLabels";
    import { isSilentSet } from "../../../lib/alerts/effectiveChannels";
    import { ruleEffectiveChannels } from "../../../stores/alertDelivery";
    import type { ManageRow } from "./manageView";
    import { KIND_KEYS, STATUS_KEYS } from "./manageView";

    let {
        row,
        broken,
        derivedBots,
        suspendedReason,
        dateFormatter,
        selected = false,
        onToggle,
        onSelect,
        onEdit,
        onDuplicate,
        onDelete,
        onTest,
    }: {
        row: ManageRow;
        broken?: { reason: string } | undefined;
        /** FEAT-0847 — names of the bots derived from this alarm as it stands now. */
        derivedBots?: readonly string[];
        suspendedReason?: string | null;
        /** FEAT-0848 — this row's rule is the one the desk's inspector shows. */
        selected?: boolean;
        dateFormatter: Intl.DateTimeFormat;
        onToggle: (row: ManageRow) => void;
        /** FEAT-0848 — show this row in the inspector beside the list. */
        onSelect: (id: string) => void;
        onEdit: (id: string) => void;
        onDuplicate: (row: ManageRow) => void;
        onDelete: (id: string) => void;
        onTest: (row: ManageRow) => void;
    } = $props();

    /**
     * FEAT-0848 — clicking anywhere on a row opens it in the inspector, as a
     * master–detail list is read. Controls keep their own press: the row
     * handler bows out whenever the click started on one, or Delete would
     * select an alarm on its way to asking a question.
     */
    function selectRow(event: MouseEvent) {
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, select, textarea, summary, details")) return;
        onSelect(row.id);
    }

    /**
     * A translated option label, falling back to the stored value.
     *
     * A rule arrives from `JSON.parse` without validation. An unknown enum
     * value must not become an empty label (or a missing-message warning on
     * every render) — the raw value tells the trader what is stored.
     */
    function optionLabel(
        map: Record<string, TranslationKey | undefined>,
        value: string,
    ): string {
        const key = map[value];
        return key ? $_(key) : value;
    }

    let kindLabel = $derived($_(KIND_KEYS[row.kind]));
    let statusLabel = $derived($_(STATUS_KEYS[row.status]));
    let evaluationLabel = $derived(optionLabel(EVALUATION_KEYS, row.evaluation));
    let frequencyLabel = $derived(optionLabel(FREQUENCY_KEYS, row.frequency));
    let validUntil = $derived(
        row.validUntilMs === null ? "" : dateFormatter.format(new Date(row.validUntilMs)),
    );
    let lastFired = $derived(
        row.lastFiredAtMs === null ? "" : dateFormatter.format(new Date(row.lastFiredAtMs)),
    );

    /*
      FEAT-0748 — the channels the policy and the external switches allow, not
      the raw ticks. Browser permission and the sound lock are not knowable
      here; `notify()` degrades those at delivery time (BUG-0750).
      The policy and the device decide the rest, and naming the result is the
      only way a trader can tell an alarm they will hear from one they will not.
    */
    let effective = $derived(ruleEffectiveChannels(row.rule));
    let channels = $derived(channelsLabel(effective, $_));
    let silent = $derived(isSilentSet(effective));

    /*
      A repeating rule can fire many times; the count is text, not colour, and
      it survives a reload because it is read from `fired_count` (BUG-0754).
    */
    let firedTimes = $derived(
        row.firedCount > 0 && row.status !== "fired"
            ? $_("dashboard.alerts.manageList.firedTimes", { values: { count: row.firedCount } })
            : "",
    );

    /*
      Deleting is the one row action nothing can undo, and its button sits a
      few pixels from Edit. It asks first, the way the grid stop does
      (BotsTab): the question gets focus, never the delete button, so an Enter
      meant for the row cannot remove an armed alarm unread.
    */
    let confirmingDelete = $state(false);
    let confirmElement: HTMLElement | null = $state(null);
    let deleteButton: HTMLButtonElement | null = null;

    function requestDelete() {
        confirmingDelete = true;
    }

    // The question takes focus the moment it exists. No listener is
    // registered, so there is nothing to clean up.
    $effect(() => {
        confirmElement?.focus();
    });

    function cancelDelete() {
        confirmingDelete = false;
        // Back to where the question came from, not to the top of the page.
        deleteButton?.focus();
    }

    function confirmDelete() {
        confirmingDelete = false;
        onDelete(row.id);
    }

    function onConfirmKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape") return;
        // Escape answers the question; it must not also close the window.
        event.preventDefault();
        event.stopPropagation();
        cancelDelete();
    }
</script>

<tr
    class="alert-item"
    class:selected
    class:spent-item={row.status === "fired"}
    aria-current={selected ? "true" : undefined}
    data-testid={`alert-row-${row.id}`}
    onclick={selectRow}
>
    <th scope="row">
        <span class="kind-chip">{kindLabel}</span>
        <!--
          The name is the row's one selection control: a click here, or
          anywhere else on the row, shows the alarm in the inspector beside
          the list (FEAT-0848). A button rather than a bare span so the same
          press exists for the keyboard.
        -->
        <button
            type="button"
            class="rule-name row-select"
            data-testid={`alert-select-${row.id}`}
            data-inspector-row={row.id}
            aria-current={selected ? "true" : undefined}
            title={$_("dashboard.alerts.manageList.openInInspector")}
            onclick={() => onSelect(row.id)}
        >
            {row.rule.name || row.symbol}
        </button>
        {#if derivedBots && derivedBots.length > 0}
            <span class="lineage-line" data-testid={`alert-lineage-${row.id}`}>
                {$_("dashboard.alerts.manageList.derivedBots", {
                    values: { names: derivedBots.join(", ") },
                })}
            </span>
        {/if}
    </th>
    <td class="control-table-mono"><strong>{row.symbol}</strong></td>
    <td>
        <div class="status-stack">
            <span class="status-badge status-{row.status}">{statusLabel}</span>
            {#if row.hasVeto}
                <span class="kind-chip veto-chip" data-testid="veto-badge">
                    {$_("dashboard.alerts.manageList.vetoBadge")}
                </span>
            {/if}
            {#if firedTimes}
                <span class="fired-count">{firedTimes}</span>
            {/if}
            {#if row.status === "suspended"}
                <span
                    class="suspended-badge"
                    title={suspendedReason ?? $_("dashboard.alerts.suspendedHint")}
                >
                    {$_("dashboard.alerts.suspended")}
                </span>
                {#if suspendedReason}
                    <span class="suspended-reason">{suspendedReason}</span>
                {/if}
            {:else if broken}
                <span class="broken-badge" title={broken.reason}>
                    {$_("dashboard.alerts.brokenRule.badge")}
                </span>
            {/if}
        </div>
    </td>
    <td
        class="control-table-condition sentence"
        title={row.sentence ?? ""}
        data-testid={`alert-condition-${row.id}`}
    >
        {row.sentence ?? "—"}
    </td>
    <td class="control-table-muted">
        <span>{row.timeframe || "—"}</span>
        <span class="meta-divider">·</span>
        <span>{evaluationLabel}</span>
        <span class="meta-divider">·</span>
        <span>{frequencyLabel}</span>
    </td>
    <td class="control-table-muted">
        {#if lastFired}
            <span>{lastFired}</span>
        {:else}
            <span>—</span>
        {/if}
        {#if validUntil}
            <span class="valid-until">
                {$_("dashboard.alerts.manageList.validUntil", { values: { date: validUntil } })}
            </span>
        {/if}
    </td>
    <td class="control-table-muted row-channels">
        {silent
            ? $_("dashboard.alerts.panel.lifecycle.effectiveNone")
            : channels}
    </td>
    <td>
        <div class="control-table-actions row-actions">
            {#if row.enabled || row.status !== "fired"}
                <button
                    type="button"
                    class="row-icon-button pause-btn"
                    aria-label={row.enabled
                        ? $_("dashboard.alerts.pauseAlert")
                        : $_("dashboard.alerts.resumeAlert")}
                    title={row.enabled
                        ? $_("dashboard.alerts.pauseAlert")
                        : $_("dashboard.alerts.resumeAlert")}
                    onclick={() => onToggle(row)}
                >
                    {row.enabled ? "⏸" : "▶"}
                </button>
            {/if}
            <button
                type="button"
                class="row-icon-button row-text-button test-btn"
                title={$_("dashboard.alerts.panel.lifecycle.sendTest")}
                disabled={silent}
                onclick={() => onTest(row)}
            >
                <!-- Words, not a tick: a tick reads as "confirm" or "active". -->
                {$_("dashboard.alerts.panel.lifecycle.sendTest")}
            </button>
            <button
                type="button"
                class="row-icon-button duplicate-btn"
                aria-label={$_("dashboard.alerts.duplicateAlert")}
                title={$_("dashboard.alerts.duplicateAlert")}
                onclick={() => onDuplicate(row)}
            >
                ⧉
            </button>
            <button
                type="button"
                class="row-icon-button edit-btn"
                aria-label={$_("dashboard.alerts.editAlert")}
                title={$_("dashboard.alerts.editAlert")}
                onclick={() => onEdit(row.id)}
            >
                ✎
            </button>
            <button
                type="button"
                class="row-icon-button danger delete-btn"
                aria-label={$_("dashboard.alerts.deleteAlert")}
                title={$_("dashboard.alerts.deleteAlert")}
                aria-expanded={confirmingDelete}
                bind:this={deleteButton}
                onclick={requestDelete}
            >
                ×
            </button>
        </div>
    </td>
</tr>
{#if confirmingDelete}
<tr class="confirm-row">
    <td colspan="8">
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <div
            class="inline-confirm"
            role="alert"
            tabindex="-1"
            bind:this={confirmElement}
            onkeydown={onConfirmKeydown}
            data-testid={`alert-delete-confirm-${row.id}`}
        >
            <span>
                {$_("dashboard.alerts.deleteConfirm", {
                    values: { name: row.rule.name || row.symbol },
                })}
            </span>
            <button type="button" class="confirm-btn danger" onclick={confirmDelete}>
                {$_("common.delete")}
            </button>
            <button type="button" class="confirm-btn" onclick={cancelDelete}>
                {$_("common.cancel")}
            </button>
        </div>
    </td>
</tr>
{/if}
{#if row.sentence !== null}
<tr class="details-row">
    <td colspan="8">
        <details class="row-details" data-testid={`alert-details-${row.id}`}>
            <summary aria-label={`${row.symbol}: ${$_("dashboard.alerts.configuration")}`}>
                {$_("dashboard.alerts.configuration")}
            </summary>
            {#if row.sentence}
                <p class="condition-full" data-testid={`alert-condition-full-${row.id}`}>
                    {row.sentence}
                </p>
            {/if}
            <dl class="detail-grid">
                {#if row.timeframe}
                    <dt>{$_("dashboard.alerts.panel.timeframe")}</dt>
                    <dd>{row.timeframe}</dd>
                {/if}
                <dt>{$_("dashboard.alerts.panel.evaluationMode")}</dt>
                <dd>{evaluationLabel}</dd>
                <dt>{$_("dashboard.alerts.panel.lifecycle.frequency")}</dt>
                <dd>{frequencyLabel}</dd>
                {#if validUntil}
                    <dt>{$_("dashboard.alerts.panel.lifecycle.validUntil")}</dt>
                    <dd>{validUntil}</dd>
                {/if}
                <dt>{$_("common.channels")}</dt>
                <dd>{silent ? $_("dashboard.alerts.panel.lifecycle.effectiveNone") : channels}</dd>
                {#if row.note}
                    <dt>{$_("dashboard.alerts.panel.lifecycle.note")}</dt>
                    <dd>{row.note}</dd>
                {/if}
            </dl>
        </details>
    </td>
</tr>
{/if}

<style>
    .spent-item th,
    .spent-item td {
        opacity: 0.72;
    }

    .kind-chip,
    .status-badge,
    .broken-badge {
        display: inline-flex;
        align-items: center;
        min-block-size: 1.25rem;
        padding: 0 var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        font-size: 0.62rem;
        font-weight: 650;
        letter-spacing: 0.04em;
        text-transform: uppercase;
    }

    .lineage-line {
        display: block;
        color: var(--text-secondary);
        font-size: 0.68rem;
        font-weight: 400;
    }

    .kind-chip {
        color: var(--text-secondary);
    }

    .veto-chip {
        border-color: var(--warning-color);
        color: var(--warning-color);
    }

    .rule-name {
        color: var(--text-primary);
        font-size: 0.78rem;
        font-weight: 600;
    }

    /* A bare button: the row's name selects, it does not look like a control. */
    .row-select {
        padding: 0;
        border: none;
        background: none;
        text-align: start;
        cursor: pointer;
        font: inherit;
        font-size: 0.78rem;
        font-weight: 600;
    }

    .row-select:hover,
    .row-select:focus-visible {
        text-decoration: underline;
    }

    .row-select:focus-visible {
        outline: 2px solid var(--accent-color);
        outline-offset: 1px;
    }

    /* The one row the desk's inspector is showing (FEAT-0848). */
    .alert-item.selected th,
    .alert-item.selected td {
        background: var(--bg-tertiary, var(--bg-secondary));
    }

    .status-stack {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: var(--space-1);
    }

    .status-badge {
        background: var(--bg-tertiary, var(--bg-secondary));
    }

    .status-armed {
        color: var(--accent-color);
    }

    .status-expired {
        color: var(--text-secondary);
    }

    .status-suspended {
        color: var(--warning-color, var(--text-secondary));
    }

    .status-fired {
        color: var(--success-color);
    }

    .fired-count,
    .suspended-reason,
    .valid-until {
        display: block;
        color: var(--text-secondary);
        font-size: 0.68rem;
    }

    .broken-badge {
        color: var(--danger-color);
    }

    .suspended-badge {
        color: var(--warning-color, var(--text-secondary));
        font-size: 0.68rem;
    }

    .meta-divider {
        margin-inline: var(--space-1);
        color: var(--border-color);
    }

    .row-icon-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-inline-size: 1.5rem;
        min-block-size: 1.5rem;
        padding: 0;
        border: none;
        background: transparent;
        color: var(--text-secondary);
        cursor: pointer;
        font-size: 0.9rem;
    }

    .row-icon-button:hover {
        color: var(--accent-color);
    }

    /* Borderless and unpadded, these had no visible focus of their own. */
    .row-icon-button:focus-visible {
        outline: 2px solid var(--accent-color);
        outline-offset: 1px;
        border-radius: var(--radius-sm);
    }

    .row-text-button {
        padding-inline: var(--space-1);
        font-size: 0.72rem;
    }

    .row-icon-button.danger:hover {
        color: var(--danger-color);
    }

    .row-icon-button:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }

    .details-row td,
    .confirm-row td {
        padding-block: var(--space-1);
    }

    .confirm-row td {
        white-space: normal;
    }

    .inline-confirm {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
        padding: var(--space-2);
        border: 1px solid var(--warning-color);
        border-radius: var(--radius-sm);
        color: var(--warning-color);
        font-size: 0.75rem;
    }

    .confirm-btn {
        padding: var(--space-1) var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-primary);
        cursor: pointer;
        font-size: 0.75rem;
    }

    .confirm-btn.danger {
        border-color: var(--danger-color);
        color: var(--danger-color);
    }

    .details-row summary {
        color: var(--text-secondary);
        cursor: pointer;
        font-size: 0.72rem;
    }

    .condition-full {
        margin: var(--space-2) 0 0;
        color: var(--text-primary);
        font-size: 0.75rem;
        white-space: normal;
        overflow-wrap: anywhere;
    }

    .detail-grid {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: var(--space-1) var(--space-3);
        margin: var(--space-2) 0 0;
        font-size: 0.75rem;
    }

    .detail-grid dt {
        color: var(--text-secondary);
    }

    .detail-grid dd {
        margin: 0;
        color: var(--text-primary);
        overflow-wrap: anywhere;
    }
</style>
