/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

// Stores
import { withResultAsked } from "../lib/journalEntry";
import {
  addUnresolved,
  releasedBy,
  removeUnresolved,
  readUnresolved,
} from "../lib/importUnresolvedRows";
import { groupThousands } from "../lib/i18n/formatDecimal";
import { get } from "svelte/store";

import { tradeState, INITIAL_TRADE_STATE } from "../stores/trade.svelte";
import { resultsState } from "../stores/results.svelte";
import { presetState } from "../stores/preset.svelte";
import { journalState } from "../stores/journal.svelte";
import { uiState } from "../stores/ui.svelte";
import { settingsState } from "../stores/settings.svelte";
import { CalculatorService } from "./calculatorService";
import { exchangeAdapters, activeExchange } from "./exchange";
import { favoritesState } from "../stores/favorites.svelte";
import { marketState } from "../stores/market.svelte";
import { normalizeSymbol } from "../utils/symbolUtils";
import { isSameSymbol } from "../lib/symbolInputs";
import { _ } from "../locales/i18n";
import { syncService } from "./syncService";
import { csvService } from "./csvService";
import {
  buildImportPlan,
  emptyChoices,
  type ImportPlan,
  type ReviewImport,
} from "./csvImportReview";
import { apiService } from "./apiService";
import { tradeService } from "./tradeService";
import { calculator } from "../lib/calculator";
import { CONSTANTS } from "../lib/constants";
import { modalState } from "../stores/modal.svelte";
import { setSymbolPickerSelectHandler } from "../lib/windows/symbolPickerBridge";
import { parseDecimal, generateId } from "../utils/utils";
import { describeStaleness } from "../lib/tradeStaleness";
import { effectiveRiskPercentage } from "../lib/risk";
import { safeJsonParse } from "../utils/safeJson";
import type { JournalEntry } from "../stores/types";
import type { JournalStatus } from "../stores/types";
import { Decimal } from "decimal.js";
import { browser } from "$app/env";
import { addContextProvider, initTracking } from "./trackingService";
import { buildTelemetryContext } from "./telemetryContext";
import { marketWatcher } from "./marketWatcher";
import { connectionManager } from "./connectionManager";
import { tradeCalculator } from "./tradeCalculator.svelte";
import { recordExternalBackup } from "./backupReminderService";
import { marketAnalyst } from "./marketAnalyst";
import { logger } from "./logger";
import { presetBudget } from "./presetBudget";
import { setupRealtimeUpdatesEffect } from "./appEffects.svelte";
import { rmsService } from "./rmsService";
import { installOrderNotifications } from "./notificationService.svelte";
import { paperTradingService } from "./paperTradingService";
import { orderAuditService } from "./orderAuditService";
import { safeLocalStorage } from "../utils/storageWrapper";

const calculatorService = new CalculatorService(calculator, uiState);

let realtimeUpdatesCleanup: (() => void) | null = null;
let isInitialized = false;

/**
 * Candles requested for the trade-setup ATR.
 *
 * `calculateATR` only reads the last `period + 1` candles (15 for ATR 14), so
 * a larger request changes no value — it leaves margin for candles the venue
 * or the client's hardening drops. At exactly 15 one missing row produced a
 * silent ATR of 0. 30 keeps the request at one page for the common synthetic
 * timeframes (3m: 90 base rows, 6m: 180); 100 would cost up to six sequential
 * pages on a 12m timeframe without adding signal.
 */
const ATR_FETCH_LIMIT = 30;

/** The setup's take-profit cap. One value, read by the row button, the AI
 *  executor and the confirmation badge (BUG-0705). */
export const MAX_TAKE_PROFIT_TARGETS = 4;

const MAX_CSV_BYTES = 5 * 1024 * 1024;

export const app = {
  calculator: calculator,
  uiManager: uiState,
  currentMarketPrice: null as Decimal | null,

  init: () => {
    if (browser) {
      if (isInitialized) return;
      isInitialized = true;

      // 0. Setup Tracking Context
      // BUG-0286: the currently viewed pair is user context and must not be
      // part of the default telemetry dimensions (guarded by test).
      // BUG-0778: settings are dropped entirely and window ids are reduced to
      // their type — only `windowType` is sent (ADR-0001).
      addContextProvider(() =>
        buildTelemetryContext(uiState.windows, {
          width: window.innerWidth,
          height: window.innerHeight,
          devicePixelRatio: window.devicePixelRatio,
        }),
      );
      // Telemetry is opt-out (BUG-0286): tracking runs by default and
      // initTracking() injects the container unless the user disabled it
      // under Settings > System > Performance ("Usage Statistics").
      initTracking();

      // 1. Initialise core logic
      // Risk limits and the kill switch (FEAT-0013) must be attached to the
      // order gate before anything can place an order — unregistered hooks
      // mean the gate approves on those two checks.
      rmsService.installGateHooks();
      // FEAT-0025. Same shape as the gate hooks above: until this runs, order
      // transitions are announced nowhere and the OMS is unchanged.
      installOrderNotifications();
      // FEAT-0012: points the simulator at the live feed and mirrors the
      // paper book into the shared stores. Wait for journal hydration so
      // openEntries() never clears paper links against an empty pre-load array (H3).
      void journalState.ready.then(() => {
        if (journalState.hydrationState === "ready") {
          paperTradingService.install();
        }
      });
      // FEAT-0015: attaches the audit recorder to the gate. Until it runs
      // nothing is recorded, so this is not optional wiring either.
      orderAuditService.install();
      app.populatePresetLoader();
      app.setupMarketSync();
      tradeCalculator.init(() => app.calculateAndDisplay());
      setSymbolPickerSelectHandler((s) => app.fetchAllAnalysisData(s, true));

      // 2. Register dependencies in ConnectionManager
      // FEAT-0227: every adapter hands over its own socket, so adding a venue
      // is a registry entry rather than two more lines here.
      for (const adapter of exchangeAdapters) {
        connectionManager.registerProvider(adapter.id, adapter.connection);
      }
      connectionManager.registerPolling(marketWatcher);

      // 3. Setup Reactions
      app.setupRealtimeUpdates();

      // 4. Force initial state on first start or after update
      app.setupFirstStart();

      // 5. Initial connection
      connectionManager.switchProvider(settingsState.apiProvider || "bitunix", { force: true });

      // Fetch initial price and ATR data coordinated (single calculation pass)
      void Promise.allSettled([
        app.handleFetchPrice(false, true),
        app.fetchAtr(true, true),
      ]).then(() => {
        app.calculateAndDisplay();
      });

      // 6. Start Market Analyst
      marketAnalyst.start();
    }
  },

  /**
   * One-shot cleanup for profiles that ran the old first-start seed.
   * Only an untouched seed is cleared: editing the entry, the ATR or any TP
   * row keeps the profile as user data. The marker makes it idempotent and
   * stops a later intentional 88480.2 entry from being wiped.
   */
  cleanupDemoTradeSeed: () => {
    if (!browser) return;
    const CLEANUP_KEY = "cachy_demo_seed_cleaned_v1";
    if (safeLocalStorage.getItem(CLEANUP_KEY)) return;

    const seedTargets = [
      { price: "120000", percent: "50" },
      { price: "122000", percent: "25" },
      { price: "124000", percent: "25" },
    ];
    const targets = tradeState.targets;
    const isUntouchedSeed =
      tradeState.entryPrice === "88480.2" &&
      tradeState.atrValue === "45.5" &&
      targets.length === seedTargets.length &&
      seedTargets.every(
        (seed, index) =>
          targets[index]?.price === seed.price &&
          targets[index]?.percent === seed.percent,
      );

    if (isUntouchedSeed) {
      tradeState.update((state) => ({
        ...state,
        entryPrice: INITIAL_TRADE_STATE.entryPrice,
        atrValue: INITIAL_TRADE_STATE.atrValue,
        targets: INITIAL_TRADE_STATE.targets.map((target) => ({ ...target })),
      }));
    }

    safeLocalStorage.setItem(CLEANUP_KEY, "true");
  },

  setupFirstStart: () => {
    if (!browser) return;
    app.cleanupDemoTradeSeed();
    const INIT_KEY = "cachy_init_v501";
    if (!safeLocalStorage.getItem(INIT_KEY)) {
      // Set favorites
      favoritesState.items = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "LINKUSDT"];

      // Trade inputs keep their shipped defaults (one TP row at 100%);
      // live price and ATR fill them once market data arrives.

      // Settings for visibility
      settingsState.showMarketActivity = true; // Show details in tiles
      settingsState.showSidebarActivity = true; // Show sidebar activity (Positions & Orders)
      settingsState.showMarketSentiment = true;
      settingsState.enableNewsAnalysis = true;
      settingsState.marketMode = "balanced"; // Default to smart balanced mode

      safeLocalStorage.setItem(INIT_KEY, "true");

      // Give some time for state to settle then calculate
      setTimeout(() => {
        app.calculateAndDisplay();
      }, 100);
    }
  },

  setupRealtimeUpdates: () => {
    if (!browser) return;

    if (realtimeUpdatesCleanup) {
      realtimeUpdatesCleanup();
      realtimeUpdatesCleanup = null;
    }

    realtimeUpdatesCleanup = setupRealtimeUpdatesEffect(app);
  },

  setupPriceUpdates: () => {
    // Redundant - handled by MarketWatcher
  },

  setupMarketSync: () => {
    // Implementation of market sync if needed
  },

  calculateAndDisplay: () => {
    calculatorService.calculateAndDisplay();
  },

  clearResults: (showGuidance = false) => {
    calculatorService.clearResults(showGuidance);
  },

  addTrade: async () => {
    const currentAppState = tradeState;
    const tradeData = currentAppState.currentTradeData;
    if (!tradeData?.positionSize?.gt(0)) {
      uiState.showError("errors.invalidTrade");
      return;
    }
    /*
     * BUG-0648 — journal what was calculated, not what the form has since
     * become. Same predicate the order panel refuses on
     * (`lib/tradeStaleness.ts`): recording the stale figures — including a
     * stop the trader removed — would file a record later risk review trusts.
     * Fail closed like the panel; the trader recalculates or restores the
     * inputs, then journals.
     */
    if (describeStaleness(tradeData, currentAppState).stale) {
      uiState.showError("errors.invalidTrade");
      return;
    }
    const { normalizeRepairTimeframe } = await import("../lib/journalEntry");
    const newTrade = {
      ...currentAppState.currentTradeData,
      notes: currentAppState.tradeNotes,
      tags: currentAppState.tags || [],
      id: generateId(),
      date: new Date().toISOString(),
      entryDate: new Date().toISOString(),
      timeframe: normalizeRepairTimeframe(currentAppState.atrTimeframe),
      /*
       * FEAT-0812 — the trader typed this one. History written before
       * attribution existed stays unattributed, which is the honest answer
       * for it; a record created here is not that case, and leaving it blank
       * hid new entries from the manual-only filter and counted them as
       * predating the field (Devin review).
       */
      origin: "manual" as const,
    } as JournalEntry;

    const added = journalState.addEntry(newTrade);
    if (added) {
      uiState.showFeedback("save");
    }
  },

  // The store stamps `exitDate` on open-to-closed transitions, so a
  // close marked here carries its close day for the daily-loss gate.
  updateTradeStatus: (id: number | string, newStatus: JournalStatus) =>
    app.updateTrade(id, { status: newStatus }),

  updateTrade: async (id: number | string, updates: Partial<JournalEntry>) => {
    const trade = journalState.entries.find((t) => String(t.id) === String(id));
    if (trade) {
      journalState.updateEntry({ ...trade, ...withResultAsked(trade, updates) });
    }
  },

  deleteTrade: async (id: number | string) => {
    journalState.deleteEntry(id);
  },

  async clearJournal() {
    // BUG-0761: the dialog renders what it is given, so the service has to
    // translate — like every component call site does.
    const t = get(_);
    const confirmed = await modalState.show(
      t("modals.clearJournal.title"),
      t("modals.clearJournal.message"),
      "confirm",
    );
    if (confirmed) {
      journalState.clear();
    }
  },

  getInputsAsObject: () => {
    const s = tradeState;
    return {
      accountSize: s.accountSize,
      // A preset saved while a lock is on must store the figure the trade
      // was sized against, not the hidden stored side (`lib/risk.ts`) — the
      // locks themselves are not persisted, so loading would otherwise size
      // from a number the UI never showed.
      riskPercentage:
        s.isRiskAmountLocked || s.isPositionSizeLocked
          ? effectiveRiskPercentage(s).toString()
          : s.riskPercentage,
      leverage: s.leverage,
      fees: s.fees,
      tradeType: s.tradeType,
      useAtrSl: s.useAtrSl,
      atrMultiplier: s.atrMultiplier,
      symbol: s.symbol,
      targets: s.targets,
      tags: s.tags,
    };
  },

  savePreset: async () => {
    if (!browser) return;
    // BUG-0761: same contract as clearJournal's confirmation — copy, not keys.
    const t = get(_);
    const name = await modalState.show(
      t("modals.savePreset.title"),
      t("modals.savePreset.prompt"),
      "prompt",
    );
    if (typeof name === "string" && name) {
      const presets = safeJsonParse(
        safeLocalStorage.getItem(CONSTANTS.LOCAL_STORAGE_PRESETS_KEY) || "{}"
      );
      presets[name] = app.getInputsAsObject();
      safeLocalStorage.setItem(
        CONSTANTS.LOCAL_STORAGE_PRESETS_KEY,
        JSON.stringify(presets),
      );
      app.populatePresetLoader();
      uiState.showFeedback("save");
    }
  },

  loadPreset: (name: string) => {
    const presets = safeJsonParse(
      safeLocalStorage.getItem(CONSTANTS.LOCAL_STORAGE_PRESETS_KEY) || "{}"
    );
    const p = presets[name];
    if (p) {
      // Ensure strings for legacy presets — the trade state holds these as
      // strings only, and presets written by earlier versions may carry numbers.
      const legacyNumericFields = [
        "accountSize",
        "riskPercentage",
        "entryPrice",
        "stopLossPrice",
        "leverage",
        "fees",
        "atrValue",
        "atrMultiplier",
        "riskAmount",
      ] as const;
      for (const field of legacyNumericFields) {
        if (typeof p[field] === "number") p[field] = String(p[field]);
      }
      if (Array.isArray(p.targets)) {
        for (const t of p.targets) {
          if (typeof t?.price === "number") t.price = String(t.price);
          if (typeof t?.percent === "number") t.percent = String(t.percent);
        }
      }

      // BUG-0947 — a preset's own account size is a chosen budget, which the
      // live balance must not replace.
      if (p.accountSize) presetBudget.adopt?.(String(p.accountSize));
      // The live price belongs to the symbol on screen, not to a different
      // one the preset brings (BUG-1016).
      const livePrice = isSameSymbol(p.symbol ?? tradeState.symbol, tradeState.symbol)
        ? app.currentMarketPrice
        : null;
      tradeState.update((s) => ({
        ...s,
        ...p,
        entryPrice: livePrice ? new Decimal(livePrice).toString() : s.entryPrice,
      }));
      if (p.useAtrSl) tradeState.atrMode = "auto";
      app.calculateAndDisplay();
    }
  },

  deletePreset: async (name: string) => {
    const presets = safeJsonParse(
      safeLocalStorage.getItem(CONSTANTS.LOCAL_STORAGE_PRESETS_KEY) || "{}"
    );
    delete presets[name];
    safeLocalStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_PRESETS_KEY,
      JSON.stringify(presets),
    );
    app.populatePresetLoader();
  },

  populatePresetLoader: () => {
    const presets = safeJsonParse(
      safeLocalStorage.getItem(CONSTANTS.LOCAL_STORAGE_PRESETS_KEY) || "{}"
    );
    presetState.availablePresets = Object.keys(presets);
  },

  exportToCSV: () => {
    if (!browser) return; // SSR-Guard
    const journalData = journalState.allStoredEntries();
    if (journalData.length === 0) return;
    const csvContent = csvService.generateCSVContent(journalData);
    const blob = new Blob(["\uFEFF" + csvContent], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "Journal.csv";
    link.click();
    recordExternalBackup();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  importFromCSV: (file: File, review: ReviewImport) => {
    // A full journal export is far smaller; a bigger file only freezes the tab.
    if (file.size > MAX_CSV_BYTES) {
      uiState.showToast(get(_)("journal.csvTooLarge"), "error");
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => {
      const t = get(_);
      uiState.showToast(t("journal.csvReadError"), "error");
    };
    reader.onload = async (e) => {
      const t = get(_);
      // Rows that hold the daily limit if something throws before they are saved.
      let atRisk: ImportPlan["unresolved"] = [];
      let inJournal = false;
      try {
        const text = typeof e.target?.result === "string" ? e.target.result : "";
        const options = {
          useUtcDateParsing: settingsState.useUtcDateParsing,
          cache: new Map<string, unknown>(),
        };
        // Read once without the journal: is there anything to decide on?
        const found = buildImportPlan(text, [], emptyChoices(), options);
        const warnSkipped = (plan: ImportPlan) => {
          if (plan.skippedCount === 0) return;
          const count = groupThousands(String(plan.skippedCount));
          const columns = plan.skippedColumns.join(", ");
          let warning = columns
            ? t("journal.csvSkippedRowsColumns", { values: { count, columns } })
            : t("journal.csvSkippedRows", { values: { count } });
          if (plan.keptStored > 0) {
            warning += ` ${t("modals.import.skippedKeptNote", {
              values: { count: plan.keptStored, shown: groupThousands(String(plan.keptStored)) },
            })}`;
          }
          uiState.showToast(warning, "warning");
        };
        const unreadable = () => {
          const hydration = (journalState as { hydrationState?: string }).hydrationState;
          return hydration === "loading" || hydration === "unreadable" || hydration === "error";
        };

        atRisk = [...found.unresolved, ...found.booking];
        // Before anything is booked: a row left out has to hold the daily limit.
        const keepUnresolved = (rows: ImportPlan["unresolved"]) => {
          if (addUnresolved(rows)) return true;
          uiState.showToast(t("journal.csvUnresolvedNotStored"), "error");
          return false;
        };

        // Another tab may have changed the journal since this one read it.
        const readDevice = async () => {
          // A restore reads the device itself once it is done.
          const current = journalState.isRestoring || (await journalState.reload());
          if (journalState.isRestoring) {
            uiState.showToast(t("journal.restoreInProgress"), "error");
            return false;
          }
          // Asked first: the later reload may still be loading.
          if (!current || journalState.isDeviceResetting) {
            uiState.showToast(t("journal.csvJournalReloaded"), "error");
            return false;
          }
          if (unreadable()) {
            uiState.showToast(t("journal.unreadableKept"), "error");
            return false;
          }
          return true;
        };

        // Stored trades must be loaded to say what the file changes.
        await journalState.ready;
        if (
          found.writes.length === 0 &&
          found.unknownStatuses.length === 0 &&
          found.conflicts.length === 0
        ) {
          const nothing = buildImportPlan(text, journalState.entries, emptyChoices(), options);
          if (keepUnresolved(nothing.unresolved)) warnSkipped(nothing);
          return;
        }
        // Given up by the app, not by the trader: the file's rows hold.
        if (unreadable()) {
          uiState.showToast(t("journal.unreadableKept"), "error");
          keepUnresolved(atRisk);
          return;
        }
        if (!(await readDevice())) {
          keepUnresolved(atRisk);
          return;
        }
        const choices = await review(text, options);
        if (!choices) return;
        if (choices.heldOnCancel) {
          if (keepUnresolved(choices.heldOnCancel)) uiState.showToast(t("journal.csvIdCollision"), "error");
          return;
        }
        if (!(await readDevice())) {
          // Given up after the trader said yes: what it would have booked holds.
          const given = buildImportPlan(text, journalState.entries, choices, options);
          keepUnresolved([...given.unresolved, ...given.booking]);
          return;
        }
        // Planned again from the journal as it is now.
        const plan = buildImportPlan(text, journalState.entries, choices, options);
        atRisk = plan.booking;
        if (!keepUnresolved(plan.unresolved)) return;
        warnSkipped(plan);
        if (plan.collision) {
          uiState.showToast(t("journal.csvIdCollision"), "error");
          return;
        }
        if (plan.writes.length > 0) {
          if (!journalState.importEntries(plan.writes)) {
            // A running restore has already said why.
            // The other refusal left is a journal that is still to be replaced.
            if (!journalState.isRestoring) {
              uiState.showToast(t(unreadable() ? "journal.unreadableKept" : "journal.saveError"), "error");
            }
            keepUnresolved(plan.booking);
            return;
          }
        }
        inJournal = plan.writes.length > 0;
        // Released only against what is saved: a failed save keeps the hold.
        const beforeSave = new Set(journalState.allStoredEntries());
        const durable = (await journalState.flush()) && !unreadable();
        if (durable) atRisk = [];
        // A trade added or replaced while saving may not be on the device yet.
        const saved = journalState.allStoredEntries().filter((entry) => beforeSave.has(entry));
        const stored = !durable || removeUnresolved(releasedBy(plan, saved));
        // Say so when a row that should be free by now stays held.
        const due = releasedBy(plan, journalState.allStoredEntries());
        if (!stored || readUnresolved().rows.some(due)) {
          uiState.showToast(t("journal.unresolvedImport.notReleased"), "error");
        }
        if (!durable && plan.writes.length > 0) {
          uiState.showToast(t("journal.csvNotSaved"), "error");
          // The trades are in the journal here, so "nothing imported" would be wrong.
          if (!addUnresolved(plan.booking)) uiState.showToast(t("journal.csvNotSavedNotHeld"), "error");
        }
      } catch (err) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : t("journal.csvReadError");
        uiState.showToast(msg, "error");
        if (!addUnresolved(atRisk)) {
          uiState.showToast(t(inJournal ? "journal.csvNotSavedNotHeld" : "journal.csvUnresolvedNotStored"), "error");
        }
      }
    };
    reader.readAsText(file);
  },

  handleFetchPrice: async (isAuto = false, skipCalculate = false) => {
    const symbol = tradeState.symbol.toUpperCase().replace("/", "");
    const provider = settingsState.apiProvider;
    const entryBefore = tradeState.entryPrice;
    if (!symbol) return;
    // An answer for a symbol or venue the trader has left is dropped, and so
    // is its error (BUG-1016).
    const isWanted = () =>
      isSameSymbol(symbol, tradeState.symbol) && provider === settingsState.apiProvider;
    if (!isAuto) uiState.isPriceFetching = true;
    try {
      logger.debug("api", `[handleFetchPrice] Fetching price for ${symbol} via ${provider}`);
      const ticker = await apiService.fetchTicker24h(symbol, provider);
      if (!isWanted()) return;
      logger.debug("api", `[handleFetchPrice] Fetched ticker:`, ticker);
      const priceVal = ticker.lastPrice;

      const meta = marketState.symbolMeta[normalizeSymbol(symbol, provider || "bitunix")];
      let decPrice = new Decimal(priceVal);
      if (meta?.quotePrecision !== undefined) {
        decPrice = decPrice.toDecimalPlaces(meta.quotePrecision, Decimal.ROUND_HALF_UP);
      }

      app.currentMarketPrice = decPrice;
      // Nobody asked for an automatic read, so a price entered or removed while
      // it ran wins.
      const editedMeanwhile =
        isAuto && (tradeState.entryPrice || null) !== (entryBefore || null);
      if (!editedMeanwhile) {
        tradeState.update((s) => ({ ...s, entryPrice: decPrice.toString() }));
      }
      if (!skipCalculate) app.calculateAndDisplay();
    } catch {
      if (!isAuto && isWanted()) uiState.showError("errors.priceFetchFailed");
    } finally {
      if (!isAuto) uiState.isPriceFetching = false;
    }
  },

  setAtrMode: (mode: "manual" | "auto") => {
    tradeState.update((s) => ({ ...s, atrMode: mode }));
    if (mode === "auto") app.fetchAtr();
    app.calculateAndDisplay();
  },

  setAtrTimeframe: (timeframe: string) => {
    tradeState.update((s) => ({ ...s, atrTimeframe: timeframe }));
    if (tradeState.atrMode === "auto") app.fetchAtr();
  },

  fetchAtr: async (isAuto = false, skipCalculate = false) => {
    const symbol = tradeState.symbol.toUpperCase().replace("/", "");
    const timeframe = tradeState.atrTimeframe;
    const provider = settingsState.apiProvider;
    const atrBefore = tradeState.atrValue;
    if (!symbol) return;
    // The setup can change while the request is in flight. A late answer
    // belongs to the old symbol, timeframe or venue; writing it — or
    // clearing on it — would size a stop for a market that is no longer on
    // screen.
    const isWanted = () =>
      isSameSymbol(symbol, tradeState.symbol) &&
      timeframe === tradeState.atrTimeframe &&
      provider === settingsState.apiProvider;
    if (!isAuto) uiState.isAtrFetching = true;
    try {
      const klines =
        provider === "bitget"
          ? await apiService.fetchBitgetKlines(
            symbol,
            timeframe,
            ATR_FETCH_LIMIT,
          )
          : await apiService.fetchBitunixKlines(
            symbol,
            timeframe,
            ATR_FETCH_LIMIT,
          );
      if (!isWanted()) return;
      // As with the price: an ATR edited while an automatic read ran wins.
      if (isAuto && (tradeState.atrValue || null) !== (atrBefore || null)) {
        if (!skipCalculate) app.calculateAndDisplay();
        return;
      }
      const atr = calculator.calculateATR(klines);
      // Zero is not a usable volatility reading: `calculateATR` returns 0 for
      // a series shorter than period + 1. Writing that over a valid ATR made
      // the calculator treat ATR as a missing required field, so the trader
      // only saw "enter required trade data" and the real reason was lost.
      // Clear it instead of keeping the previous value: on a symbol or
      // timeframe change that value belongs to the old context and would
      // silently size a stop for the new one. Fail closed, then say why.
      if (!atr.isFinite() || atr.lte(0)) {
        // Forced: the `api` category is off by default, and this is the only
        // trace on the automatic paths (startup, symbol change), where the
        // trader is not shown the reason.
        logger.warn(
          "api",
          `[fetchAtr] ${symbol}:${timeframe} returned ${klines.length} candles; ` +
            `ATR not computable, clearing the value`,
          undefined,
          true,
        );
        tradeState.update((s) => ({ ...s, atrValue: null }));
        if (!skipCalculate) app.calculateAndDisplay();
        if (!isAuto) uiState.showError("errors.atrNotEnoughData");
        return;
      }
      tradeState.update((s) => ({ ...s, atrValue: new Decimal(atr).toDP(20).toString() }));
      if (!skipCalculate) app.calculateAndDisplay();
    } catch {
      if (!isAuto && isWanted()) uiState.showError("errors.atrFetchFailed");
    } finally {
      if (!isAuto) uiState.isAtrFetching = false;
    }
  },

  selectSymbolSuggestion: (symbol: string) => {
    tradeState.update((s) => ({ ...s, symbol }));
    void Promise.allSettled([
      app.handleFetchPrice(false, true),
      app.fetchAtr(true, true),
    ]).then(() => {
      app.calculateAndDisplay();
    });
  },

  syncBitunixHistory: async () => {
    await syncService.syncBitunixPositions();
  },

  toggleRiskAmountLock() {
    const isLocked = !tradeState.isRiskAmountLocked;
    tradeState.update((s) => ({
      ...s,
      isRiskAmountLocked: isLocked,
      isPositionSizeLocked: isLocked ? false : s.isPositionSizeLocked,
      lockedPositionSize: isLocked ? null : s.lockedPositionSize,
    }));
  },

  togglePositionSizeLock() {
    const isLocked = !tradeState.isPositionSizeLocked;
    const currentSize =
      resultsState.positionSize && resultsState.positionSize !== "-"
        ? new Decimal(resultsState.positionSize.replace(/,/g, ""))
        : null;

    tradeState.update((s) => ({
      ...s,
      isPositionSizeLocked: isLocked,
      lockedPositionSize: isLocked ? currentSize : null,
      isRiskAmountLocked: isLocked ? false : s.isRiskAmountLocked,
    }));
  },

  addTakeProfitRow(): number | null {
    const currentTargets = tradeState.targets;
    if (currentTargets.length >= MAX_TAKE_PROFIT_TARGETS) return null;

    const newTargets = [
      ...currentTargets,
      { price: null, percent: "0", isLocked: false },
    ];
    tradeState.update((s) => ({ ...s, targets: newTargets }));
    app.adjustTpPercentages(null);
    // BUG-0705: the caller has to be able to address the row it just added.
    // Returning `void` made `executeAction` write to `length - 1`, which on a
    // full setup is the row the early return above protected.
    return newTargets.length - 1;
  },

  removeTakeProfitRow(index: number) {
    if (index === 0) return;
    const currentTargets = [...tradeState.targets];
    if (currentTargets.length <= 1) return;

    currentTargets.splice(index, 1);
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(index);
  },

  adjustTpPercentages(changedIndex: number | null) {
    const targets = [...tradeState.targets];
    if (targets.length === 0) return;

    // Prevent adjustment if the changed target is locked
    if (changedIndex !== null && targets[changedIndex]?.isLocked) return;

    const total = targets.reduce((sum, t) => sum.plus(parseDecimal(t.percent)), new Decimal(0));
    const diff = new Decimal(100).minus(total);

    if (diff.abs().lt(0.0001)) return;

    // If only one target, it must be 100%
    if (targets.length === 1) {
      targets[0].percent = "100";
      tradeState.update((s) => ({ ...s, targets }));
      return;
    }

    const unlockedIndices = targets
      .map((t, i) => (!t.isLocked && i !== changedIndex ? i : -1))
      .filter((i) => i !== -1);

    if (unlockedIndices.length === 0) {
      // Revert change if no other unlocked targets
      if (changedIndex !== null) {
        const oldTotalExceptChanged = targets.reduce(
          (sum, t, i) => (i !== changedIndex ? sum.plus(parseDecimal(t.percent)) : sum),
          new Decimal(0),
        );
        targets[changedIndex].percent = new Decimal(100).minus(oldTotalExceptChanged).toString();
        tradeState.update((s) => ({ ...s, targets }));
      }
      return;
    }

    if (diff.gt(0)) {
      // Surplus: distribute to all unlocked
      const share = diff.div(unlockedIndices.length);
      unlockedIndices.forEach((i) => {
        const current = parseDecimal(targets[i].percent);
        targets[i].percent = current.plus(share).toString();
      });
    } else {
      // Deficit: take from unlocked targets starting from last
      let remainingDeficit = diff.abs();
      for (let i = targets.length - 1; i >= 0; i--) {
        if (unlockedIndices.includes(i)) {
          const current = parseDecimal(targets[i].percent);
          const take = Decimal.min(current, remainingDeficit);
          targets[i].percent = current.minus(take).toString();
          remainingDeficit = remainingDeficit.minus(take);
          if (remainingDeficit.lte(0)) break;
        }
      }
    }

    tradeState.update((s) => ({ ...s, targets }));
    app.calculateAndDisplay();
  },

  updateSymbolSuggestions: (input: string) => {
    if (!input || input.length < 1) {
      uiState.symbolSuggestions = [];
      uiState.showSymbolSuggestions = false;
      return;
    }
    // Simple filter of favorite symbols or common ones
    const suggestions = settingsState.favoriteSymbols.filter((s) =>
      s.toLowerCase().includes(input.toLowerCase()),
    );
    uiState.symbolSuggestions = suggestions;
    uiState.showSymbolSuggestions = suggestions.length > 0;
  },

  fetchAllAnalysisData: async (symbol?: string, isAuto = false) => {
    if (symbol && symbol !== tradeState.symbol) {
      tradeState.update((s) => ({ ...s, symbol }));
    }
    await Promise.allSettled([
      app.handleFetchPrice(isAuto, true),
      app.fetchAtr(isAuto, true),
    ]);
    app.calculateAndDisplay();

    // Read-only Bitunix metadata for the trade panel (leverage/margin-mode,
    // trading-pair limits, position tiers). Not on the critical path for
    // price/ATR, so fire-and-forget — each fetch fails silently and leaves
    // its store slice unset, which every consumer already renders as "-".
    const activeSymbol = symbol || tradeState.symbol;
    if (activeSymbol) {
      tradeService.fetchLeverageMarginMode(activeSymbol);
      // Venue-routed: Bitget serves its own instrument source (BUG-0501).
      activeExchange().account.fetchTradingPairInfo(activeSymbol);
      tradeService.fetchPositionTiers(activeSymbol);
    }
  },
};
