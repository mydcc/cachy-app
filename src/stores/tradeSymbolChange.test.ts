/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/*
 * BUG-1016 — what was entered for one symbol must not reach the next one.
 * Every way to write the symbol into the store is driven here, because the
 * defect was that each of them left the old values in place. Presets and AI
 * suggestions have their own cases in `app.symbolChange` and `ai.actionContext`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

import { tradeState, type TradeStateSnapshot } from "./trade.svelte";
import type { CurrentTradeData } from "./types";

type Change = (symbol: string) => void;

const PATHS: Array<[string, Change]> = [
  ["setSymbol", (symbol) => void tradeState.setSymbol(symbol)],
  ["applySymbolRefresh", (symbol) => void tradeState.applySymbolRefresh({ symbol })],
  ["update with a spread snapshot", (symbol) => tradeState.update((s) => ({ ...s, symbol }))],
  ["update with the symbol alone", (symbol) => tradeState.update(() => ({ symbol }))],
  ["set", (symbol) => tradeState.set({ symbol })],
  ["a direct assignment", (symbol) => { tradeState.symbol = symbol; }],
];

/** A SOLUSDT setup with every symbol-bound value filled in. */
function fillForSol() {
  tradeState.symbol = "SOLUSDT";
  tradeState.entryPrice = "62.5";
  tradeState.useAtrSl = false;
  tradeState.atrMode = "manual";
  tradeState.stopLossPrice = "61";
  tradeState.atrValue = "0.5";
  tradeState.atrMultiplier = "2";
  tradeState.targets = [
    { price: "63", percent: "60", isLocked: true },
    { price: "64", percent: "40", isLocked: false },
  ];
  tradeState.isPositionSizeLocked = true;
  tradeState.lockedPositionSize = new Decimal(10);
  tradeState.riskPercentage = "2";
  tradeState.leverage = "7";
  tradeState.tradeNotes = "note";
  tradeState.currentTradeData = { symbol: "SOLUSDT" } as unknown as CurrentTradeData;
  tradeState.remoteLeverage = new Decimal(20);
  tradeState.remoteMarginMode = "ISOLATION";
  tradeState.remoteAccountStateAt = 1_700_000_000_000;
  tradeState.remoteMakerFee = new Decimal("0.02");
}

function owned(s: TradeStateSnapshot) {
  return {
    entryPrice: s.entryPrice,
    stopLossPrice: s.stopLossPrice,
    atrValue: s.atrValue,
    targetPrices: s.targets.map((t) => t.price),
    lockedPositionSize: s.lockedPositionSize?.toString() ?? null,
    isPositionSizeLocked: s.isPositionSizeLocked,
    currentTradeData: s.currentTradeData === null ? null : "present",
    remoteLeverage: s.remoteLeverage?.toString(),
    remoteMarginMode: s.remoteMarginMode,
    remoteAccountStateAt: s.remoteAccountStateAt,
  };
}

const FILLED = {
  entryPrice: "62.5",
  stopLossPrice: "61",
  atrValue: "0.5",
  targetPrices: ["63", "64"],
  lockedPositionSize: "10",
  isPositionSizeLocked: true,
  currentTradeData: "present",
  remoteLeverage: "20",
  remoteMarginMode: "ISOLATION",
  remoteAccountStateAt: 1_700_000_000_000,
};

const EMPTY = {
  entryPrice: null,
  stopLossPrice: null,
  atrValue: null,
  targetPrices: [null, null],
  lockedPositionSize: null,
  isPositionSizeLocked: false,
  currentTradeData: null,
  remoteLeverage: undefined,
  remoteMarginMode: undefined,
  remoteAccountStateAt: undefined,
};

describe("BUG-1016 — a symbol change clears what belongs to the old symbol", () => {
  beforeEach(() => {
    tradeState.resetInputs(false, false);
    fillForSol();
  });

  afterEach(() => {
    tradeState.resetInputs(false, false);
  });

  it.each(PATHS)("%s clears every value of the old symbol", (_name, change) => {
    expect(owned(tradeState.getSnapshot())).toEqual(FILLED);

    change("BTCUSDT");

    expect(tradeState.symbol).toBe("BTCUSDT");
    expect(owned(tradeState.getSnapshot())).toEqual(EMPTY);
  });

  it.each(PATHS)("%s keeps the trader's choices", (_name, change) => {
    change("BTCUSDT");

    expect(tradeState.useAtrSl).toBe(false);
    expect(tradeState.atrMode).toBe("manual");
    expect(tradeState.atrMultiplier).toBe("2");
    expect(tradeState.targets.map((t) => [t.percent, t.isLocked])).toEqual([
      ["60", true],
      ["40", false],
    ]);
    expect(tradeState.riskPercentage).toBe("2");
    expect(tradeState.leverage).toBe("7");
    expect(tradeState.tradeNotes).toBe("note");
    // Fees belong to the account, not to the symbol.
    expect(tradeState.remoteMakerFee?.toString()).toBe("0.02");
  });

  it.each(
    PATHS.flatMap(([name, change]) =>
      ["SOLUSDT", "solusdt", "SOL", "SOL/USDT", "SOL-USDT", "SOL_USDT", "SOL USDT", "SOLUSDT.P"].map(
        (spelling) => [name, spelling, change] as const,
      ),
    ),
  )("%s keeps everything for the same symbol spelled %s", (_name, spelling, change) => {
    change(spelling);

    expect(owned(tradeState.getSnapshot())).toEqual(FILLED);
    expect(tradeState.clearedInputs).toEqual([]);
  });

  it.each(PATHS)("%s with an empty symbol clears nothing", (_name, change) => {
    change("");

    expect(owned(tradeState.getSnapshot())).toEqual(FILLED);
  });

  it("keeps the values when the field is emptied and the same symbol comes back", () => {
    tradeState.symbol = "";
    tradeState.symbol = "SOLUSDT";

    expect(owned(tradeState.getSnapshot())).toEqual(FILLED);
  });

  it("clears the values when the field is emptied and another symbol follows", () => {
    tradeState.symbol = "";
    tradeState.symbol = "BTCUSDT";

    expect(owned(tradeState.getSnapshot())).toEqual(EMPTY);
  });

  it("keeps values that the same update brings for the new symbol", () => {
    tradeState.update((s) => ({
      ...s,
      symbol: "BTCUSDT",
      entryPrice: "60000",
      targets: [{ price: "70000", percent: "100", isLocked: false }],
    }));

    expect(tradeState.entryPrice).toBe("60000");
    expect(tradeState.targets.map((t) => t.price)).toEqual(["70000"]);
    expect(tradeState.stopLossPrice).toBeNull();
    expect(tradeState.lockedPositionSize).toBeNull();
  });

  const WRITERS: Array<[string, (next: Partial<TradeStateSnapshot>) => void]> = [
    ["update", (next) => tradeState.update(() => next)],
    ["set", (next) => tradeState.set(next)],
  ];

  it.each(WRITERS)("%s drops a cloned state of the old symbol", (_name, write) => {
    const snap = tradeState.getSnapshot();

    write({
      ...snap,
      symbol: "BTCUSDT",
      targets: snap.targets.map((target) => ({ ...target })),
      lockedPositionSize: new Decimal("10.0"),
    });

    expect(owned(tradeState.getSnapshot())).toEqual(EMPTY);
    expect(tradeState.targets.map((t) => t.percent)).toEqual(["60", "40"]);
  });

  it.each(WRITERS)("%s keeps what is new and drops only what was carried over", (_name, write) => {
    const snap = tradeState.getSnapshot();

    write({
      ...snap,
      symbol: "BTCUSDT",
      entryPrice: "60000",
      targets: [{ ...snap.targets[0], price: "70000" }, { ...snap.targets[1] }],
      lockedPositionSize: new Decimal("0.5"),
    });

    expect(tradeState.entryPrice).toBe("60000");
    expect(tradeState.stopLossPrice).toBeNull();
    expect(tradeState.targets.map((t) => t.price)).toEqual(["70000", null]);
    expect(tradeState.isPositionSizeLocked).toBe(true);
    expect(tradeState.lockedPositionSize?.toString()).toBe("0.5");
    // Neither the calculation nor the venue's answer can come from a writer.
    expect(tradeState.currentTradeData).toBeNull();
    expect(tradeState.remoteLeverage).toBeUndefined();
  });

  it("drops the old prices when the update also edits the targets in place", () => {
    tradeState.update((s) => {
      s.targets[0].percent = "50";
      return { ...s, symbol: "BTCUSDT", targets: [...s.targets] };
    });

    expect(tradeState.targets.map((t) => [t.price, t.percent])).toEqual([
      [null, "50"],
      [null, "40"],
    ]);
  });

  it.each(WRITERS)("%s drops an old price that moved up a row", (_name, write) => {
    const snap = tradeState.getSnapshot();

    write({ ...snap, symbol: "BTCUSDT", targets: [{ ...snap.targets[1] }] });

    expect(tradeState.targets.map((t) => t.price)).toEqual([null]);
  });

  it("keeps a price written in place together with the new symbol", () => {
    tradeState.update((s) => {
      s.targets[0].price = "70000";
      return { ...s, symbol: "BTCUSDT" };
    });

    expect(tradeState.targets.map((t) => t.price)).toEqual(["70000", null]);
  });

  it.each(WRITERS)("%s keeps a whole state of the same symbol", (_name, write) => {
    write({ ...tradeState.getSnapshot(), symbol: "SOL/USDT" });

    expect(owned(tradeState.getSnapshot())).toEqual(FILLED);
  });

  it("names the targets when only one of them had a price", () => {
    tradeState.targets[0].price = null;
    tradeState.symbol = "BTCUSDT";

    expect(tradeState.clearedInputs).toContain("targets");
  });

  it("adopts the fresh price a refresh brings for the new symbol", () => {
    const report = tradeState.applySymbolRefresh({ symbol: "BTCUSDT", entryPrice: "60000" });

    expect(tradeState.entryPrice).toBe("60000");
    expect(report.cleared).toEqual(["targets", "stopLoss", "positionSize"]);
    expect(report.preserved).toEqual(["useAtrSl", "atrMode", "atrMultiplier"]);
  });

  it("names what the trader has to enter again", () => {
    tradeState.symbol = "BTCUSDT";

    expect(tradeState.clearedInputs).toEqual(["targets", "stopLoss", "positionSize"]);
  });

  it("does not name a stop the ATR produced", () => {
    tradeState.useAtrSl = true;
    tradeState.symbol = "BTCUSDT";

    expect(tradeState.stopLossPrice).toBeNull();
    expect(tradeState.clearedInputs).toEqual(["targets", "positionSize"]);
  });

  it("still names it after a pause while typing the next symbol", () => {
    tradeState.symbol = "LIN";
    tradeState.symbol = "LINK";

    expect(tradeState.clearedInputs).toEqual(["targets", "stopLoss", "positionSize"]);
  });

  it("names nothing twice", () => {
    tradeState.symbol = "BTCUSDT";
    tradeState.targets = [{ price: "70000", percent: "100", isLocked: false }];
    tradeState.symbol = "ETHUSDT";

    expect([...tradeState.clearedInputs].sort()).toEqual(["positionSize", "stopLoss", "targets"]);
  });

  it("says nothing when there was nothing to enter again", () => {
    tradeState.resetInputs(false, false);
    tradeState.entryPrice = "60000";
    tradeState.symbol = "SOLUSDT";

    expect(tradeState.entryPrice).toBeNull();
    expect(tradeState.clearedInputs).toEqual([]);
  });

  it("tells subscribers one finished state, never the new symbol with old values", () => {
    const seen: Array<[string, string | null]> = [];
    const stop = tradeState.subscribe((s) => seen.push([s.symbol, s.entryPrice]));
    tradeState.update((s) => ({ ...s, symbol: "BTCUSDT" }));
    stop();

    expect(seen).toEqual([
      ["SOLUSDT", "62.5"],
      ["BTCUSDT", null],
    ]);
  });
});
