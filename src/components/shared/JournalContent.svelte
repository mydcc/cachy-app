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
    import { journalSymbol } from "../../lib/journalSymbol";
    import { tradeState } from "../../stores/trade.svelte";
    import { settingsState } from "../../stores/settings.svelte";
    import { journalState } from "../../stores/journal.svelte";
    import { paperState } from "../../stores/paperTrading.svelte";
    import { uiState } from "../../stores/ui.svelte";
    import { modalState } from "../../stores/modal.svelte";
    import { app } from "../../services/app";
    import { imgbbService } from "../../services/imgbbService";
    import { calculator } from "../../lib/calculator";
    import {
        calculateTradeRMultiple,
        isClosedTradeStatus,
    } from "../../lib/calculators/stats";
    import { normalizeRepairTimeframe } from "../../lib/journalEntry";
    import { sortJournalRows } from "../../lib/journalSort";
    import { dataRepairService } from "../../services/dataRepairService";
    import {
        journalStorageService,
        type JournalQuotaStatus,
    } from "../../services/journalStorageService";
    import { createBackup } from "../../services/backupService";
    import {
        getBackupReminderStatus,
        snoozeBackupReminder,
        subscribeBackupReminder,
    } from "../../services/backupReminderService";
    import {
        isJournalDateInRange,
        journalDateRange,
    } from "../../lib/journalDateRange";
    import { _ } from "../../locales/i18n";
    import { formatDecimalFixed, groupThousands } from "../../lib/i18n/formatDecimal";
    // FEAT-0998 - figures are written in the app's language.
    import type { TranslationKey } from "../../locales/schema";
    import { CONSTANTS, icons } from "../../lib/constants";
    import { browser } from "$app/env";
    import { getComputedColor } from "../../utils/colors";
    import type { WindowBase } from "../../lib/windows/WindowBase.svelte";
    import type { JournalEntry, JournalTableRow, JournalGroupSummary } from "../../stores/types";
    import { directionOfSide } from "../../lib/tradeDirection";

    import JournalTabStrip from "./journal/JournalTabStrip.svelte";
    import JournalSyncButton from "./journal/JournalSyncButton.svelte";
    import ModalFrame from "./ModalFrame.svelte";
    import ImportUnresolvedList from "./journal/ImportUnresolvedList.svelte";
    import ImportReviewModal from "./journal/ImportReviewModal.svelte";
    import { importReview } from "../../stores/importReview.svelte";
    import { Decimal } from "decimal.js";
    import { onMount, untrack, onDestroy } from "svelte";

    // Journal Sub-Components
    import JournalFilters from "./journal/JournalFilters.svelte";
    import JournalStatistics from "./journal/JournalStatistics.svelte";
    import JournalTable from "./journal/JournalTable.svelte";
    import JournalCharts from "./journal/JournalCharts.svelte";
    import JournalDeepDive from "./journal/JournalDeepDive.svelte";
    import JournalBotCards from "./journal/JournalBotCards.svelte";
    import JournalBulkTimeframeBar from "./journal/JournalBulkTimeframeBar.svelte";
    import {
        applyGridMarks,
        botTrackRecordsBase,
        entriesForTradeMode,
        matchesOriginFilter,
        modeForBot,
        unattributedClosedCount,
        type GridMarkInput,
        type JournalOriginFilter,
    } from "../../lib/botTrackRecord";
    import { readBots } from "../../services/alertEngine/botStore";
    import { readGrids, readGridStates } from "../../services/alertEngine/gridStore";
    import { alertState } from "../../stores/alerts.svelte";
    import { marketState } from "../../stores/market.svelte";
    import { gridOwnedAmount, gridUnrealizedPnl } from "../../lib/gridPositionShare";
    import TradeDetailDrawer from "./journal/TradeDetailDrawer.svelte";

  import Button from "./Button.svelte";
    interface Props {
        window?: WindowBase;
    }

    let { window: win }: Props = $props();

    // Top-Level Main Tab State
    type JournalMainTab = "overview" | "table" | "deepDive" | "bots";
    let activeMainTab: JournalMainTab = $state("table");

    // State for Chart Preset within Overview
    let activePreset = $state("performance");

    // Drawer state
    let activeTradeIdForDetail: number | string | null = $state(null);
    let activeTradeForDetail = $derived(
        activeTradeIdForDetail
            ? journalState.entries.find((t) => t.id === activeTradeIdForDetail) || null
            : null
    );
    let isDrawerOpen = $state(false);

    // --- Cheat Code Logic ---
    const CODE_UNLOCK = "VIPENTE2026";
    const CODE_LOCK = "VIPDEEPDIVE";
    const CODE_SPACE = "VIPSPACE2026";
    const CODE_BONUS = "BONUS";
    const CODE_STREAK = "STREAK";

    const MAX_CODE_LENGTH = Math.max(
        CODE_UNLOCK.length,
        CODE_LOCK.length,
        CODE_SPACE.length,
        CODE_BONUS.length,
        CODE_STREAK.length,
    );

    let inputBuffer: string[] = [];

    function handleKeydown(event: KeyboardEvent) {
        const target = event.target as HTMLElement;
        if (
            target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable
        )
            return;

        const key = event.key.toUpperCase();
        if (key.length === 1) {
            inputBuffer.push(key);
            if (inputBuffer.length > MAX_CODE_LENGTH) {
                inputBuffer.shift();
            }

            const bufferStr = inputBuffer.join("");

            if (bufferStr.endsWith(CODE_UNLOCK)) {
                if (settingsState.entitlement.isPro && uiState.currentTheme === "VIP") {
                    unlockDeepDive();
                }
            } else if (bufferStr.endsWith(CODE_LOCK)) {
                lockDeepDive();
            } else if (bufferStr.endsWith(CODE_SPACE)) {
                if (settingsState.entitlement.isPro && uiState.currentTheme === "VIP") {
                    activateVipSpace();
                }
            }
        }
    }

    function unlockDeepDive() {
        if (settingsState.isDeepDiveUnlocked) return;
        settingsState.isDeepDiveUnlocked = true;
        uiState.showToast($_("journal.messages.unlocked"), "success");
        inputBuffer = [];
    }

    function lockDeepDive() {
        if (!settingsState.isDeepDiveUnlocked) return;
        settingsState.isDeepDiveUnlocked = false;
        uiState.showToast($_("journal.messages.deactivated"), "info");
        inputBuffer = [];
    }

    function activateVipSpace() {
        uiState.showToast($_("journal.messages.vipSpaceUnlocked"), "success");
        inputBuffer = [];
        setTimeout(() => {
            if (browser) {
                window.open("https://metaverse.bitunix.cyou", "_blank");
            }
        }, 2000);
    }

    let quotaStatus = $state<JournalQuotaStatus | null>(null);
    let quotaWarningDismissed = $state(false);
    let quotaCriticalAlerted = false;
    let quotaDisplayPercent = $derived(
        quotaStatus ? Math.min(100, Math.round(quotaStatus.percentUsed)) : 0,
    );
    let isQuotaBannerVisible = $derived(
        Boolean(
            quotaStatus &&
                quotaStatus.level !== "ok" &&
                !(quotaStatus.level === "warning" && quotaWarningDismissed),
        ),
    );
    let backupReminderVersion = $state(0);
    let isExportingBackup = $state(false);
    let backupReminder = $derived.by(() => {
        void backupReminderVersion;
        if (journalState.hydrationState !== "ready") return null;
        return getBackupReminderStatus(journalState.entries.length);
    });

    $effect(() => {
        const bump = () => {
            backupReminderVersion += 1;
        };
        const unsubscribe = subscribeBackupReminder(bump);
        const onStorage = (event: StorageEvent) => {
            if (
                event.key === null ||
                event.key === CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY
            ) {
                bump();
            }
        };
        const onFocus = () => bump();
        const onVisibility = () => {
            if (document.visibilityState === "visible") bump();
        };
        window.addEventListener("storage", onStorage);
        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            unsubscribe();
            window.removeEventListener("storage", onStorage);
            window.removeEventListener("focus", onFocus);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    });

    $effect(() => {
        const nextCheckAt = backupReminder?.nextCheckAt ?? null;
        if (nextCheckAt === null) return;
        const delayMs = Math.min(2_147_483_647, Math.max(0, nextCheckAt - Date.now()));
        const timer = setTimeout(() => {
            backupReminderVersion += 1;
        }, delayMs);
        return () => clearTimeout(timer);
    });

    async function handleReminderJsonBackup() {
        if (isExportingBackup) return;
        const useEncryption = await modalState.show(
            $_("settings.system.dataMaintenance"),
            $_("app.backupEncryptQuestion"),
            "confirm",
        );
        let password = "";

        if (useEncryption) {
            const result = await modalState.show(
                $_("settings.system.dataMaintenance"),
                $_("app.backupPasswordPrompt"),
                "prompt",
            );
            password = typeof result === "string" ? result : "";

            if (!password) {
                uiState.showError($_("app.backupPasswordRequired"));
                return;
            }
        }

        try {
            isExportingBackup = true;
            const result = await createBackup(password);
            if (result.downloaded && !result.journalIncluded) {
                uiState.showError($_("storage.backupJournalUnavailable"));
            }
        } catch {
            uiState.showError($_("storage.backupExportFailed"));
        } finally {
            isExportingBackup = false;
        }
    }

    async function refreshQuotaStatus() {
        if (typeof journalStorageService?.getQuotaStatus !== "function") return;
        try {
            const status = await journalStorageService.getQuotaStatus();
            quotaStatus = status;
            if (status.level === "critical" && !quotaCriticalAlerted) {
                quotaCriticalAlerted = true;
                uiState.showError("storage.quotaExceeded");
            }
        } catch {
            // Ignore quota probe errors so the journal stays responsive
        }
    }

    onMount(() => {
        window.addEventListener("keydown", handleKeydown);
        void refreshQuotaStatus();
        const unsubscribeQuota =
            typeof journalStorageService?.subscribeCommits === "function"
                ? journalStorageService.subscribeCommits(() => {
                      void refreshQuotaStatus();
                  })
                : null;

        // Defer network kline repairs until the Journal is actually opened (FEAT-0957).
        let cancelIdle: (() => void) | null = null;
        const winIdle = window as Window & {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
            cancelIdleCallback?: (id: number) => void;
        };
        const runRepair = () => {
            if (typeof journalState.ensureBackgroundRepair === "function") {
                void journalState.ensureBackgroundRepair();
            }
        };
        if (typeof winIdle.requestIdleCallback === "function") {
            const idleId = winIdle.requestIdleCallback(runRepair, { timeout: 4000 });
            cancelIdle = () => winIdle.cancelIdleCallback?.(idleId);
        } else {
            const timerId = window.setTimeout(runRepair, 0);
            cancelIdle = () => window.clearTimeout(timerId);
        }

        return () => {
            window.removeEventListener("keydown", handleKeydown);
            cancelIdle?.();
            unsubscribeQuota?.();
        };
    });

    // --- Theme Color Management ---
    let themeColors = $state({
        success: "var(--success-color)",
        danger: "var(--danger-color)",
        warning: "var(--warning-color)",
        accent: "var(--accent-color)",
        textSecondary: "var(--text-secondary)",
    });

    function updateThemeColors() {
        if (!browser) return;
        setTimeout(() => {
            themeColors = {
                success: getComputedColor("--success-color") || "#10b981",
                danger: getComputedColor("--danger-color") || "#ef4444",
                warning: getComputedColor("--warning-color") || "#f59e0b",
                accent: getComputedColor("--accent-color") || "#3b82f6",
                textSecondary: getComputedColor("--text-secondary") || "#64748b",
            };
        }, 0);
    }

    $effect(() => {
        void uiState.currentTheme;
        untrack(() => updateThemeColors());
    });

    // --- Table State ---
    type SortField = keyof JournalEntry | "duration" | "totalFees" | "entryFee" | "exitFee";
    let currentPage = $state(1);
    let itemsPerPage = $state(10);
    let sortField: SortField = $state("date");
    let sortDirection: "asc" | "desc" = $state("desc");
    let filterDateStart = $state("");
    let filterDateEnd = $state("");
    let selectedTag = $state("");
    let groupBySymbol = $state(false);
    let showColumnSettings = $state(false);
    // FEAT-0825 / ADR-0028 — the journal opens on the active account's
    // trades: the paper account's while paper trading is on, the live ones
    // otherwise. Read once at open, never followed: the switch is the
    // trader's from then on, and "all" stays the explicit, opt-in way to see
    // both accounts side by side.
    let tradeMode: "live" | "paper" | "all" = $state(paperState.enabled ? "paper" : "live");

    let liveTradesCount = $derived(
        journalState.entries.filter((t) => !t.isPaper).length,
    );
    let paperTradesCount = $derived(
        journalState.entries.filter((t) => t.isPaper).length,
    );

    const COLUMN_VISIBILITY_STORAGE_KEY = "cachy_journal_columns_v1";

    const STANDARD_COLUMN_VISIBILITY: Record<string, boolean> = {
        date: true,
        symbol: true,
        type: true,
        entry: true,
        exit: true,
        sl: true,
        slAtr: false,
        atr: false,
        size: true,
        entryFee: false,
        exitFee: false,
        totalFees: true,
        funding: false,
        pnl: true,
        rr: true,
        mae: false,
        mfe: false,
        efficiency: false,
        duration: false,
        status: true,
        screenshot: false,
        tags: false,
        notes: false,
        action: true,
    };

    function loadInitialColumnVisibility(): Record<string, boolean> {
        if (!browser) return { ...STANDARD_COLUMN_VISIBILITY };
        try {
            const raw = localStorage.getItem(COLUMN_VISIBILITY_STORAGE_KEY);
            if (!raw) return { ...STANDARD_COLUMN_VISIBILITY };
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            const next: Record<string, boolean> = { ...STANDARD_COLUMN_VISIBILITY };
            for (const key of Object.keys(STANDARD_COLUMN_VISIBILITY)) {
                if (typeof parsed[key] === "boolean") {
                    next[key] = parsed[key];
                }
            }
            return next;
        } catch {
            return { ...STANDARD_COLUMN_VISIBILITY };
        }
    }

    // Column Visibility State - defaults to standard preset (persisted in localStorage)
    let columnVisibility: Record<string, boolean> = $state(
        loadInitialColumnVisibility(),
    );

    $effect(() => {
        if (!browser) return;
        try {
            localStorage.setItem(
                COLUMN_VISIBILITY_STORAGE_KEY,
                JSON.stringify(columnVisibility),
            );
        } catch {
            // Ignore storage quota / private mode failures
        }
    });

    const columnVisibilityKeys = Object.keys(columnVisibility);

    type ColumnLabelKey = TranslationKey;
    /** Localized name for each column key shown in the settings popover. */
    const columnLabels: Record<string, ColumnLabelKey> = {
        date: "journal.table.date",
        symbol: "journal.table.symbol",
        type: "journal.table.type",
        entry: "journal.table.entry",
        exit: "journal.table.exit",
        sl: "journal.table.sl",
        slAtr: "journal.table.slAtr",
        atr: "journal.table.atr",
        size: "journal.table.size",
        entryFee: "journal.table.entryFee",
        exitFee: "journal.table.exitFee",
        totalFees: "journal.table.totalFees",
        funding: "journal.table.funding",
        pnl: "journal.table.pnl",
        rr: "journal.table.rr",
        mae: "journal.table.mae",
        mfe: "journal.table.mfe",
        efficiency: "journal.table.efficiency",
        duration: "journal.table.duration",
        status: "journal.table.status",
        screenshot: "journal.table.screenshot",
        tags: "journal.table.tags",
        notes: "journal.table.notes",
        action: "journal.table.action",
    };

    function applyColumnPreset(preset: "compact" | "standard" | "fees" | "all") {
        if (preset === "compact") {
            columnVisibility = {
                date: true,
                symbol: true,
                type: true,
                entry: true,
                exit: true,
                sl: false,
                slAtr: false,
                atr: false,
                size: false,
                entryFee: false,
                exitFee: false,
                totalFees: false,
                funding: false,
                pnl: true,
                rr: false,
                mae: false,
                mfe: false,
                efficiency: false,
                duration: false,
                status: true,
                screenshot: false,
                tags: false,
                notes: false,
                action: true,
            };
        } else if (preset === "standard") {
            columnVisibility = {
                date: true,
                symbol: true,
                type: true,
                entry: true,
                exit: true,
                sl: true,
                slAtr: false,
                atr: false,
                size: true,
                entryFee: false,
                exitFee: false,
                totalFees: true,
                funding: false,
                pnl: true,
                rr: true,
                mae: false,
                mfe: false,
                efficiency: false,
                duration: false,
                status: true,
                screenshot: false,
                tags: false,
                notes: false,
                action: true,
            };
        } else if (preset === "fees") {
            columnVisibility = {
                date: true,
                symbol: true,
                type: true,
                entry: true,
                exit: true,
                sl: false,
                slAtr: false,
                atr: false,
                size: true,
                entryFee: true,
                exitFee: true,
                totalFees: true,
                funding: true,
                pnl: true,
                rr: false,
                mae: false,
                mfe: false,
                efficiency: false,
                duration: false,
                status: true,
                screenshot: false,
                tags: false,
                notes: false,
                action: true,
            };
        } else if (preset === "all") {
            columnVisibility = {
                date: true,
                symbol: true,
                type: true,
                entry: true,
                exit: true,
                sl: true,
                slAtr: true,
                atr: true,
                size: true,
                entryFee: true,
                exitFee: true,
                totalFees: true,
                funding: true,
                pnl: true,
                rr: true,
                mae: true,
                mfe: true,
                efficiency: true,
                duration: true,
                status: true,
                screenshot: true,
                tags: true,
                notes: true,
                action: true,
            };
        }
    }

    function sortTrades(
        trades: JournalTableRow[],
        field: string,
        direction: "asc" | "desc",
    ): JournalTableRow[] {
        return sortJournalRows(trades, field, direction);
    }
    let journalSearchQuery = $derived(tradeState.journalSearchQuery);
    let journalFilterStatus = $derived(tradeState.journalFilterStatus);

    let allAvailableTags = $derived.by(() => {
        const set = new Set<string>();
        for (const entry of journalState.entries) {
            if (entry.tags) {
                for (const t of entry.tags) {
                    if (t.trim()) set.add(t.trim());
                }
            }
        }
        return Array.from(set).sort();
    });

    /** Distinct symbols in the active mode, for the filter dropdown. */
    let availableSymbols = $derived.by(() => {
        const set = new Set<string>();
        for (const entry of journalState.entries) {
            if (tradeMode === "live" && entry.isPaper) continue;
            if (tradeMode === "paper" && !entry.isPaper) continue;
            const symbol = journalSymbol(entry.symbol?.trim());
            if (symbol) set.add(symbol);
        }
        return Array.from(set).sort();
    });

    let selectedSymbol = $state("");

    // --- FEAT-0812: the per-bot review surface ---
    let originFilter: JournalOriginFilter = $state("all");
    let selectedBotId = $state("");

    /**
     * The track record is the bot's whole history, not the table's current
     * slice. Narrowing a card to the rows it already produced would shrink
     * the card the moment the trader clicked it, which answers no question.
     *
     * FEAT-0825 / ADR-0028 — the whole history *of the account on screen*:
     * the account switch is not a slice of the table but the boundary the
     * item draws, so a `live` journal shows no paper bot's record.
     */
    let gridMarks = $derived.by(() => {
        const map = new Map<string, GridMarkInput>();
        if (activeMainTab !== "bots" || tradeMode === "live") return map;
        void alertState.gridsVersion;
        let grids: ReturnType<typeof readGrids>;
        let runtimeStates: ReturnType<typeof readGridStates>;
        try {
            grids = readGrids();
            runtimeStates = readGridStates();
        } catch {
            return map;
        }
        for (const grid of grids) {
            const owned = paperState.positions.find(
                (p) => p.origin === "bot" && p.botId === grid.id,
            );
            let unrealizedPnl: Decimal | null = new Decimal(0);
            if (owned) {
                const symData = marketState.data[owned.symbol];
                const mark = symData?.markPrice ?? symData?.lastPrice;
                unrealizedPnl = gridUnrealizedPnl(owned, mark);
            }
            map.set(grid.id, {
                strategyHash: owned?.strategyHash ?? null,
                hasOpenPosition: Boolean(owned && gridOwnedAmount(owned).gt(0)),
                unrealizedPnl,
                startedAtMs: runtimeStates[grid.id]?.startedAt ?? grid.provenance.created_at_ms,
            });
        }
        return map;
    });

    let botRecordsBase = $derived(
        botTrackRecordsBase(
            entriesForTradeMode(journalState.entries, tradeMode),
            alertState.botHashAliases,
        ),
    );
    let botRecords = $derived(applyGridMarks(botRecordsBase, gridMarks));

    let unattributedTrades = $derived(
        unattributedClosedCount(journalState.entries),
    );

    /**
     * botId → the rule's name today, or `null` when the rule is gone. The
     * record itself survives deletion (it lives on the entries); only the
     * label does not, and the card says so rather than showing a bare id
     * with no explanation.
     */
    /**
     * The rule store's names, or an empty map when it cannot be read. A
     * broken store costs the labels, not the figures — the ids still
     * identify the records, so the cards degrade rather than disappear.
     */
    /**
     * FEAT-0812 — a card the trader can see has to lead to rows they can see.
     *
     * Both entry points go through here (the card and the dropdown), because
     * the rule is about the selection, not about which control made it.
     */
    function selectBot(botId: string) {
        selectedBotId = botId;
        originFilter = botId === "" ? "all" : "bots";
        const needed = modeForBot(journalState.entries, botId, tradeMode);
        if (needed !== null) tradeMode = needed;
    }

    function readBotNames(): Map<string, string | null> {
        const names = new Map<string, string | null>();
        try {
            for (const bot of readBots()) {
                names.set(bot.id, bot.name ?? null);
            }
        } catch {
            // degraded rule store leaves single-entry labels empty
        }
        try {
            for (const grid of readGrids()) {
                names.set(grid.id, grid.name ?? null);
            }
        } catch {
            // degraded grid store leaves grid labels empty
        }
        return names;
    }

    let botNames = $derived.by(() => {
        // Re-read when the journal or grid store moves.
        void journalState.entries.length;
        void alertState.gridsVersion;
        const names = readBotNames();
        for (const record of botRecordsBase) {
            if (!names.has(record.botId)) {
                names.set(record.botId, null);
            }
        }
        return names;
    });

    let botOptions = $derived.by(() => {
        const seen = new Set<string>();
        const options: Array<{ id: string; label: string }> = [];
        for (const record of botRecordsBase) {
            if (seen.has(record.botId)) continue;
            seen.add(record.botId);
            const name = botNames.get(record.botId);
            options.push({
                id: record.botId,
                label: name === null || name === undefined ? record.botId : name,
            });
        }
        if (tradeMode !== "live") {
            void alertState.gridsVersion;
            try {
                for (const grid of readGrids()) {
                    if (!seen.has(grid.id)) {
                        seen.add(grid.id);
                        const name = botNames.get(grid.id);
                        options.push({
                            id: grid.id,
                            label:
                                name === null || name === undefined
                                    ? grid.id
                                    : name,
                        });
                    }
                }
            } catch {
                // degraded grid store leaves grid-only options empty
            }
        }
        return options;
    });

    // Drop a symbol selection the active mode no longer offers, so the table
    // cannot end up silently empty after switching Live/Paper/All.
    $effect(() => {
        if (selectedSymbol && !availableSymbols.includes(selectedSymbol)) {
            selectedSymbol = "";
        }
    });

    let processedTrades = $derived.by(() => {
        // Invariant expressions hoisted out of the filter loop so they are
        // computed once per re-derivation instead of once per trade.
        const query = journalSearchQuery.toLowerCase();
        const filterByLive = tradeMode === "live";
        const filterByPaper = tradeMode === "paper";
        const matchesAllStatus = journalFilterStatus === "all";
        const noTagSelected = selectedTag === "";
        // BUG-0757 — both bounds and the comparison come from one UTC helper.
        // Building the end with `setHours` here mixed local end-of-day with the
        // UTC start `Date.parse` produces, which dropped the last UTC hours of
        // the selected day in Europe/Berlin.
        const dateRange = journalDateRange(filterDateStart, filterDateEnd);
        const hasDateFilter =
            dateRange.startMs !== null || dateRange.endMs !== null;
        return journalState.entries.filter((trade) => {
            if (filterByLive && trade.isPaper) return false;
            if (filterByPaper && !trade.isPaper) return false;
            if (!matchesAllStatus && trade.status !== journalFilterStatus) return false;
            // FEAT-0812 — who made the trade, and optionally which bot.
            if (!matchesOriginFilter(trade, originFilter, selectedBotId)) return false;
            if (selectedSymbol && journalSymbol(trade.symbol?.trim()) !== selectedSymbol) return false;
            if (!noTagSelected && (!trade.tags || !trade.tags.includes(selectedTag))) return false;
            if (hasDateFilter && !isJournalDateInRange(trade.date, dateRange)) return false;
            if (query) {
                // Both spellings find the trade: as stored and as shown.
                if ((trade.symbol?.toLowerCase() ?? "").includes(query)) return true;
                if (journalSymbol(trade.symbol).toLowerCase().includes(query)) return true;
                if (trade.notes && trade.notes.toLowerCase().includes(query)) return true;
                if (trade.tags && trade.tags.some((t) => t.toLowerCase().includes(query))) return true;
                return false;
            }
            return true;
        });
    });

    let groupedTrades: JournalGroupSummary[] = $derived.by(() => {
        if (activeMainTab !== "table" || !groupBySymbol) return [];
        const tradesBySymbol = new Map<string, JournalEntry[]>();
        for (const t of processedTrades) {
            const symbol = journalSymbol(t.symbol);
            let bucket = tradesBySymbol.get(symbol);
            if (!bucket) {
                bucket = [];
                tradesBySymbol.set(symbol, bucket);
            }
            bucket.push(t);
        }
        const performance = calculator.calculateSymbolPerformance(processedTrades);
        // BUG-1047: a trade whose result is missing stays in sight, but counts
        // nothing, also where it is the only one of its symbol.
        const none = { totalTrades: 0, wonTrades: 0, totalProfitLoss: new Decimal(0) };
        const missing = processedTrades
            .filter((t) => t.unresolvedSince !== undefined && !(journalSymbol(t.symbol) in performance))
            .map((t) => [journalSymbol(t.symbol), none] as const);
        return [...Object.entries(performance), ...new Map(missing)].map(([symbol, data]) => {
            const symbolTrades = tradesBySymbol.get(symbol) ?? [];
            let totalFees = new Decimal(0);
            let rrSum = new Decimal(0);
            let rrCount = 0;

            for (const t of symbolTrades) {
                if (t.unresolvedSince !== undefined || t.resultInCloseRow === true) continue;
                const fee =
                    t.totalFees && t.totalFees.gt(0)
                        ? t.totalFees
                        : new Decimal(t.entryFee || 0).plus(t.exitFee || 0);
                totalFees = totalFees.plus(fee);
                const rVal = calculateTradeRMultiple(t);
                if (rVal !== null) {
                    rrSum = rrSum.plus(rVal);
                    rrCount++;
                }
            }

            return {
                id: `group-${symbol}`,
                symbol,
                isGroup: true as const,
                totalTrades: data.totalTrades,
                wonTrades: data.wonTrades,
                totalProfitLoss: data.totalProfitLoss,
                date: new Date().toISOString(),
                tradeType: "group" as const,
                entryPrice: new Decimal(0),
                totalNetProfit: data.totalProfitLoss,
                totalRR: rrCount > 0 ? rrSum.div(rrCount) : new Decimal(0),
                rrUnknown: rrCount === 0,
                totalFees,
                status: "Group" as const,
                trades: symbolTrades,
            };
        });
    });

    let displayTrades: JournalTableRow[] = $derived(
        groupBySymbol ? groupedTrades : processedTrades,
    );
    let sortedTrades = $derived(
        sortTrades(displayTrades, sortField, sortDirection),
    );

    // --- FEAT-0958: fail-closed multi-select & bulk timeframe assignment ---
    let selectedIds = $state(new Set<string>());
    let isBulkRepairing = $state(false);
    let bulkRepairingCount = $state(0);
    let bulkRepairDone = $state(0);
    let lastFilterSignature = "";
    let lastPrunedTrades: JournalEntry[] | null = null;
    let cachedVisibleIds: Set<string> | null = null;

    $effect(() => {
        const filterSignature = [
            journalSearchQuery,
            journalFilterStatus,
            selectedTag,
            selectedSymbol,
            tradeMode,
            originFilter,
            selectedBotId,
            filterDateStart,
            filterDateEnd,
        ].join("\0");
        const hasSelection = selectedIds.size > 0;
        const trades = hasSelection ? processedTrades : null;

        untrack(() => {
            if (lastFilterSignature !== "" && filterSignature !== lastFilterSignature) {
                if (selectedIds.size > 0) {
                    selectedIds = new Set();
                }
                lastPrunedTrades = null;
                cachedVisibleIds = null;
            } else if (trades) {
                if (trades !== lastPrunedTrades || !cachedVisibleIds) {
                    cachedVisibleIds = new Set(trades.map((t) => String(t.id)));
                    lastPrunedTrades = trades;
                }
                let changed = false;
                const pruned = new Set<string>();
                for (const id of selectedIds) {
                    if (cachedVisibleIds.has(id)) {
                        pruned.add(id);
                    } else {
                        changed = true;
                    }
                }
                if (changed) selectedIds = pruned;
            } else {
                lastPrunedTrades = null;
                cachedVisibleIds = null;
            }
            lastFilterSignature = filterSignature;
        });
    });

    let selectedEntries = $derived.by(() => {
        if (selectedIds.size === 0) return [];
        return processedTrades.filter((t) => selectedIds.has(String(t.id)));
    });

    function toggleTradeSelection(id: number | string) {
        const key = String(id);
        const next = new Set(selectedIds);
        if (next.has(key)) {
            next.delete(key);
        } else {
            next.add(key);
        }
        selectedIds = next;
    }

    function toggleManyTradeSelection(ids: Array<number | string>, select: boolean) {
        const next = new Set(selectedIds);
        for (const id of ids) {
            const key = String(id);
            if (select) {
                next.add(key);
            } else {
                next.delete(key);
            }
        }
        selectedIds = next;
    }

    function selectAllFilteredTrades() {
        selectedIds = new Set(processedTrades.map((t) => String(t.id)));
    }

    function failureReasonLabel(reason?: string): string | null {
        switch (reason) {
            case "no-klines":
                return $_("journal.drawer.repairDiagnostics.noKlines");
            case "api-error":
                return $_("journal.drawer.repairDiagnostics.apiError");
            case "truncated-window":
                return $_("journal.drawer.repairDiagnostics.truncatedWindow");
            case "invalid-date-range":
                return $_("journal.drawer.repairDiagnostics.invalidDateRange");
            case "stale":
                return $_("journal.bulkTimeframe.reasonStale");
            default:
                return null;
        }
    }

    async function handleBulkTimeframeApply(
        targetTimeframe: string,
        overwriteExisting: boolean,
    ) {
        if (isBulkRepairing) return;
        const normalizedTarget = normalizeRepairTimeframe(targetTimeframe);
        if (!normalizedTarget) return;

        const patches: Array<{ id: string | number; partial: Partial<JournalEntry> }> = [];
        const repairIds: Array<string | number> = [];

        for (const trade of selectedEntries) {
            const currentTf = normalizeRepairTimeframe(trade.timeframe);
            const shouldPatch =
                !currentTf || (overwriteExisting && currentTf !== normalizedTarget);
            const isAtrEligible = !trade.isPaper && isClosedTradeStatus(trade.status);

            if (shouldPatch) {
                // Only clear ATR when the trade is eligible for ATR repair;
                // open/paper trades preserve any existing ATR on label updates.
                patches.push({
                    id: trade.id,
                    partial: isAtrEligible
                        ? { timeframe: normalizedTarget, atrValue: undefined }
                        : { timeframe: normalizedTarget },
                });
                if (isAtrEligible) {
                    repairIds.push(trade.id);
                }
            } else if (
                isAtrEligible &&
                !trade.atrValue &&
                currentTf === normalizedTarget
            ) {
                repairIds.push(trade.id);
            }
        }

        if (patches.length === 0 && repairIds.length === 0) return;

        const applied = patches.length > 0 ? journalState.patchEntries(patches) : 0;
        selectedIds = new Set();

        if (repairIds.length === 0) {
            uiState.showToast(
                $_("journal.bulkTimeframe.appliedNoRepair", {
                    values: { count: groupThousands(String(applied)), timeframe: normalizedTarget },
                }),
                "success",
            );
            return;
        }

        isBulkRepairing = true;
        bulkRepairingCount = repairIds.length;
        bulkRepairDone = 0;
        try {
            const result = await dataRepairService.repairTradesAtr(
                repairIds,
                (current, total) => {
                    bulkRepairDone = current;
                    if (total > 0) bulkRepairingCount = total;
                },
            );
            if (result.failed > 0) {
                const reasonText = failureReasonLabel(result.lastFailureReason);
                if (applied === 0) {
                    uiState.showToast(
                        reasonText
                            ? $_("journal.bulkTimeframe.retryPartialWithReason", {
                                  values: {
                                      repaired: groupThousands(String(result.repaired)),
                                      failed: groupThousands(String(result.failed)),
                                      reason: reasonText,
                                  },
                              })
                            : $_("journal.bulkTimeframe.retryPartial", {
                                  values: {
                                      repaired: groupThousands(String(result.repaired)),
                                      failed: groupThousands(String(result.failed)),
                                  },
                              }),
                        "warning",
                    );
                } else {
                    uiState.showToast(
                        reasonText
                            ? $_("journal.bulkTimeframe.appliedPartialWithReason", {
                                  values: {
                                      count: groupThousands(String(applied)),
                                      timeframe: normalizedTarget,
                                      repaired: groupThousands(String(result.repaired)),
                                      failed: groupThousands(String(result.failed)),
                                      reason: reasonText,
                                  },
                              })
                            : $_("journal.bulkTimeframe.appliedPartial", {
                                  values: {
                                      count: groupThousands(String(applied)),
                                      timeframe: normalizedTarget,
                                      repaired: groupThousands(String(result.repaired)),
                                      failed: groupThousands(String(result.failed)),
                                  },
                              }),
                        "warning",
                    );
                }
            } else if (applied === 0) {
                uiState.showToast(
                    $_("journal.bulkTimeframe.retrySuccess", {
                        values: {
                            timeframe: normalizedTarget,
                            repaired: groupThousands(String(result.repaired)),
                        },
                    }),
                    "success",
                );
            } else {
                uiState.showToast(
                    $_("journal.bulkTimeframe.appliedSuccess", {
                        values: {
                            count: groupThousands(String(applied)),
                            timeframe: normalizedTarget,
                            repaired: groupThousands(String(result.repaired)),
                        },
                    }),
                    "success",
                );
            }
        } catch {
            uiState.showToast(
                applied === 0
                    ? $_("journal.bulkTimeframe.retryPartial", {
                          values: {
                              repaired: 0,
                              failed: groupThousands(String(repairIds.length)),
                          },
                      })
                    : $_("journal.bulkTimeframe.appliedPartial", {
                          values: {
                              count: groupThousands(String(applied)),
                              timeframe: normalizedTarget,
                              repaired: 0,
                              failed: groupThousands(String(repairIds.length)),
                          },
                      }),
                "warning",
            );
        } finally {
            isBulkRepairing = false;
            bulkRepairingCount = 0;
            bulkRepairDone = 0;
        }
    }

    function handleSort(field: SortField) {
        if (sortField === field) {
            sortDirection = sortDirection === "asc" ? "desc" : "asc";
        } else {
            sortField = field;
            sortDirection = "desc";
        }
    }

    let closed = false;
    onDestroy(() => {
        closed = true;
    });

    function handleImportCsv(event: Event) {
        if (browser) {
            const input = event.target as HTMLInputElement;
            const file = input.files?.[0];
            if (file) {
                app.importFromCSV(file, (text, options) => {
                    // No window left to ask in: a cancel, not a dialog later.
                    if (closed) return Promise.resolve(null);
                    if (importReview.session) {
                        uiState.showToast($_("journal.csvReviewOpen"), "warning");
                    }
                    return importReview.ask(text, options);
                });
            }
            input.value = "";
        }
    }

    let pendingDeleteTradeId = $state<number | string | null>(null);
    let pendingDeleteTrade = $derived(
        pendingDeleteTradeId !== null
            ? (journalState.entries.find((e) => e.id === pendingDeleteTradeId) ?? null)
            : null,
    );

    function confirmDeleteTrade(tradeId: number | string) {
        pendingDeleteTradeId = tradeId;
    }

    function executeDeleteTrade() {
        if (pendingDeleteTradeId === null) return;
        const tradeId = pendingDeleteTradeId;
        pendingDeleteTradeId = null;
        app.deleteTrade(tradeId);
        if (activeTradeIdForDetail === tradeId) {
            isDrawerOpen = false;
            activeTradeIdForDetail = null;
        }
    }

    function resetTableFilters() {
        tradeState.journalSearchQuery = "";
        tradeState.journalFilterStatus = "all";
        filterDateStart = "";
        filterDateEnd = "";
        selectedTag = "";
        selectedSymbol = "";
        originFilter = "all";
        selectedBotId = "";
    }

    $effect(() => {
        void [
            journalSearchQuery,
            journalFilterStatus,
            selectedTag,
            tradeMode,
            originFilter,
            selectedBotId,
            filterDateStart,
            filterDateEnd,
            groupBySymbol,
            sortField,
            sortDirection,
            itemsPerPage,
        ];
        currentPage = 1;
    });

    function handleDateFilterChange(data: { date: string }) {
        const dateStr = data.date;
        filterDateStart = dateStr;
        filterDateEnd = dateStr;
        activeMainTab = "table";
    }

    let shouldComputeOverviewStats = $derived(
        (activeMainTab as JournalMainTab) === "overview",
    );
    let filteredPerformance = $derived(
        shouldComputeOverviewStats
            ? calculator.calculatePerformanceStats(processedTrades)
            : null,
    );
    let filteredJournal = $derived(
        shouldComputeOverviewStats
            ? calculator.calculateJournalStats(processedTrades)
            : null,
    );

    let performanceData = $derived({
        totalTrades: filteredPerformance?.totalTrades ?? 0,
        winRate: filteredPerformance ? filteredPerformance.winRate : null,
        totalPnl: filteredPerformance
            ? (filteredJournal?.totalNetProfit?.toNumber() ?? 0)
            : null,
        profitFactor:
            filteredPerformance && filteredPerformance.profitFactor.isFinite()
                ? filteredPerformance.profitFactor.toNumber()
                : null,
        maxDrawdown: filteredPerformance
            ? filteredPerformance.maxDrawdown.toNumber()
            : null,
    });
    let qualityData = $derived({
        avgR: filteredPerformance?.avgRMultiple
            ? filteredPerformance.avgRMultiple.toNumber()
            : null,
    });

    async function handleScreenshotUpload(id: number | string, file: File) {
        try {
            uiState.isLoading = true;
            uiState.loadingMessage = $_("journal.messages.uploading");

            const url = await imgbbService.uploadToImgbb(file, {
                apiKey: settingsState.imgbbApiKey,
                expiration: settingsState.imgbbExpiration,
            });
            const trade = journalState.entries.find((t) => t.id === id);
            if (trade) {
                app.updateTrade(id, { screenshot: url });
                uiState.showFeedback("save");
            }
        } catch (e) {
            uiState.errorMessage =
                (e instanceof Error ? e.message : undefined) || $_("journal.messages.uploadFailed");
            uiState.showErrorMessage = true;
        } finally {
            uiState.isLoading = false;
        }
    }

    $effect(() => {
        if (!win) return;
        win.headerSnippet = shouldComputeOverviewStats ? headerStats : null;
        return () => {
            win.headerSnippet = null;
        };
    });

    function openTradeDetail(trade: JournalEntry) {
        activeTradeIdForDetail = trade.id;
        isDrawerOpen = true;
    }
</script>

{#snippet headerStats()}
    <JournalStatistics
        {performanceData}
        {qualityData}
        isPro={true}
        minimal={true}
    />
{/snippet}

{#snippet syncAction()}
    {#if uiState.syncProgress}
        <div
            class="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-color)]"
            title={$_("dashboard.synchronizingHistory")}
        >
            <span class="font-mono text-10px text-[var(--text-primary)] font-bold">
                {uiState.syncProgress.current}/{uiState.syncProgress.total}
            </span>
            <div class="w-16 h-1.5 bg-[var(--bg-tertiary)] rounded-full overflow-hidden">
                <div
                    class="h-full bg-[var(--accent-color)] transition-all duration-500 ease-out"
                    style="width: {(uiState.syncProgress.current / Math.max(uiState.syncProgress.total, 1)) * 100}%"
                ></div>
            </div>
        </div>
    {:else}
        <!-- Always visible; the history sync is a Pro feature, so the button
             stays present but disabled until Pro is active instead of
             silently disappearing. Every disable reason is visible (BUG-0719). -->
        <JournalSyncButton
            isPro={settingsState.entitlement.isPro}
            isBusy={uiState.isPriceFetching}
            isLoading={uiState.isLoading}
            loadingMessage={uiState.loadingMessage}
            onSync={app.syncBitunixHistory}
        />
    {/if}
{/snippet}

<div
    class="journal-content-wrapper p-4 sm:p-6"
    data-testid="journal-content"
>
    <!-- Top-Level Tab Switcher -->
    <div class="main-tab-nav mb-6 border-b border-[var(--border-color)] pb-3">
        <div class="tab-scroll flex min-w-0 items-center gap-2 overflow-x-auto">
            <!-- FEAT-0613 escape: journal tab strip (class:active) — the shared tab bar is FEAT-0607's; this strip stays journal-local until then -->
            <button
                class="tab-btn"
                class:active={activeMainTab === "table"}
                onclick={() => (activeMainTab = "table")}
            >
                <span class="tab-icon inline-flex items-center" aria-hidden="true">{@html icons.book}</span>
                <span class="tab-label-long">{$_("journal.presets.table")}</span>
                <span class="tab-label-short">{$_("journal.presets.tableShort")}</span>
                <span class="tab-badge">{processedTrades.length}</span>
            </button>
            <!-- FEAT-0613 escape: journal tab strip (class:active) — the shared tab bar is FEAT-0607's; this strip stays journal-local until then -->
            <button
                class="tab-btn"
                class:active={activeMainTab === "overview"}
                onclick={() => (activeMainTab = "overview")}
            >
                <span class="tab-icon inline-flex items-center" aria-hidden="true">{@html icons.chart}</span>
                <span class="tab-label-long">{$_("journal.presets.overview")}</span>
                <span class="tab-label-short">{$_("journal.presets.overviewShort")}</span>
            </button>
            <!-- FEAT-0613 escape: journal tab strip (class:active) — the shared tab bar is FEAT-0607's; this strip stays journal-local until then -->
            <button
                class="tab-btn"
                class:active={activeMainTab === "deepDive"}
                onclick={() => (activeMainTab = "deepDive")}
            >
                <span class="tab-icon inline-flex items-center" aria-hidden="true">{@html icons.eye}</span>
                <span class="tab-label-long">{$_("journal.presets.deepDive")}</span>
                <span class="tab-label-short">{$_("journal.presets.deepDiveShort")}</span>
            </button>
            <!-- FEAT-0613 escape: journal tab strip (class:active) — the shared tab bar is FEAT-0607's; this strip stays journal-local until then -->
            <button
                class="tab-btn"
                class:active={activeMainTab === "bots"}
                data-testid="journal-main-tab-bots"
                onclick={() => (activeMainTab = "bots")}
            >
                <span class="tab-icon inline-flex items-center" aria-hidden="true">{@html icons.monitor}</span>
                <span class="tab-label-long">{$_("journal.presets.botTrackRecord")}</span>
                <span class="tab-label-short">{$_("journal.presets.botTrackRecordShort")}</span>
            </button>
        </div>
    </div>

    {#if isQuotaBannerVisible && quotaStatus}
        <div
            class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs {quotaStatus.level === 'critical'
                ? 'border-[var(--danger-ink)] bg-[var(--bg-secondary)] text-[var(--text-primary)]'
                : 'border-[var(--warning-ink)] bg-[var(--bg-secondary)] text-[var(--text-primary)]'}"
            role={quotaStatus.level === "critical" ? "alert" : "status"}
            data-testid="journal-quota-banner"
            data-level={quotaStatus.level}
        >
            <div class="space-y-0.5">
                <div
                    class="font-semibold {quotaStatus.level === 'critical'
                        ? 'text-[var(--danger-ink)]'
                        : 'text-[var(--warning-ink)]'}"
                >
                    {$_(
                        quotaStatus.level === "critical"
                            ? "storage.quotaCriticalTitle"
                            : "storage.quotaWarningTitle",
                        { values: { percent: quotaDisplayPercent } },
                    )}
                </div>
                <div class="text-[var(--text-secondary)]">
                    {$_(
                        quotaStatus.level === "critical"
                            ? "storage.quotaCriticalDesc"
                            : "storage.quotaWarningDesc",
                    )}
                </div>
            </div>
            <div class="flex items-center gap-2">
                <Button
                    id="journal-quota-export"
                    variant="outline"
                    size="xs"
                    onClick={() => void app.exportToCSV()}
                >
                    {$_("storage.exportCsv")}
                </Button>
                {#if quotaStatus.level === "warning"}
                    <Button
                        id="journal-quota-dismiss"
                        variant="ghost"
                        size="xs"
                        onClick={() => (quotaWarningDismissed = true)}
                    >
                        {$_("storage.dismiss")}
                    </Button>
                {/if}
            </div>
        </div>
    {/if}

    {#if !isQuotaBannerVisible && backupReminder?.shouldShow}
        <div
            class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)]/80 text-xs text-[var(--text-primary)]"
            role="status"
            data-testid="journal-backup-reminder-banner"
        >
            <div class="space-y-0.5">
                <div class="font-semibold text-[var(--text-primary)]">
                    {#if backupReminder.neverBackedUp}
                        {$_("storage.backupReminderNeverTitle")}
                    {:else}
                        {$_("storage.backupReminderOverdueTitle", {
                            values: { days: backupReminder.daysSinceBackup ?? 0 },
                        })}
                    {/if}
                </div>
                <div class="text-[var(--text-secondary)]">
                    {$_("storage.backupReminderDesc")}
                </div>
            </div>
            <div class="flex items-center gap-2">
                <Button
                    id="journal-backup-reminder-json"
                    variant="outline"
                    size="xs"
                    disabled={isExportingBackup}
                    onClick={() => void handleReminderJsonBackup()}
                >
                    {$_("storage.exportJsonBackup")}
                </Button>
                <Button
                    id="journal-backup-reminder-csv"
                    variant="outline"
                    size="xs"
                    onClick={() => void app.exportToCSV()}
                >
                    {$_("storage.exportCsv")}
                </Button>
                <Button
                    id="journal-backup-reminder-snooze"
                    variant="ghost"
                    size="xs"
                    onClick={() => snoozeBackupReminder()}
                >
                    {$_("storage.remindLater")}
                </Button>
            </div>
        </div>
    {/if}

    <!-- TAB 1: OVERVIEW & CHARTS -->
    {#if activeMainTab === "overview"}
        <div class="overview-view space-y-6">
            <JournalStatistics
                {performanceData}
                {qualityData}
                isPro={true}
                minimal={false}
            />
            <JournalTabStrip {activePreset} onselect={(id) => (activePreset = id)} />
            <JournalCharts {activePreset} {themeColors} />
        </div>
    {/if}

    <!-- TAB 2: JOURNAL TABLE (PRIMARY WORKFLOW) -->
    {#if activeMainTab === "table"}
        <div class="table-view space-y-4" data-testid="journal-table-view">
            <JournalFilters
                bind:searchQuery={tradeState.journalSearchQuery}
                bind:filterStatus={tradeState.journalFilterStatus}
                bind:filterDateStart
                bind:filterDateEnd
                bind:selectedTag
                availableTags={allAvailableTags}
                bind:symbolFilter={selectedSymbol}
                {availableSymbols}
                bind:originFilter
                bind:botFilter={selectedBotId}
                onBotChange={selectBot}
                {botOptions}
                bind:groupBySymbol
                bind:tradeMode
                liveCount={liveTradesCount}
                paperCount={paperTradesCount}
                totalTrades={journalState.entries.length}
                filteredCount={processedTrades.length}
                ontoggleSettings={() => (showColumnSettings = !showColumnSettings)}
                actions={syncAction}
            />

            <!-- Column Settings Dialog Popover -->
            {#if showColumnSettings}
                <div
                    class="fixed inset-0 bg-shade/40 z-40"
                    role="presentation"
                    onclick={() => (showColumnSettings = false)}
                ></div>
                <div class="relative">
                    <div
                        class="absolute top-0 right-0 z-50 w-full max-w-md bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-xl shadow-2xl p-5 animate-fade-in"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="col-settings-heading"
                    >
                        <div class="flex justify-between items-center mb-3">
                            <h4 id="col-settings-heading" class="text-sm font-bold">
                                {$_("journal.labels.tableSettings")}
                            </h4>
                            <Button
                                variant="accent"
                                size="xs"
                                extraClasses=""
                                onClick={() => (showColumnSettings = false)}
                            >
                                {$_("common.ok")}
                            </Button>
                        </div>

                        <!-- Column Presets -->
                        <div class="flex flex-wrap gap-1.5 mb-4 pb-3 border-b border-[var(--border-color)]">
                            <Button
                                variant="outline"
                                size="xs"
                                extraClasses=""
                                onClick={() => applyColumnPreset("compact")}
                            >
                                {$_("journal.presets.compact")}
                            </Button>
                            <Button
                                variant="outline"
                                size="xs"
                                extraClasses=""
                                onClick={() => applyColumnPreset("standard")}
                            >
                                {$_("journal.presets.standard")}
                            </Button>
                            <Button
                                variant="outline"
                                size="xs"
                                extraClasses=""
                                onClick={() => applyColumnPreset("fees")}
                            >
                                {$_("journal.presets.feesExecution")}
                            </Button>
                            <Button
                                variant="outline"
                                size="xs"
                                extraClasses=""
                                onClick={() => applyColumnPreset("all")}
                            >
                                {$_("journal.presets.allColumns")}
                            </Button>
                        </div>

                        <!-- Checkboxes -->
                        <div class="grid grid-cols-2 gap-2 max-h-[300px] overflow-y-auto pr-1">
                            {#each columnVisibilityKeys as col}
                                <label class="flex items-center gap-2 cursor-pointer text-xs p-1 rounded hover:bg-[var(--bg-secondary)]">
                                    <input
                                        type="checkbox"
                                        bind:checked={columnVisibility[col]}
                                    />
                                    <span class="truncate">{$_(columnLabels[col] as ColumnLabelKey)}</span>
                                </label>
                            {/each}
                        </div>
                    </div>
                </div>
            {/if}

            {#if isBulkRepairing}
                <div
                    class="flex items-center gap-2 px-3 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] text-xs text-[var(--text-secondary)]"
                    data-testid="journal-bulk-repair-status"
                >
                    <span>
                        {$_("journal.bulkTimeframe.repairingProgress", {
                            values: {
                                current: groupThousands(String(bulkRepairDone)),
                                count: groupThousands(String(bulkRepairingCount)),
                            },
                        })}
                    </span>
                </div>
            {:else if selectedEntries.length > 0}
                <JournalBulkTimeframeBar
                    {selectedEntries}
                    filteredTotalCount={processedTrades.length}
                    onApply={handleBulkTimeframeApply}
                    onSelectAllFiltered={selectAllFilteredTrades}
                    onClearSelection={() => (selectedIds = new Set())}
                />
            {/if}

            <ImportUnresolvedList />

            <div class="glass-panel border border-[var(--border-color)] rounded-xl bg-[var(--bg-primary)] overflow-hidden shadow-sm">
                <JournalTable
                    trades={sortedTrades || []}
                    bind:sortField
                    bind:sortDirection
                    bind:currentPage
                    bind:itemsPerPage
                    {columnVisibility}
                    {groupBySymbol}
                    {selectedIds}
                    onSort={(field) => handleSort(field as SortField)}
                    onDeleteTrade={(id) => confirmDeleteTrade(id)}
                    onPageChange={(page) => (currentPage = page)}
                    onOpenTradeDetail={openTradeDetail}
                    onToggleSelect={toggleTradeSelection}
                    onToggleSelectMany={toggleManyTradeSelection}
                />
                {#if processedTrades.length === 0 && journalState.entries.length > 0}
                    <div
                        class="flex flex-wrap items-center justify-center gap-3 px-4 py-3 border-t border-[var(--border-color)] bg-[var(--bg-secondary)] text-xs text-[var(--text-secondary)]"
                        data-testid="journal-empty-filter-cta"
                    >
                        <span>{$_("journal.filters.noMatchingTrades")}</span>
                        <Button
                            variant="outline"
                            size="xs"
                            extraClasses=""
                            onClick={resetTableFilters}
                        >
                            ✕ {$_("journal.filters.reset")}
                        </Button>
                    </div>
                {/if}
            </div>

            <!-- Bottom Action Toolbar (Export / Import / Clear) -->
            <div class="flex flex-wrap items-center justify-between gap-4 mt-6 pt-4 border-t border-[var(--border-color)]">
                <div class="flex flex-wrap items-center gap-2">
                    <Button
                        variant="success"
                        size="sm"
                        extraClasses="gap-1.5"
                        onClick={app.exportToCSV}
                    >
                        {@html icons.export}
                        <span>{$_("journal.export")}</span>
                    </Button>
                    <Button
                        variant="accent"
                        size="sm"
                        extraClasses="gap-1.5"
                        onClick={() => document.getElementById("import-csv-input")?.click()}
                    >
                        {@html icons.import}
                        <span>{$_("journal.import")}</span>
                    </Button>
                    <input
                        type="file"
                        id="import-csv-input"
                        class="hidden"
                        onchange={handleImportCsv}
                    />
                </div>

                <div>
                    <Button
                        variant="danger"
                        size="sm"
                        extraClasses="gap-1.5"
                        onClick={app.clearJournal}
                    >
                        {@html icons.delete}
                        <span>{$_("journal.clearAll")}</span>
                    </Button>
                </div>
            </div>
        </div>
    {/if}

    <!-- TAB 3: DEEP-DIVE ANALYTICS -->
    {#if activeMainTab === "deepDive"}
        <div class="deepdive-view">
            <JournalDeepDive
                {themeColors}
                {tradeMode}
                onfilterDateChange={(data) => handleDateFilterChange(data)}
            />
        </div>
    {/if}

    <!-- TAB 4: BOT TRACK RECORD -->
    {#if activeMainTab === "bots"}
        <div class="bots-view space-y-4">
            <!-- FEAT-0895: the record keeps its own room. A card still answers
                 "show me this bot's trades"; it just answers by opening the
                 trade tab instead of pushing the table down. -->
            <JournalBotCards
                records={botRecords}
                {botNames}
                unattributedCount={unattributedTrades}
                {selectedBotId}
                onselect={(botId) => {
                    selectBot(botId);
                    if (botId !== "") activeMainTab = "table";
                }}
            />
        </div>
    {/if}

    <!-- Trade Detail Drawer -->
    <TradeDetailDrawer
        trade={activeTradeForDetail}
        isOpen={isDrawerOpen}
        availableTags={allAvailableTags}
        onClose={() => {
            isDrawerOpen = false;
            activeTradeIdForDetail = null;
        }}
        onUpdateTrade={(id: number | string, data: Partial<JournalEntry>) => app.updateTrade(id, data)}
        onUploadScreenshot={(id: number | string, file: File) => handleScreenshotUpload(id, file)}
    />

    {#if pendingDeleteTrade}
        {@const deleteFacts = [
            { label: $_("journal.symbol"), value: journalSymbol(pendingDeleteTrade.symbol), tone: "neutral" as const },
            {
                label: $_("journal.table.type"),
                value: (directionOfSide(pendingDeleteTrade.tradeType) ?? $_("journal.labels.directionUnknown")).toUpperCase(),
                tone: "neutral" as const,
            },
            {
                label: $_("journal.table.pnl"),
                ...(pendingDeleteTrade.unresolvedSince !== undefined
                    ? { value: $_("journal.unresolved.badge"), tone: "neutral" as const }
                    : {
                          value: `${pendingDeleteTrade.totalNetProfit.gte(0) ? "+" : ""}${formatDecimalFixed(pendingDeleteTrade.totalNetProfit, 2)} USDT`,
                          tone: pendingDeleteTrade.totalNetProfit.gte(0) ? ("success" as const) : ("danger" as const),
                      }),
            },
            {
                label: $_("journal.table.date"),
                value: new Date(pendingDeleteTrade.date).toLocaleDateString(),
                tone: "neutral" as const,
            },
        ]}
        <ModalFrame
            isOpen={true}
            title={$_("journal.delete")}
            onclose={() => (pendingDeleteTradeId = null)}
            width={420}
            height={380}
            compact
        >
            <div class="flex h-full flex-col gap-4 p-1">
                <dl class="space-y-2">
                    {#each deleteFacts as fact (fact.label)}
                        <div
                            class="flex items-baseline justify-between gap-4 rounded-lg border border-[var(--border-color)] bg-[var(--bg-secondary)] px-3 py-2"
                        >
                            <dt class="text-11px text-[var(--text-secondary)]">{fact.label}</dt>
                            <dd
                                class="font-mono text-sm font-bold tabular-nums"
                                style:color={fact.tone === "danger"
                                    ? "var(--danger-ink)"
                                    : fact.tone === "success"
                                      ? "var(--success-ink)"
                                      : "var(--text-primary)"}
                            >
                                {fact.value}
                            </dd>
                        </div>
                    {/each}
                </dl>

                <p class="text-11px font-semibold text-[var(--danger-ink)]">
                    {$_("settings.confirmations.dialog.irreversible")}
                </p>

                <div class="mt-auto flex gap-2">
                    <Button
                        variant="outline"
                        size="sm"
                        extraClasses="flex-1"
                        onClick={() => (pendingDeleteTradeId = null)}
                    >
                        {$_("settings.confirmations.dialog.cancel")}
                    </Button>
                    <Button
                        id="confirm-delete-trade-btn"
                        variant="danger"
                        size="sm"
                        extraClasses="flex-1"
                        onClick={() => executeDeleteTrade()}
                    >
                        {$_("journal.delete")}
                    </Button>
                </div>
            </div>
        </ModalFrame>
    {/if}
</div>

{#if importReview.session}
    {#key importReview.session}
        <ImportReviewModal />
    {/key}
{/if}

<style>
    .journal-content-wrapper {
        color: var(--text-primary);
    }

    .tab-btn {
        display: flex;
        align-items: center;
        flex: 0 0 auto;
        gap: var(--space-2);
        padding: var(--space-2) 0.85rem;
        border-radius: var(--radius-lg);
        border: 1px solid transparent;
        background: transparent;
        color: var(--text-secondary);
        font-size: 0.85rem;
        font-weight: var(--font-semibold);
        cursor: pointer;
        transition: all 0.2s ease;
    }

    .tab-btn:hover {
        background: var(--bg-secondary);
        color: var(--text-primary);
    }

    .tab-btn.active {
        background: var(--bg-secondary);
        color: var(--text-primary);
        border-color: var(--border-color);
        box-shadow: var(--shadow-sm);
    }

    .tab-icon {
        font-size: var(--text-base);
    }

    /* Short tab labels are mobile-only; the long ones are desktop-only. */
    .tab-label-short {
        display: none;
    }

    /* Horizontal, scrollbar-less tab strip. The mask fades the trailing edge
       so a cut-off tab reads as "more to scroll" instead of broken. */
    .tab-scroll {
        scrollbar-width: none;
        padding-right: var(--space-6);
        -webkit-mask-image: linear-gradient(
            to right,
            currentColor calc(100% - 1.5rem),
            transparent
        );
        mask-image: linear-gradient(
            to right,
            currentColor calc(100% - 1.5rem),
            transparent
        );
    }

    .tab-scroll::-webkit-scrollbar {
        display: none;
    }

    .tab-badge {
        font-size: var(--type-2xs);
        padding: 0.1rem 0.4rem;
        border-radius: var(--radius-full);
        background: var(--bg-tertiary);
        color: var(--text-primary);
        font-family: monospace;
    }

    @keyframes fadeIn {
        from {
            opacity: 0;
            transform: translateY(-4px);
        }
        to {
            opacity: 1;
            transform: translateY(0);
        }
    }

    .animate-fade-in {
        animation: fadeIn 0.15s ease-out;
    }

    @media (max-width: 640px) {
        .tab-btn {
            padding: 0.4rem 0.6rem;
            font-size: 0.8rem;
            gap: 0.35rem;
        }

        .tab-label-long {
            display: none;
        }

        .tab-label-short {
            display: inline;
        }

        .tab-icon {
            font-size: var(--text-sm);
        }
    }
</style>
