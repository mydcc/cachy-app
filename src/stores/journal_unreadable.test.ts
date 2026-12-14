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

describe("JournalManager — an unreadable stored journal is not overwritten (BUG-0892, ADR-0032)", () => {
  const KEY = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;

  beforeEach(async () => {
    journalState.destroy();
    vi.clearAllTimers();
    vi.clearAllMocks();
    localStorageMock.clear();
    mockSettings.journalPaperTrades = true;
    await journalStorageService.clearAll({ confirmed: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["{not json", "7", '{"a":1}'])("leaves the stored text %s after a flush, and says so once", async (raw) => {
    localStorageMock.setItem(KEY, raw);
    const journal = new JournalManager();
    journal.addEntry(createTestEntry("t-1"));
    journal.addEntry(createTestEntry("t-2"));

    await journal.flush();
    await journal.flush();

    expect(localStorageMock.getItem(KEY)).toBe(raw);
    expect(mockUiState.showError).toHaveBeenCalledWith("journal.unreadableKept");
    expect(mockUiState.showError.mock.calls.filter(([key]) => key === "journal.unreadableKept")).toHaveLength(1);
    expect(journal.entries).toHaveLength(2);
    journal.destroy();
  });

  it("tells the trader again once half a minute passed, since new entries exist in memory only", async () => {
    localStorageMock.setItem(KEY, "{not json");
    const journal = new JournalManager();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    journal.addEntry(createTestEntry("t-1"));
    await journal.flush();
    now.mockReturnValue(1_000_000 + 31_000);
    journal.addEntry(createTestEntry("t-2"));
    await journal.flush();

    expect(mockUiState.showError.mock.calls.filter(([key]) => key === "journal.unreadableKept")).toHaveLength(2);
    journal.destroy();
  });

  it("leaves the stored text on the synchronous unload write too", () => {
    localStorageMock.setItem(KEY, "{not json");
    const journal = new JournalManager();
    journal.addEntry(createTestEntry("t-1"));

    expect(journal.persistNow()).toBe(false);

    expect(localStorageMock.getItem(KEY)).toBe("{not json");
    journal.destroy();
  });

  it("writes again once the trader replaced the text and reloads, with the entries added meanwhile", async () => {
    localStorageMock.setItem(KEY, "{not json");
    const journal = new JournalManager();
    await journal.ready;
    journal.addEntry(createTestEntry("t-1"));
    await journal.flush();

    localStorageMock.setItem(KEY, "[]");
    await journal.reload();
    journal.addEntry(createTestEntry("t-2"));
    await journal.flush();

    const records = await journalStorageService.exportAllRecords();
    expect(records.map((e) => e.id)).toEqual(["t-1", "t-2"]);
    journal.destroy();
  });

  it("still saves a journal that reads, or none at all", async () => {
    const none = new JournalManager();
    await none.ready;
    none.addEntry(createTestEntry("t-1"));
    await none.flush();
    expect(await journalStorageService.exportAllRecords()).toHaveLength(1);
    none.destroy();

    await journalStorageService.clearAll({ confirmed: true });
    localStorageMock.setItem(KEY, "[]");
    const empty = new JournalManager();
    await empty.ready;
    empty.addEntry(createTestEntry("t-2"));
    await empty.flush();
    expect(await journalStorageService.exportAllRecords()).toHaveLength(1);
    empty.destroy();
    expect(mockUiState.showError).not.toHaveBeenCalledWith("journal.unreadableKept");
  });
});
