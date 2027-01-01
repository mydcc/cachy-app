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
import { uiState } from "../stores/ui.svelte";
import { safeLocalStorage } from "../utils/storageWrapper";
import type { JournalEntry } from "../stores/types";
import { CONSTANTS } from "../lib/constants";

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

  const backupWith = (journal: string) =>
    JSON.stringify({
      appName: backupService.APP_NAME,
      backupVersion: backupService.BACKUP_VERSION,
      timestamp: new Date().toISOString(),
      isEncrypted: false,
      data: { journal },
    });

  /** Restores a one-trade backup and runs `meanwhile` once the restore write is queued. */
  function restoreWhile(meanwhile: () => void, restoreFails = false) {
    const original = journalStorageService.commitChanges.bind(journalStorageService);
    vi.spyOn(journalStorageService, "commitChanges").mockImplementation((...args) => {
      if (!args[3]?.restore) return original(...args);
      const done = restoreFails ? Promise.reject(new Error("disk full")) : original(...args);
      meanwhile();
      return done;
    });
    return backupService.restoreFromBackup(backupWith(JSON.stringify([trade("restored")])));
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
    let appended = true;
    await restoreWhile(() => {
      appended = journalStorageService.appendWalOpsSync({ upserts: [trade("stale")] }).ok;
    });
    expect(appended).toBe(false);
    const loaded = await journalStorageService.loadAll();
    expect(loaded.status === "ready" && loaded.entries.map((e) => e.id)).toEqual(["restored"]);
  });

  it("saves what was pending before the restore starts", async () => {
    journalState.addEntry(trade("meanwhile"));
    let atRestore: Promise<string[]> = Promise.resolve([]);
    const result = await restoreWhile(() => {
      atRestore = storedIds();
    }, true);
    expect(await atRestore).toEqual(["meanwhile", "old"]);
    expect(result.success).toBe(false);
    expect(await journalState.flush()).toBe(true);
    expect(await storedIds()).toEqual(["meanwhile", "old"]);
  });

  it("refuses changes while it runs and says so", async () => {
    const shown = vi.spyOn(uiState, "showError");
    let added = true;
    let synced = true;
    let flushed: Promise<boolean> = Promise.resolve(true);
    await restoreWhile(() => {
      added = journalState.addEntry(trade("meanwhile"));
      synced = journalState.set([trade("stale")]);
      flushed = journalState.flush();
    });
    expect([added, synced, await flushed]).toEqual([false, false, false]);
    expect(shown).toHaveBeenCalledWith("journal.restoreInProgress");
    expect(await storedIds()).toEqual(["restored"]);
    expect(journalState.addEntry(trade("after"))).toBe(true);
  });

  it("refuses every other kind of change too", async () => {
    let results: unknown[] = [];
    await restoreWhile(() => {
      journalState.updateEntry({ ...trade("old"), status: "Won" });
      journalState.deleteEntry("old");
      journalState.deleteEntries(["old"]);
      journalState.importEntries([trade("imported")]);
      results = [
        journalState.patchEntries([{ id: "old", partial: { status: "Won" } }]),
        journalState.applySyncDiff({ upserts: [trade("synced")] }),
      ];
      // A caller that settles on "stored" must not be told so.
      results.push(journalState.persistNow(), journalState.updateEntry(trade("old")));
      journalState.entries = [];
      // Nothing above may have changed memory.
      results.push(journalState.entries.map((e) => `${e.id}:${e.status}`).join());
    });
    expect(results).toEqual([0, false, false, false, "old:Lost"]);
  });

  it("refuses changes until the restored journal is read again", async () => {
    const original = journalStorageService.requestStoreReload.bind(journalStorageService);
    let added = true;
    vi.spyOn(journalStorageService, "requestStoreReload").mockImplementationOnce((options) => {
      added = journalState.addEntry(trade("in-between"));
      return original(options);
    });
    await restoreWhile(() => {});
    expect(added).toBe(false);
  });

  // The branch that would clear the journal for "" sits behind this refusal and is
  // not fenced: should "" ever pass validation, it needs the fence first.
  it("rejects a backup whose journal is an empty string", async () => {
    const result = await backupService.restoreFromBackup(backupWith(""));
    expect(result).toMatchObject({ success: false, rejectedSections: ["journal"] });
    expect(await storedIds()).toEqual(["old"]);
  });

  it("refuses a second restore while one is running", async () => {
    let second: ReturnType<typeof backupService.restoreFromBackup> | undefined;
    const first = await restoreWhile(() => {
      second = backupService.restoreFromBackup(backupWith(JSON.stringify([trade("second")])));
    });
    expect(first.success).toBe(true);
    expect((await second!).success).toBe(false);
    expect(await storedIds()).toEqual(["restored"]);
  });

  it("does not let a journal load or a reset run across a restore", async () => {
    const running = journalStorageService.loadAll();
    journalStorageService.beginRestore();
    try {
      expect((await running).status).toBe("error");
      expect((await journalStorageService.loadAll()).status).toBe("error");
      expect(await journalStorageService.commitChanges({ upserts: [trade("late")] })).toBe(false);
      await expect(journalStorageService.clearAll({ confirmed: true })).rejects.toThrow();
    } finally {
      await journalStorageService.endRestore();
    }
    expect(await storedIds()).toEqual(["old"]);
  });

  it("supersedes a write that was already queued", async () => {
    const queued = journalStorageService.commitChanges({ upserts: [trade("queued")] });
    journalStorageService.beginRestore();
    try {
      expect(await queued).toBe(false);
      expect(await storedIds()).toEqual(["old"]);
    } finally {
      await journalStorageService.endRestore();
    }
  });

  it("reads the restored journal when a later section fails", async () => {
    vi.spyOn(safeLocalStorage, "setItem").mockImplementationOnce(() => {
      throw new Error("quota");
    });
    const backup = JSON.parse(backupWith(JSON.stringify([trade("restored")])));
    backup.data.settings = JSON.stringify({ isPro: false });
    const result = await backupService.restoreFromBackup(JSON.stringify(backup));
    expect(result.success).toBe(false);
    expect(result.message).toContain("journal was restored");
    expect(journalState.entries.map((e) => e.id)).toEqual(["restored"]);
    expect(await journalState.flush()).toBe(true);
  });

  it("does not let an older load replace what a newer one read", async () => {
    const original = journalStorageService.loadAll.bind(journalStorageService);
    let release = () => {};
    vi.spyOn(journalStorageService, "loadAll").mockImplementationOnce(async () => {
      const stale = await original();
      await new Promise<void>((resolve) => (release = resolve));
      return stale;
    });
    const older = journalState.reload();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await journalStorageService.commitChanges({ replaceAll: [trade("newer")] });
    const newer = journalState.reload();
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await Promise.all([older, newer]);
    expect(journalState.entries.map((e) => e.id)).toEqual(["newer"]);
  });

  it("does not replay old WAL entries over the restored journal when they cannot be removed", async () => {
    expect(journalStorageService.appendWalOpsSync({ upserts: [trade("stale")] }).ok).toBe(true);
    const before = journalStorageService.readAllWals();
    expect(before.ok && before.allOps.map((op) => op.op)).toEqual(["put"]);
    const walKeys = new Set(journalStorageService.readAllWals().ok ? Object.keys(localStorage) : []);
    const real = localStorage;
    const refuseWal = (key: string) => {
      if (walKeys.has(key) && key.toLowerCase().includes("wal")) throw new Error("storage blocked");
    };
    vi.stubGlobal("localStorage", {
      get length() {
        return real.length;
      },
      key: (index: number) => real.key(index),
      getItem: (key: string) => real.getItem(key),
      clear: () => real.clear(),
      removeItem: (key: string) => {
        refuseWal(key);
        real.removeItem(key);
      },
      setItem: (key: string, value: string) => {
        refuseWal(key);
        real.setItem(key, value);
      },
    });
    try {
      const result = await backupService.restoreFromBackup(backupWith(JSON.stringify([trade("restored")])));
      expect(result.success).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
    await journalState.reload();
    expect(await storedIds()).toEqual(["restored"]);
  });

  it("keeps a change the device refused in the WAL while a restore runs", async () => {
    journalState.addEntry(trade("pending"));
    let inWal = false;
    vi.spyOn(journalStorageService, "commitChanges").mockImplementation((...args) => {
      if (args[3]?.restore) {
        const wals = journalStorageService.readAllWals();
        inWal = wals.ok && wals.allOps.some((op) => op.op === "put" && op.entry.id === "pending");
      }
      return Promise.reject(new Error("disk full"));
    });
    const result = await backupService.restoreFromBackup(backupWith(JSON.stringify([trade("restored")])));
    expect(result.success).toBe(false);
    expect(inWal).toBe(true);
  });

  it("says so when the restored journal cannot be read back", async () => {
    const result = await restoreWhile(() => {
      vi.spyOn(journalStorageService, "loadAll").mockResolvedValue({ status: "error", error: new Error("blocked") });
    });
    expect(result).toMatchObject({ success: true, message: "app.restoreReadbackFailed" });
  });

  it("does not wait forever for a read-back that hangs, and stays closed", async () => {
    const original = journalStorageService.loadAll.bind(journalStorageService);
    let release = () => {};
    let outcome: unknown;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const done = restoreWhile(() => {
        vi.spyOn(journalStorageService, "loadAll").mockImplementationOnce(
          () => new Promise((resolve) => (release = () => resolve(original()))),
        );
      }).then((result) => (outcome = result));
      await vi.waitFor(() => expect(journalStorageService.loadAll).toBeDefined());
      for (let i = 0; i < 40 && outcome === undefined; i++) await vi.advanceTimersByTimeAsync(1000);
      expect(outcome).toMatchObject({ success: true, message: "app.restoreReadbackFailed" });
      expect(journalState.addEntry(trade("late"))).toBe(false);
      release();
      await done;
    } finally {
      release();
      vi.useRealTimers();
      await vi.waitFor(() => expect(journalState.isRestoring).toBe(false));
    }
  });

  it("starts a second reload only after the first one has read", async () => {
    const original = journalStorageService.loadAll.bind(journalStorageService);
    let release = () => {};
    const load = vi.spyOn(journalStorageService, "loadAll").mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(original()))),
    );
    const both = Promise.all([journalState.reload(), journalState.reload()]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(load).toHaveBeenCalledTimes(1);
    release();
    await both;
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("removes entries that wait for an answer once a failed restore is over", async () => {
    journalStorageService.beginRestore();
    try {
      journalState.deleteEntriesWhenAllowed(["old"]);
      expect(journalState.entries.map((e) => e.id)).toEqual(["old"]);
    } finally {
      await journalStorageService.endRestore();
    }
    expect(journalState.entries).toEqual([]);
  });

  it("does not remove them from a journal that was restored meanwhile", async () => {
    journalStorageService.beginRestore();
    try {
      journalState.deleteEntriesWhenAllowed(["old"]);
    } finally {
      await journalStorageService.endRestore({ discardPending: true });
    }
    expect(journalState.entries.map((e) => e.id)).toEqual(["old"]);
  });

  it("restores over an unreadable WAL and removes it", async () => {
    const key = `${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__broken`;
    localStorage.setItem(key, "{broken");
    const result = await backupService.restoreFromBackup(backupWith(JSON.stringify([trade("restored")])));
    expect(result.success).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
    expect(await storedIds()).toEqual(["restored"]);
  });

  it("says that the journal was not read back when a later section failed too", async () => {
    const setItem = safeLocalStorage.setItem.bind(safeLocalStorage);
    vi.spyOn(safeLocalStorage, "setItem").mockImplementation((key, value) => {
      if (key === CONSTANTS.LOCAL_STORAGE_SETTINGS_KEY) throw new Error("quota");
      return setItem(key, value);
    });
    vi.spyOn(journalStorageService, "loadAll").mockResolvedValue({ status: "error", error: new Error("blocked") });
    const backup = JSON.parse(backupWith(JSON.stringify([trade("restored")])));
    backup.data.settings = "{}";
    const result = await backupService.restoreFromBackup(JSON.stringify(backup));
    expect(result).toMatchObject({ success: false, message: "app.restorePartialReadbackFailed" });
  });

  it("does not report a read-back nobody did", async () => {
    const service = journalStorageService as unknown as { reloadHandler: unknown };
    const handler = service.reloadHandler;
    service.reloadHandler = null;
    try {
      expect(await journalStorageService.requestStoreReload()).toBe(false);
    } finally {
      service.reloadHandler = handler;
    }
  });

  it("refuses changes during a restore without IndexedDB too", async () => {
    let restoring: boolean | undefined;
    vi.spyOn(journalStorageService, "clearAllWalsSync").mockImplementationOnce(() => {
      restoring = journalState.isRestoring;
    });
    vi.stubGlobal("indexedDB", undefined);
    try {
      await backupService.restoreFromBackup(backupWith(JSON.stringify([trade("restored")])));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(restoring).toBe(true);
    expect(journalState.isRestoring).toBe(false);
  });

  it("lets the background repair run again only after a failed restore", async () => {
    const again = vi.spyOn(journalState, "allowBackgroundRepairAgain");
    journalStorageService.beginRestore();
    await journalStorageService.endRestore({ discardPending: true });
    expect(again).not.toHaveBeenCalled();
    journalStorageService.beginRestore();
    await journalStorageService.endRestore();
    expect(again).toHaveBeenCalledTimes(1);
  });
});
