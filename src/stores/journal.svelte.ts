/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { browser } from "$app/env";
import { CONSTANTS } from "../lib/constants";
import { normalizeJournalEntry } from "../lib/journalEntry";
import type { JournalEntry } from "./types";
import { CLOSED_JOURNAL_STATUSES, coerceJournalStatus } from "../lib/journalStatus";
import { calculator } from "../lib/calculator";
import { StorageHelper } from "../utils/storageHelper";
import { uiState } from "./ui.svelte";
import { settingsState } from "./settings.svelte";
import { untrack } from "svelte";
import { safeJsonParse } from "../utils/safeJson";
import { serializationService } from "../services/serializationService";
import { registerJournalRepairPort } from "../services/journalRepairPort";
import { safeLocalStorage } from "../utils/storageWrapper";
import { utcDayStart } from "../utils/utcDay";
import {
  clearAllRepairCooldowns,
  clearRepairCooldownForTrade,
  withCooldownBatchSync,
} from "../services/repairCooldown";

const JOURNAL_DISPLAY_LIMIT = 1000;

/**
 * Raw-object timestamp helper for chronological partition without normalizing
 * every `beyondLimit` entry on boot.
 */
function rawEntryTimestamp(raw: unknown): number {
  if (!raw || typeof raw !== "object") return 0;
  const rec = raw as { exitDate?: unknown; date?: unknown };
  if (typeof rec.exitDate === "string" && rec.exitDate) {
    const ts = Date.parse(rec.exitDate);
    if (Number.isFinite(ts)) return ts;
  }
  if (typeof rec.date === "string" && rec.date) {
    const ts = Date.parse(rec.date);
    if (Number.isFinite(ts)) return ts;
  }
  return 0;
}

/**
 * Raw-object protection check so `load()` can partition without allocating
 * ~25 Decimals per `beyondLimit` entry.
 */
function isRawRmsProtectedEntry(raw: unknown, dayStartMs: number): boolean {
  if (!raw || typeof raw !== "object") return false;
  const rec = raw as { isPaper?: unknown; status?: unknown; exitDate?: unknown };
  if (rec.isPaper === true) return false;
  const status = coerceJournalStatus(
    typeof rec.status === "string" ? rec.status : undefined,
  );
  if (!CLOSED_JOURNAL_STATUSES.has(status)) return true;
  if (typeof rec.exitDate !== "string" || !rec.exitDate) return true;
  const ts = Date.parse(rec.exitDate);
  return !Number.isFinite(ts) || ts >= dayStartMs;
}

/**
 * Entries that must remain protected so `rmsService.assessDailyLoss()`
 * never loses sight of open real positions, today's real closed trades, or
 * closed real trades missing `exitDate`.
 */
function isRmsProtectedEntry(e: JournalEntry, dayStartMs: number): boolean {
  return isRawRmsProtectedEntry(e, dayStartMs);
}

export class JournalManager {
  entries = $state<JournalEntry[]>([]);
  private effectCleanup: (() => void) | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightSave: Promise<void> | null = null;
  private pendingSaveRequested = false;
  /** Counts synchronous writes, so an older snapshot still serializing is dropped. */
  private syncWrites = 0;
  private effectActive = false;
  /**
   * BUG-0892 (ADR-0032) — the stored text that could not be read as a journal.
   * Nothing is written over it until the trader has saved and replaced it:
   * loading it as an empty journal would otherwise destroy what it still holds.
   */
  private unreadableText: string | null = null;
  /** When the trader was last told; a blocked write is repeated no more than every half minute. */
  private unreadableNotedAt = 0;
  /**
   * BUG-0893 — entries older than the display limit. They are not shown, but
   * they are stored text: every write puts them back in front, so a save never
   * shortens the journal on disk.
   */
  private beyondLimit: unknown[] = [];
  private unloadHandler: (() => void) | null = null;
  private autoRepairStarted = false;
  private autoRepairPromise: Promise<void> | null = null;

  constructor() {
    if (browser) {
      this.load();
      this.effectActive = true;

      // Note: We're replacing $effect with explicit scheduleSave calls in mutations.

      // Synchronously commit any pending state on page unload/reload (AC#4)
      if (typeof window !== "undefined") {
        this.unloadHandler = () => {
          if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
          }
          this.persistNow();
        };
        window.addEventListener("pagehide", this.unloadHandler);
        window.addEventListener("beforeunload", this.unloadHandler);
      }
    }
  }

  destroy() {
    // BUG-0442: revoke the store's own definition of "alive" first.
    //
    // `scheduleSave`, `save` and `persistNow` all gate on this flag, so clearing
    // it is what actually makes a destroyed store inert. Disposing the timer
    // and the listeners below only stops what happens to be pending: the next
    // mutation would arm a fresh timer, and `flush()` reaches `save()` without
    // a timer at all — so a store the app had torn down went on writing the
    // journal (Class A) to localStorage. Set before the disposal, not after,
    // so nothing re-arms between the two.
    this.effectActive = false;

    if (this.effectCleanup) {
      this.effectCleanup();
      this.effectCleanup = null;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.unloadHandler && typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.unloadHandler);
      window.removeEventListener("beforeunload", this.unloadHandler);
      this.unloadHandler = null;
    }
  }

  /** Immediately flush any pending debounced save */
  scheduleSave() {
    if (!this.effectActive) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, 500);
  }

  /** Immediately flush any pending debounced save */
  async flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.save();
  }

  private load() {
    if (!browser || typeof localStorage === "undefined") return;
    try {
      const d =
        safeLocalStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY) || "[]";
      this.unreadableText = this.readsAsJournal(d) ? null : d;
      const parsedData = safeJsonParse(d);
      if (Array.isArray(parsedData)) {
        const normalizeSafely = (
          raw: unknown,
          kept: JournalEntry[],
          quarantine: unknown[],
        ) => {
          try {
            kept.push(normalizeJournalEntry(raw));
          } catch (err) {
            console.warn("[Journal] Quarantining corrupt entry during load:", err);
            quarantine.push(raw);
          }
        };

        if (parsedData.length <= JOURNAL_DISPLAY_LIMIT) {
          const kept: JournalEntry[] = [];
          const quarantine: unknown[] = [];
          for (const raw of parsedData) {
            normalizeSafely(raw, kept, quarantine);
          }
          this.beyondLimit = quarantine;
          this.entries = kept;
        } else {
          const dayStartMs = utcDayStart(Date.now());
          const protectedIndices: number[] = [];
          const unprotectedIndices: number[] = [];
          for (let i = 0; i < parsedData.length; i++) {
            if (isRawRmsProtectedEntry(parsedData[i], dayStartMs)) {
              protectedIndices.push(i);
            } else {
              unprotectedIndices.push(i);
            }
          }

          // Chronological selection (newest first) regardless of stored array order;
          // tie-break by higher index (more recently appended).
          const byNewest = (a: number, b: number) => {
            const diff =
              rawEntryTimestamp(parsedData[b]) - rawEntryTimestamp(parsedData[a]);
            return diff !== 0 ? diff : b - a;
          };
          protectedIndices.sort(byNewest);
          unprotectedIndices.sort(byNewest);

          const keptSet = new Set<number>();
          for (const idx of protectedIndices) {
            if (keptSet.size >= JOURNAL_DISPLAY_LIMIT) break;
            keptSet.add(idx);
          }
          for (const idx of unprotectedIndices) {
            if (keptSet.size >= JOURNAL_DISPLAY_LIMIT) break;
            keptSet.add(idx);
          }

          const kept: JournalEntry[] = [];
          const overflow: unknown[] = [];
          for (let i = 0; i < parsedData.length; i++) {
            if (keptSet.has(i)) {
              normalizeSafely(parsedData[i], kept, overflow);
            } else {
              overflow.push(parsedData[i]);
            }
          }

          this.beyondLimit = overflow;
          this.entries = kept;
        }
      }
    } catch (e) {
      console.warn("Could not load journal from localStorage.", e);
    }
  }

  /**
   * Deferred background repair triggered on first Journal open (FEAT-0957).
   * Single-flight per session and catches all rejections so callers never
   * surface an unhandled rejection (BUG-0852).
   */
  ensureBackgroundRepair(): Promise<void> {
    if (!browser) return Promise.resolve();
    if (this.autoRepairPromise) return this.autoRepairPromise;
    if (this.autoRepairStarted) return Promise.resolve();
    this.autoRepairStarted = true;
    this.autoRepairPromise = this.runBackgroundRepair().catch((err) => {
      console.warn("[Journal] ATR auto-calculation failed:", err);
    });
    return this.autoRepairPromise;
  }

  private async runBackgroundRepair() {
    // Import dynamically to avoid circular dependencies
    const { dataRepairService } = await import("../services/dataRepairService");
    const noop = () => {};

    if (
      typeof dataRepairService.scanForInvalidSymbols === "function" &&
      typeof dataRepairService.repairSymbols === "function" &&
      dataRepairService.scanForInvalidSymbols() > 0
    ) {
      try {
        await dataRepairService.repairSymbols(noop);
      } catch (err) {
        console.warn("[Journal] Symbol auto-repair failed:", err);
      }
    }

    // Check if there are any trades needing ATR calculation
    const count = dataRepairService.scanForMissingAtr(true);

    if (count > 0) {
      try {
        await dataRepairService.repairMissingAtr(noop, false, true);
      } catch (err) {
        console.warn("[Journal] ATR auto-calculation failed:", err);
      }
    }

    if (
      typeof dataRepairService.scanForMissingMfeMae === "function" &&
      typeof dataRepairService.repairMfeMae === "function" &&
      dataRepairService.scanForMissingMfeMae(true) > 0
    ) {
      try {
        await dataRepairService.repairMfeMae(noop, true);
      } catch (err) {
        console.warn("[Journal] MFE/MAE auto-repair failed:", err);
      }
    }
  }

  private readsAsJournal(text: string): boolean {
    try {
      return Array.isArray(JSON.parse(text));
    } catch {
      return false;
    }
  }

  /**
   * BUG-0892 — whether the stored journal may be written. While the text that
   * could not be read is still what is stored, it may not; a text the trader
   * replaced (ADR-0032) that reads again lifts the hold.
   */
  private mayWrite(): boolean {
    if (this.unreadableText === null) return true;
    const stored = safeLocalStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
    if (stored === null || this.readsAsJournal(stored)) {
      this.unreadableText = null;
      return true;
    }
    this.unreadableText = stored;
    // Entries made now live in memory only: closing the page loses them, so the
    // trader hears it again, not once per page.
    const now = Date.now();
    if (now - this.unreadableNotedAt >= 30_000) {
      this.unreadableNotedAt = now;
      uiState.showError("journal.unreadableKept");
    }
    return false;
  }

  /**
   * Synchronous save, for unload (pagehide / beforeunload) and for a caller
   * that must know the journal reached the device (BUG-0885).
   */
  persistNow(): boolean {
    if (!browser || !this.effectActive || typeof localStorage === "undefined") return false;
    if (!this.mayWrite()) return false;
    // A save in flight holds an older snapshot: it must take a new one.
    this.syncWrites += 1;
    try {
      const data = this.storedEntries();
      const json = JSON.stringify(data);
      const current = safeLocalStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);

      if (current === json) return true;
      return StorageHelper.safeSave(
        CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY,
        json,
        () => uiState.showError("storage.quotaExceeded"),
      );
    } catch (e) {
      console.error("[Journal] Synchronous save failed:", e);
      return false;
    }
  }

  private async save(): Promise<void> {
    if (!browser || !this.effectActive || typeof localStorage === "undefined") return;
    if (!this.mayWrite()) return;

    if (this.inFlightSave) {
      this.pendingSaveRequested = true;
      await this.inFlightSave;
      if (this.pendingSaveRequested) {
        return this.save();
      }
      return;
    }

    this.inFlightSave = (async () => {
      try {
        do {
          this.pendingSaveRequested = false;
          const writes = this.syncWrites;
          const data = this.storedEntries();
          const json = await serializationService.stringifyAsync(data);
          if (writes !== this.syncWrites) {
            this.pendingSaveRequested = true;
            continue;
          }
          if (!this.mayWrite()) return;
          const current = safeLocalStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);

          // Dirty check: only save if data actually changed
          if (current !== json) {
            const success = StorageHelper.safeSave(
              CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY,
              json,
              () => uiState.showError("storage.quotaExceeded"),
            );

            if (!success) {
              console.error("[Journal] Failed to save after retry");
              uiState.showError("journal.saveFailed");
            }
          }
        } while (this.pendingSaveRequested);
      } catch (e) {
        console.error("[Journal] Save error:", e);
        uiState.showError("journal.saveError");
      } finally {
        this.inFlightSave = null;
      }
    })();

    await this.inFlightSave;
  }

  // -- Actions --

  /**
   * The single write path for a new journal entry.
   *
   * A simulated fill (FEAT-0012) is written only when the user has asked for
   * it — reviewing paper trades afterwards is most of the point of paper
   * trading, so the setting defaults to on, but someone who wants a journal
   * of real trades only can say so and this drops the entry at the door
   * rather than filtering it back out everywhere downstream.
   *
   * Returns false when the entry was deliberately not recorded.
   */
  addEntry(entry: JournalEntry): boolean {
    if (entry.isPaper === true && !settingsState.journalPaperTrades) {
      return false;
    }
    this.entries.push(entry);
    this.scheduleSave();
    if (this.entries.length > JOURNAL_DISPLAY_LIMIT) {
      const dayStartMs = utcDayStart(Date.now());
      const newIdx = this.entries.length - 1;
      const pickOldest = (
        predicate: (e: JournalEntry, idx: number) => boolean,
      ): number => {
        let bestIdx = -1;
        let bestTs = Infinity;
        for (let i = 0; i < this.entries.length; i++) {
          if (!predicate(this.entries[i], i)) continue;
          const ts = rawEntryTimestamp(this.entries[i]);
          if (ts < bestTs) {
            bestTs = ts;
            bestIdx = i;
          }
        }
        return bestIdx;
      };

      // Prefer evicting oldest unprotected paper/real entry other than the newly added one;
      // fall back to the newly added unprotected entry or oldest entry to strictly enforce BUG-0893.
      let evictIdx = pickOldest(
        (e, i) => i !== newIdx && e.isPaper === true && !isRmsProtectedEntry(e, dayStartMs),
      );
      if (evictIdx === -1) {
        evictIdx = pickOldest(
          (e, i) => i !== newIdx && !isRmsProtectedEntry(e, dayStartMs),
        );
      }
      if (evictIdx === -1 && !isRmsProtectedEntry(this.entries[newIdx], dayStartMs)) {
        evictIdx = newIdx;
      }
      if (evictIdx === -1) {
        evictIdx = pickOldest((_e, i) => i !== newIdx);
      }
      if (evictIdx !== -1) {
        const [evicted] = this.entries.splice(evictIdx, 1);
        this.beyondLimit.push($state.snapshot(evicted));
      }
    }
    return true;
  }

  private applyEntryUpdate(
    current: JournalEntry,
    updatedEntry: JournalEntry,
  ): JournalEntry {
    // BUG-0499: the writer guarantees a close day. A transition from an
    // open state to a closed one happens now, so stamp it when the update
    // carries none. Unrelated edits to an already-closed entry never touch
    // the stamp — rewriting history would misattribute the close.
    const closingNow =
      !CLOSED_JOURNAL_STATUSES.has(current.status) &&
      CLOSED_JOURNAL_STATUSES.has(coerceJournalStatus(updatedEntry.status)) &&
      !updatedEntry.exitDate;
    const nextEntry = closingNow
      ? { ...updatedEntry, exitDate: new Date().toISOString() }
      : updatedEntry;

    // Clear stale repair cooldowns when prerequisites are edited (FEAT-0957).
    const affectsBoth =
      current.symbol !== nextEntry.symbol ||
      current.entryDate !== nextEntry.entryDate ||
      current.exitDate !== nextEntry.exitDate ||
      current.date !== nextEntry.date ||
      closingNow;
    if (affectsBoth) {
      clearRepairCooldownForTrade(nextEntry.id, ["atr", "mfe"]);
    } else if (current.timeframe !== nextEntry.timeframe) {
      clearRepairCooldownForTrade(nextEntry.id, ["atr"]);
    }

    return nextEntry;
  }

  updateEntry(updatedEntry: JournalEntry) {
    const index = this.entries.findIndex((e) => String(e.id) === String(updatedEntry.id));
    if (index !== -1) {
      this.entries[index] = this.applyEntryUpdate(this.entries[index], updatedEntry);
      this.scheduleSave();
    }
  }

  /**
   * Atomically merges partial fields into the latest stored entry by ID so
   * concurrent background repairs or drawer edits cannot overwrite each other.
   */
  patchEntry(id: string | number, partial: Partial<JournalEntry>) {
    const index = this.entries.findIndex((e) => String(e.id) === String(id));
    if (index !== -1) {
      const current = this.entries[index];
      this.updateEntry({ ...current, ...partial });
    }
  }

  /**
   * Atomically applies partial updates across multiple entries in a single
   * store mutation and a single debounced save (`FEAT-0958`).
   */
  patchEntries(
    patches: ReadonlyArray<{ id: string | number; partial: Partial<JournalEntry> }>,
  ): number {
    if (patches.length === 0) return 0;

    const patchById = new Map<string, Partial<JournalEntry>>();
    for (const p of patches) {
      const key = String(p.id);
      const prev = patchById.get(key);
      patchById.set(key, prev ? { ...prev, ...p.partial } : p.partial);
    }

    let applied = 0;
    const nextEntries = withCooldownBatchSync(() =>
      this.entries.map((current) => {
        const partial = patchById.get(String(current.id));
        if (!partial) return current;
        applied++;
        return this.applyEntryUpdate(current, { ...current, ...partial });
      }),
    );

    if (applied === 0) return 0;
    this.entries = nextEntries;
    this.scheduleSave();
    return applied;
  }

  deleteEntry(id: string | number) {
    this.entries = this.entries.filter((e) => String(e.id) !== String(id));
    clearRepairCooldownForTrade(id);
    this.scheduleSave();
  }

  importEntries(newEntries: JournalEntry[]) {
    this.entries = [...this.entries, ...newEntries];
    this.scheduleSave();
  }

  /** Replaces what is shown; entries beyond the display limit stay stored (BUG-0893). */
  set(entries: JournalEntry[]) {
    this.entries = entries;
    this.scheduleSave();
  }

  /** Deliberately empties the journal, including the entries beyond the display limit. */
  clear() {
    this.beyondLimit = [];
    clearAllRepairCooldowns();
    this.set([]);
  }

  /** What is written: the entries beyond the limit first, minus any the shown ones replaced. */
  private storedEntries(): unknown[] {
    const shown = $state.snapshot(this.entries);
    if (this.beyondLimit.length === 0) return shown;
    const ids = new Set(shown.map((e) => String(e.id)));
    const older = this.beyondLimit.filter((e) => !ids.has(String((e as { id?: unknown })?.id)));
    return [...older, ...shown];
  }

  /**
   * Returns all stored entries (`beyondLimit` + active `entries`) normalized as
   * `JournalEntry[]` so CSV backups never silently omit older trades (BUG-0956).
   */
  allStoredEntries(): JournalEntry[] {
    if (this.beyondLimit.length === 0) return this.entries;
    const shownIds = new Set(this.entries.map((e) => String(e.id)));
    const older: JournalEntry[] = [];
    for (const raw of this.beyondLimit) {
      if (!raw || typeof raw !== "object") continue;
      const rawId = (raw as { id?: unknown }).id;
      if (
        (typeof rawId === "string" && rawId !== "" || typeof rawId === "number") &&
        shownIds.has(String(rawId))
      ) {
        continue;
      }
      try {
        older.push(normalizeJournalEntry(raw));
      } catch (err) {
        console.warn("[Journal] Skipping corrupt beyondLimit entry:", err);
      }
    }
    return [...older, ...this.entries];
  }

  /**
   * Returns all stored trade/entry/venuePosition IDs across `beyondLimit` and
   * `entries` so exchange sync deduplication never double-books older trades (BUG-0956).
   */
  allStoredTradeIds(): Set<string> {
    const ids = new Set<string>();
    const addNonEmpty = (val: unknown) => {
      if (typeof val === "string" && val !== "") {
        ids.add(val);
      } else if (typeof val === "number" && Number.isFinite(val)) {
        ids.add(String(val));
      }
    };
    for (const raw of this.beyondLimit) {
      if (!raw || typeof raw !== "object") continue;
      const rec = raw as { tradeId?: unknown; venuePositionId?: unknown; id?: unknown };
      addNonEmpty(rec.tradeId);
      addNonEmpty(rec.venuePositionId);
      addNonEmpty(rec.id);
    }
    for (const e of this.entries) {
      addNonEmpty(e.tradeId);
      addNonEmpty(e.venuePositionId);
      addNonEmpty(e.id);
    }
    return ids;
  }

  // Legacy support
  update(fn: (entries: JournalEntry[]) => JournalEntry[]) {
    this.entries = fn(this.entries);
    this.scheduleSave();
  }

  // -- Derived Metrics ($derived) --

  /**
   * Real trades only. Every statistic below is computed from this rather than
   * from `entries`, because a simulated fill in the win rate, the expectancy
   * or the equity curve makes the number a lie — and paper trades are in the
   * journal precisely so they can be reviewed, which is only useful if the
   * headline figures still describe real money.
   *
   * The journal *list* still shows them, badged; see JournalContent.
   */
  analysisEntries = $derived(this.entries.filter((e) => e.isPaper !== true));

  /**
   * The simulated counterpart of `analysisEntries` — the deep dive's paper
   * source (FEAT-0692). Same calculators, same shapes, a separate population:
   * a paper run is analysed against itself and never averaged into a real
   * figure, so the two sets cannot mix by construction.
   */
  paperEntries = $derived(this.entries.filter((e) => e.isPaper === true));

  /** How many stored entries are simulated. Drives the list's paper filter. */
  paperEntryCount = $derived(
    this.entries.length - this.analysisEntries.length,
  );

  private analysisContext = $derived(calculator.getJournalContext(this.analysisEntries));

  performanceMetrics = $derived(calculator.getPerformanceData(this.analysisEntries, this.analysisContext));
  qualityMetrics = $derived(calculator.getQualityData(this.analysisEntries, this.analysisContext));
  directionMetrics = $derived(calculator.getDirectionData(this.analysisEntries, this.analysisContext));
  tagMetrics = $derived(calculator.getTagData(this.analysisEntries, this.analysisContext));
  calendarMetrics = $derived(calculator.getCalendarData(this.analysisEntries, this.analysisContext));
  disciplineMetrics = $derived(calculator.getDisciplineData(this.analysisEntries, this.analysisContext));
  costMetrics = $derived(calculator.getCostData(this.analysisEntries, this.analysisContext));

  // Deep Dive
  timingMetrics = $derived(calculator.getTimingData(this.analysisEntries, this.analysisContext));
  confluenceMetrics = $derived(calculator.getConfluenceData(this.analysisEntries, this.analysisContext));
  durationStatsMetrics = $derived(calculator.getDurationStats(this.analysisEntries, this.analysisContext));
  durationDataMetrics = $derived(calculator.getDurationData(this.analysisEntries, this.analysisContext));
  tagEvolutionMetrics = $derived(calculator.getTagEvolution(this.analysisEntries, this.analysisContext));
  assetMetrics = $derived(calculator.getAssetData(this.analysisEntries, this.analysisContext));
  riskMetrics = $derived(calculator.getRiskData(this.analysisEntries, this.analysisContext));
  marketMetrics = $derived(calculator.getMarketData(this.analysisEntries, this.analysisContext));
  psychologyMetrics = $derived(calculator.getPsychologyData(this.analysisEntries, this.analysisContext));

  // 6-Pillars
  executionMetrics = $derived(calculator.getExecutionEfficiencyData(this.analysisEntries, this.analysisContext));
  riskRadarMetrics = $derived(calculator.getVisualRiskRadarData(this.analysisEntries, this.analysisContext));
  marketContextMetrics = $derived(calculator.getVolatilityMatrixData(this.analysisEntries, this.analysisContext));
  systemQualityMetrics = $derived(calculator.getSystemQualityData(this.analysisEntries, this.analysisContext));

  // -- Paper analytics (FEAT-0692) --
  // The same calculators over the simulated population. Separate $deriveds on
  // purpose: "never mixed" is enforced by there being no expression that adds
  // one set to the other, not by a convention someone has to remember.
  private paperAnalysisContext = $derived(
    calculator.getJournalContext(this.paperEntries),
  );

  paperPerformanceMetrics = $derived(calculator.getPerformanceData(this.paperEntries, this.paperAnalysisContext));
  paperQualityMetrics = $derived(calculator.getQualityData(this.paperEntries, this.paperAnalysisContext));
  paperExecutionMetrics = $derived(calculator.getExecutionEfficiencyData(this.paperEntries, this.paperAnalysisContext));
  paperRiskMetrics = $derived(calculator.getRiskData(this.paperEntries, this.paperAnalysisContext));
  paperRiskRadarMetrics = $derived(calculator.getVisualRiskRadarData(this.paperEntries, this.paperAnalysisContext));
  paperMarketMetrics = $derived(calculator.getMarketData(this.paperEntries, this.paperAnalysisContext));
  paperMarketContextMetrics = $derived(calculator.getVolatilityMatrixData(this.paperEntries, this.paperAnalysisContext));
  paperAssetMetrics = $derived(calculator.getAssetData(this.paperEntries, this.paperAnalysisContext));
  paperSystemQualityMetrics = $derived(calculator.getSystemQualityData(this.paperEntries, this.paperAnalysisContext));
  paperCalendarMetrics = $derived(calculator.getCalendarData(this.paperEntries, this.paperAnalysisContext));
  paperConfluenceMetrics = $derived(calculator.getConfluenceData(this.paperEntries, this.paperAnalysisContext));
  paperTagMetrics = $derived(calculator.getTagData(this.paperEntries, this.paperAnalysisContext));
  paperTagEvolutionMetrics = $derived(calculator.getTagEvolution(this.paperEntries, this.paperAnalysisContext));
  paperPsychologyMetrics = $derived(calculator.getPsychologyData(this.paperEntries, this.paperAnalysisContext));

  // Legacy subscribe for backward compatibility
  subscribe(fn: (value: JournalEntry[]) => void) {
    let localTimer: ReturnType<typeof setTimeout> | null = null;
    fn(this.entries);
    const cleanup = $effect.root(() => {
      $effect(() => {
        // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- bare read registers the $effect dependency
        this.entries; // Track
        untrack(() => {
          if (localTimer) clearTimeout(localTimer);
          localTimer = setTimeout(() => {
            fn(this.entries);
            localTimer = null;
          }, 20);
        });
      });
    });
    return () => {
      cleanup();
      if (localTimer) clearTimeout(localTimer);
    };
  }
}

export const journalState = new JournalManager();

// `dataRepairService` repairs entries in place. It asks this port instead of
// importing the store: the store already imports it (lazily) to fill missing
// ATR values after load, and the direct import would complete that cycle.
registerJournalRepairPort({
  get entries() {
    return journalState.entries;
  },
  updateEntry: (entry) => journalState.updateEntry(entry),
  patchEntry: (id, partial) => journalState.patchEntry(id, partial),
  patchEntries: (patches) => journalState.patchEntries(patches),
});

// HMR: Cleanup on module disposal to prevent timers and effect leaks
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    journalState.destroy();
  });
}
