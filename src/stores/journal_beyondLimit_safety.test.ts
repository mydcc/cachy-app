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
  };
})();

Object.defineProperty(global, "localStorage", { value: localStorageMock });

import { JournalManager, journalState } from "./journal.svelte";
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
  } = {},
): JournalEntry {
  const isoDate = opts.isoDate ?? "2026-01-10T10:00:00.000Z";
  const status = opts.status ?? "Lost";
  return {
    id,
    tradeId: opts.tradeId,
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

describe("BUG-0956 — beyondLimit never hides real today/open trades, sync IDs, or CSV export", () => {
  const KEY = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;

  beforeEach(() => {
    journalState.destroy();
    localStorageMock.clear();
  });

  it("never evicts a today's real closed loss or open real trade when >1000 paper trades are added", () => {
    const nowIso = new Date().toISOString();
    const journal = new JournalManager();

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

  it("keeps out-of-order today's real loss in entries on load() and exposes beyondLimit tradeIds", () => {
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
    const idsInEntries = new Set(journal.entries.map((e) => e.id));
    expect(idsInEntries.has("real-today-first")).toBe(true);
    expect(journal.allStoredEntries()).toHaveLength(1005);
    expect(journal.allStoredTradeIds().has("venue-old-0")).toBe(true);
    journal.destroy();
  });
});
