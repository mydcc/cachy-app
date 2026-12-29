// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({
  browser: true,
}));

const mockUiState = vi.hoisted(() => ({
  showError: vi.fn(),
  showFeedback: vi.fn(),
}));
vi.mock("./ui.svelte", () => ({
  uiState: mockUiState,
}));

const mockSettings = vi.hoisted(() => ({
  journalPaperTrades: true,
}));
vi.mock("./settings.svelte", () => ({
  settingsState: mockSettings,
}));

// The journal singleton kicks off a background ATR repair scan on every
// load(), i.e. on every `new JournalManager()` in this file. Left real, it
// mutates journalState via dataRepairService.updateEntry() out of band and
// schedules a save on the singleton — a second, untracked write racing the
// debounced one under test. Mocked to a no-op scan so it never fires.
vi.mock("../services/dataRepairService", () => ({
  dataRepairService: {
    scanForMissingAtr: vi.fn(() => 0),
    repairMissingAtr: vi.fn(async () => {}),
  },
}));

const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
    key: vi.fn((i: number) => Object.keys(store)[i] ?? null),
    get length() {
      return Object.keys(store).length;
    },
  };
})();

Object.defineProperty(global, "localStorage", { value: localStorageMock });

import { JournalManager, journalState } from "./journal.svelte";
import type { JournalEntry } from "./types";
import { CONSTANTS } from "../lib/constants";
import { journalStorageService } from "../services/journalStorageService";

async function resetJournalDb() {
  await journalStorageService.close();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

function createTestEntry(id: string, pnl = "100", isPaper = false): JournalEntry {
  return {
    id,
    date: new Date("2026-08-31T10:00:00Z").toISOString(),
    exitDate: new Date("2026-08-31T11:00:00Z").toISOString(),
    symbol: "BTCUSDT",
    tradeType: "long",
    status: new Decimal(pnl).isNegative() ? "Lost" : "Won",
    accountSize: new Decimal(1000),
    riskPercentage: new Decimal(1),
    leverage: new Decimal(10),
    fees: new Decimal("0.05"),
    entryPrice: new Decimal(50000),
    stopLossPrice: new Decimal(49500),
    totalRR: new Decimal(1),
    totalNetProfit: new Decimal(pnl),
    riskAmount: new Decimal(10),
    totalFees: new Decimal(1),
    maxPotentialProfit: new Decimal(20),
    notes: "",
    targets: [],
    calculatedTpDetails: [],
    isPaper,
  } as JournalEntry;
}

// Every block starts with fresh call records and ends with the real methods.
beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("JournalManager — Debounced Persistence (FEAT-0258)", () => {
  beforeEach(async () => {
    journalState.destroy();
    vi.clearAllMocks();
    localStorageMock.clear();
    mockSettings.journalPaperTrades = true;
    await resetJournalDb();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("batches a rapid burst of mutations into exactly one persistence write after debounce window", async () => {
    const journal = new JournalManager();
    await journal.ready;
    const commitSpy = vi.spyOn(journalStorageService, "commitChanges");

    // 5 rapid mutations within the debounce window
    journal.addEntry(createTestEntry("trade-1"));
    journal.addEntry(createTestEntry("trade-2"));
    journal.addEntry(createTestEntry("trade-3"));
    journal.updateEntry(createTestEntry("trade-1", "200"));
    journal.deleteEntry("trade-2");

    // Immediately after mutations, no IDB commit should have run yet
    expect(commitSpy).toHaveBeenCalledTimes(0);

    // Wait past 500ms debounce window
    await new Promise((resolve) => setTimeout(resolve, 650));

    // Exactly 1 IDB commit after debounce elapses
    expect(commitSpy).toHaveBeenCalledTimes(1);

    // Verify stored data integrity in IndexedDB
    const stored = await journalStorageService.exportAllRecords();
    expect(stored).toHaveLength(2);
    expect(stored.find((t) => t.id === "trade-1")?.totalNetProfit.toString()).toBe("200");
    expect(stored.find((t) => t.id === "trade-2")).toBeUndefined();
    expect(stored.find((t) => t.id === "trade-3")).toBeDefined();

    journal.destroy();
  });

  it("commits pending mutations immediately when flush() is called", async () => {
    const journal = new JournalManager();
    await journal.ready;
    const commitSpy = vi.spyOn(journalStorageService, "commitChanges");
    journal.addEntry(createTestEntry("trade-flush"));

    // Flush immediately before timer expires
    await journal.flush();

    const stored = await journalStorageService.exportAllRecords();
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe("trade-flush");

    // Advancing past debounce should not cause a duplicate write
    const commitCountAfterFlush = commitSpy.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(commitSpy).toHaveBeenCalledTimes(commitCountAfterFlush);

    journal.destroy();
  });

  it("keeps the mark of a missing result across a restart (BUG-1047)", async () => {
    const unresolvedSince = "2026-08-31T12:00:00.000Z";
    const journal = new JournalManager();
    await journal.ready;
    journal.addEntry({ ...createTestEntry("marked"), status: "Open", exitDate: undefined, unresolvedSince });
    expect(await journal.flush()).toBe(true);
    journal.destroy();

    const restarted = new JournalManager();
    await restarted.ready;
    expect(restarted.entries.find((e) => e.id === "marked")).toMatchObject({ status: "Open", unresolvedSince });
    restarted.destroy();
  });

  it("surfaces journal.saveError toast when commitChanges fails", async () => {
    const journal = new JournalManager();
    await journal.ready;
    const spy = vi
      .spyOn(journalStorageService, "commitChanges")
      .mockRejectedValueOnce(new Error("IDB quota exceeded"));

    journal.addEntry(createTestEntry("trade-fail"));
    // BUG-1047: a sync must not count as done on this.
    expect(await journal.flush()).toBe(false);

    expect(mockUiState.showError).toHaveBeenCalledWith("journal.saveError");

    // H1: failed commit must preserve dirty state so persistNow() writes WAL and retry flush() commits to IDB
    expect(journal.persistNow()).toBe(true);
    expect(await journal.flush()).toBe(true);
    const storedAfterRetry = await journalStorageService.exportAllRecords();
    expect(storedAfterRetry.map((e) => e.id)).toContain("trade-fail");

    journal.destroy();
    spy.mockRestore();
  });

  it("refuses set() fail-closed while hydrationState is loading so pre-hydration callers cannot wipe IDB (H2)", async () => {
    const preSeed = new JournalManager();
    await preSeed.ready;
    preSeed.addEntry(createTestEntry("existing-idb-trade"));
    await preSeed.flush();
    preSeed.destroy();

    const loadingJournal = new JournalManager();
    expect(loadingJournal.hydrationState).toBe("loading");
    expect(loadingJournal.set([])).toBe(false);
    await loadingJournal.ready;
    expect(loadingJournal.entries.map((e) => e.id)).toEqual(["existing-idb-trade"]);
    loadingJournal.destroy();
  });

  it("does not perform redundant writes when entries have not changed (dirty check)", async () => {
    const journal = new JournalManager();
    await journal.ready;
    const commitSpy = vi.spyOn(journalStorageService, "commitChanges");
    journal.addEntry(createTestEntry("trade-1"));
    await journal.flush();

    const commitCountAfterFirstSave = commitSpy.mock.calls.length;

    // Flush again without changing entries
    await journal.flush();

    expect(commitSpy).toHaveBeenCalledTimes(commitCountAfterFirstSave);

    journal.destroy();
  });

  it("preserves paper-trade filtering behavior in addEntry", async () => {
    mockSettings.journalPaperTrades = false;
    const journal = new JournalManager();
    await journal.ready;

    const paperAdded = journal.addEntry(createTestEntry("paper-1", "50", true));
    expect(paperAdded).toBe(false);
    expect(journal.entries).toHaveLength(0);

    const realAdded = journal.addEntry(createTestEntry("real-1", "50", false));
    expect(realAdded).toBe(true);
    expect(journal.entries).toHaveLength(1);

    journal.destroy();
  });

  it("handles mutations during in-flight save and commits latest state upon flush()", async () => {
    const journal = new JournalManager();
    await journal.ready;
    journal.addEntry(createTestEntry("trade-initial"));

    // Start a flush (which initiates an in-flight save)
    const firstFlush = journal.flush();

    // Immediately while the first save is in-flight, add another entry and flush again
    journal.addEntry(createTestEntry("trade-concurrent"));
    const secondFlush = journal.flush();

    await Promise.all([firstFlush, secondFlush]);

    const stored = await journalStorageService.exportAllRecords();
    expect(stored).toHaveLength(2);
    expect(stored.find((t) => t.id === "trade-initial")).toBeDefined();
    expect(stored.find((t) => t.id === "trade-concurrent")).toBeDefined();

    journal.destroy();
  });

  describe("BUG-0442 — destroy() has to disarm the store, not just tidy up after it", () => {
    it("writes nothing when a mutation schedules a save after destroy", async () => {
      const journal = new JournalManager();
      await journal.ready;
      journal.destroy();
      const commitSpy = vi.spyOn(journalStorageService, "commitChanges");

      journal.addEntry(createTestEntry("after-destroy"));
      await new Promise((resolve) => setTimeout(resolve, 600));

      expect(commitSpy).not.toHaveBeenCalled();
    });

    it("writes nothing when flush() is called after destroy", async () => {
      const journal = new JournalManager();
      await journal.ready;
      journal.addEntry(createTestEntry("pending-at-destroy"));
      journal.destroy();
      const commitSpy = vi.spyOn(journalStorageService, "commitChanges");

      await journal.flush();

      expect(commitSpy).not.toHaveBeenCalled();
    });

    it("writes nothing on the synchronous unload path after destroy", async () => {
      const journal = new JournalManager();
      await journal.ready;
      journal.addEntry(createTestEntry("pending-at-destroy"));
      journal.destroy();
      const walSpy = vi.spyOn(journalStorageService, "appendWalOpsSync");

      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("beforeunload"));

      expect(walSpy).not.toHaveBeenCalled();
    });

    it("still persists normally in a store created after another was destroyed", async () => {
      const doomed = new JournalManager();
      await doomed.ready;
      doomed.destroy();

      const fresh = new JournalManager();
      await fresh.ready;
      const commitSpy = vi.spyOn(journalStorageService, "commitChanges");
      fresh.addEntry(createTestEntry("fresh-instance"));
      await new Promise((resolve) => setTimeout(resolve, 650));

      expect(commitSpy).toHaveBeenCalledTimes(1);
      const stored = await journalStorageService.exportAllRecords();
      expect(stored).toHaveLength(1);
      fresh.destroy();
    });
  });

  describe("BUG-0885 — persistNow() answers whether the journal reached the device WAL", () => {
    const walUpsertIds = () => {
      const walRes = journalStorageService.readWal();
      if (!walRes.ok) return [];
      return walRes.state.ops
        .filter((op) => op.op === "put")
        .map((op) => String((op as { entry: { id: unknown } }).entry.id));
    };

    it("writes at once to the WAL and says so, also when nothing changed", async () => {
      const journal = new JournalManager();
      await journal.ready;
      journal.addEntry(createTestEntry("now"));

      expect(journal.persistNow()).toBe(true);
      expect(walUpsertIds()).toEqual(["now"]);
      expect(journal.persistNow()).toBe(true);
      journal.destroy();
    });

    it("says no when the WAL write is refused", async () => {
      const journal = new JournalManager();
      await journal.ready;
      journal.addEntry(createTestEntry("refused"));
      const walSpy = vi
        .spyOn(journalStorageService, "appendWalOpsSync")
        .mockReturnValue({ ok: false, reason: "quota" });

      expect(journal.persistNow()).toBe(false);
      walSpy.mockRestore();
      journal.destroy();
    });

    it("says no for a destroyed store", async () => {
      const journal = new JournalManager();
      await journal.ready;
      journal.addEntry(createTestEntry("gone"));
      journal.destroy();

      expect(journal.persistNow()).toBe(false);
    });

    it("is never overwritten by an older save still committing", async () => {
      const journal = new JournalManager();
      await journal.ready;
      journal.addEntry(createTestEntry("old"));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const origCommit = journalStorageService.commitChanges.bind(journalStorageService);
      const commitSpy = vi
        .spyOn(journalStorageService, "commitChanges")
        .mockImplementationOnce(async (changes, opIds, maxSeq) => {
          await gate;
          return origCommit(changes, opIds, maxSeq);
        });
      const flushed = journal.flush();
      journal.addEntry(createTestEntry("new"));
      expect(journal.persistNow()).toBe(true);

      release();
      await flushed;
      await journal.flush();

      const stored = await journalStorageService.exportAllRecords();
      expect(stored.map((e) => e.id).sort()).toEqual(["new", "old"]);
      commitSpy.mockRestore();
      journal.destroy();
    });
  });

  it("persists in-flight commitChanges batch to WAL when persistNow() runs mid-commit (H3)", async () => {
    const journal = new JournalManager();
    await journal.ready;
    journal.addEntry(createTestEntry("in-flight-trade"));

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const origCommit = journalStorageService.commitChanges.bind(journalStorageService);
    const commitSpy = vi
      .spyOn(journalStorageService, "commitChanges")
      .mockImplementationOnce(async (changes, opIds, maxSeq) => {
        await gate;
        return origCommit(changes, opIds, maxSeq);
      });

    const flushing = journal.flush();
    expect(journal.persistNow()).toBe(true);
    const walRes = journalStorageService.readWal();
    expect(walRes.ok).toBe(true);
    if (walRes.ok) {
      const putIds = walRes.state.ops
        .filter((op) => op.op === "put")
        .map((op) => (op as { entry: { id: string } }).entry.id);
      expect(putIds).toContain("in-flight-trade");
    }

    release();
    await flushing;
    commitSpy.mockRestore();
    journal.destroy();
  });

  it("synchronously commits pending debounced mutations to WAL on pagehide/beforeunload event", async () => {
    const journal = new JournalManager();
    await journal.ready;
    journal.addEntry(createTestEntry("trade-unload"));

    // Mutation is pending in debounce timer (not in WAL yet)
    const beforeWal = journalStorageService.readWal();
    expect(beforeWal.ok ? beforeWal.state.ops : []).toHaveLength(0);

    // Trigger pagehide event
    window.dispatchEvent(new Event("pagehide"));

    // Verify synchronous WAL persistence
    const afterWal = journalStorageService.readWal();
    expect(afterWal.ok).toBe(true);
    if (afterWal.ok) {
      const putIds = afterWal.state.ops
        .filter((op) => op.op === "put")
        .map((op) => (op as { entry: { id: string } }).entry.id);
      expect(putIds).toContain("trade-unload");
    }

    journal.destroy();
  });
});

describe("JournalManager.updateEntry — BUG-0499 (writers guarantee a close day)", () => {
  it("stamps exitDate when an open entry transitions to closed without one", () => {
    const journal = new JournalManager();
    try {
      const open = { ...createTestEntry("t-open", "0"), status: "Open" } as JournalEntry;
      delete open.exitDate;
      journal.addEntry(open);

      journal.updateEntry({ ...open, status: "Lost" });

      const stored = journal.entries.find((e) => e.id === "t-open");
      expect(stored?.status).toBe("Lost");
      expect(stored?.exitDate).toBeTruthy();
    } finally {
      journal.destroy();
    }
  });

  it("never rewrites exitDate on unrelated edits to an already-closed entry", () => {
    const journal = new JournalManager();
    try {
      const closed = createTestEntry("t-closed", "-50");
      journal.addEntry(closed);
      const originalExit = closed.exitDate;

      journal.updateEntry({ ...closed, notes: "edited later" });

      const stored = journal.entries.find((e) => e.id === "t-closed");
      expect(stored?.exitDate).toBe(originalExit);
    } finally {
      journal.destroy();
    }
  });

  it("keeps an explicitly provided exitDate on close", () => {
    const journal = new JournalManager();
    try {
      const open = { ...createTestEntry("t-explicit", "0"), status: "Open" } as JournalEntry;
      delete open.exitDate;
      journal.addEntry(open);

      const pinned = "2026-08-30T12:00:00.000Z";
      journal.updateEntry({ ...open, status: "Won", exitDate: pinned });

      const stored = journal.entries.find((e) => e.id === "t-explicit");
      expect(stored?.exitDate).toBe(pinned);
    } finally {
      journal.destroy();
    }
  });
});

describe("JournalManager.load — BUG-0499 (legacy migration is explicit)", () => {
  beforeEach(async () => {
    journalState.destroy();
    localStorageMock.clear();
    await resetJournalDb();
  });

  afterEach(() => {
    journalState.destroy();
  });

  it("coerces a foreign stored status to Closed and backfills its close day", async () => {
    const legacy = {
      ...createTestEntry("t-legacy", "-50"),
      status: "Breakeven",
    } as unknown as Record<string, unknown>;
    delete legacy.exitDate;
    localStorageMock.setItem(
      CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY,
      JSON.stringify([legacy]),
    );

    const journal = new JournalManager();
    try {
      await journal.ready;
      const stored = journal.entries.find((e) => e.id === "t-legacy");
      expect(stored?.status).toBe("Closed");
      expect(stored?.exitDate).toBe(stored?.date);
    } finally {
      journal.destroy();
    }
  });

  it("leaves open entries without a close day on load", async () => {
    const open = {
      ...createTestEntry("t-open-load", "0"),
      status: "Open",
    } as unknown as Record<string, unknown>;
    delete open.exitDate;
    localStorageMock.setItem(
      CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY,
      JSON.stringify([open]),
    );

    const journal = new JournalManager();
    try {
      await journal.ready;
      const stored = journal.entries.find((e) => e.id === "t-open-load");
      expect(stored?.status).toBe("Open");
      expect(stored?.exitDate).toBeUndefined();
    } finally {
      journal.destroy();
    }
  });

  it("saves again after a flush that had nothing to save (BUG-1084)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    await manager.flush();
    const internals = manager as unknown as { save: () => Promise<void> };
    const original = internals.save.bind(manager);
    let calls = 0;
    // Bounded, so the defect fails the test instead of exhausting the worker.
    vi.spyOn(internals, "save").mockImplementation(() => {
      calls += 1;
      return calls > 20 ? Promise.reject(new Error("save() keeps calling itself")) : original();
    });
    manager.addEntry(createTestEntry("after-empty-flush"));
    await manager.flush();
    expect(
      (await journalStorageService.exportAllRecords()).map((r) => r.id),
    ).toContain("after-empty-flush");
    manager.destroy();
  });

  it("does not report a save that never ran (FEAT-1079)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    manager.destroy();
    expect(await manager.flush()).toBe(false);
  });

  it("does not report a skipped commit as saved (BUG-1082)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    const spy = vi.spyOn(journalStorageService, "commitChanges").mockResolvedValueOnce(false);
    manager.addEntry(createTestEntry("skipped"));
    expect(await manager.flush()).toBe(false);
    // Nothing more is committed: it would land on what superseded the commit.
    const calls = spy.mock.calls.length;
    manager.addEntry(createTestEntry("after-skip"));
    await manager.flush();
    expect(spy.mock.calls.length).toBe(calls);
    // Closing the tab still keeps what was entered since, but never the skipped batch.
    const wal = vi.spyOn(journalStorageService, "appendWalOpsSync");
    expect(manager.persistNow()).toBe(true);
    expect(wal.mock.calls[0][0].upserts?.map((e) => e.id)).toEqual(["after-skip"]);
    spy.mockRestore();
    // A reload reads the stored journal again, so the store can be trusted again.
    await manager.reload();
    expect(await manager.flush()).toBe(true);
    manager.destroy();
  });

  it("does not report a save that a reload overtook (BUG-1082)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    let reloaded: Promise<void> = Promise.resolve();
    const spy = vi.spyOn(journalStorageService, "commitChanges").mockImplementationOnce(async () => {
      reloaded = manager.reload();
      return true;
    });
    manager.addEntry(createTestEntry("overtaken"));
    expect(await manager.flush()).toBe(false);
    await reloaded;
    spy.mockRestore();
    manager.destroy();
  });

  it("says at once that a skipped save needs a reload (BUG-1082)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    vi.spyOn(journalStorageService, "commitChanges").mockResolvedValueOnce(false);
    vi.useFakeTimers();
    manager.addEntry(createTestEntry("skipped"));
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    expect(mockUiState.showError).toHaveBeenCalledWith("journal.saveBlockedReload");
    manager.destroy();
  });

  it("never writes the whole journal to the WAL while blocked (BUG-1082)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    vi.spyOn(journalStorageService, "commitChanges").mockResolvedValueOnce(false);
    manager.addEntry(createTestEntry("skipped"));
    await manager.flush();
    const wal = vi.spyOn(journalStorageService, "appendWalOpsSync");
    expect(manager.set([createTestEntry("whole")])).toBe(true);
    expect(manager.persistNow()).toBe(false);
    expect(wal).not.toHaveBeenCalled();
    manager.destroy();
  });

  it("saves the skipped batch after a reload that keeps pending edits (BUG-1082)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    vi.spyOn(journalStorageService, "commitChanges").mockResolvedValueOnce(false);
    manager.addEntry(createTestEntry("skipped"));
    await manager.flush();
    await manager.reload();
    expect(await manager.flush()).toBe(true);
    expect((await journalStorageService.loadAll()).entries.map((e) => e.id)).toContain("skipped");
    manager.destroy();
  });

  it("drops the skipped batch after a restore (BUG-1082)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    vi.spyOn(journalStorageService, "commitChanges").mockResolvedValueOnce(false);
    manager.addEntry(createTestEntry("skipped"));
    await manager.flush();
    await manager.reload({ discardPending: true });
    expect(await manager.flush()).toBe(true);
    expect((await journalStorageService.loadAll()).entries.map((e) => e.id)).not.toContain("skipped");
    manager.destroy();
  });

  it("stays usable when a reload starts while a commit is being skipped (BUG-1082)", async () => {
    const manager = new JournalManager();
    await manager.ready;
    let release: (value: boolean) => void = () => {};
    vi.spyOn(journalStorageService, "commitChanges").mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (release = resolve)),
    );
    manager.addEntry(createTestEntry("late"));
    const flushed = manager.flush();
    const reloaded = manager.reload();
    release(false);
    expect(await flushed).toBe(false);
    await reloaded;
    expect(await manager.flush()).toBe(true);
    manager.destroy();
  });
});

describe("JournalManager — flush() only reports what is stored (BUG-1085)", () => {
  beforeEach(async () => {
    journalState.destroy();
    // Unused one-time failures must not reach the next test.
    mockUiState.showError.mockReset();
    localStorageMock.clear();
    mockSettings.journalPaperTrades = true;
    await resetJournalDb();
  });

  /** Makes every commit run `during` while it is still in flight. */
  function onCommit(during: (call: number) => void) {
    const real = journalStorageService.commitChanges.bind(journalStorageService);
    let call = 0;
    return vi.spyOn(journalStorageService, "commitChanges").mockImplementation(async (...args) => {
      during(++call);
      return real(...args);
    });
  }

  const storedIds = async () =>
    (await journalStorageService.exportAllRecords()).map((e) => String(e.id)).sort();

  it("stores a change made while its write was running before it reports success", async () => {
    const journal = new JournalManager();
    await journal.ready;
    onCommit((call) => {
      if (call === 1) journal.addEntry(createTestEntry("late"));
    });

    journal.addEntry(createTestEntry("first"));
    expect(await journal.flush()).toBe(true);

    expect(await storedIds()).toEqual(["first", "late"]);
    journal.destroy();
  });

  it("reports failure when changes keep arriving during its writes", async () => {
    const journal = new JournalManager();
    await journal.ready;
    const commit = onCommit((call) => {
      if (call < 20) journal.addEntry(createTestEntry(`more-${call}`));
    });
    // No debounced save beside the flush, so the writes are its own.
    vi.spyOn(journal, "scheduleSave").mockImplementation(() => {});

    journal.addEntry(createTestEntry("first"));
    expect(await journal.flush()).toBe(false);

    // Three rounds, then the caller is answered.
    expect(commit).toHaveBeenCalledTimes(3);
    journal.destroy();
  });

  it("does not report success while another save still holds the change", async () => {
    const journal = new JournalManager();
    await journal.ready;
    const real = journalStorageService.commitChanges.bind(journalStorageService);
    const release: Array<() => void> = [];
    const commit = vi
      .spyOn(journalStorageService, "commitChanges")
      .mockImplementation(async (...args) => {
        await new Promise<void>((resolve) => release.push(resolve));
        return real(...args);
      });
    const writing = (n: number) => vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(n));

    journal.addEntry(createTestEntry("first"));
    const one = journal.flush();
    await writing(1);
    journal.addEntry(createTestEntry("second"));
    let result: boolean | undefined;
    const two = journal.flush().then((ok) => (result = ok));
    release[0]();
    await writing(2);
    // Added during the last write of that run: the first flush takes it next.
    journal.addEntry(createTestEntry("third"));
    release[1]();
    await writing(3);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(result).toBeUndefined();

    release[2]();
    expect(await one).toBe(true);
    await two;
    expect(result).toBe(true);
    expect(await storedIds()).toEqual(["first", "second", "third"]);
    journal.destroy();
  });

  it("keeps a waiting save when the running one is rejected", async () => {
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail!: (error: Error) => void;
    const commit = vi
      .spyOn(journalStorageService, "commitChanges")
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    // The error handler itself throws, so the running save rejects.
    mockUiState.showError.mockImplementationOnce(() => {
      throw new Error("toast failed");
    });

    journal.addEntry(createTestEntry("first"));
    const running = journal.flush();
    await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    const waiting = journal.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fail(new Error("IDB failed"));

    expect(await running).toBe(false);
    expect(await waiting).toBe(true);
    expect(await storedIds()).toEqual(["first"]);
    journal.destroy();
  });

  const failToast = () => {
    throw new Error("toast failed");
  };
  const noticesOf = (key: string) =>
    mockUiState.showError.mock.calls.filter(([shown]) => shown === key).length;

  it("tells about a failing save once, and again after it worked in between", async () => {
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const commit = vi.spyOn(journalStorageService, "commitChanges");

    commit
      .mockRejectedValueOnce(new Error("IDB failed"))
      .mockRejectedValueOnce(new Error("IDB failed"));
    journal.addEntry(createTestEntry("first"));
    expect(await journal.flush()).toBe(false);
    expect(await journal.flush()).toBe(false);
    expect(noticesOf("journal.saveError")).toBe(1);

    expect(await journal.flush()).toBe(true);
    commit.mockRejectedValueOnce(new Error("IDB failed"));
    journal.addEntry(createTestEntry("second"));
    expect(await journal.flush()).toBe(false);
    expect(noticesOf("journal.saveError")).toBe(2);
    journal.destroy();
  });

  it("repeats a failure notice that could not be shown", async () => {
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(journalStorageService, "commitChanges")
      .mockRejectedValueOnce(new Error("IDB failed"))
      .mockRejectedValueOnce(new Error("IDB failed"));
    mockUiState.showError.mockImplementationOnce(failToast);

    journal.addEntry(createTestEntry("first"));
    expect(await journal.flush()).toBe(false);
    expect(await journal.flush()).toBe(false);

    expect(noticesOf("journal.saveError")).toBe(2);
    journal.destroy();
  });

  it("answers false, and does not reject, when the skipped-write notice throws", async () => {
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(journalStorageService, "commitChanges").mockResolvedValueOnce(false);
    mockUiState.showError.mockImplementationOnce(failToast).mockImplementationOnce(failToast);

    journal.addEntry(createTestEntry("first"));
    await expect(journal.flush()).resolves.toBe(false);

    // Not throttled away: it was never shown.
    expect(noticesOf("journal.saveBlockedReload")).toBeGreaterThanOrEqual(2);
    journal.destroy();
  });

  it("answers false when the unreadable-journal notice throws", async () => {
    localStorageMock.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, "{broken");
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockUiState.showError.mockImplementationOnce(failToast);

    journal.addEntry(createTestEntry("first"));
    await expect(journal.flush()).resolves.toBe(false);
    journal.destroy();
  });

  it("answers false when the storage-full notice of the unload save throws", async () => {
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(journalStorageService, "appendWalOpsSync").mockReturnValue({
      ok: false,
      reason: "quota",
    });
    mockUiState.showError.mockImplementationOnce(failToast);

    journal.addEntry(createTestEntry("first"));
    expect(journal.persistNow()).toBe(false);
    journal.destroy();
  });

  it("keeps a change it could not store through a reload", async () => {
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(journalStorageService, "commitChanges").mockRejectedValueOnce(new Error("IDB failed"));
    vi.spyOn(journalStorageService, "appendWalOpsSync").mockReturnValue({ ok: false, reason: "quota" });

    journal.addEntry(createTestEntry("first"));
    expect(await journal.flush()).toBe(false);
    expect(journal.persistNow()).toBe(false);
    // What a failed restore does: read the device again without discarding.
    await journal.reload();

    expect(journal.entries.map((e) => String(e.id))).toEqual(["first"]);
    expect(await journal.flush()).toBe(true);
    expect(await storedIds()).toEqual(["first"]);
    journal.destroy();
  });

  it("schedules the retry even when the failure notice throws", async () => {
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(journalStorageService, "commitChanges").mockRejectedValueOnce(new Error("IDB failed"));
    mockUiState.showError.mockImplementationOnce(() => {
      throw new Error("toast failed");
    });

    journal.addEntry(createTestEntry("first"));
    expect(await journal.flush()).toBe(false);

    await vi.waitFor(async () => expect(await storedIds()).toEqual(["first"]), { timeout: 2000 });
    journal.destroy();
  });

  it("retries and reloads although the failure notice throws", async () => {
    const journal = new JournalManager();
    await journal.ready;
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail!: (error: Error) => void;
    const commit = vi
      .spyOn(journalStorageService, "commitChanges")
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    mockUiState.showError.mockImplementationOnce(() => {
      throw new Error("toast failed");
    });

    journal.addEntry(createTestEntry("first"));
    const running = journal.flush();
    await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    const reloading = journal.reload();
    fail(new Error("IDB failed"));

    await expect(reloading).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(
      "[Journal] Reload: the running save failed:",
      expect.any(Error),
    );
    expect(await running).toBe(false);
    await vi.waitFor(async () => expect(await storedIds()).toEqual(["first"]), { timeout: 2000 });
    journal.destroy();
  });
});
