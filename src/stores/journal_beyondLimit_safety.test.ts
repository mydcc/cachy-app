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

vi.mock("./ui.svelte", () => ({
  uiState: {
    showError: vi.fn(),
    showFeedback: vi.fn(),
  },
}));

vi.mock("./settings.svelte", () => ({
  settingsState: {
    journalPaperTrades: true,
  },
}));

vi.mock("../services/dataRepairService", () => ({
  dataRepairService: {
    scanForMissingAtr: vi.fn(() => 0),
    repairMissingAtr: vi.fn(async () => {}),
    scanForInvalidSymbols: vi.fn(() => 0),
    repairSymbols: vi.fn(async () => {}),
    scanForMissingMfeMae: vi.fn(() => 0),
    repairMfeMae: vi.fn(async () => {}),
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
import { rmsService } from "../services/rmsService";
import { csvService } from "../services/csvService";
import type { JournalEntry } from "./types";
import { CONSTANTS } from "../lib/constants";

function makeEntry(
  id: string,
  opts: {
    isoDate?: string;
    pnl?: string;
    isPaper?: boolean;
    status?: "Won" | "Lost" | "Closed" | "Open";
    tradeId?: string;
    venuePositionId?: string;
  } = {},
): JournalEntry {
  const isoDate = opts.isoDate ?? "2026-01-10T10:00:00.000Z";
  const status = opts.status ?? "Lost";
  return {
    id,
    tradeId: opts.tradeId,
    venuePositionId: opts.venuePositionId,
    date: isoDate,
    entryDate: isoDate,
    exitDate: status === "Open" ? undefined : isoDate,
    symbol: "BTCUSDT",
    tradeType: "long",
    status,
    accountSize: new Decimal(10000),
    riskPercentage: new Decimal(1),
    leverage: new Decimal(10),
    fees: new Decimal(0),
    entryPrice: new Decimal(50000),
    stopLossPrice: new Decimal(49000),
    totalRR: new Decimal(-1),
    totalNetProfit: new Decimal(opts.pnl ?? "-250"),
    riskAmount: new Decimal(250),
    totalFees: new Decimal(0),
    maxPotentialProfit: new Decimal(0),
    notes: "",
    targets: [],
    calculatedTpDetails: [],
    isPaper: opts.isPaper ?? false,
  } as JournalEntry;
}

import { journalStorageService } from "../services/journalStorageService";

describe("BUG-0956 / FEAT-0959 — all >1000 trades remain visible to RMS, sync IDs, and CSV export", () => {
  const KEY = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;

  // The trades of "today" reach back 17 minutes: at noon none falls on the day before.
  const NOON = Date.parse("2026-01-20T12:00:00.000Z");
  afterEach(() => void vi.useRealTimers());

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOON, toFake: ["Date"] });
    journalState.destroy();
    localStorageMock.clear();
    await journalStorageService.close();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });

  it("never drops a today's real closed loss or open real trade when >1000 paper trades are added", async () => {
    const nowIso = new Date().toISOString();
    const journal = new JournalManager();
    await journal.ready;

    journal.addEntry(makeEntry("real-loss-today", { isoDate: nowIso, pnl: "-300", isPaper: false }));
    journal.addEntry(makeEntry("real-open", { isoDate: "2026-01-01T00:00:00.000Z", status: "Open", pnl: "0", isPaper: false }));

    for (let i = 0; i < 1005; i++) {
      journal.addEntry(makeEntry(`paper-${i}`, { isoDate: nowIso, pnl: "10", isPaper: true }));
    }

    const idsInEntries = new Set(journal.entries.map((e) => e.id));
    expect(idsInEntries.has("real-loss-today")).toBe(true);
    expect(idsInEntries.has("real-open")).toBe(true);
    expect(journal.allStoredEntries().length).toBe(1007);
    journal.destroy();
  });

  it("keeps out-of-order today's real loss in entries on load() and exposes all tradeIds", async () => {
    const nowIso = new Date().toISOString();
    const stored = [
      makeEntry("real-today-first", { isoDate: nowIso, pnl: "-150", isPaper: false, tradeId: "venue-today-1" }),
      ...Array.from({ length: 1004 }, (_, i) =>
        makeEntry(`old-${i}`, {
          isoDate: "2025-05-01T10:00:00.000Z",
          pnl: "10",
          isPaper: false,
          tradeId: `venue-old-${i}`,
        }),
      ),
    ];
    localStorageMock.setItem(KEY, JSON.stringify(stored));

    const journal = new JournalManager();
    await journal.ready;
    const idsInEntries = new Set(journal.entries.map((e) => e.id));
    expect(idsInEntries.has("real-today-first")).toBe(true);
    expect(journal.allStoredEntries()).toHaveLength(1005);
    expect(journal.allStoredTradeIds().has("venue-old-0")).toBe(true);
    journal.destroy();
  });

  it("proves real journalState singleton + rmsService.assessDailyLoss() sees all >1000 protected trades", async () => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const stored = Array.from({ length: 1005 }, (_, i) =>
      makeEntry(`real-today-${i}`, {
        isoDate: new Date(nowMs - i * 1000).toISOString(),
        pnl: "-10",
        isPaper: false,
        tradeId: `t-${i}`,
      }),
    );
    localStorageMock.setItem(KEY, JSON.stringify(stored));
    await journalState.reload();

    expect(journalState.entries).toHaveLength(1005);
    expect(journalState.allStoredEntries()).toHaveLength(1005);

    // P0 money-first invariant: RMS gate sees all 1005 real losses (-10050)
    const assessment = rmsService.assessDailyLoss(nowMs + 1000);
    expect(assessment.complete).toBe(true);
    expect(assessment.loss.toNumber()).toBe(-10050);

    // Adding another real trade updates entries to 1006 and RMS sees -10100
    journalState.addEntry(
      makeEntry("real-today-extra", { isoDate: nowIso, pnl: "-50", isPaper: false }),
    );
    expect(journalState.entries).toHaveLength(1006);
    expect(rmsService.assessDailyLoss(nowMs + 2000).loss.toNumber()).toBe(-10100);
  });

  it("keeps all entries regardless of stored order and exposes venuePositionId", async () => {
    const stored = [
      makeEntry("newest-0", {
        isoDate: "2026-01-20T10:00:00.000Z",
        pnl: "10",
        isPaper: false,
      }),
      ...Array.from({ length: 1003 }, (_, i) =>
        makeEntry(`mid-${i}`, {
          isoDate: new Date(Date.UTC(2026, 0, 19) - i * 60_000).toISOString(),
          pnl: "10",
          isPaper: false,
        }),
      ),
      makeEntry("oldest-bot", {
        isoDate: "2025-01-01T10:00:00.000Z",
        pnl: "5",
        isPaper: false,
        venuePositionId: "BOT-POS-OLDEST",
      }),
    ];
    localStorageMock.setItem(KEY, JSON.stringify(stored));

    const journal = new JournalManager();
    await journal.ready;
    const idsInEntries = new Set(journal.entries.map((e) => e.id));
    expect(journal.entries).toHaveLength(1005);
    expect(idsInEntries.has("newest-0")).toBe(true);
    expect(idsInEntries.has("oldest-bot")).toBe(true);
    expect(journal.allStoredTradeIds().has("BOT-POS-OLDEST")).toBe(true);
    journal.destroy();
  });

  it("quarantines a corrupt entry during load() instead of wiping the journal, and csvService tolerates invalid dates", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const valid = makeEntry("valid-1", { isoDate: "2026-01-10T10:00:00.000Z", pnl: "25" });
      const corrupt = { ...makeEntry("corrupt-1"), targets: [null] };
      localStorageMock.setItem(KEY, JSON.stringify([valid, corrupt]));

      const journal = new JournalManager();
      await journal.ready;
      expect(journal.entries.map((e) => e.id)).toEqual(["valid-1"]);

      const invalidDateEntry = { ...valid, date: "not-a-date" } as unknown as JournalEntry;
      expect(() => csvService.generateCSVContent([invalidDateEntry])).not.toThrow();
      journal.destroy();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
