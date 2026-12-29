// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import "fake-indexeddb/auto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("$app/env", () => ({ browser: true }));
vi.mock("./dataRepairService", () => ({
  dataRepairService: { scanForMissingAtr: vi.fn(() => 0), repairMissingAtr: vi.fn() },
}));

import * as backupService from "./backupService";
import { journalStorageService } from "./journalStorageService";
import { journalState } from "../stores/journal.svelte";
import type { JournalEntry } from "../stores/types";

const trade = (id: string) =>
  ({
    id,
    date: "2026-08-31T10:00:00.000Z",
    symbol: "BTCUSDT",
    tradeType: "long",
    status: "Lost",
  }) as unknown as JournalEntry;

const storedIds = async () =>
  (await journalStorageService.exportAllRecords()).map((r) => r.id).sort();

describe("a full restore and journal writes made meanwhile (BUG-1083)", () => {
  beforeEach(async () => {
    localStorage.clear();
    await journalState.ready;
    await journalStorageService.clearAll({ confirmed: true });
    await journalState.reload({ discardPending: true });
    journalState.addEntry(trade("old"));
    await journalState.flush();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Restores a one-trade backup and runs `meanwhile` once the restore write is queued. */
  function restoreWhile(meanwhile: () => void, restoreFails = false) {
    const original = journalStorageService.commitChanges.bind(journalStorageService);
    vi.spyOn(journalStorageService, "commitChanges").mockImplementationOnce((...args) => {
      const done = restoreFails ? Promise.reject(new Error("disk full")) : original(...args);
      meanwhile();
      return done;
    });
    return backupService.restoreFromBackup(
      JSON.stringify({
        appName: backupService.APP_NAME,
        backupVersion: backupService.BACKUP_VERSION,
        timestamp: new Date().toISOString(),
        isEncrypted: false,
        data: { journal: JSON.stringify([trade("restored")]) },
      }),
    );
  }

  it("does not let a save overwrite the restored journal", async () => {
    let saved: Promise<boolean> = Promise.resolve(true);
    const result = await restoreWhile(() => {
      journalState.set([trade("stale")]);
      saved = journalState.flush();
    });
    expect(result.success).toBe(true);
    await saved;
    await journalState.flush();
    expect(await storedIds()).toEqual(["restored"]);
    expect(journalState.entries.map((e) => e.id)).toEqual(["restored"]);
  });

  it("does not let closing the tab write the old journal into the WAL", async () => {
    let persisted = true;
    await restoreWhile(() => {
      journalState.addEntry(trade("stale"));
      persisted = journalState.persistNow();
    });
    expect(persisted).toBe(false);
    const loaded = await journalStorageService.loadAll();
    expect(loaded.status === "ready" && loaded.entries.map((e) => e.id)).toEqual(["restored"]);
  });

  it("keeps what was entered during a restore that failed", async () => {
    const result = await restoreWhile(() => {
      journalState.addEntry(trade("meanwhile"));
      void journalState.flush();
    }, true);
    expect(result.success).toBe(false);
    expect(await journalState.flush()).toBe(true);
    expect(await storedIds()).toEqual(["meanwhile", "old"]);
  });
});
