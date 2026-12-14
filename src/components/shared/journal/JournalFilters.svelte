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

    type PopoverKind = "timeframe" | "filters" | null;
    let openPopover = $state<PopoverKind>(null);
    let toolbarRef = $state<HTMLDivElement | null>(null);

    function togglePopover(kind: Exclude<PopoverKind, null>) {
        openPopover = openPopover === kind ? null : kind;
    }

    function returnFocusToTrigger(kind: PopoverKind) {
        if (!kind || !toolbarRef) return;
        const triggerId =
            kind === "timeframe"
                ? "journal-timeframe-popover-btn"
                : "journal-filter-popover-btn";
        toolbarRef.querySelector<HTMLButtonElement>(`#${triggerId}`)?.focus();
    }

    $effect(() => {
        if (!openPopover) return;
        const activeKind = openPopover;

        const handlePointerDown = (event: PointerEvent) => {
            if (!toolbarRef) return;
            const target = event.target as Node | null;
            if (target && !toolbarRef.contains(target)) {
                openPopover = null;
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return;
            if (event.key === "Escape") {
                openPopover = null;
                returnFocusToTrigger(activeKind);
            }
        };

        document.addEventListener("pointerdown", handlePointerDown);
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("pointerdown", handlePointerDown);
            document.removeEventListener("keydown", handleKeyDown);
        };
    });

    function toggleSettings() {
        openPopover = null;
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

    let activeTimeframeLabel = $derived.by(() => {
        if (activeQuickRange === "today") return $_("journal.filters.quickToday");
        if (activeQuickRange === "week") return $_("journal.filters.quickWeek");
        if (activeQuickRange === "month") return $_("journal.filters.quickMonth");
        if (activeQuickRange === "30days") return $_("journal.filters.quick30Days");
        if (activeQuickRange === "ytd") return $_("journal.filters.quickYtd");
        if (activeQuickRange === "all") return $_("journal.filters.quickAll");
        if (filterDateStart && filterDateEnd) return `${filterDateStart} → ${filterDateEnd}`;
        return $_("journal.filters.customRange");
    });

    let hasDateFilter = $derived(Boolean(filterDateStart) || Boolean(filterDateEnd));

    let activeDropdownFilterCount = $derived(
        (symbolFilter ? 1 : 0) +
        (originFilter !== "all" ? 1 : 0) +
        (botFilter ? 1 : 0) +
        (filterStatus !== "all" ? 1 : 0) +
        (selectedTag ? 1 : 0)
    );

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
        hasDateFilter ||
        activeDropdownFilterCount > 0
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

<div class="journal-filters" bind:this={toolbarRef}>
    <div class="toolbar-row">
        <!-- 3-Way Mode Segmented Control: Live / Paper / All -->
        <div class="mode-segmented inline-flex p-0.5 rounded-lg border border-[var(--input-border-color)] bg-[var(--bg-secondary)] text-xs font-bold shrink-0">
            <!-- FEAT-0613 escape: segmented trade-mode control (class:active) — the primitive has no selected state -->
            <button
                type="button"
                class="px-2 py-1 rounded-md transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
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
                class="px-2 py-1 rounded-md transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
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
                class="px-2 py-1 rounded-md transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                class:bg-[var(--bg-tertiary)]={tradeMode === 'all'}
                class:text-[var(--text-primary)]={tradeMode === 'all'}
                class:shadow-xs={tradeMode === 'all'}
                onclick={() => (tradeMode = 'all')}
            >
                <span class="inline-flex items-center w-3.5 h-3.5" aria-hidden="true">{@html icons.exchange}</span>
                <span>{$_("journal.tradeMode.all")}</span>
            </button>
        </div>

        <!-- Compact Search Input -->
        <div class="search-box">
            <span class="search-icon" aria-hidden="true">{@html icons.search}</span>
            <input
                id="journal-filter-search"
                type="text"
                bind:value={searchQuery}
                placeholder={$_("journal.filters.searchNotesTags")}
                class="search-input"
                aria-label={$_("journal.filters.searchNotesTags")}
            />
        </div>

        <!-- Popover Triggers: Timeframe + Filters -->
        <div class="popover-triggers">
            <div class="popover-anchor">
                <Button
                    id="journal-timeframe-popover-btn"
                    variant={hasDateFilter ? "accent" : "outline"}
                    size="sm"
                    ariaExpanded={openPopover === "timeframe"}
                    ariaControls="journal-timeframe-popover"
                    extraClasses="whitespace-nowrap"
                    onClick={() => togglePopover("timeframe")}
                >
                    <span class="inline-flex items-center gap-1.5">
                        <span class="text-[var(--text-secondary)] font-normal">{$_("journal.filters.dateRangeLabel")}:</span>
                        <span class="font-semibold">{activeTimeframeLabel}</span>
                        <span aria-hidden="true">▾</span>
                    </span>
                </Button>

                {#if openPopover === "timeframe"}
                    <div
                        id="journal-timeframe-popover"
                        class="popover-panel popover-panel-timeframe"
                        data-testid="date-range-bar"
                        role="region"
                        aria-label={$_("journal.filters.dateRangeLabel")}
                    >
                        <div class="popover-section-title">{$_("journal.filters.dateRangeLabel")}</div>
                        <div class="quick-dates-grid" role="group" aria-label={$_("journal.filters.dateRangeLabel")}>
                            {#each [
                                { key: "today", label: $_("journal.filters.quickToday") },
                                { key: "week", label: $_("journal.filters.quickWeek") },
                                { key: "month", label: $_("journal.filters.quickMonth") },
                                { key: "30days", label: $_("journal.filters.quick30Days") },
                                { key: "ytd", label: $_("journal.filters.quickYtd") },
                                { key: "all", label: $_("journal.filters.quickAll") },
                            ] as preset (preset.key)}
                                <Button
                                    id="quick-date-{preset.key}"
                                    variant={activeQuickRange === preset.key ? "accent" : "outline"}
                                    size="xs"
                                    ariaPressed={activeQuickRange === preset.key}
                                    extraClasses="whitespace-nowrap justify-center"
                                    onClick={() => setQuickDate(preset.key as QuickDateRange)}
                                >
                                    {preset.label}
                                </Button>
                            {/each}
                        </div>

                        <div class="date-range-inputs">
                            <div class="filter-field">
                                <label for="journal-filter-date-start" class="filter-label">
                                    {$_("journal.labels.from")}
                                </label>
                                <input
                                    id="journal-filter-date-start"
                                    type="date"
                                    bind:value={filterDateStart}
                                    class="filter-input"
                                    aria-label={$_("journal.labels.from")}
                                />
                            </div>
                            <div class="filter-field">
                                <label for="journal-filter-date-end" class="filter-label">
                                    {$_("journal.labels.to")}
                                </label>
                                <input
                                    id="journal-filter-date-end"
                                    type="date"
                                    bind:value={filterDateEnd}
                                    class="filter-input"
                                    aria-label={$_("journal.labels.to")}
                                />
                            </div>
                        </div>
                    </div>
                {/if}
            </div>

            <div class="popover-anchor">
                <Button
                    id="journal-filter-popover-btn"
                    variant={activeDropdownFilterCount > 0 ? "accent" : "outline"}
                    size="sm"
                    ariaExpanded={openPopover === "filters"}
                    ariaControls="journal-filter-popover"
                    extraClasses="whitespace-nowrap"
                    onClick={() => togglePopover("filters")}
                >
                    <span class="inline-flex items-center gap-1.5">
                        <span>{$_("journal.filters.filterButton")}</span>
                        {#if activeDropdownFilterCount > 0}
                            <span class="filter-count-badge font-mono">({activeDropdownFilterCount})</span>
                        {/if}
                        <span aria-hidden="true">▾</span>
                    </span>
                </Button>

                {#if openPopover === "filters"}
                    <div
                        id="journal-filter-popover"
                        class="popover-panel popover-panel-filters"
                        data-testid="filter-popover"
                        role="region"
                        aria-label={$_("journal.filters.filterButton")}
                    >
                        <div class="popover-fields-grid">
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

                            {#if availableTags.length > 0}
                                <div class="filter-field">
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
                        </div>

                        {#if hasActiveFilters}
                            <div class="popover-footer">
                                <Button
                                    variant="outline"
                                    size="xs"
                                    extraClasses="w-full justify-center"
                                    onClick={resetFilters}
                                >
                                    ✕ {$_("journal.filters.reset")}
                                </Button>
                            </div>
                        {/if}
                    </div>
                {/if}
            </div>

            {#if hasActiveFilters}
                <Button
                    id="journal-filter-reset-btn"
                    variant="outline"
                    size="sm"
                    title={$_("journal.filters.reset")}
                    ariaLabel={$_("journal.filters.reset")}
                    onClick={resetFilters}
                >
                    ✕
                </Button>
            {/if}
        </div>

        <!-- Trailing Controls: Pivot, Sync/Maintenance Actions, Settings, Trade Count -->
        <div class="trailing-group">
            <div class="pivot-toggle">
                <Toggle bind:checked={groupBySymbol} />
                <span class="toggle-text">{$_("journal.labels.pivotMode")}</span>
            </div>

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

            <span class="trade-count font-mono">
                {#if filteredCount < totalTrades}
                    {filteredCount}/{totalTrades}
                {:else}
                    {totalTrades}
                {/if}
                {$_("journal.trades")}
            </span>
        </div>
    </div>
</div>

<style>
    .journal-filters {
        position: relative;
        container-type: inline-size;
        background: var(--bg-tertiary);
        border-radius: var(--border-radius);
        padding: var(--space-2, 0.5rem) var(--space-3, 0.75rem);
        margin-bottom: var(--space-3);
        box-shadow: var(--shadow-sm);
        border: 1px solid var(--border-color);
    }

    .toolbar-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        flex-wrap: wrap;
    }

    .search-box {
        position: relative;
        display: flex;
        align-items: center;
        flex: 1 1 11rem;
        min-width: 9rem;
        max-width: 17rem;
    }

    .search-icon {
        position: absolute;
        left: 0.55rem;
        display: inline-flex;
        align-items: center;
        width: 0.875rem;
        height: 0.875rem;
        color: var(--text-secondary);
        pointer-events: none;
    }

    .search-input {
        width: 100%;
        padding: 0.35rem 0.6rem 0.35rem 1.85rem;
        border: 1px solid var(--input-border-color, var(--border-color));
        border-radius: var(--radius-md, 0.375rem);
        background: var(--bg-secondary);
        color: var(--text-primary);
        font-size: 0.75rem;
        line-height: 1.25rem;
        transition: border-color 0.15s ease, background-color 0.15s ease;
    }

    .search-input:focus {
        outline: none;
        border-color: var(--accent-color);
    }

    .popover-triggers {
        display: flex;
        align-items: center;
        gap: 0.375rem;
        flex-wrap: wrap;
    }

    .popover-anchor {
        position: relative;
    }

    .popover-panel {
        position: absolute;
        top: calc(100% + 0.375rem);
        left: 0;
        z-index: 40;
        background: var(--bg-secondary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-lg, 0.5rem);
        box-shadow: var(--shadow-lg, 0 10px 25px rgba(0, 0, 0, 0.35));
        padding: 0.75rem;
    }

    .popover-panel-timeframe {
        left: auto;
        right: 0;
        width: min(21rem, 90vw);
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
    }

    .popover-panel-filters {
        left: auto;
        right: 0;
        width: min(24rem, 90vw);
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
    }

    .popover-section-title {
        font-size: 0.6875rem;
        font-weight: var(--font-semibold, 600);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-secondary);
    }

    .quick-dates-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 0.375rem;
    }

    .date-range-inputs {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 0.5rem;
        padding-top: 0.5rem;
        border-top: 1px solid var(--border-color);
    }

    .popover-fields-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 0.625rem;
    }

    .popover-footer {
        padding-top: 0.5rem;
        border-top: 1px solid var(--border-color);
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
    }

    .filter-input {
        width: 100%;
        padding: 0.35rem 0.5rem;
        border: 1px solid var(--input-border-color, var(--border-color));
        border-radius: var(--radius-md, 0.375rem);
        background: var(--bg-tertiary);
        color: var(--text-primary);
        font-size: 0.75rem;
        line-height: 1.25rem;
    }

    .filter-input:focus {
        outline: none;
        border-color: var(--accent-color);
    }

    .filter-count-badge {
        font-size: 0.75rem;
    }

    .trailing-group {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin-left: auto;
        flex-wrap: wrap;
    }

    .pivot-toggle {
        display: flex;
        align-items: center;
        gap: 0.375rem;
        user-select: none;
    }

    .toggle-text {
        font-size: 0.75rem;
        color: var(--text-secondary);
        font-weight: var(--font-medium);
        white-space: nowrap;
    }

    .trade-count {
        font-size: 0.75rem;
        color: var(--text-secondary);
        font-weight: var(--font-medium);
        white-space: nowrap;
    }

    @media (max-width: 640px) {
        .mode-segmented {
            width: 100%;
        }

        .mode-segmented > button {
            flex: 1 1 0;
            justify-content: center;
        }

        .search-box {
            max-width: none;
            flex: 1 1 100%;
        }

        .trailing-group {
            width: 100%;
            justify-content: space-between;
            margin-left: 0;
        }
    }

    @container (max-width: 720px) {
        .toolbar-row {
            position: relative;
        }

        .popover-anchor {
            position: static;
        }

        .popover-panel-timeframe {
            left: 0;
            right: auto;
            width: min(21rem, 100%);
        }

        .popover-panel-filters {
            left: 0;
            right: auto;
            width: min(24rem, 100%);
        }
    }
</style>
