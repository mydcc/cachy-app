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
import type { JournalEntry } from "./types";
import { CLOSED_JOURNAL_STATUSES, coerceJournalStatus } from "../lib/journalStatus";
import { calculator } from "../lib/calculator";
import { uiState } from "./ui.svelte";
import { settingsState } from "./settings.svelte";
import { untrack } from "svelte";
import { get } from "svelte/store";
import { _ } from "../locales/i18n";
import { registerJournalRepairPort } from "../services/journalRepairPort";
import {
  clearAllRepairCooldowns,
  clearRepairCooldownForTrade,
  withCooldownBatchSync,
} from "../services/repairCooldown";
import {
  journalStorageService,
  type JournalCommitChanges,
} from "../services/journalStorageService";

export type JournalHydrationState = "loading" | "ready" | "unreadable" | "error";

interface DirtyBatch {
  replaceAll: boolean;
  upserts: Map<string, JournalEntry>;
  deletes: Set<string>;
}

export class JournalManager {
  private _entries = $state.raw<JournalEntry[]>([]);
  hydrationState = $state<JournalHydrationState>("loading");
  ready: Promise<void> = Promise.resolve();

  get entries(): JournalEntry[] {
    return this._entries;
  }

  set entries(value: JournalEntry[]) {
    if (this.refusedByRestore()) return;
    this.setEntries(value);
  }

  private setEntries(value: JournalEntry[]) {
    this._entries = value;
    this.rebuildIndex();
  }

  private indexById = new Map<string, number>();
  private dirtyUpserts = new Map<string, JournalEntry>();
  private dirtyDeletes = new Set<string>();
  private dirtyReplaceAll = false;
  /** The ids `set()` put in place; what is added later is not part of it. */
  private replacementIds = new Set<string>();
  /** Re-reads after another tab's write that have not finished. */
  private behindReads = 0;
  private inFlightCommitChanges: JournalCommitChanges | null = null;
  private flushedWalOpIds: string[] = [];
  private flushedWalMaxSeq = 0;

  private effectCleanup: (() => void) | null = null;
  private subscribeCleanups = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightSave: Promise<void> | null = null;
  private pendingSaveRequested = false;
  private effectActive = false;
  private isResetting = false;
  private hydratedOnce = false;
  private hydrationRetryCount = 0;
  private saveRetryCount = 0;
  /** Whether the trader has been told about the current run of failed saves. */
  private saveErrorShown = false;
  /** A commit was skipped: memory may hold what the device does not, until a reload. */
  private commitSkipped = false;
  private skippedNotedAt = 0;
  /** The batch that was skipped, kept until a reload says whether it still applies. */
  private skippedBatch: DirtyBatch | null = null;
  private reloadCount = 0;
  /** Changes kept out because another tab had written them (BUG-1081). */
  private conflictCount = 0;
  /**
   * BUG-0892 (ADR-0032) — the stored text that could not be read as a journal.
   * Nothing is written over it until the trader has saved and replaced it:
   * loading it as an empty journal would otherwise destroy what it still holds.
   */
  private unreadableText: string | null = null;
  /** When the trader was last told; a blocked write is repeated no more than every half minute. */
  private unreadableNotedAt = 0;
  private unloadHandler: (() => void) | null = null;
  private autoRepairStarted = false;
  private autoRepairPromise: Promise<void> | null = null;

  constructor() {
    if (browser) {
      this.effectActive = true;
      this.ready = this.load();

      // Synchronously commit any pending state on page unload/reload via WAL (ADR-0036)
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
    } else {
      this.hydrationState = "ready";
      this.hydratedOnce = true;
      this.ready = Promise.resolve();
    }
  }

  destroy() {
    this.effectActive = false;
    if (this.hydrationState === "loading") {
      this.hydrationState = "error";
    }

    if (this.effectCleanup) {
      this.effectCleanup();
      this.effectCleanup = null;
    }
    for (const cleanup of this.subscribeCleanups) {
      cleanup();
    }
    this.subscribeCleanups.clear();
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
  scheduleSave(delayMs = 500) {
    if (!this.effectActive) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, delayMs);
  }

  /** Writes what is pending; `true` only when nothing is left to save. */
  async flush(): Promise<boolean> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const reloadsBefore = this.reloadCount;
    const conflictsBefore = this.conflictCount;
    // A change made during a write is saved in a further round. Three rounds,
    // so that steady changes end in `false`; a round itself goes on while
    // further saves are requested.
    for (let round = 0; round < 3; round++) {
      await this.save();
      // Another tab's changes may be read in after that write.
      await this.ready;
      // save() returns quietly when the store is torn down or must not write,
      // and a reload meanwhile resets what the failure count says.
      const writable =
        browser &&
        this.effectActive &&
        this.mayWrite() &&
        !journalStorageService.isRestoreHeld &&
        this.saveRetryCount === 0 &&
        reloadsBefore === this.reloadCount &&
        conflictsBefore === this.conflictCount;
      if (!writable) return false;
      // A batch taken by a running save is not pending, but not stored either.
      if (!this.inFlightSave && !this.buildCommitChanges()) return true;
    }
    return false;
  }

  private rebuildIndex(): void {
    this.indexById.clear();
    for (let i = 0; i < this.entries.length; i++) {
      this.indexById.set(String(this.entries[i].id), i);
    }
  }

  private async load(): Promise<void> {
    if (!browser) {
      this.hydrationState = "ready";
      return;
    }
    try {
      const result = await journalStorageService.loadAll({
        pending: () => new Set([...this.dirtyUpserts.keys(), ...this.dirtyDeletes]),
      });
      // Before any return: the replay has already set these aside for good.
      if (result.status === "ready" && result.walConflicts.length > 0) {
        this.notifyChangedElsewhere(result.walConflicts, result.replaceRefused);
      }
      if (!this.effectActive || this.isResetting) return;

      if (result.status === "unreadable") {
        this.hydrationState = "unreadable";
        this.unreadableText = result.rawText;
        return;
      }
      if (result.status === "error") {
        console.warn("[Journal] Could not load journal from IndexedDB.", result.error);
        this.hydrationState = "error";
        return;
      }

      this.unreadableText = null;
      this.hydratedOnce = true;
      if (this.dirtyReplaceAll) {
        this.hydrationState = "ready";
        if (result.gridReceiptCorrupt) {
          journalStorageService.repairGridFillReceipt(this._entries);
        }
        this.scheduleSave();
        return;
      }

      if (this.dirtyUpserts.size > 0 || this.dirtyDeletes.size > 0) {
        const merged: JournalEntry[] = [];
        const seen = new Set<string>();
        for (const entry of result.entries) {
          const idStr = String(entry.id);
          if (this.dirtyDeletes.has(idStr)) continue;
          const pending = this.dirtyUpserts.get(idStr);
          merged.push(pending ?? entry);
          seen.add(idStr);
        }
        for (const [idStr, entry] of this.dirtyUpserts) {
          if (!seen.has(idStr) && !this.dirtyDeletes.has(idStr)) {
            merged.push(entry);
          }
        }
        this.setEntries(merged);
        this.rebuildIndex();
        this.hydrationState = "ready";
        if (result.gridReceiptCorrupt) {
          journalStorageService.repairGridFillReceipt(merged);
        }
        this.scheduleSave();
        return;
      }

      this.setEntries(result.entries);
      this.rebuildIndex();
      this.hydrationState = "ready";
      if (result.gridReceiptCorrupt) {
        journalStorageService.repairGridFillReceipt(result.entries);
      }
    } catch (e) {
      console.warn("[Journal] Could not load journal from IndexedDB.", e);
      this.hydrationState = "error";
    }
  }

  /**
   * Re-hydrates the store from IndexedDB + WAL.
   * By default preserves pending in-memory edits (e.g. entries added during an
   * ADR-0032 unreadable lock, H5); pass `{ discardPending: true }` after a full
   * backup restore so pre-restore deltas never overwrite restored data.
   */
  async reload(options?: { discardPending?: boolean }): Promise<boolean> {
    if (!this.isResetting) {
      this.effectActive = true;
      if (browser && typeof window !== "undefined" && !this.unloadHandler) {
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
    const reloadNumber = ++this.reloadCount;
    if (options?.discardPending) this.discardPendingChanges();
    // A commit still in flight must not latch the store again after this reload.
    if (this.inFlightSave) {
      await this.inFlightSave.catch((e) => {
        console.error("[Journal] Reload: the running save failed:", e);
      });
    }
    // A load still running would overwrite what this one reads with older data.
    let running: Promise<void>;
    do {
      running = this.ready;
      await running;
    } while (running !== this.ready);
    this.hydrationRetryCount = 0;
    this.saveRetryCount = 0;
    this.saveErrorShown = false;
    this.commitSkipped = false;
    // Again: the save that just ended may have put its batch back.
    if (options?.discardPending) this.discardPendingChanges();
    else if (this.skippedBatch) this.requeue(this.skippedBatch);
    this.skippedBatch = null;
    this.flushedWalOpIds = [];
    this.flushedWalMaxSeq = 0;
    this.unreadableText = null;
    this.hydrationState = "loading";
    this.ready = this.load();
    await this.ready;
    // False: a later reload began, so what is held now may be replaced again.
    return reloadNumber === this.reloadCount;
  }

  private discardPendingChanges(): void {
    this.dirtyReplaceAll = false;
    this.dirtyUpserts.clear();
    this.dirtyDeletes.clear();
  }

  /** Puts a batch that was not committed back, behind any newer change. */
  private requeue(batch: DirtyBatch): void {
    if (batch.replaceAll) {
      this.dirtyReplaceAll = true;
      return;
    }
    if (this.dirtyReplaceAll) return;
    for (const [id, entry] of batch.upserts) {
      if (!this.dirtyUpserts.has(id) && !this.dirtyDeletes.has(id)) {
        this.dirtyUpserts.set(id, entry);
      }
    }
    for (const id of batch.deletes) {
      if (!this.dirtyUpserts.has(id)) this.dirtyDeletes.add(id);
    }
  }

  /** Bounded retry when IndexedDB hydration failed transiently (e.g. blocked open). */
  retryHydration(): boolean {
    if (!browser || this.isResetting || this.hydrationState !== "error") return false;
    if (this.hydrationRetryCount >= 2) return false;
    this.hydrationRetryCount += 1;
    this.hydrationState = "loading";
    this.ready = this.load();
    return true;
  }

  /** Marks factory reset in progress so unload/save handlers do not resurrect cleared data. */
  beginReset(): void {
    this.isResetting = true;
    this.destroy();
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

  /** A repair whose writes a restore refused may run again. */
  allowBackgroundRepairAgain() {
    this.autoRepairStarted = false;
    this.autoRepairPromise = null;
  }

  private async runBackgroundRepair() {
    await this.ready;
    if (this.hydrationState !== "ready") return;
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

  /**
   * BUG-0892 / ADR-0036 — whether the stored journal may be written. While an
   * unreadable legacy journal or WAL is on the device, or IDB failed to load,
   * writes are blocked so healthy or recoverable data is never overwritten.
   */
  private probeDeviceReadable(): { readable: true } | { readable: false; rawText: string } {
    try {
      if (typeof localStorage !== "undefined") {
        const legacyRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
        if (legacyRaw !== null) {
          const parsed: unknown = JSON.parse(legacyRaw);
          if (!Array.isArray(parsed)) {
            return { readable: false, rawText: legacyRaw };
          }
        }
      }
    } catch {
      const legacyRaw =
        typeof localStorage !== "undefined"
          ? (localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY) ?? "")
          : "";
      return { readable: false, rawText: legacyRaw };
    }
    const walRes = journalStorageService.readAllWals();
    if (!walRes.ok && walRes.reason === "corrupt") {
      return { readable: false, rawText: walRes.rawText };
    }
    return { readable: true };
  }

  get isRestoring(): boolean {
    return journalStorageService.isRestoreHeld;
  }

  /** A factory reset, here or in another tab, is deleting the journal. */
  get isDeviceResetting(): boolean {
    return journalStorageService.isResetInProgress;
  }

  private symbolList(symbols: readonly string[]): string {
    const names = [...new Set(symbols)];
    const shown = names.slice(0, 5).join(", ");
    return names.length > 5 ? `${shown} +${names.length - 5}` : shown;
  }

  private notifyChangedElsewhere(symbols: readonly string[], replaceRefused: boolean): void {
    this.conflictCount += 1;
    try {
      const key = replaceRefused ? "journal.clearRefused" : "journal.changedElsewhere";
      uiState.showError(get(_)(key, { values: { symbols: this.symbolList(symbols) } }));
    } catch (e) {
      console.error("[Journal] Could not show a notice about another tab's change:", e);
    }
  }

  private notifyMerged(symbols: readonly string[]): void {
    try {
      const values = { symbols: this.symbolList(symbols) };
      uiState.showToast(get(_)("journal.mergedElsewhere", { values }), "info");
    } catch (e) {
      console.error("[Journal] Could not show a notice about another tab's change:", e);
    }
  }

  /** A pending or running replacement writes the whole journal from memory. */
  private replacementPending(): boolean {
    return this.dirtyReplaceAll || this.inFlightCommitChanges?.replaceAll !== undefined;
  }

  /** Shows an error; `false` if the notice itself failed, which must not change an outcome. */
  private notify(key: string): boolean {
    try {
      uiState.showError(key);
      return true;
    } catch (e) {
      console.error("[Journal] Could not show a notice:", key, e);
      return false;
    }
  }

  /** A change made during a restore would be lost with the reload, so it is refused. */
  private refusedByRestore(): boolean {
    if (!journalStorageService.isRestoreHeld) return false;
    this.notify("journal.restoreInProgress");
    return true;
  }

  private mayWrite(): boolean {
    if (this.isResetting) return false;
    if (this.commitSkipped) {
      // What superseded that commit must not be written over before a reload.
      this.noteSkipped();
      return false;
    }
    if (this.hydrationState === "unreadable" || this.unreadableText !== null) {
      // Unlatch only via explicit load()/reload() so an empty store never
      // transitions directly to "ready" (H2).
      const now = Date.now();
      // Throttled only once it has been shown.
      if (now - this.unreadableNotedAt >= 30_000 && this.notify("journal.unreadableKept")) {
        this.unreadableNotedAt = now;
      }
      return false;
    }
    if (this.hydrationState === "error") {
      return false;
    }
    if (this.hydrationState === "loading") {
      const probe = this.probeDeviceReadable();
      if (!probe.readable) {
        this.hydrationState = "unreadable";
        this.unreadableText = probe.rawText;
        return false;
      }
    }
    return true;
  }

  private noteSkipped(): void {
    const now = Date.now();
    if (now - this.skippedNotedAt >= 30_000 && this.notify("journal.saveBlockedReload")) {
      this.skippedNotedAt = now;
    }
  }

  private buildCommitChanges(includeInFlight = false): JournalCommitChanges | null {
    if (this.dirtyReplaceAll || (includeInFlight && this.inFlightCommitChanges?.replaceAll !== undefined)) {
      return {
        replaceAll: this._entries,
      };
    }

    const upserts = new Map<string, JournalEntry>();
    const deletes = new Set<string>();
    if (includeInFlight && this.inFlightCommitChanges) {
      for (const entry of this.inFlightCommitChanges.upserts ?? []) {
        upserts.set(String(entry.id), entry);
      }
      for (const id of this.inFlightCommitChanges.deletes ?? []) {
        const idStr = String(id);
        upserts.delete(idStr);
        deletes.add(idStr);
      }
    }
    for (const [idStr, entry] of this.dirtyUpserts) {
      deletes.delete(idStr);
      upserts.set(idStr, entry);
    }
    for (const idStr of this.dirtyDeletes) {
      upserts.delete(idStr);
      deletes.add(idStr);
    }

    if (upserts.size === 0 && deletes.size === 0) {
      return null;
    }
    return {
      upserts: Array.from(upserts.values()),
      deletes: Array.from(deletes),
    };
  }

  /**
   * Synchronous save, for unload (pagehide / beforeunload) and for a caller
   * that must know the journal reached the device (BUG-0885).
   * Writes delta ops (including any in-flight IDB commit, H3) synchronously to the per-tab WAL (ADR-0036).
   */
  persistNow(): boolean {
    if (!browser || !this.effectActive) return false;
    // Nothing is taken during a restore: a caller must not settle on "stored".
    if (journalStorageService.isRestoreHeld) return false;
    // While blocked, the WAL still takes single changes made since, so closing the
    // tab loses nothing new. The whole journal would overwrite what superseded it.
    const blocked = this.commitSkipped && !this.isResetting;
    if (blocked) this.noteSkipped();
    if (blocked ? this.dirtyReplaceAll : !this.mayWrite()) return false;
    const changes = this.buildCommitChanges(true);
    if (!changes) return true;

    // What was added after a replacement is logged on its own: a replacement
    // that replay refuses must not take these with it.
    let batches = [changes];
    if (changes.replaceAll !== undefined) {
      const kept = changes.replaceAll.filter((e) => this.replacementIds.has(String(e.id)));
      const added = changes.replaceAll.filter((e) => !this.replacementIds.has(String(e.id)));
      if (added.length > 0) batches = [{ replaceAll: kept }, { upserts: added }];
    }
    let result!: ReturnType<typeof journalStorageService.appendWalOpsSync>;
    for (const batch of batches) {
      result = journalStorageService.appendWalOpsSync(batch);
      if (!result.ok) break;
      this.flushedWalOpIds.push(...result.opIds);
      if (result.maxSeq > this.flushedWalMaxSeq) {
        this.flushedWalMaxSeq = result.maxSeq;
      }
    }
    if (result.ok) return true;

    if (result.reason === "quota" || result.reason === "oversize") {
      this.notify("storage.quotaExceeded");
    } else if (result.reason === "unreadable") {
      this.hydrationState = "unreadable";
      this.unreadableText = result.rawText ?? "";
      this.notify("journal.unreadableKept");
    }
    return false;
  }

  private async save(): Promise<void> {
    if (!browser || !this.effectActive) return;
    if (this.hydrationState === "loading") {
      await this.ready;
    }
    if (!this.effectActive || !this.mayWrite()) return;
    // What is still pending waits until the store has read the restored journal.
    if (journalStorageService.isRestoreHeld) {
      this.scheduleSave();
      return;
    }

    if (this.inFlightSave) {
      this.pendingSaveRequested = true;
      // A rejection belongs to the save that started it; this request still runs.
      await this.inFlightSave.catch(() => {});
      if (this.pendingSaveRequested) {
        return this.save();
      }
      return;
    }

    const run = (async () => {
      try {
        do {
          this.pendingSaveRequested = false;
          // A write during the re-read would be undone in memory by it.
          if (this.behindReads > 0) await this.ready;
          if (!this.effectActive || !this.mayWrite()) return;
          const changes = this.buildCommitChanges();
          if (!changes) break;

          const wasReplaceAll = this.dirtyReplaceAll;
          const upsertsSnapshot = new Map(this.dirtyUpserts);
          const deletesSnapshot = new Set(this.dirtyDeletes);
          const opIdsToPrune = this.flushedWalOpIds.splice(0);
          const maxSeqToPrune = this.flushedWalMaxSeq;
          this.flushedWalMaxSeq = 0;

          this.dirtyReplaceAll = false;
          this.dirtyUpserts.clear();
          this.dirtyDeletes.clear();
          this.inFlightCommitChanges = changes;

          try {
            let behind = false;
            let keptOut: string[] | null = null;
            let refused = false;
            const committed = await journalStorageService.commitChanges(
              changes,
              opIdsToPrune.length > 0 ? opIdsToPrune : undefined,
              maxSeqToPrune > 0 ? maxSeqToPrune : undefined,
              {
                onConflict: (symbols, ids) => {
                  behind = true;
                  refused = wasReplaceAll;
                  keptOut = ids;
                  this.notifyChangedElsewhere(symbols, wasReplaceAll);
                },
                onMerged: (symbols) => {
                  behind = true;
                  this.notifyMerged(symbols);
                },
              },
            );
            // What was added or changed after a refused replacement is its own
            // change, not part of what was refused.
            if (refused) {
              this.requeue({ replaceAll: false, upserts: upsertsSnapshot, deletes: deletesSnapshot });
              if (upsertsSnapshot.size > 0 || deletesSnapshot.size > 0) this.pendingSaveRequested = true;
            }
            // Read what the other tab wrote; unsaved changes are kept.
            if (behind) {
              const ids: string[] | null = keptOut;
              this.behindReads += 1;
              this.ready = this.ready
                .then(() => this.load())
                // Also after a failed read: a count left up would block every save.
                .finally(() => {
                  this.behindReads -= 1;
                })
                .then(() => {
                  if (ids) journalStorageService.announceKeptOut(ids);
                });
            }
            this.inFlightCommitChanges = null;
            this.saveRetryCount = 0;
            this.saveErrorShown = false;
            // Not retried, and mayWrite() refuses from here on.
            if (committed === false) {
              this.commitSkipped = true;
              this.skippedBatch = {
                replaceAll: wasReplaceAll,
                upserts: upsertsSnapshot,
                deletes: deletesSnapshot,
              };
              this.noteSkipped();
            }
          } catch (commitErr) {
            this.inFlightCommitChanges = null;
            // Restore failed batch so persistNow() and retries never drop uncommitted mutations (H1).
            this.requeue({
              replaceAll: wasReplaceAll,
              upserts: upsertsSnapshot,
              deletes: deletesSnapshot,
            });
            if (opIdsToPrune.length > 0) {
              this.flushedWalOpIds.unshift(...opIdsToPrune);
            }
            if (maxSeqToPrune > this.flushedWalMaxSeq) {
              this.flushedWalMaxSeq = maxSeqToPrune;
            }
            throw commitErr;
          }
        } while (this.pendingSaveRequested && this.effectActive);
      } catch (e) {
        console.error("[Journal] Save error:", e);
        this.saveRetryCount += 1;
        // Scheduled first, so that a failing notice cannot cost the retry.
        if (this.effectActive && this.saveRetryCount <= 5) {
          const backoffMs = Math.min(30_000, 500 * 2 ** (this.saveRetryCount - 1));
          this.scheduleSave(backoffMs);
        }
        // A notice that could not be shown is tried again with the next failure.
        if (!this.saveErrorShown) {
          uiState.showError("journal.saveError");
          this.saveErrorShown = true;
        }
      } finally {
        this.inFlightCommitChanges = null;
      }
    })();

    // Cleared here, not inside `run`: with nothing to write it ends before it is
    // assigned, and the stale promise made every later save call itself forever.
    this.inFlightSave = run;
    try {
      await run;
    } catch (e) {
      // Only the error handler above can end here; the failure is counted.
      console.error("[Journal] Save error handler failed:", e);
    } finally {
      if (this.inFlightSave === run) this.inFlightSave = null;
    }
  }

  // -- Actions --

  /** False while the trader has simulated fills kept out of the journal. */
  get journalsPaperTrades(): boolean {
    return settingsState.journalPaperTrades;
  }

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
    if (this.refusedByRestore()) return false;
    if (entry.isPaper === true && !settingsState.journalPaperTrades) {
      return false;
    }
    const idStr = String(entry.id);
    const existingIdx = this.indexById.get(idStr);
    if (existingIdx !== undefined) {
      const next = this.entries.slice();
      next[existingIdx] = entry;
      this.setEntries(next);
    } else {
      this.setEntries([...this.entries, entry]);
      this.indexById.set(idStr, this.entries.length - 1);
    }
    this.dirtyDeletes.delete(idStr);
    this.dirtyUpserts.set(idStr, entry);
    this.scheduleSave();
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

  /** Returns false when the change was refused and has to be made again. */
  updateEntry(updatedEntry: JournalEntry): boolean {
    if (this.refusedByRestore()) return false;
    const idStr = String(updatedEntry.id);
    const index = this.indexById.get(idStr) ?? -1;
    if (index !== -1) {
      const nextEntry = this.applyEntryUpdate(this.entries[index], updatedEntry);
      const next = this.entries.slice();
      next[index] = nextEntry;
      this.setEntries(next);
      this.dirtyDeletes.delete(idStr);
      this.dirtyUpserts.set(idStr, nextEntry);
      this.scheduleSave();
    }
    return true;
  }

  /**
   * Atomically merges partial fields into the latest stored entry by ID so
   * concurrent background repairs or drawer edits cannot overwrite each other.
   */
  patchEntry(id: string | number, partial: Partial<JournalEntry>) {
    const index = this.indexById.get(String(id)) ?? -1;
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
    if (this.refusedByRestore()) return 0;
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
        const idStr = String(current.id);
        const partial = patchById.get(idStr);
        if (!partial) return current;
        applied++;
        const nextEntry = this.applyEntryUpdate(current, { ...current, ...partial });
        this.dirtyDeletes.delete(idStr);
        this.dirtyUpserts.set(idStr, nextEntry);
        return nextEntry;
      }),
    );

    if (applied === 0) return 0;
    this.setEntries(nextEntries);
    this.scheduleSave();
    return applied;
  }

  deleteEntry(id: string | number) {
    if (this.refusedByRestore()) return;
    const idStr = String(id);
    clearRepairCooldownForTrade(id);
    if (!this.indexById.has(idStr)) return;
    this.setEntries(this.entries.filter((e) => String(e.id) !== idStr));
    this.rebuildIndex();
    this.dirtyUpserts.delete(idStr);
    this.dirtyDeletes.add(idStr);
    this.scheduleSave();
  }

  /** Deletes now, or once a running restore has failed; a restored journal is left alone. */
  deleteEntriesWhenAllowed(waiting: Iterable<string | number>) {
    const ids = Array.from(waiting);
    if (!journalStorageService.isRestoreHeld) {
      this.deleteEntries(ids);
      return;
    }
    const stop = journalStorageService.onRestoreEnded((replaced) => {
      stop();
      if (!replaced) this.deleteEntries(ids);
    });
  }

  deleteEntries(ids: Iterable<string | number>) {
    if (this.refusedByRestore()) return;
    const idSet = new Set(Array.from(ids, (id) => String(id)));
    if (idSet.size === 0) return;
    for (const idStr of idSet) {
      clearRepairCooldownForTrade(idStr);
    }
    const next = this.entries.filter((e) => !idSet.has(String(e.id)));
    if (next.length === this.entries.length) return;
    this.setEntries(next);
    this.rebuildIndex();
    for (const idStr of idSet) {
      this.dirtyUpserts.delete(idStr);
      this.dirtyDeletes.add(idStr);
    }
    this.scheduleSave();
  }

  /**
   * Adds or updates the given entries and removes none, so what another tab
   * saved stays on the device (BUG-1081). Fail-closed like `set()`.
   */
  importEntries(newEntries: JournalEntry[]): boolean {
    if (this.refusedByRestore()) return false;
    if (this.hydrationState !== "ready" || !this.hydratedOnce) {
      console.warn(
        `[Journal] Refused importEntries() while hydrationState is '${this.hydrationState}'`,
      );
      return false;
    }
    // A pending replacement would carry these out as a whole-journal write,
    // from a copy that a reload does not refresh. A running one may fail and
    // be queued again.
    if (this.replacementPending()) {
      console.warn("[Journal] Refused importEntries() while a replaceAll is pending");
      return false;
    }
    if (newEntries.length === 0) return true;
    const next = this._entries.slice();
    for (const entry of newEntries) {
      const idStr = String(entry.id);
      const existingIdx = this.indexById.get(idStr);
      if (existingIdx !== undefined) {
        next[existingIdx] = entry;
      } else {
        this.indexById.set(idStr, next.length);
        next.push(entry);
      }
      this.dirtyDeletes.delete(idStr);
      this.dirtyUpserts.set(idStr, entry);
    }
    this.setEntries(next);
    this.scheduleSave();
    return true;
  }

  /**
   * Atomically applies an incremental exchange history sync diff (upserts +
   * deletions of stale open synced positions) in a single store mutation and
   * debounced save without triggering `dirtyReplaceAll` (`FEAT-0964`).
   *
   * Returns `false` fail-closed while hydration is incomplete or writes are blocked.
   */
  applySyncDiff(diff: {
    upserts: ReadonlyArray<JournalEntry>;
    deleteIds?: ReadonlyArray<string | number>;
    sortByDateDesc?: boolean;
  }): boolean {
    if (this.refusedByRestore()) return false;
    if (this.hydrationState !== "ready" || !this.hydratedOnce || !this.mayWrite()) {
      console.warn(
        `[Journal] Refused applySyncDiff() while hydrationState is '${this.hydrationState}'`,
      );
      return false;
    }
    if (this.replacementPending()) {
      console.warn("[Journal] Refused applySyncDiff() while a replaceAll is pending");
      return false;
    }

    const upsertById = new Map<string, JournalEntry>();
    for (const entry of diff.upserts) {
      upsertById.set(String(entry.id), entry);
    }

    const deleteSet = new Set<string>();
    for (const id of diff.deleteIds ?? []) {
      const idStr = String(id);
      if (!upsertById.has(idStr)) {
        deleteSet.add(idStr);
      }
    }

    if (upsertById.size === 0 && deleteSet.size === 0) {
      return true;
    }

    let next: JournalEntry[];
    if (deleteSet.size > 0) {
      for (const idStr of deleteSet) {
        clearRepairCooldownForTrade(idStr);
        this.dirtyUpserts.delete(idStr);
        this.dirtyDeletes.add(idStr);
      }
      next = this._entries.filter((e) => !deleteSet.has(String(e.id)));
    } else {
      next = this._entries.slice();
    }

    const indexById = new Map<string, number>();
    for (let i = 0; i < next.length; i++) {
      indexById.set(String(next[i].id), i);
    }

    for (const [idStr, entry] of upsertById) {
      const existingIdx = indexById.get(idStr);
      if (existingIdx !== undefined) {
        next[existingIdx] = entry;
      } else {
        indexById.set(idStr, next.length);
        next.push(entry);
      }
      this.dirtyDeletes.delete(idStr);
      this.dirtyUpserts.set(idStr, entry);
    }

    if (diff.sortByDateDesc) {
      next.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }

    this.setEntries(next);
    this.scheduleSave();
    return true;
  }

  /**
   * Replaces all stored entries. Fail-closed while hydration is incomplete so a
   * pre-hydration `set()` can never wipe IndexedDB with a partial list (H2).
   */
  set(entries: JournalEntry[]): boolean {
    if (this.refusedByRestore()) return false;
    if (this.hydrationState !== "ready" || !this.hydratedOnce) {
      console.warn(
        `[Journal] Refused set() while hydrationState is '${this.hydrationState}'`,
      );
      return false;
    }
    this.setEntries([...entries]);
    this.replacementIds = new Set(entries.map((e) => String(e.id)));
    this.dirtyReplaceAll = true;
    this.dirtyUpserts.clear();
    this.dirtyDeletes.clear();
    this.scheduleSave();
    return true;
  }

  /** Deliberately empties the journal. */
  clear() {
    clearAllRepairCooldowns();
    this.set([]);
  }

  hasEntry(id: string | number): boolean {
    return this.indexById.has(String(id));
  }

  /** Returns all stored entries (in IndexedDB/store, no 1,000-entry display cap). */
  allStoredEntries(): JournalEntry[] {
    return this.entries;
  }

  /**
   * Returns all stored trade/entry/venuePosition IDs so exchange sync
   * deduplication never double-books older trades (BUG-0956 / FEAT-0959).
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
    for (const e of this.entries) {
      addNonEmpty(e.tradeId);
      addNonEmpty(e.venuePositionId);
      addNonEmpty(e.id);
    }
    return ids;
  }

  // Legacy support
  update(fn: (entries: JournalEntry[]) => JournalEntry[]) {
    this.set(fn(this.entries));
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
    const dispose = () => {
      this.subscribeCleanups.delete(dispose);
      cleanup();
      if (localTimer) {
        clearTimeout(localTimer);
        localTimer = null;
      }
    };
    this.subscribeCleanups.add(dispose);
    return dispose;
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

journalStorageService.registerReloadHandler(async (options) => {
  await journalState.reload(options);
  return journalState.hydrationState === "ready";
});
// What the device refuses is kept in the WAL, unless that would write a whole
// journal over newer data; that stays in memory and is saved after a failure.
journalStorageService.registerFlushHandler(async () => {
  if (!(await journalState.flush())) journalState.persistNow();
});
journalStorageService.onRestoreEnded((replaced) => {
  if (!replaced) journalState.allowBackgroundRepairAgain();
});

// HMR: Cleanup on module disposal to prevent timers and effect leaks
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    journalState.destroy();
  });
}
