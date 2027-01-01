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
  FEAT-0747 — search, filters and sorting of the desk, after the journal's
  toolbar. Search and sort apply to alarms, bots and grids; the filters name
  alarm properties, so they are offered only where alarms are listed. The
  model keeps arrays; this bar picks at most one value per group.
-->
<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import { EVALUATION_KEYS } from "../../../lib/alerts/lifecycleLabels";
    import type { EvaluationMode } from "../../../lib/rules/types";
    import SelectDropdown, { type SelectDropdownOption } from "../../shared/SelectDropdown.svelte";
    import {
        KIND_KEYS,
        KIND_OPTIONS,
        NO_FILTERS,
        STATUS_KEYS,
        STATUS_OPTIONS,
        type ManageFilters,
        type ManageSort,
    } from "./manageView";

    let {
        query = $bindable(""),
        filters = $bindable(NO_FILTERS),
        sort = $bindable<ManageSort>("symbol"),
        timeframes,
        filterable = true,
    }: {
        query?: string;
        filters?: ManageFilters;
        sort?: ManageSort;
        timeframes: readonly string[];
        filterable?: boolean;
    } = $props();

    const EVALUATION_OPTIONS: readonly EvaluationMode[] = ["close", "intrabar"];
    const instanceId = $props.id();

    let open = $state(false);
    let anchor: HTMLDivElement | undefined = $state();
    let trigger: HTMLButtonElement | undefined = $state();

    let all = $derived({ value: "", label: $_("dashboard.alerts.manageList.filterAny") });

    let fields = $derived(
        [
            {
                key: "status" as const,
                label: $_("dashboard.alerts.manageList.filterStatus"),
                options: STATUS_OPTIONS.map((value) => ({ value, label: $_(STATUS_KEYS[value]) })),
            },
            {
                key: "kind" as const,
                label: $_("dashboard.alerts.manageList.filterKind"),
                options: KIND_OPTIONS.map((value) => ({ value, label: $_(KIND_KEYS[value]) })),
            },
            {
                key: "timeframe" as const,
                label: $_("dashboard.alerts.manageList.filterTimeframe"),
                options: timeframes.map((value) => ({ value, label: value })),
            },
            {
                key: "evaluation" as const,
                label: $_("dashboard.alerts.manageList.filterEvaluation"),
                options: EVALUATION_OPTIONS.map((value) => ({ value, label: $_(EVALUATION_KEYS[value]) })),
            },
        ].filter((field) => field.key !== "timeframe" || field.options.length > 1),
    );

    let sortOptions = $derived<SelectDropdownOption[]>([
        { value: "symbol", label: $_("dashboard.alerts.manageList.sortSymbol") },
        { value: "last-fired", label: $_("dashboard.alerts.manageList.sortLastFired") },
        { value: "expiry", label: $_("dashboard.alerts.manageList.sortExpiry") },
    ]);

    let activeCount = $derived(
        [filters.status, filters.kind, filters.timeframe, filters.evaluation].filter((v) => v.length > 0).length,
    );

    function pick(key: keyof ManageFilters, value: string) {
        filters = { ...filters, [key]: value === "" ? [] : [value] };
    }

    function reset() {
        filters = NO_FILTERS;
        query = "";
    }

    /** Escape empties the search first; only an empty field passes it on. */
    function onSearchKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape" || event.isComposing || !query) return;
        event.preventDefault();
        event.stopPropagation();
        query = "";
    }

    /** Escape closes an open list first, then the panel, never the desk. */
    function onPanelKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        if (event.defaultPrevented) return;
        event.preventDefault();
        open = false;
        trigger?.focus();
    }

    /*
      Focus leaving the panel closes it. Without this, tabbing to the search
      field left the panel open and the next Escape closed the desk instead.
      A null target (click on inert panel space) is not a leave.
    */
    function onPanelFocusout(event: FocusEvent) {
        const next = event.relatedTarget as Node | null;
        if (!open || !next || (anchor && anchor.contains(next))) return;
        open = false;
    }

    $effect(() => {
        if (!open) return;
        const outside = (event: PointerEvent) => {
            if (anchor && !anchor.contains(event.target as Node)) open = false;
        };
        document.addEventListener("pointerdown", outside);
        return () => document.removeEventListener("pointerdown", outside);
    });

    /* The panel cannot stay open over a section that has no filters. */
    $effect(() => {
        if (!filterable) open = false;
    });
</script>

<div class="manage-filters">
    <input
        class="search"
        type="search"
        data-testid="desk-search-input"
        bind:value={query}
        onkeydown={onSearchKeydown}
        aria-label={$_("dashboard.alerts.manageList.searchLabel")}
        placeholder={$_("dashboard.alerts.manageList.searchPlaceholder")}
        autocomplete="off"
    />

    {#if filterable}
        <div
            class="anchor"
            bind:this={anchor}
            onkeydown={onPanelKeydown}
            onfocusout={onPanelFocusout}
            role="presentation"
        >
            <button
                bind:this={trigger}
                type="button"
                class="trigger"
                class:active={activeCount > 0}
                data-testid="desk-filter-toggle"
                aria-expanded={open}
                aria-controls="desk-filter-{instanceId}"
                onclick={() => (open = !open)}
            >
                {$_("dashboard.alerts.manageList.filter")}
                {#if activeCount > 0}<span data-testid="desk-filter-count">({activeCount})</span>{/if}
                <span aria-hidden="true">▾</span>
            </button>
            {#if open}
                <div class="panel" id="desk-filter-{instanceId}" data-testid="desk-filter-panel">
                    {#each fields as field (field.key)}
                        <div class="field">
                            <span class="field-label">{field.label}</span>
                            <SelectDropdown
                                id="desk-filter-{field.key}-{instanceId}"
                                testId="desk-filter-{field.key}"
                                label={field.label}
                                value={filters[field.key][0] ?? ""}
                                options={[all, ...field.options]}
                                onSelect={(value) => pick(field.key, value)}
                            />
                        </div>
                    {/each}
                </div>
            {/if}
        </div>
    {/if}

    <!-- Bots and grids are ordered by symbol; the alarm orderings would lie there. -->
    {#if filterable}
        <div class="sort">
            <SelectDropdown
                id="desk-sort-{instanceId}"
                testId="desk-sort"
                label={$_("dashboard.alerts.manageList.sort")}
                value={sort}
                options={sortOptions}
                onSelect={(value) => (sort = value as ManageSort)}
            />
        </div>
    {/if}

    {#if query.trim() !== "" || activeCount > 0}
        <button type="button" class="trigger clear" onclick={reset}>
            {$_("dashboard.alerts.manageList.clearFilters")}
        </button>
    {/if}
</div>

<style>
    .manage-filters {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-2);
        flex-shrink: 0;
        /* FEAT-0990 — the alarm filters and sort are not offered for bots and
           grids, but the bar keeps the height they take there, so the list
           below does not jump when the desk tab changes. */
        min-block-size: 2.625rem;
    }
    .search {
        flex: 1 1 12rem;
        min-width: 8rem;
        padding: var(--space-1) var(--space-2);
        background: var(--bg-secondary);
        color: var(--text-primary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        font-size: 0.8rem;
    }
    .anchor {
        position: relative;
    }
    .trigger {
        padding: var(--space-1) var(--space-3);
        background: var(--bg-secondary);
        color: var(--text-secondary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        font-size: 0.78rem;
        cursor: pointer;
        white-space: nowrap;
    }
    .trigger.active {
        border-color: var(--accent-ink);
        color: var(--text-primary);
    }
    .panel {
        position: absolute;
        inset-block-start: calc(100% + var(--space-1));
        inset-inline-end: 0;
        z-index: 20;
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        inline-size: 14rem;
        padding: var(--space-3);
        background: var(--bg-secondary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
    }
    .field {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
    }
    .field-label {
        color: var(--text-secondary);
        font-size: var(--type-2xs);
        text-transform: uppercase;
        letter-spacing: 0.04em;
    }
    .sort {
        inline-size: 11rem;
    }
</style>
