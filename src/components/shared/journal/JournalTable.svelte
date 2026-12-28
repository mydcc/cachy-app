<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as
  published by the Free Software Foundation, either version 3 of the
  License, or (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<script lang="ts">
    import { _, locale } from "../../../locales/i18n";
    import { formatDecimalDynamic, formatDecimalFixed } from "../../../lib/i18n/formatDecimal";
    import { intlTagFor } from "../../../lib/i18n/intlTag";
    import { settingsState } from "../../../stores/settings.svelte";

    // FEAT-0998 — the journal figures are written in the app's language.
    let intlTag = $derived(intlTagFor($locale));

    /*
     * FEAT-0026: which account a journal row came from.
     *
     * Prepared as a map here rather than resolved inside the `{#each}` — the
     * project's performance rule, and with a long journal the difference is
     * a lookup per row against a scan per row.
     *
     * Only rendered when more than one account exists: with a single account
     * the badge is noise, and confusion is impossible. An entry stamped with
     * an account that has since been removed falls back to a label rather
     * than rendering blank, because a blank badge reads as "no account".
     */
    const accountLabels = $derived(
        new Map((settingsState.accounts ?? []).map((a) => [a.id, a.name])),
    );
    import { sortJournalEntries } from "../../../lib/journalSort";
    import { calculateTradeRMultiple } from "../../../lib/calculators/stats";
    import { Decimal } from "decimal.js";
    import { directionOfSide } from "../../../lib/tradeDirection";
    import type { JournalEntry, JournalTableRow, JournalGroupSummary } from "../../../stores/types";
    import { icons } from "../../../lib/constants";
    import SelectDropdown from "../SelectDropdown.svelte";
    import Button from "../Button.svelte";

    const itemsPerPageOptions = [
        { value: "5", label: "5" },
        { value: "10", label: "10" },
        { value: "25", label: "25" },
        { value: "50", label: "50" },
        { value: "100", label: "100" },
    ];
    interface Props {
        trades?: JournalTableRow[];
        sortField?: string;
        sortDirection?: "asc" | "desc";
        currentPage?: number;
        itemsPerPage?: number;
        columnVisibility?: Record<string, boolean>;
        groupBySymbol?: boolean;
        currency?: string;
        selectedIds?: Set<string>;
        // Event Props
        onSort?: (field: string) => void;
        onPageChange?: (page: number) => void;
        onDeleteTrade?: (id: number | string) => void;
        onItemsPerPageChange?: (itemsPerPage: number) => void;
        onOpenTradeDetail?: (trade: JournalEntry) => void;
        onToggleSelect?: (id: number | string) => void;
        onToggleSelectMany?: (ids: Array<number | string>, select: boolean) => void;
    }

    let {
        trades = [],
        sortField = $bindable("date"),
        sortDirection = $bindable("desc"),
        currentPage = $bindable(1),
        itemsPerPage = $bindable(10),
        columnVisibility = {},
        groupBySymbol = false,
        currency = "USDT",
        selectedIds = new Set<string>(),
        onSort,
        onPageChange,
        onDeleteTrade,
        onItemsPerPageChange,
        onOpenTradeDetail,
        onToggleSelect,
        onToggleSelectMany,
    }: Props = $props();

    // Derived visibility merged with defaults
    let visibility = $derived({
        date: columnVisibility?.date ?? true,
        symbol: columnVisibility?.symbol ?? true,
        type: columnVisibility?.type ?? true,
        entry: columnVisibility?.entry ?? true,
        exit: columnVisibility?.exit ?? true,
        sl: columnVisibility?.sl ?? true,
        slAtr: columnVisibility?.slAtr ?? false,
        atr: columnVisibility?.atr ?? false,
        size: columnVisibility?.size ?? true,
        entryFee: columnVisibility?.entryFee ?? true,
        exitFee: columnVisibility?.exitFee ?? true,
        totalFees: columnVisibility?.totalFees ?? true,
        funding: columnVisibility?.funding ?? false,
        pnl: columnVisibility?.pnl ?? true,
        rr: columnVisibility?.rr ?? true,
        mae: columnVisibility?.mae ?? false,
        mfe: columnVisibility?.mfe ?? false,
        efficiency: columnVisibility?.efficiency ?? false,
        duration: columnVisibility?.duration ?? false,
        status: columnVisibility?.status ?? true,
        screenshot: columnVisibility?.screenshot ?? false,
        tags: columnVisibility?.tags ?? false,
        notes: columnVisibility?.notes ?? false,
        action: columnVisibility?.action ?? true,
    });

    let internalSortField = $state("date");
    let internalSortDirection = $state<"asc" | "desc">("desc");
    let expandedGroups = $state(new Set<string>());

    function isGroupRow(row: JournalTableRow): row is JournalGroupSummary {
        return "isGroup" in row && (row as JournalGroupSummary).isGroup === true;
    }

    function isEntryRow(row: JournalTableRow): row is JournalEntry {
        return !isGroupRow(row);
    }

    function sortTradesList(
        list: JournalEntry[],
        field: string,
        direction: "asc" | "desc",
    ): JournalEntry[] {
        return sortJournalEntries(list, field, direction);
    }
    let safeItemsPerPage = $derived(Math.max(1, Number(itemsPerPage || 10)));  // audit: safe — rows per page, not a financial value
    let totalPages = $derived(
        Math.ceil((trades?.length || 0) / safeItemsPerPage),
    );
    let safeCurrentPage = $derived(
        Math.min(Math.max(1, currentPage || 1), Math.max(1, totalPages || 1)) || 1,
    );

    let paginatedTrades = $derived.by(() => {
        const list = trades || [];
        const start = (safeCurrentPage - 1) * safeItemsPerPage;
        const end = safeCurrentPage * safeItemsPerPage;
        return list.slice(Math.max(0, start), Math.min(list.length, end));
    });

    let sortedGroupTrades = $derived.by(() => {
        const map = new Map<string, JournalEntry[]>();
        for (const item of paginatedTrades) {
            if (isGroupRow(item) && expandedGroups.has(item.symbol) && item.trades) {
                map.set(item.symbol, sortTradesList(item.trades, internalSortField, internalSortDirection));
            }
        }
        return map;
    });

    let hasSelection = $derived(Boolean(onToggleSelect || onToggleSelectMany));

    let visiblePageEntryIds = $derived.by(() => {
        const ids: Array<string | number> = [];
        for (const row of paginatedTrades) {
            if (isGroupRow(row)) {
                if (expandedGroups.has(row.symbol)) {
                    for (const sub of row.trades || []) {
                        ids.push(sub.id);
                    }
                }
            } else {
                ids.push(row.id);
            }
        }
        return ids;
    });

    let groupSelectionMap = $derived.by(() => {
        const map = new Map<
            string,
            { ids: Array<string | number>; allSelected: boolean; indeterminate: boolean }
        >();
        if (!hasSelection) return map;
        for (const row of paginatedTrades) {
            if (!isGroupRow(row)) continue;
            const ids = (row.trades || []).map((t) => t.id);
            let selected = 0;
            for (const id of ids) {
                if (selectedIds.has(String(id))) selected++;
            }
            map.set(row.symbol, {
                ids,
                allSelected: ids.length > 0 && selected === ids.length,
                indeterminate: selected > 0 && selected < ids.length,
            });
        }
        return map;
    });

    let selectedPageCount = $derived.by(() => {
        if (!hasSelection) return 0;
        let count = 0;
        for (const id of visiblePageEntryIds) {
            if (selectedIds.has(String(id))) count++;
        }
        return count;
    });

    let allPageSelected = $derived(
        visiblePageEntryIds.length > 0 && selectedPageCount === visiblePageEntryIds.length,
    );
    let somePageSelected = $derived(
        selectedPageCount > 0 && selectedPageCount < visiblePageEntryIds.length,
    );

    function toggleSelectAllOnPage() {
        if (visiblePageEntryIds.length === 0) return;
        onToggleSelectMany?.(visiblePageEntryIds, !allPageSelected);
    }

    function handleMainSort(field: string) {
        onSort?.(field);
    }

    function handlePageChange(page: number) {
        currentPage = page;
        onPageChange?.(page);
    }

    function handleItemsPerPageChange() {
        currentPage = 1;
        onItemsPerPageChange?.(itemsPerPage);
        onPageChange?.(1);
    }

    function toggleGroup(symbol: string) {
        const next = new Set(expandedGroups);
        if (next.has(symbol)) {
            next.delete(symbol);
        } else {
            next.add(symbol);
        }
        expandedGroups = next;
    }

    function formatDuration(startStr?: string, endStr?: string, fallbackDate?: string): string {
        const start = new Date(startStr || fallbackDate || "").getTime();
        const end = new Date(endStr || fallbackDate || "").getTime();
        if (isNaN(start) || isNaN(end) || end <= start) return "—";
        const diffMs = end - start;
        const diffMins = Math.floor(diffMs / (1000 * 60));
        const diffHours = Math.floor(diffMins / 60);
        const diffDays = Math.floor(diffHours / 24);

        if (diffDays > 0) return `${diffDays}d ${diffHours % 24}h`;
        if (diffHours > 0) return `${diffHours}h ${diffMins % 60}m`;
        return `${diffMins}m`;
    }

    function getNetPnl(item: JournalTableRow): Decimal {
        if (isGroupRow(item)) return item.totalProfitLoss || new Decimal(0);
        return item.totalNetProfit || item.realizedPnl || new Decimal(0);
    }

    function getTotalFees(item: JournalTableRow): Decimal {
        if (item.totalFees) return new Decimal(item.totalFees);
        if (isEntryRow(item)) {
            if (item.tradingFee) return new Decimal(item.tradingFee);
            if (item.fees) return new Decimal(item.fees);
            const entry = item.entryFee ? new Decimal(item.entryFee) : new Decimal(0);
            const exit = item.exitFee ? new Decimal(item.exitFee) : new Decimal(0);
            return entry.plus(exit);
        }
        return new Decimal(0);
    }

    /** Funding is stored as a cost; shown like the drawer does, paid with a minus. */
    function formatFunding(cost: Decimal): string {
        if (cost.isZero()) return "0";
        return `${cost.gt(0) ? "-" : "+"}${formatDecimalDynamic(cost.abs(), 4, intlTag)}`;
    }

    const DIRECTION_LABEL = {
        long: "journal.labels.long",
        short: "journal.labels.short",
        unknown: "journal.labels.directionUnknown",
    } as const;

    function getEntryFee(row: JournalTableRow): Decimal | null {
        if ("isGroup" in row) return row.entryFee || null;
        if (row.entryFee && new Decimal(row.entryFee).gt(0)) return new Decimal(row.entryFee);
        const total = getTotalFees(row);
        if (total.gt(0)) {
            if (row.entryPrice && row.exitPrice && new Decimal(row.entryPrice).gt(0) && new Decimal(row.exitPrice).gt(0)) {
                const ep = new Decimal(row.entryPrice);
                const xp = new Decimal(row.exitPrice);
                return total.times(ep).div(ep.plus(xp));
            }
            return total.div(2);
        }
        return null;
    }

    function getExitFee(row: JournalTableRow): Decimal | null {
        if ("isGroup" in row) return row.exitFee || null;
        if (row.exitFee && new Decimal(row.exitFee).gt(0)) return new Decimal(row.exitFee);
        const total = getTotalFees(row);
        if (total.gt(0)) {
            const entry = getEntryFee(row);
            if (entry) return Decimal.max(0, total.minus(entry));
        }
        return null;
    }

    function getEntryFeeType(row: JournalTableRow): "M" | "T" {
        if ("isGroup" in row) return "T";
        if (row.entryFeeType === "maker") return "M";
        if (row.feeMode?.startsWith("maker")) return "M";
        return "T";
    }

    function getExitFeeType(row: JournalTableRow): "M" | "T" {
        if ("isGroup" in row) return "T";
        if (row.exitFeeType === "maker") return "M";
        if (row.feeMode?.endsWith("maker")) return "M";
        return "T";
    }

    function getTradeRR(trade: JournalTableRow): Decimal | null {
        if (isGroupRow(trade)) {
            return trade.totalRR && !trade.totalRR.isZero() ? trade.totalRR : null;
        }
        return calculateTradeRMultiple(trade);
    }

    let activeHoverScreenshot: { url: string; symbol: string; x: number; y: number } | null = $state(null);
    let activeLightboxScreenshot: { url: string; symbol: string } | null = $state(null);

    function updateHoverPosition(e: MouseEvent, url: string, symbol: string) {
        const winW = typeof window !== "undefined" ? window.innerWidth : 1920;
        const winH = typeof window !== "undefined" ? window.innerHeight : 1080;
        // Never wider than the viewport, or the flip/clamp below is moot on
        // a narrow screen and the card lands off-screen.
        const popoverWidth = Math.min(440, winW - 32);
        const estimatedHeight = 320;

        let x = e.clientX + 14;
        let y = e.clientY - 24;

        // Flip to left if overflowing viewport right
        if (x + popoverWidth > winW - 16) {
            x = e.clientX - popoverWidth - 14;
        }
        // Clamp X to viewport, then Y
        x = Math.max(8, Math.min(x, winW - popoverWidth - 8));
        if (y + estimatedHeight > winH - 16) {
            y = Math.max(16, winH - estimatedHeight - 16);
        }
        if (y < 16) {
            y = 16;
        }

        activeHoverScreenshot = { url, symbol, x, y };
    }

    function handleThumbnailMouseLeave() {
        activeHoverScreenshot = null;
    }

    function openLightbox(url: string, symbol: string, e: MouseEvent) {
        e.stopPropagation();
        activeHoverScreenshot = null;
        activeLightboxScreenshot = { url, symbol };
    }

    function closeLightbox() {
        activeLightboxScreenshot = null;
    }

    function handleRowClick(row: JournalTableRow, e: MouseEvent) {
        // Prevent opening drawer or toggling group if user clicked on interactive controls or checkbox cell
        const target = e.target as HTMLElement;
        if (
            target.closest("button") ||
            target.closest("select") ||
            target.closest("input") ||
            target.closest("a") ||
            target.closest(".col-select")
        ) {
            return;
        }

        if (isGroupRow(row)) {
            toggleGroup(row.symbol);
        } else if (isEntryRow(row)) {
            onOpenTradeDetail?.(row);
        }
    }
</script>

<div class="journal-table-container">
    <div class="table-responsive-wrapper">
        <table class="journal-table" class:has-selection={hasSelection}>
            <thead>
                <tr>
                    {#if hasSelection}
                        <th class="sticky-col col-select text-center" onclick={(e) => e.stopPropagation()}>
                            <input
                                type="checkbox"
                                checked={allPageSelected}
                                indeterminate={somePageSelected}
                                disabled={visiblePageEntryIds.length === 0}
                                aria-label={$_("journal.bulkTimeframe.selectPage")}
                                data-testid="journal-select-all-visible"
                                onchange={toggleSelectAllOnPage}
                            />
                        </th>
                    {/if}
                    {#if visibility.date}
                        <th
                            onclick={() => handleMainSort("date")}
                            class="sortable sticky-col col-date"
                        >
                            {$_("journal.table.date")}
                            <span class="sort-icon">{sortField === "date" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.symbol}
                        <th
                            onclick={() => handleMainSort("symbol")}
                                    class="sortable col-symbol"
                        >
                            {$_("journal.table.symbol")}
                            <span class="sort-icon">{sortField === "symbol" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.type && !groupBySymbol}
                        <th onclick={() => handleMainSort("tradeType")} class="sortable">
                            {$_("journal.table.type")}
                            <span class="sort-icon">{sortField === "tradeType" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.entry && !groupBySymbol}
                        <th onclick={() => handleMainSort("entryPrice")} class="sortable text-right">
                            {$_("journal.table.entry")}
                            <span class="sort-icon">{sortField === "entryPrice" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.exit && !groupBySymbol}
                        <th onclick={() => handleMainSort("exitPrice")} class="sortable text-right">
                            {$_("journal.table.exit")}
                            <span class="sort-icon">{sortField === "exitPrice" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.sl && !groupBySymbol}
                        <th onclick={() => handleMainSort("stopLossPrice")} class="sortable text-right">
                            {$_("journal.table.sl")}
                            <span class="sort-icon">{sortField === "stopLossPrice" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.slAtr && !groupBySymbol}
                        <th class="text-right">
                            {$_("journal.table.slAtr")}
                        </th>
                    {/if}
                    {#if visibility.atr && !groupBySymbol}
                        <th onclick={() => handleMainSort("atrValue")} class="sortable text-right">
                            {$_("journal.table.atr")}
                            <span class="sort-icon">{sortField === "atrValue" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.size && !groupBySymbol}
                        <th onclick={() => handleMainSort("positionSize")} class="sortable text-right">
                            {$_("journal.table.size")}
                            <span class="sort-icon">{sortField === "positionSize" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.entryFee && !groupBySymbol}
                        <th onclick={() => handleMainSort("entryFee")} class="sortable text-right">
                            {$_("journal.table.entryFee")}
                            <span class="sort-icon">{sortField === "entryFee" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.exitFee && !groupBySymbol}
                        <th onclick={() => handleMainSort("exitFee")} class="sortable text-right">
                            {$_("journal.table.exitFee")}
                            <span class="sort-icon">{sortField === "exitFee" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.totalFees}
                        <th onclick={() => handleMainSort("totalFees")} class="sortable text-right">
                            {$_("journal.table.totalFees")}
                            <span class="sort-icon">{sortField === "totalFees" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.funding && !groupBySymbol}
                        <th onclick={() => handleMainSort("fundingFee")} class="sortable text-right">
                            {$_("journal.table.funding")}
                            <span class="sort-icon">{sortField === "fundingFee" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.rr && !groupBySymbol}
                        <th onclick={() => handleMainSort("totalRR")} class="sortable text-right">
                            {$_("journal.table.rr")}
                            <span class="sort-icon">{sortField === "totalRR" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.mae && !groupBySymbol}
                        <th onclick={() => handleMainSort("mae")} class="sortable text-right">
                            {$_("journal.table.mae")}
                            <span class="sort-icon">{sortField === "mae" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.mfe && !groupBySymbol}
                        <th onclick={() => handleMainSort("mfe")} class="sortable text-right">
                            {$_("journal.table.mfe")}
                            <span class="sort-icon">{sortField === "mfe" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.efficiency && !groupBySymbol}
                        <th onclick={() => handleMainSort("efficiency")} class="sortable text-right">
                            {$_("journal.table.efficiency")}
                            <span class="sort-icon">{sortField === "efficiency" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.duration && !groupBySymbol}
                        <th>{$_("journal.table.duration")}</th>
                    {/if}
                    {#if visibility.status}
                        <th onclick={() => handleMainSort("status")} class="sortable text-center">
                            {$_("journal.table.status")}
                            <span class="sort-icon">{sortField === "status" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.screenshot && !groupBySymbol}
                        <th class="text-center">{$_("journal.table.screenshot")}</th>
                    {/if}
                    {#if visibility.tags && !groupBySymbol}
                        <th>{$_("journal.table.tags")}</th>
                    {/if}
                    {#if visibility.notes && !groupBySymbol}
                        <th>{$_("journal.table.notes")}</th>
                    {/if}
                    {#if visibility.pnl}
                        <th
                            onclick={() => handleMainSort("totalNetProfit")}
                            class="sortable text-right col-pnl"
                        >
                            {$_("journal.table.pnl")}
                            <span class="sort-icon">{sortField === "totalNetProfit" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                        </th>
                    {/if}
                    {#if visibility.action}
                        <th class="text-center col-action">
                            {$_("journal.table.action")}
                        </th>
                    {/if}
                </tr>
            </thead>
            <tbody>
                {#if paginatedTrades.length === 0}
                    <tr>
                        <td colspan="21" class="text-center py-8 text-[var(--text-secondary)] text-sm">
                            {$_("journal.noTradesYet")}
                        </td>
                    </tr>
                {:else}
                    {#each paginatedTrades as item (item.id)}
                        {@const netPnl = getNetPnl(item)}
                        {@const unresolved = isEntryRow(item) && item.unresolvedSince !== undefined}
                        {@const isGroup = isGroupRow(item)}
                        {@const entryItem = isEntryRow(item) ? item : null}
                        {@const groupSel = isGroup ? (groupSelectionMap.get(item.symbol) ?? null) : null}
                        {@const isRowSelected = entryItem ? selectedIds.has(String(entryItem.id)) : Boolean(groupSel?.allSelected)}
                        
                        <tr
                            class="table-row cursor-pointer transition-colors"
                            class:group-header-row={isGroup}
                            class:selected-row={isRowSelected}
                            onclick={(e) => handleRowClick(item, e)}
                        >
                            {#if hasSelection}
                                <td class="sticky-col col-select text-center" onclick={(e) => e.stopPropagation()}>
                                    {#if entryItem}
                                        <input
                                            type="checkbox"
                                            checked={selectedIds.has(String(entryItem.id))}
                                            aria-label={$_("journal.bulkTimeframe.selectTrade", {
                                                values: { symbol: entryItem.symbol },
                                            })}
                                            data-testid={`journal-select-row-${entryItem.id}`}
                                            onclick={(e) => e.stopPropagation()}
                                            onchange={() => onToggleSelect?.(entryItem.id)}
                                        />
                                    {:else if groupSel}
                                        <input
                                            type="checkbox"
                                            checked={groupSel.allSelected}
                                            indeterminate={groupSel.indeterminate}
                                            disabled={groupSel.ids.length === 0}
                                            aria-label={$_("journal.bulkTimeframe.selectGroup", {
                                                values: { symbol: item.symbol },
                                            })}
                                            data-testid={`journal-select-group-${item.symbol}`}
                                            onclick={(e) => e.stopPropagation()}
                                            onchange={() => onToggleSelectMany?.(groupSel.ids, !groupSel.allSelected)}
                                        />
                                    {/if}
                                </td>
                            {/if}
                            {#if visibility.date}
                                <td class="sticky-col col-date font-mono text-xs text-[var(--text-secondary)] whitespace-nowrap">
                                    {isGroup ? "—" : new Date(item.date).toLocaleDateString()}
                                </td>
                            {/if}
                            {#if visibility.symbol}
                                <td class="col-symbol font-bold whitespace-nowrap">
                                    <div class="flex items-center gap-1.5">
                                        {#if isGroup}
                                            <Button
                                                variant="ghost-muted"
                                                size="xs"
                                                extraClasses=""
                                                onClick={() => toggleGroup(item.symbol)}
                                                ariaLabel={$_("journal.clickToExpand")}
                                            >
                                                {expandedGroups.has(item.symbol) ? "▼" : "▶"}
                                            </Button>
                                        {/if}
                                        <span>{item.symbol}</span>
                                        {#if entryItem?.isPaper}
                                            <span class="text-[9px] px-1 py-0.2 rounded font-bold bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border-color)]">
                                                SIM
                                            </span>
                                        {/if}
                                        {#if accountLabels.size > 1}
                                            <span
                                                class="text-[9px] px-1 py-0.2 rounded font-bold bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border-color)]"
                                                title={$_("journal.accountColumn")}
                                            >
                                                {accountLabels.get(entryItem?.accountId ?? "") ?? $_("journal.accountUnknown")}
                                            </span>
                                        {/if}
                                    </div>
                                </td>
                            {/if}
                            {#if visibility.type && !groupBySymbol}
                                <td class="whitespace-nowrap">
                                    {#if entryItem}
                                        {@const direction = directionOfSide(entryItem.tradeType) ?? "unknown"}
                                        <span
                                            class="text-[10px] px-1.5 py-0.5 rounded font-bold uppercase"
                                            class:bg-success-paired={direction === "long"}
                                            class:bg-danger-paired={direction === "short"}
                                            class:bg-warning-paired={direction === "unknown"}
                                            data-testid="journal-direction"
                                        >
                                            {$_(DIRECTION_LABEL[direction])}
                                        </span>
                                    {/if}
                                </td>
                            {/if}
                            {#if visibility.entry && !groupBySymbol}
                                <td class="font-mono text-xs text-right whitespace-nowrap">
                                    {entryItem?.entryPrice?.gt(0) ? formatDecimalDynamic(entryItem.entryPrice, 4, intlTag) : "—"}
                                </td>
                            {/if}
                            {#if visibility.exit && !groupBySymbol}
                                <td class="font-mono text-xs text-right whitespace-nowrap">
                                    {entryItem?.exitPrice ? formatDecimalDynamic(entryItem.exitPrice, 4, intlTag) : "—"}
                                </td>
                            {/if}
                            {#if visibility.sl && !groupBySymbol}
                                <td class="font-mono text-xs text-right text-[var(--danger-ink)] whitespace-nowrap">
                                    {entryItem?.stopLossPrice ? formatDecimalDynamic(entryItem.stopLossPrice, 4, intlTag) : "—"}
                                </td>
                            {/if}
                            {#if visibility.slAtr && !groupBySymbol}
                                <td class="font-mono text-xs text-right text-[var(--text-secondary)] whitespace-nowrap">
                                    {(() => {
                                        if (!entryItem?.entryPrice || !entryItem?.stopLossPrice || !entryItem?.atrValue || entryItem.atrValue.isZero() || entryItem.stopLossPrice.isZero()) return "—";
                                        const dist = entryItem.entryPrice.minus(entryItem.stopLossPrice).abs();
                                        const mult = dist.div(entryItem.atrValue);
                                        return formatDecimalFixed(mult, 2, intlTag) + "x";
                                    })()}
                                </td>
                            {/if}
                            {#if visibility.atr && !groupBySymbol}
                                <td class="font-mono text-xs text-right text-[var(--text-secondary)] whitespace-nowrap">
                                    {entryItem?.atrValue ? formatDecimalDynamic(entryItem.atrValue, 4, intlTag) : "—"}
                                </td>
                            {/if}
                            {#if visibility.size && !groupBySymbol}
                                <td class="font-mono text-xs text-right whitespace-nowrap">
                                    {entryItem?.positionSize ? formatDecimalDynamic(entryItem.positionSize, 4, intlTag) : "—"}
                                </td>
                            {/if}
                            {#if visibility.entryFee && !groupBySymbol}
                                <td class="font-mono text-xs text-right text-[var(--warning-ink)] whitespace-nowrap">
                                    {#if getEntryFee(item)}
                                        <span class="flex items-center justify-end gap-1">
                                            <span>-{formatDecimalDynamic(getEntryFee(item)!, 2, intlTag)}</span>
                                            <span class="text-[9px] px-1 py-0.2 rounded font-bold bg-[var(--bg-tertiary)] border border-[var(--border-color)]">
                                                {getEntryFeeType(item)}
                                            </span>
                                        </span>
                                    {:else}
                                        —
                                    {/if}
                                </td>
                            {/if}
                            {#if visibility.exitFee && !groupBySymbol}
                                <td class="font-mono text-xs text-right text-[var(--warning-ink)] whitespace-nowrap">
                                    {#if getExitFee(item)}
                                        <span class="flex items-center justify-end gap-1">
                                            <span>-{formatDecimalDynamic(getExitFee(item)!, 2, intlTag)}</span>
                                            <span class="text-[9px] px-1 py-0.2 rounded font-bold bg-[var(--bg-tertiary)] border border-[var(--border-color)]">
                                                {getExitFeeType(item)}
                                            </span>
                                        </span>
                                    {:else}
                                        —
                                    {/if}
                                </td>
                            {/if}
                            {#if visibility.totalFees}
                                {@const feesVal = getTotalFees(item)}
                                <td class="font-mono text-xs text-right text-[var(--warning-ink)] whitespace-nowrap">
                                    {feesVal.isZero() ? "—" : `-${formatDecimalDynamic(feesVal, 2, intlTag)}`}
                                </td>
                            {/if}
                            {#if visibility.funding && !groupBySymbol}
                                <td data-testid="journal-funding" class="font-mono text-xs text-right whitespace-nowrap" class:text-[var(--danger-ink)]={entryItem?.fundingFee?.gt(0)} class:text-[var(--success-ink)]={entryItem?.fundingFee?.lt(0)}>
                                    {entryItem?.fundingFee !== undefined && entryItem?.fundingFee !== null ? formatFunding(entryItem.fundingFee) : "—"}
                                </td>
                            {/if}
                            {#if visibility.rr && !groupBySymbol}
                                {@const rrVal = getTradeRR(item)}
                                <td
                                    class="font-mono text-xs text-right whitespace-nowrap font-bold"
                                    class:text-[var(--success-ink)]={rrVal?.gt(2)}
                                    class:text-[var(--warning-ink)]={rrVal && rrVal.gt(1) && rrVal.lte(2)}
                                    class:text-[var(--danger-ink)]={rrVal?.lt(0)}
                                >
                                    {rrVal ? `${formatDecimalDynamic(rrVal, 2, intlTag)}R` : "—"}
                                </td>
                            {/if}
                            {#if visibility.mae && !groupBySymbol}
                                <td class="font-mono text-xs text-right text-[var(--danger-ink)] whitespace-nowrap">
                                    {entryItem?.mae ? formatDecimalDynamic(entryItem.mae, 2, intlTag) : "—"}
                                </td>
                            {/if}
                            {#if visibility.mfe && !groupBySymbol}
                                <td class="font-mono text-xs text-right text-[var(--success-ink)] whitespace-nowrap">
                                    {entryItem?.mfe ? formatDecimalDynamic(entryItem.mfe, 2, intlTag) : "—"}
                                </td>
                            {/if}
                            {#if visibility.efficiency && !groupBySymbol}
                                <td class="font-mono text-xs text-right whitespace-nowrap">
                                    {entryItem?.efficiency ? `${(entryItem.efficiency.times(100)).toFixed(0)}%` : "—"}
                                </td>
                            {/if}
                            {#if visibility.duration && !groupBySymbol}
                                <td class="text-xs text-[var(--text-secondary)] whitespace-nowrap">
                                    {entryItem ? formatDuration(entryItem.entryDate, entryItem.exitDate, entryItem.date) : "—"}
                                </td>
                            {/if}
                            {#if visibility.status}
                                <td class="text-center whitespace-nowrap">
                                    {#if isGroup}
                                        <span class="text-xs font-bold text-[var(--text-secondary)]">
                                            {(item as JournalGroupSummary).totalTrades} {$_("journal.trades")}
                                        </span>
                                    {:else if entryItem}
                                        {#if entryItem.unresolvedSince !== undefined}
                                            <span class="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider inline-block bg-warning-paired">
                                                {$_("journal.unresolved.badge")}
                                            </span>
                                        {:else}
                                            <span
                                                class="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider inline-block"
                                                class:bg-success-paired={entryItem.status === 'Won'}
                                                class:bg-danger-paired={entryItem.status === 'Lost'}
                                                class:bg-[var(--bg-tertiary)]={entryItem.status !== 'Won' && entryItem.status !== 'Lost'}
                                                class:text-[var(--text-secondary)]={entryItem.status !== 'Won' && entryItem.status !== 'Lost'}
                                                class:border={entryItem.status !== 'Won' && entryItem.status !== 'Lost'}
                                                class:border-[var(--border-color)]={entryItem.status !== 'Won' && entryItem.status !== 'Lost'}
                                            >
                                                {entryItem.status === 'Won' ? $_("journal.filterWon") : entryItem.status === 'Lost' ? $_("journal.filterLost") : entryItem.status === 'Open' ? $_("journal.filterOpen") : entryItem.status === 'Closed' ? $_("journal.filterClosed") : entryItem.status}
                                            </span>
                                        {/if}
                                    {/if}
                                </td>
                            {/if}
                            {#if visibility.screenshot && !groupBySymbol}
                                <td class="text-center whitespace-nowrap">
                                    {#if entryItem?.screenshot}
                                        <!-- FEAT-0613 escape: the screenshot thumbnail is the image itself; the primitive would impose height and padding -->
                                        <button
                                            type="button"
                                            class="group relative inline-block rounded overflow-hidden border border-[var(--border-color)] hover:border-[var(--accent-ink)] transition-all shadow-xs cursor-pointer align-middle"
                                            onmouseenter={(e) => updateHoverPosition(e, entryItem.screenshot!, entryItem.symbol)}
                                            onmousemove={(e) => updateHoverPosition(e, entryItem.screenshot!, entryItem.symbol)}
                                            onmouseleave={handleThumbnailMouseLeave}
                                            onclick={(e) => openLightbox(entryItem.screenshot!, entryItem.symbol, e)}
                                            aria-label={$_("journal.viewScreenshot")}
                                        >
                                            <img
                                                src={entryItem.screenshot}
                                                alt={$_("journal.chartAlt", { values: { symbol: entryItem.symbol } })}
                                                class="w-12 h-7 object-cover transition-transform duration-200 group-hover:scale-110"
                                                loading="lazy"
                                            />
                                            <div class="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                                <span class="text-white inline-flex items-center">{@html icons.eye}</span>
                                            </div>
                                        </button>
                                    {:else}
                                        <span class="text-[var(--text-secondary)] text-xs">—</span>
                                    {/if}
                                </td>
                            {/if}
                            {#if visibility.tags && !groupBySymbol}
                                <td class="text-xs whitespace-nowrap">
                                    {#if entryItem?.tags && entryItem.tags.length > 0}
                                        <div class="flex items-center gap-1 flex-wrap max-w-[140px]">
                                            {#each entryItem.tags as tag}
                                                <span class="text-[9px] px-1 py-0.2 rounded bg-[var(--bg-tertiary)] border border-[var(--border-color)]">
                                                    {tag}
                                                </span>
                                            {/each}
                                        </div>
                                    {:else}
                                        —
                                    {/if}
                                </td>
                            {/if}
                            {#if visibility.notes && !groupBySymbol}
                                <td class="text-xs text-[var(--text-secondary)] max-w-[120px] truncate" title={entryItem?.notes || ""}>
                                    {entryItem?.notes || "—"}
                                </td>
                            {/if}
                            {#if visibility.pnl}
                                <td
                                    class="col-pnl font-mono text-xs font-bold text-right whitespace-nowrap"
                                    class:text-[var(--success-ink)]={!unresolved && netPnl.gte(0)}
                                    class:text-[var(--danger-ink)]={!unresolved && netPnl.lt(0)}
                                >
                                    {#if unresolved}
                                        <span title={$_("journal.unresolved.badge")}>—</span>
                                    {:else}
                                        {netPnl.gte(0) ? "+" : ""}{formatDecimalDynamic(netPnl, 2, intlTag)} {currency}
                                    {/if}
                                </td>
                            {/if}
                            {#if visibility.action}
                                <td class="col-action text-center whitespace-nowrap">
                                    <div class="flex items-center justify-center gap-1">
                                        {#if entryItem}
                                            <Button
                                                variant="outline"
                                                size="xs"
                                                extraClasses=""
                                                onClick={() => onOpenTradeDetail?.(entryItem)}
                                                title={$_("journal.drawer.title")}
                                                ariaLabel={$_("journal.drawer.title")}
                                            >
                                                <span class="inline-flex items-center">{@html icons.eye}</span>
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="xs"
                                                extraClasses=""
                                                onClick={() => onDeleteTrade?.(entryItem.id)}
                                                title={$_("journal.delete")}
                                                ariaLabel={$_("journal.delete")}
                                            >
                                                <span class="inline-flex items-center w-3.5 h-3.5">{@html icons.remove}</span>
                                            </Button>
                                        {/if}
                                    </div>
                                </td>
                            {/if}
                        </tr>

                        <!-- Sub-rows when group is expanded -->
                        {#if isGroup && expandedGroups.has(item.symbol) && (item as JournalGroupSummary).trades}
                            {#each sortedGroupTrades.get(item.symbol) || [] as subTrade (subTrade.id)}
                                {@const subPnl = subTrade.totalNetProfit || subTrade.realizedPnl || new Decimal(0)}
                                {@const subUnresolved = subTrade.unresolvedSince !== undefined}
                                <tr
                                    class="nested-trade-row cursor-pointer transition-colors"
                                    class:selected-row={selectedIds.has(String(subTrade.id))}
                                    onclick={(e) => handleRowClick(subTrade, e)}
                                >
                                    {#if hasSelection}
                                        <td class="sticky-col col-select text-center" onclick={(e) => e.stopPropagation()}>
                                            <input
                                                type="checkbox"
                                                checked={selectedIds.has(String(subTrade.id))}
                                                aria-label={$_("journal.bulkTimeframe.selectTrade", {
                                                    values: { symbol: subTrade.symbol },
                                                })}
                                                data-testid={`journal-select-row-${subTrade.id}`}
                                                onclick={(e) => e.stopPropagation()}
                                                onchange={() => onToggleSelect?.(subTrade.id)}
                                            />
                                        </td>
                                    {/if}
                                    {#if visibility.date}
                                        <td class="sticky-col col-date pl-6 font-mono text-xs text-[var(--text-secondary)]">
                                            {new Date(subTrade.date).toLocaleDateString()}
                                        </td>
                                    {/if}
                                    {#if visibility.symbol}
                                        <td class="col-symbol font-mono text-xs text-[var(--text-secondary)]">
                                            <div class="flex items-center gap-1">
                                                <span>↳ #{subTrade.id}</span>
                                                {#if subTrade.isPaper}
                                                    <span class="text-[9px] px-1 py-0.2 rounded font-bold bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border-color)]">
                                                        SIM
                                                    </span>
                                                {/if}
                                                {#if accountLabels.size > 1}
                                                    <span
                                                        class="text-[9px] px-1 py-0.2 rounded font-bold bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border-color)]"
                                                        title={$_("journal.accountColumn")}
                                                    >
                                                        {accountLabels.get(subTrade.accountId ?? "") ?? $_("journal.accountUnknown")}
                                                    </span>
                                                {/if}
                                            </div>
                                        </td>
                                    {/if}
                                    {#if visibility.type && !groupBySymbol}
                                        {@const direction = directionOfSide(subTrade.tradeType) ?? "unknown"}
                                        <td>
                                            <span
                                                class="text-[10px] px-1 py-0.2 rounded font-bold uppercase"
                                                class:bg-success-paired={direction === "long"}
                                                class:bg-danger-paired={direction === "short"}
                                                class:bg-warning-paired={direction === "unknown"}
                                            >
                                                {$_(DIRECTION_LABEL[direction])}
                                            </span>
                                        </td>
                                    {/if}
                                    {#if visibility.entry && !groupBySymbol}
                                        <td class="font-mono text-xs text-right">{subTrade.entryPrice?.gt(0) ? formatDecimalDynamic(subTrade.entryPrice, 4, intlTag) : "—"}</td>
                                    {/if}
                                    {#if visibility.exit && !groupBySymbol}
                                        <td class="font-mono text-xs text-right">{subTrade.exitPrice ? formatDecimalDynamic(subTrade.exitPrice, 4, intlTag) : "—"}</td>
                                    {/if}
                                    {#if visibility.sl && !groupBySymbol}
                                        <td class="font-mono text-xs text-right text-[var(--danger-ink)]">{subTrade.stopLossPrice ? formatDecimalDynamic(subTrade.stopLossPrice, 4, intlTag) : "—"}</td>
                                    {/if}
                                    {#if visibility.slAtr && !groupBySymbol}
                                        <td class="font-mono text-xs text-right text-[var(--text-secondary)] whitespace-nowrap">
                                            {(() => {
                                                if (!subTrade?.entryPrice || !subTrade?.stopLossPrice || !subTrade?.atrValue || subTrade.atrValue.isZero() || subTrade.stopLossPrice.isZero()) return "—";
                                                const dist = subTrade.entryPrice.minus(subTrade.stopLossPrice).abs();
                                                const mult = dist.div(subTrade.atrValue);
                                                return formatDecimalFixed(mult, 2, intlTag) + "x";
                                            })()}
                                        </td>
                                    {/if}
                                    {#if visibility.atr && !groupBySymbol}
                                        <td class="font-mono text-xs text-right text-[var(--text-secondary)] whitespace-nowrap">
                                            {subTrade?.atrValue ? formatDecimalDynamic(subTrade.atrValue, 4, intlTag) : "—"}
                                        </td>
                                    {/if}
                                    {#if visibility.size && !groupBySymbol}
                                        <td class="font-mono text-xs text-right">{subTrade.positionSize ? formatDecimalDynamic(subTrade.positionSize, 4, intlTag) : "—"}</td>
                                    {/if}
                                    {#if visibility.entryFee && !groupBySymbol}
                                        <td class="font-mono text-xs text-right text-[var(--warning-ink)]">
                                            {#if getEntryFee(subTrade)}
                                                <span class="flex items-center justify-end gap-1">
                                                    <span>-{formatDecimalDynamic(getEntryFee(subTrade)!, 2, intlTag)}</span>
                                                    <span class="text-[9px] px-1 py-0.2 rounded font-bold bg-[var(--bg-tertiary)] border border-[var(--border-color)]">
                                                        {getEntryFeeType(subTrade)}
                                                    </span>
                                                </span>
                                            {:else}
                                                —
                                            {/if}
                                        </td>
                                    {/if}
                                    {#if visibility.exitFee && !groupBySymbol}
                                        <td class="font-mono text-xs text-right text-[var(--warning-ink)]">
                                            {#if getExitFee(subTrade)}
                                                <span class="flex items-center justify-end gap-1">
                                                    <span>-{formatDecimalDynamic(getExitFee(subTrade)!, 2, intlTag)}</span>
                                                    <span class="text-[9px] px-1 py-0.2 rounded font-bold bg-[var(--bg-tertiary)] border border-[var(--border-color)]">
                                                        {getExitFeeType(subTrade)}
                                                    </span>
                                                </span>
                                            {:else}
                                                —
                                            {/if}
                                        </td>
                                    {/if}
                                    {#if visibility.totalFees}
                                        <td class="font-mono text-xs text-right text-[var(--warning-ink)]">
                                            -{formatDecimalDynamic(getTotalFees(subTrade), 2, intlTag)}
                                        </td>
                                    {/if}
                                    {#if visibility.funding && !groupBySymbol}
                                        <td class="font-mono text-xs text-right">{subTrade.fundingFee ? formatFunding(subTrade.fundingFee) : "—"}</td>
                                    {/if}
                                    {#if visibility.rr && !groupBySymbol}
                                        {@const subRrVal = getTradeRR(subTrade)}
                                        <td
                                            class="font-mono text-xs text-right whitespace-nowrap font-bold"
                                            class:text-[var(--success-ink)]={subRrVal?.gt(2)}
                                            class:text-[var(--warning-ink)]={subRrVal && subRrVal.gt(1) && subRrVal.lte(2)}
                                            class:text-[var(--danger-ink)]={subRrVal?.lt(0)}
                                        >
                                            {subRrVal ? `${formatDecimalDynamic(subRrVal, 2, intlTag)}R` : "—"}
                                        </td>
                                    {/if}
                                    {#if visibility.mae && !groupBySymbol}
                                        <td class="font-mono text-xs text-right text-[var(--danger-ink)] whitespace-nowrap">
                                            {subTrade?.mae ? formatDecimalDynamic(subTrade.mae, 2, intlTag) : "—"}
                                        </td>
                                    {/if}
                                    {#if visibility.mfe && !groupBySymbol}
                                        <td class="font-mono text-xs text-right text-[var(--success-ink)] whitespace-nowrap">
                                            {subTrade?.mfe ? formatDecimalDynamic(subTrade.mfe, 2, intlTag) : "—"}
                                        </td>
                                    {/if}
                                    {#if visibility.efficiency && !groupBySymbol}
                                        <td class="font-mono text-xs text-right whitespace-nowrap">
                                            {subTrade?.efficiency ? `${(subTrade.efficiency.times(100)).toFixed(0)}%` : "—"}
                                        </td>
                                    {/if}
                                    {#if visibility.duration && !groupBySymbol}
                                        <td class="text-xs text-[var(--text-secondary)]">{formatDuration(subTrade.entryDate, subTrade.exitDate, subTrade.date)}</td>
                                    {/if}
                                    {#if visibility.status}
                                        <td class="text-center whitespace-nowrap">
                                            {#if subTrade.unresolvedSince !== undefined}
                                                <span class="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider inline-block bg-warning-paired">
                                                    {$_("journal.unresolved.badge")}
                                                </span>
                                            {:else}
                                                <span
                                                    class="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider inline-block"
                                                    class:bg-success-paired={subTrade.status === 'Won'}
                                                    class:bg-danger-paired={subTrade.status === 'Lost'}
                                                    class:bg-[var(--bg-tertiary)]={subTrade.status !== 'Won' && subTrade.status !== 'Lost'}
                                                    class:text-[var(--text-secondary)]={subTrade.status !== 'Won' && subTrade.status !== 'Lost'}
                                                    class:border={subTrade.status !== 'Won' && subTrade.status !== 'Lost'}
                                                    class:border-[var(--border-color)]={subTrade.status !== 'Won' && subTrade.status !== 'Lost'}
                                                >
                                                    {subTrade.status === 'Won' ? $_("journal.filterWon") : subTrade.status === 'Lost' ? $_("journal.filterLost") : subTrade.status === 'Open' ? $_("journal.filterOpen") : subTrade.status === 'Closed' ? $_("journal.filterClosed") : subTrade.status}
                                                </span>
                                            {/if}
                                        </td>
                                    {/if}
                                    {#if visibility.screenshot && !groupBySymbol}
                                        <td class="text-center whitespace-nowrap">
                                            {#if subTrade?.screenshot}
                                                <!-- FEAT-0613 escape: the screenshot thumbnail is the image itself; the primitive would impose height and padding -->
                                                <button
                                                    type="button"
                                                    class="group relative inline-block rounded overflow-hidden border border-[var(--border-color)] hover:border-[var(--accent-ink)] transition-all shadow-xs cursor-pointer align-middle"
                                                    onmouseenter={(e) => updateHoverPosition(e, subTrade.screenshot!, subTrade.symbol)}
                                                    onmousemove={(e) => updateHoverPosition(e, subTrade.screenshot!, subTrade.symbol)}
                                                    onmouseleave={handleThumbnailMouseLeave}
                                                    onclick={(e) => openLightbox(subTrade.screenshot!, subTrade.symbol, e)}
                                                    aria-label={$_("journal.viewScreenshot")}
                                                >
                                                    <img
                                                        src={subTrade.screenshot}
                                                        alt={$_("journal.chartAlt", { values: { symbol: subTrade.symbol } })}
                                                        class="w-12 h-7 object-cover transition-transform duration-200 group-hover:scale-110"
                                                        loading="lazy"
                                                    />
                                                    <div class="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                                        <span class="text-white inline-flex items-center">{@html icons.eye}</span>
                                                    </div>
                                                </button>
                                            {:else}
                                                <span class="text-[var(--text-secondary)] text-xs">—</span>
                                            {/if}
                                        </td>
                                    {/if}
                                    {#if visibility.tags && !groupBySymbol}
                                        <td class="text-xs whitespace-nowrap">
                                            {#if subTrade?.tags && subTrade.tags.length > 0}
                                                <div class="flex items-center gap-1 flex-wrap max-w-[140px]">
                                                    {#each subTrade.tags as tag}
                                                        <span class="text-[9px] px-1 py-0.2 rounded bg-[var(--bg-tertiary)] border border-[var(--border-color)]">
                                                            {tag}
                                                        </span>
                                                    {/each}
                                                </div>
                                            {:else}
                                                —
                                            {/if}
                                        </td>
                                    {/if}
                                    {#if visibility.notes && !groupBySymbol}
                                        <td class="text-xs text-[var(--text-secondary)] max-w-[120px] truncate" title={subTrade?.notes || ""}>
                                            {subTrade?.notes || "—"}
                                        </td>
                                    {/if}
                                    {#if visibility.pnl}
                                        <td class="col-pnl font-mono text-xs font-bold text-right" class:text-[var(--success-ink)]={!subUnresolved && subPnl.gte(0)} class:text-[var(--danger-ink)]={!subUnresolved && subPnl.lt(0)}>
                                            {#if subUnresolved}
                                                <span title={$_("journal.unresolved.badge")}>—</span>
                                            {:else}
                                                {subPnl.gte(0) ? "+" : ""}{formatDecimalDynamic(subPnl, 2, intlTag)}
                                            {/if}
                                        </td>
                                    {/if}
                                    {#if visibility.action}
                                        <td class="col-action text-center">
                                            <Button
                                                variant="outline"
                                                size="xs"
                                                extraClasses=""
                                                onClick={() => onOpenTradeDetail?.(subTrade)}
                                                title={$_("journal.drawer.title")}
                                                ariaLabel={$_("journal.drawer.title")}
                                            >
                                                <span class="inline-flex items-center">{@html icons.eye}</span>
                                            </Button>
                                        </td>
                                    {/if}
                                </tr>
                            {/each}
                        {/if}
                    {/each}
                {/if}
            </tbody>
        </table>
    </div>

    <!-- Pagination Controls -->
    <div class="table-pagination flex flex-wrap items-center justify-between gap-3 p-3 border-t border-[var(--border-color)] bg-[var(--bg-secondary)] text-xs">
        <div class="flex items-center gap-2">
            <span class="text-[var(--text-secondary)]">{$_("journal.table.itemsPerPage")}:</span>
            <div class="w-20">
                <SelectDropdown
                    floating
                    id="journal-items-per-page"
                    testId="items-per-page-select"
                    label={$_("journal.table.itemsPerPage")}
                    value={String(itemsPerPage)}
                    options={itemsPerPageOptions}
                    onSelect={(v) => {
                        itemsPerPage = Number(v); // audit: safe — pagination page-size integer, not a financial value
                        handleItemsPerPageChange();
                    }}
                />
            </div>
        </div>

        <div class="flex items-center gap-3">
            <span class="text-[var(--text-secondary)] font-mono">
                {$_("journal.pagination.page")} {safeCurrentPage} {$_("journal.pagination.of")} {Math.max(1, totalPages)}
            </span>
            <div class="flex items-center gap-1">
                <Button
                    variant="outline"
                    size="xs"
                    extraClasses=""
                    disabled={safeCurrentPage <= 1}
                    onClick={() => handlePageChange(safeCurrentPage - 1)}
                >
                    ‹ {$_("journal.pagination.prev")}
                </Button>
                <Button
                    variant="outline"
                    size="xs"
                    extraClasses=""
                    disabled={safeCurrentPage >= totalPages}
                    onClick={() => handlePageChange(safeCurrentPage + 1)}
                >
                    {$_("journal.pagination.next")} ›
                </Button>
            </div>
        </div>
    </div>
</div>

<!-- Hover-Zoom Floating Card (Clean, bündig & Cursor-nah) -->
{#if activeHoverScreenshot}
    <div
        class="fixed z-50 pointer-events-none rounded-xl overflow-hidden border border-[var(--border-color)] glass-panel shadow-2xl transition-transform duration-75"
        style="left: {activeHoverScreenshot.x}px; top: {activeHoverScreenshot.y}px; width: min(440px, calc(100vw - 32px));"
    >
        <img
            src={activeHoverScreenshot.url}
            alt={$_("journal.chartPreviewAlt", { values: { symbol: activeHoverScreenshot.symbol } })}
            class="w-full h-auto max-h-[300px] object-cover block bg-black"
        />
        <div class="px-3 py-1.5 bg-[var(--bg-secondary)] flex items-center justify-between text-xs border-t border-[var(--border-color)]">
            <span class="font-bold flex items-center gap-1.5 text-[var(--text-primary)]">
                <span>📊</span>
                <span>{activeHoverScreenshot.symbol}</span>
            </span>
            <span class="text-[var(--text-secondary)] text-[11px]">{$_("journal.fullscreenHint")}</span>
        </div>
    </div>
{/if}

<!-- Lightbox Modal -->
{#if activeLightboxScreenshot}
    <div
        class="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        onclick={closeLightbox}
        onkeydown={(e) => e.key === "Escape" && closeLightbox()}
    >
        <div
            class="relative max-w-5xl max-h-[90vh] glass-panel rounded-xl overflow-hidden shadow-2xl border border-[var(--border-color)] flex flex-col"
            role="document"
            tabindex="-1"
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => e.stopPropagation()}
        >
            <div class="p-3 bg-[var(--bg-secondary)] border-b border-[var(--border-color)] flex items-center justify-between">
                <h4 class="text-sm font-bold flex items-center gap-2">
                    <span>📷</span>
                    <span>{$_("journal.chartScreenshot", { values: { symbol: activeLightboxScreenshot.symbol } })}</span>
                </h4>
                <Button
                    variant="ghost-muted"
                    size="xs"
                    extraClasses=""
                    onClick={closeLightbox}
                    ariaLabel={$_("journal.closeLightbox")}
                >
                    ✕
                </Button>
            </div>
            <div class="p-2 overflow-auto flex items-center justify-center bg-black/20">
                <img
                    src={activeLightboxScreenshot.url}
                    alt={$_("journal.chartFullAlt", { values: { symbol: activeLightboxScreenshot.symbol } })}
                    class="max-w-full max-h-[80vh] object-contain rounded-lg"
                />
            </div>
        </div>
    </div>
{/if}

<style>
    .journal-table-container {
        display: flex;
        flex-direction: column;
        width: 100%;
        background: var(--bg-primary);
        border-radius: var(--border-radius);
        overflow: hidden;
    }

    .table-responsive-wrapper {
        width: 100%;
        overflow-x: auto;
        position: relative;
    }

    .journal-table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0;
        text-align: left;
    }

    .journal-table th {
        background: var(--bg-secondary);
        color: var(--text-secondary);
        font-weight: var(--font-semibold);
        font-size: var(--text-xs);
        padding: 0.65rem 0.85rem;
        border-bottom: 1px solid var(--border-color);
        white-space: nowrap;
        user-select: none;
    }

    .journal-table th.sortable {
        cursor: pointer;
    }

    .journal-table th.sortable:hover {
        color: var(--text-primary);
        background: var(--bg-tertiary);
    }

    .journal-table td {
        padding: 0.65rem 0.85rem;
        border-bottom: 1px solid var(--border-color);
        color: var(--text-primary);
        background: var(--bg-primary);
    }

    .table-row:hover td {
        background: var(--bg-secondary);
    }

    .group-header-row td {
        background: var(--bg-secondary);
    }

    .nested-trade-row td {
        background: var(--bg-tertiary);
        opacity: 0.95;
    }

    /* Only the select and date columns are pinned so the scrollable middle
       stays usable; symbol, P/L and action scroll with the rest. */
    .sticky-col.col-select {
        position: sticky;
        left: 0;
        z-index: 11;
        width: 2.25rem;
        min-width: 2.25rem;
        padding-left: 0.5rem;
        padding-right: 0.5rem;
    }

    .sticky-col.col-date {
        position: sticky;
        left: 0;
        z-index: 10;
        box-shadow: 3px 0 6px -2px rgba(0, 0, 0, 0.2);
    }

    .journal-table.has-selection .sticky-col.col-date {
        left: 2.25rem;
    }

    .journal-table tr.selected-row td {
        background: var(--bg-tertiary);
    }

    .journal-table thead th.sticky-col {
        z-index: 20;
    }







</style>
