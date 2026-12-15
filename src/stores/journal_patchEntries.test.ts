// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true }));
vi.mock("./ui.svelte", () => ({
  uiState: { showError: vi.fn(), showFeedback: vi.fn() },
}));
vi.mock("./settings.svelte", () => ({
  settingsState: { journalPaperTrades: true },
}));
vi.mock("../services/dataRepairService", () => ({
  dataRepairService: {
    scanForInvalidSymbols: vi.fn(() => 0),
    repairSymbols: vi.fn(async () => {}),
    scanForMissingAtr: vi.fn(() => 0),
    repairMissingAtr: vi.fn(async () => {}),
    scanForMissingMfeMae: vi.fn(() => 0),
    repairMfeMae: vi.fn(async () => {}),
  },
}));

import { JournalManager, journalState } from "./journal.svelte";
import {
  REPAIR_COOLDOWN_KEY,
  clearAllRepairCooldowns,
  getRepairCooldownEntry,
  markRepairCooldown,
} from "../services/repairCooldown";
import type { JournalEntry } from "./types";

function makeEntry(id: string, overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id,
    date: "2026-01-10T10:00:00.000Z",
    entryDate: "2026-01-10T10:00:00.000Z",
    exitDate: "2026-01-10T12:00:00.000Z",
    symbol: "BTCUSDT",
    tradeType: "long",
    status: "Won",
    accountSize: new Decimal(10000),
    riskPercentage: new Decimal(1),
    leverage: new Decimal(1),
    fees: new Decimal(0),
    entryPrice: new Decimal(50000),
    stopLossPrice: new Decimal(49000),
    totalRR: new Decimal(2),
    totalNetProfit: new Decimal(200),
    riskAmount: new Decimal(100),
    totalFees: new Decimal(0),
    maxPotentialProfit: new Decimal(200),
    notes: "",
    targets: [],
    calculatedTpDetails: [],
    isPaper: false,
    ...overrides,
  };
}

describe("JournalManager.patchEntries (FEAT-0958)", () => {
  beforeEach(() => {
    journalState.destroy();
    localStorage.clear();
    clearAllRepairCooldowns();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearAllRepairCooldowns();
    localStorage.clear();
  });

  it("applies multiple patches in one store mutation and a single debounced save", async () => {
    const manager = new JournalManager();
    await manager.ready;
    manager.set([
      makeEntry("t1", { atrValue: new Decimal(111) }),
      makeEntry("t2", { atrValue: new Decimal(222) }),
      makeEntry("t3", { timeframe: "15m", atrValue: new Decimal(333) }),
    ]);
    await manager.flush();

    const saveSpy = vi.spyOn(
      manager as unknown as { scheduleSave: () => void },
      "scheduleSave",
    );

    const applied = manager.patchEntries([
      { id: "t1", partial: { timeframe: "1h", atrValue: undefined } },
      { id: "t2", partial: { timeframe: "1h", atrValue: undefined } },
    ]);

    expect(applied).toBe(2);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(manager.entries[0].timeframe).toBe("1h");
    expect(manager.entries[0].atrValue).toBeUndefined();
    expect(manager.entries[1].timeframe).toBe("1h");
    expect(manager.entries[1].atrValue).toBeUndefined();
    expect(manager.entries[2].timeframe).toBe("15m");
    expect(manager.entries[2].atrValue?.toString()).toBe("333");

    manager.destroy();
  });

  it("batches cooldown clears into one localStorage write and preserves BUG-0499 exitDate", async () => {
    markRepairCooldown("atr", "t1", "no-klines");
    markRepairCooldown("atr", "t2", "api-error");
    markRepairCooldown("atr", "t3", "no-klines");
    markRepairCooldown("atr", "keep-other", "no-klines");

    const setItemSpy = vi.spyOn(localStorage, "setItem");
    setItemSpy.mockClear();

    const manager = new JournalManager();
    await manager.ready;
    manager.set([
      makeEntry("t1"),
      makeEntry("t2"),
      makeEntry("t3", { status: "Open", exitDate: undefined }),
    ]);
    setItemSpy.mockClear();

    const applied = manager.patchEntries([
      { id: "t1", partial: { timeframe: "4h" } },
      { id: "t2", partial: { timeframe: "4h" } },
      { id: "t3", partial: { status: "Won" } },
    ]);

    expect(applied).toBe(3);

    const cooldownWrites = setItemSpy.mock.calls.filter(
      ([key]) => key === REPAIR_COOLDOWN_KEY,
    );
    expect(cooldownWrites).toHaveLength(1);
    expect(getRepairCooldownEntry("atr", "t1")).toBeNull();
    expect(getRepairCooldownEntry("atr", "t2")).toBeNull();
    expect(getRepairCooldownEntry("atr", "keep-other")).not.toBeNull();
    expect(typeof manager.entries[2].exitDate).toBe("string");
    expect(manager.entries[2].exitDate!.length).toBeGreaterThan(0);

    manager.destroy();
  });

  it("merges duplicate patch IDs in order cleanly", async () => {
    const manager = new JournalManager();
    await manager.ready;
    manager.set([makeEntry("t1")]);

    const applied = manager.patchEntries([
      { id: "t1", partial: { timeframe: "15m", notes: "first" } },
      { id: "t1", partial: { timeframe: "4h" } },
    ]);

    expect(applied).toBe(1);
    expect(manager.entries[0].timeframe).toBe("4h");
    expect(manager.entries[0].notes).toBe("first");

    manager.destroy();
  });

  it("does not mutate entries or scheduleSave when no patch ID matches", async () => {
    const manager = new JournalManager();
    await manager.ready;
    manager.set([makeEntry("t1")]);

    const saveSpy = vi.spyOn(
      manager as unknown as { scheduleSave: () => void },
      "scheduleSave",
    );
    const beforeRef = manager.entries;

    expect(manager.patchEntries([])).toBe(0);
    expect(
      manager.patchEntries([{ id: "missing", partial: { timeframe: "1h" } }]),
    ).toBe(0);
    expect(saveSpy).not.toHaveBeenCalled();
    expect(manager.entries).toBe(beforeRef);

    manager.destroy();
  });
});
