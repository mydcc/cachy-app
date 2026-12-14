// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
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

describe("JournalManager — IndexedDB storage removes 1,000-entry display cap (FEAT-0959)", () => {
  const KEY = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;
  const stored = (n: number) => Array.from({ length: n }, (_, i) => ({ ...createTestEntry(`t-${i}`) }));
  const idbIds = async () => {
    const records = await journalStorageService.exportAllRecords();
    return records.map((e) => String(e.id));
  };

  beforeEach(async () => {
    journalState.destroy();
    vi.clearAllTimers();
    vi.clearAllMocks();
    localStorageMock.clear();
    mockSettings.journalPaperTrades = true;
    await journalStorageService.close();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });

  it("keeps and displays all 1001 migrated entries in IndexedDB", async () => {
    localStorageMock.setItem(KEY, JSON.stringify(stored(1001)));
    const journal = new JournalManager();
    await journal.ready;
    expect(journal.entries).toHaveLength(1001);
    journal.updateEntry({ ...journal.entries[999], notes: "x" } as JournalEntry);
    await journal.flush();

    const ids = await idbIds();
    expect(ids).toHaveLength(1001);
    expect(ids[0]).toBe("t-0");
    journal.destroy();
  });

  it("persists a 1001st added entry in IndexedDB without evicting older ones", async () => {
    localStorageMock.setItem(KEY, JSON.stringify(stored(1000)));
    const journal = new JournalManager();
    await journal.ready;
    journal.addEntry(createTestEntry("new"));
    await journal.flush();

    expect(journal.entries).toHaveLength(1001);
    const ids = await idbIds();
    expect(ids).toHaveLength(1001);
    expect(ids[0]).toBe("t-0");
    expect(ids[1000]).toBe("new");
    journal.destroy();
  });

  it("drops all entries from IndexedDB when the trader clears the journal", async () => {
    localStorageMock.setItem(KEY, JSON.stringify(stored(1001)));
    const journal = new JournalManager();
    await journal.ready;
    journal.clear();
    await journal.flush();

    expect(journal.entries).toHaveLength(0);
    expect(await idbIds()).toEqual([]);
    journal.destroy();
  });
});
