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

<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import { icons } from "../../../lib/constants";
    import Toggle from "../Toggle.svelte";
    import Button from "../Button.svelte";
    import SelectDropdown, { type SelectDropdownOption } from "../SelectDropdown.svelte";
    interface Props {
        searchQuery?: string;
        filterStatus?: string;
        filterDateStart?: string;
        filterDateEnd?: string;
        selectedTag?: string;
        availableTags?: string[];
        symbolFilter?: string;
        availableSymbols?: string[];
        /**
         * FEAT-0812 — which population the table shows. A trade with no
         * origin at all predates attribution and belongs to neither side,
         * so it appears under "all trades" and nowhere else.
         */
        originFilter?: "all" | "bots" | "manual";
        /** The one bot the table is narrowed to, "" for none. */
        botFilter?: string;
        /** Bots that have traded, as id and display label. */
        botOptions?: Array<{ id: string; label: string }>;
        /**
         * FEAT-0812 — the bot the trader just picked. `botFilter` is bindable
         * and carries the value; this reports the act, which the journal needs
         * in order to widen its live/paper mode for that bot.
         */
        onBotChange?: (botId: string) => void;
        groupBySymbol?: boolean;
        tradeMode?: "live" | "paper" | "all";
        liveCount?: number;
        paperCount?: number;
        totalTrades?: number;
        filteredCount?: number;
        ontoggleSettings?: () => void;
        actions?: import("svelte").Snippet;
    }

    let {
        searchQuery = $bindable(""),
        filterStatus = $bindable("all"),
        filterDateStart = $bindable(""),
        filterDateEnd = $bindable(""),
        selectedTag = $bindable(""),
        availableTags = [],
        symbolFilter = $bindable(""),
        availableSymbols = [],
        originFilter = $bindable("all"),
        botFilter = $bindable(""),
        botOptions = [],
        onBotChange,
        groupBySymbol = $bindable(false),
        tradeMode = $bindable("live"),
        liveCount = 0,
        paperCount = 0,
        totalTrades = 0,
        filteredCount = 0,
        ontoggleSettings,
        actions,
    }: Props = $props();

    function toggleSettings() {
        ontoggleSettings?.();
    }

    type QuickDateRange = "today" | "week" | "month" | "30days" | "ytd" | "all";

    function getQuickDateBounds(
        range: QuickDateRange,
        now = new Date(),
    ): { start: string; end: string } {
        const formatDate = (d: Date) => d.toISOString().split("T")[0];

        if (range === "all") {
            return { start: "", end: "" };
        }
        if (range === "today") {
            const todayStr = formatDate(now);
            return { start: todayStr, end: todayStr };
        }
        if (range === "week") {
            const firstDay = new Date(now);
            const day = now.getDay() || 7;
            firstDay.setDate(now.getDate() - day + 1);
            return { start: formatDate(firstDay), end: formatDate(now) };
        }
        if (range === "month") {
            const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
            return { start: formatDate(firstDay), end: formatDate(now) };
        }
        if (range === "30days") {
            const past30 = new Date(now);
            past30.setDate(now.getDate() - 30);
            return { start: formatDate(past30), end: formatDate(now) };
        }
        const firstOfYear = new Date(now.getFullYear(), 0, 1);
        return { start: formatDate(firstOfYear), end: formatDate(now) };
    }

    function setQuickDate(range: QuickDateRange) {
        const bounds = getQuickDateBounds(range);
        filterDateStart = bounds.start;
        filterDateEnd = bounds.end;
    }

    let activeQuickRange = $derived.by<QuickDateRange | null>(() => {
        if (!filterDateStart && !filterDateEnd) return "all";
        const now = new Date();
        for (const r of ["today", "week", "month", "30days", "ytd"] as const) {
            const bounds = getQuickDateBounds(r, now);
            if (filterDateStart === bounds.start && filterDateEnd === bounds.end) {
                return r;
            }
        }
        return null;
    });

    let symbolOptions = $derived<SelectDropdownOption[]>([
        { value: "", label: $_("journal.filters.allSymbols") },
        ...availableSymbols.map((s) => ({ value: s, label: s })),
    ]);

    let originOptions = $derived<SelectDropdownOption[]>([
        { value: "all", label: $_("journal.bots.allOrigins") },
        { value: "bots", label: $_("journal.bots.botsOnly") },
        { value: "manual", label: $_("journal.bots.manualOnly") },
    ]);

    let botSelectOptions = $derived<SelectDropdownOption[]>([
        { value: "", label: $_("journal.bots.allBots") },
        ...botOptions.map((b) => ({ value: b.id, label: b.label })),
    ]);

    let statusOptions = $derived<SelectDropdownOption[]>([
        { value: "all", label: $_("journal.filterAll") },
        { value: "Open", label: $_("journal.filterOpen") },
        { value: "Won", label: $_("journal.filterWon") },
        { value: "Lost", label: $_("journal.filterLost") },
    ]);

    let tagOptions = $derived<SelectDropdownOption[]>([
        { value: "", label: $_("journal.filters.filterTags") },
        ...availableTags.map((t) => ({ value: t, label: `#${t}` })),
    ]);

    function resetFilters() {
        searchQuery = "";
        filterStatus = "all";
        filterDateStart = "";
        filterDateEnd = "";
        selectedTag = "";
        symbolFilter = "";
        originFilter = "all";
        botFilter = "";
    }

    let hasActiveFilters = $derived(
        Boolean(searchQuery) ||
        filterStatus !== "all" ||
        Boolean(filterDateStart) ||
        Boolean(filterDateEnd) ||
        Boolean(selectedTag) ||
        Boolean(symbolFilter) ||
        originFilter !== "all" ||
        Boolean(botFilter)
    );

    /**
     * Narrowing to one bot is a statement about origin, so the two controls
     * cannot be left disagreeing: picking a bot means "bots only", and
     * leaving "bots only" drops the bot.
     */
    function selectOrigin(next: "all" | "bots" | "manual") {
        originFilter = next;
        if (next !== "bots") botFilter = "";
    }

    function selectBot(next: string) {
        botFilter = next;
        if (next !== "") originFilter = "bots";
        // FEAT-0812 — the binding carries the value, this carries the choice:
        // the journal has to widen its live/paper mode for the picked bot, and
        // a `bind:` gives it no moment to do that (Devin review).
        onBotChange?.(next);
    }
</script>

<div class="journal-filters space-y-2.5">
    <!-- Row 1: Primary Select & Search Controls -->
    <div class="filter-controls">
        <!-- Symbol Filter Dropdown (symbols present in the journal) -->
        <div class="filter-field">
            <label for="journal-filter-symbol" class="filter-label">
                {$_("journal.symbol")}
            </label>
            <SelectDropdown
                id="journal-filter-symbol"
                testId="symbol-filter"
                label={$_("journal.symbol")}
                value={symbolFilter}
                options={symbolOptions}
                onSelect={(v) => (symbolFilter = v)}
            />
        </div>

        <!-- FEAT-0812: who made the trade — everyone, the bots, or the trader -->
        <div class="filter-field">
            <label for="journal-filter-origin" class="filter-label">
                {$_("journal.bots.origin")}
            </label>
            <SelectDropdown
                id="journal-filter-origin"
                testId="origin-filter"
                label={$_("journal.bots.origin")}
                value={originFilter}
                options={originOptions}
                onSelect={(v) =>
                    selectOrigin(v as "all" | "bots" | "manual")}
            />
        </div>

        {#if botOptions.length > 0}
            <div class="filter-field">
                <label for="journal-filter-bot" class="filter-label">
                    {$_("journal.filters.botLabel")}
                </label>
                <SelectDropdown
                    id="journal-filter-bot"
                    testId="bot-filter"
                    label={$_("journal.bots.allBots")}
                    value={botFilter}
                    options={botSelectOptions}
                    onSelect={(v) => selectBot(v)}
                />
            </div>
        {/if}

        <!-- Status Filter -->
        <div class="filter-field">
            <label for="journal-filter-status" class="filter-label">
                {$_("journal.status")}
            </label>
            <SelectDropdown
                id="journal-filter-status"
                testId="status-filter"
                label={$_("journal.status")}
                value={filterStatus}
                options={statusOptions}
                onSelect={(v) => (filterStatus = v)}
            />
        </div>

        <!-- Tag Filter if tags exist -->
        {#if availableTags.length > 0}
            <div class="filter-field tag-group">
                <label for="journal-filter-tag" class="filter-label">
                    {$_("journal.filters.tagLabel")}
                </label>
                <SelectDropdown
                    id="journal-filter-tag"
                    testId="tag-filter"
                    label={$_("journal.filters.filterTags")}
                    value={selectedTag}
                    options={tagOptions}
                    onSelect={(v) => (selectedTag = v)}
                />
            </div>
        {/if}

        <!-- Free-text search across notes and tags -->
        <div class="filter-field search-group">
            <label for="journal-filter-search" class="filter-label">
                {$_("journal.filters.searchLabel")}
            </label>
            <input
                id="journal-filter-search"
                type="text"
                bind:value={searchQuery}
                placeholder={$_("journal.filters.searchNotesTags")}
                class="filter-input"
                aria-label={$_("journal.filters.searchNotesTags")}
            />
        </div>
    </div>

    <!-- Row 2: Cohesive Date Range & Quick Presets -->
    <div
        class="date-bar flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--border-color)]"
        data-testid="date-range-bar"
    >
        <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span class="filter-label shrink-0">{$_("journal.filters.dateRangeLabel")}</span>
            <div class="date-range">
                <input
                    id="journal-filter-date-start"
                    type="date"
                    bind:value={filterDateStart}
                    class="filter-input date-input"
                    aria-label={$_("journal.labels.from")}
                />
                <span class="date-separator" aria-hidden="true">→</span>
                <input
                    id="journal-filter-date-end"
                    type="date"
                    bind:value={filterDateEnd}
                    class="filter-input date-input"
                    aria-label={$_("journal.labels.to")}
                />
            </div>
        </div>

        <div class="quick-dates" role="group" aria-label={$_("journal.filters.dateRangeLabel")}>
            {#each [
                { key: "today", label: $_("journal.filters.quickToday") },
                { key: "week", label: $_("journal.filters.quickWeek") },
                { key: "month", label: $_("journal.filters.quickMonth") },
                { key: "30days", label: $_("journal.filters.quick30Days") },
                { key: "ytd", label: $_("journal.filters.quickYtd") },
                { key: "all", label: $_("journal.filters.quickAll") },
            ] as preset (preset.key)}
                <button
                    type="button"
                    aria-pressed={activeQuickRange === preset.key}
                    data-testid="quick-date-{preset.key}"
                    class="px-2 py-1 rounded text-xs font-medium whitespace-nowrap transition-colors cursor-pointer border {activeQuickRange === preset.key
                        ? 'bg-[var(--btn-accent-bg)] text-[var(--btn-accent-text)] border-[var(--accent-color)]'
                        : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] border-[var(--border-color)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-primary)]'}"
                    onclick={() => setQuickDate(preset.key as QuickDateRange)}
                >
                    {preset.label}
                </button>
            {/each}

            {#if hasActiveFilters}
                <Button
                    variant="outline"
                    size="xs"
                    extraClasses="flex-none whitespace-nowrap ml-1"
                    onClick={resetFilters}
                >
                    ✕ {$_("journal.filters.reset")}
                </Button>
            {/if}
        </div>
    </div>

    <!-- Row 3: Trade Mode, Pivot, Actions, Settings & Count -->
    <div class="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--border-color)] text-xs">
        <div class="filter-actions">
            <!-- 3-Way Mode Segmented Control: Live / Paper / All -->
            <div class="mode-segmented inline-flex p-0.5 rounded-lg border border-[var(--input-border-color)] bg-[var(--bg-secondary)] text-xs font-bold shadow-xs">
                <!-- FEAT-0613 escape: segmented trade-mode control (class:active) — the primitive has no selected state -->
                <button
                    type="button"
                    class="px-2.5 py-1 rounded-md transition-all flex items-center gap-1.5 cursor-pointer"
                    class:bg-[var(--bg-tertiary)]={tradeMode === 'live'}
                    class:text-[var(--success-color)]={tradeMode === 'live'}
                    class:shadow-xs={tradeMode === 'live'}
                    onclick={() => (tradeMode = 'live')}
                >
                    <span class="w-2 h-2 rounded-full bg-[var(--success-color)] inline-block"></span>
                    <span>{$_("journal.tradeMode.live")}</span>
                    <span class="text-[10px] text-[var(--text-secondary)] font-normal font-mono">({liveCount})</span>
                </button>
                <!-- FEAT-0613 escape: segmented trade-mode control (class:active) — the primitive has no selected state -->
                <button
                    type="button"
                    class="px-2.5 py-1 rounded-md transition-all flex items-center gap-1.5 cursor-pointer"
                    class:bg-[var(--bg-tertiary)]={tradeMode === 'paper'}
                    class:text-[var(--accent-color)]={tradeMode === 'paper'}
                    class:shadow-xs={tradeMode === 'paper'}
                    onclick={() => (tradeMode = 'paper')}
                >
                    <span class="w-2 h-2 rounded-full bg-[var(--accent-color)] inline-block"></span>
                    <span>{$_("journal.tradeMode.paper")}</span>
                    <span class="text-[10px] text-[var(--text-secondary)] font-normal font-mono">({paperCount})</span>
                </button>
                <!-- FEAT-0613 escape: segmented trade-mode control (class:active) — the primitive has no selected state -->
                <button
                    type="button"
                    class="px-2.5 py-1 rounded-md transition-all flex items-center gap-1.5 cursor-pointer"
                    class:bg-[var(--bg-tertiary)]={tradeMode === 'all'}
                    class:text-[var(--text-primary)]={tradeMode === 'all'}
                    class:shadow-xs={tradeMode === 'all'}
                    onclick={() => (tradeMode = 'all')}
                >
                    <span class="inline-flex items-center w-3.5 h-3.5" aria-hidden="true">{@html icons.exchange}</span>
                    <span>{$_("journal.tradeMode.all")}</span>
                </button>
            </div>

            <!-- Trailing controls, kept on one line: Pivot Mode, Sync, Settings -->
            <div class="action-group">
                <div class="pivot-toggle">
                    <Toggle bind:checked={groupBySymbol} />
                    <span class="toggle-text">{$_("journal.labels.pivotMode")}</span>
                </div>

                <div class="action-group-end">
                    {#if actions}
                        {@render actions()}
                    {/if}

                    <Button
                        variant="outline"
                        size="sm"
                        extraClasses=""
                        onClick={toggleSettings}
                        title={$_("journal.labels.tableSettings")}
                        ariaLabel={$_("journal.labels.tableSettings")}
                    >
                        {@html icons.settings}
                    </Button>
                </div>
            </div>
        </div>

        <div class="flex items-center gap-2 text-[var(--text-secondary)] font-medium ml-auto">
            {#if filteredCount < totalTrades}
                <span class="trade-count font-mono">
                    {filteredCount}/{totalTrades} {$_("journal.trades")}
                </span>
            {:else}
                <span class="trade-count font-mono">
                    {totalTrades} {$_("journal.trades")}
                </span>
            {/if}
        </div>
    </div>
</div>

<style>
    .journal-filters {
        background: var(--bg-tertiary);
        border-radius: var(--border-radius);
        padding: var(--space-3) var(--space-4);
        margin-bottom: var(--space-3);
        box-shadow: var(--shadow-sm);
        border: 1px solid var(--border-color);
    }

    .trade-count {
        font-size: 0.85rem;
        color: var(--text-secondary);
        font-weight: var(--font-medium);
    }

    .filter-controls {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 0.625rem;
        align-items: end;
    }

    .filter-field {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
    }

    .filter-label {
        font-size: 0.6875rem;
        font-weight: var(--font-semibold, 600);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-secondary);
        line-height: 1.2;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    @media (min-width: 1024px) {
        .filter-field.search-group {
            grid-column: span 2;
        }
    }

    .filter-input {
        width: 100%;
        padding: 0.375rem 0.625rem;
        border: 1px solid var(--input-border-color, var(--border-color));
        border-radius: var(--radius-md, 0.375rem);
        background: var(--bg-tertiary);
        color: var(--text-primary);
        font-size: 0.75rem;
        line-height: 1.25rem;
        transition: border-color 0.15s ease, background-color 0.15s ease;
    }

    .filter-input:focus {
        outline: none;
        border-color: var(--accent-color);
        background: var(--bg-secondary);
    }

    .date-range {
        display: flex;
        align-items: center;
        gap: 0.375rem;
        flex-wrap: wrap;
    }

    .date-input {
        width: auto;
        min-width: 8.25rem;
        flex: 1 1 8.25rem;
    }

    .date-separator {
        color: var(--text-secondary);
        font-weight: var(--font-medium);
    }

    .filter-actions {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        justify-content: flex-start;
        flex-wrap: wrap;
    }

    /* Pivot Mode + Sync + Settings share one line. */
    .action-group {
        display: flex;
        align-items: center;
        gap: 0.75rem;
    }

    .action-group-end {
        display: flex;
        align-items: center;
        gap: 0.75rem;
    }

    .pivot-toggle {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        user-select: none;
    }

    .toggle-text {
        font-size: 0.8rem;
        color: var(--text-secondary);
        font-weight: var(--font-medium);
        white-space: nowrap;
    }





    /* Quick-date presets scroll horizontally on one line instead of wrapping
       into two ragged rows on narrow screens. */
    .quick-dates {
        display: flex;
        align-items: center;
        gap: 0.375rem;
        flex: 1 1 auto;
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
    }

    .quick-dates::-webkit-scrollbar {
        display: none;
    }

    @media (max-width: 640px) {
        .filter-controls {
            grid-template-columns: 1fr 1fr;
        }

        .filter-field.tag-group,
        .filter-field.search-group {
            grid-column: span 2;
        }

        .filter-actions {
            width: 100%;
            justify-content: space-between;
        }

        .action-group {
            width: 100%;
            justify-content: space-between;
        }

        .mode-segmented {
            width: 100%;
        }

        .mode-segmented > button {
            flex: 1 1 0;
            justify-content: center;
        }
    }
</style>
