// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/*
 * BUG-0852 — the ATR repair the journal starts on load is not awaited by
 * anyone, so a failure inside it must be caught where it is started. Before the
 * fix a throwing scan left an unhandled rejection behind.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true }));
vi.mock("./ui.svelte", () => ({ uiState: { showError: vi.fn(), showFeedback: vi.fn() } }));
vi.mock("./settings.svelte", () => ({ settingsState: { journalPaperTrades: true } }));

const repair = vi.hoisted(() => ({
  scanForInvalidSymbols: vi.fn((): number => 0),
  repairSymbols: vi.fn(async () => {}),
  scanForMissingAtr: vi.fn((): number => 0),
  repairMissingAtr: vi.fn(async () => {}),
  scanForMissingMfeMae: vi.fn((): number => 0),
  repairMfeMae: vi.fn(async () => {}),
}));
vi.mock("../services/dataRepairService", () => ({ dataRepairService: repair }));

import { JournalManager, journalState } from "./journal.svelte";
import {
  REPAIR_COOLDOWN_KEY,
  getRepairCooldownEntry,
  markRepairCooldown,
} from "../services/repairCooldown";

/** Lets the dynamic import and the rejection chain settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("JournalManager — background ATR repair (BUG-0852)", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeEach(async () => {
    journalState.destroy();
    await settle();
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
    localStorage.clear();
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    vi.restoreAllMocks();
  });

  it("reports a failing scan instead of leaving an unhandled rejection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    repair.scanForMissingAtr.mockImplementation(() => {
      throw new Error("scan failed");
    });

    const manager = new JournalManager();
    await settle();
    expect(repair.scanForMissingAtr).not.toHaveBeenCalled();

    await manager.ensureBackgroundRepair();
    manager.destroy();

    expect(repair.scanForMissingAtr).toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "[Journal] ATR auto-calculation failed:",
      expect.objectContaining({ message: "scan failed" }),
    );
  });

  it("runs symbol, ATR, and MFE/MAE repairs sequentially in order", async () => {
    const order: string[] = [];
    repair.scanForInvalidSymbols.mockReturnValue(1);
    repair.repairSymbols.mockImplementation(async () => {
      order.push("symbols");
    });
    repair.scanForMissingAtr.mockReturnValue(1);
    repair.repairMissingAtr.mockImplementation(async () => {
      order.push("atr");
    });
    repair.scanForMissingMfeMae.mockReturnValue(1);
    repair.repairMfeMae.mockImplementation(async () => {
      order.push("mfe");
    });

    const manager = new JournalManager();
    await settle();
    expect(order).toEqual([]);

    await Promise.all([
      manager.ensureBackgroundRepair(),
      manager.ensureBackgroundRepair(),
    ]);
    manager.destroy();

    expect(order).toEqual(["symbols", "atr", "mfe"]);
  });

  it("clears repair cooldowns when timeframe/symbol/dates change, on deleteEntry, and on clear", async () => {
    const manager = new JournalManager();
    await manager.ready;
    manager.set([
      {
        id: "t-1",
        symbol: "BTCUSDT",
        status: "Won",
        date: "2026-01-10T10:00:00.000Z",
        entryDate: "2026-01-10T10:00:00.000Z",
        exitDate: "2026-01-10T11:00:00.000Z",
        timeframe: "15m",
      } as never,
      {
        id: "t-2",
        symbol: "ETHUSDT",
        status: "Won",
        date: "2026-01-10T10:00:00.000Z",
        entryDate: "2026-01-10T10:00:00.000Z",
        exitDate: "2026-01-10T11:00:00.000Z",
        timeframe: "1h",
      } as never,
    ]);

    markRepairCooldown("atr", "t-1", "no-klines");
    markRepairCooldown("mfe", "t-1", "truncated-window");
    expect(getRepairCooldownEntry("atr", "t-1")).not.toBeNull();
    expect(getRepairCooldownEntry("mfe", "t-1")).not.toBeNull();

    // Timeframe edit clears only atr cooldown
    manager.patchEntry("t-1", { timeframe: "1h" });
    expect(getRepairCooldownEntry("atr", "t-1")).toBeNull();
    expect(getRepairCooldownEntry("mfe", "t-1")).not.toBeNull();

    // Symbol edit clears both atr and mfe cooldowns
    markRepairCooldown("atr", "t-1", "api-error");
    manager.patchEntry("t-1", { symbol: "SOLUSDT" });
    expect(getRepairCooldownEntry("atr", "t-1")).toBeNull();
    expect(getRepairCooldownEntry("mfe", "t-1")).toBeNull();

    // entryDate / exitDate edits clear both atr and mfe cooldowns
    markRepairCooldown("atr", "t-1", "no-klines");
    markRepairCooldown("mfe", "t-1", "truncated-window");
    manager.patchEntry("t-1", { entryDate: "2026-01-10T09:30:00.000Z" });
    expect(getRepairCooldownEntry("atr", "t-1")).toBeNull();
    expect(getRepairCooldownEntry("mfe", "t-1")).toBeNull();

    markRepairCooldown("atr", "t-1", "no-klines");
    markRepairCooldown("mfe", "t-1", "truncated-window");
    manager.patchEntry("t-1", { exitDate: "2026-01-10T11:30:00.000Z" });
    expect(getRepairCooldownEntry("atr", "t-1")).toBeNull();
    expect(getRepairCooldownEntry("mfe", "t-1")).toBeNull();

    // deleteEntry clears cooldowns for that trade
    markRepairCooldown("atr", "t-2", "no-klines");
    markRepairCooldown("mfe", "t-2", "api-error");
    manager.deleteEntry("t-2");
    expect(getRepairCooldownEntry("atr", "t-2")).toBeNull();
    expect(getRepairCooldownEntry("mfe", "t-2")).toBeNull();

    // clear() removes entire cooldown store
    markRepairCooldown("atr", "t-1", "no-klines");
    manager.clear();
    expect(localStorage.getItem(REPAIR_COOLDOWN_KEY)).toBeNull();
    manager.destroy();
  });
});
