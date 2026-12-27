/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { CONSTANTS } from "../../lib/constants";
import type { JournalEntry } from "../../stores/types";
import { journalOrphanedGridFills } from "./gridBookBus";
import { gridJournalHold } from "./liveGridFillHold";
import { acquireLiveTabLock } from "./liveGridTabLock";
import { createLiveFillBook } from "./liveGridVenue";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { Decimal } from "decimal.js";

import type { GridDocument } from "../../lib/rules/types";
import type { OMSOrder, OMSPosition, OMSPositionPushOutcome } from "../omsTypes";
import type { GridRuntimeEnvironment } from "./gridRuntime";
import type { GridRuntimeRecord } from "./gridStore";
import { LIVE_GRID_LIMIT_KEYS, type LiveGridLimits } from "./liveGridReadiness";
import {
  createLiveGridWiring, readVenueStops,
  LIVE_GRID_BEAT_MS,
  POSITION_MODE_RETRY_MS,
  RECONCILE_RETRY_MS,
  type LiveGridWiringDeps,
} from "./liveGridWiring";
import { settleGridOrder, unsettledGridOrders } from "./gridBookBus";

vi.mock("../logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function readyLimits(): LiveGridLimits {
  const limits = { enabled: true } as LiveGridLimits;
  for (const key of LIVE_GRID_LIMIT_KEYS) limits[key] = new Decimal(100000);
  limits.maxLeverage = new Decimal(20);
  return limits;
}

const grid = (over: Partial<GridDocument> = {}) =>
  ({
    id: "g-1",
    kind: "grid",
    symbol: "BTCUSDT",
    side: "long",
    consequence_level: "send",
    sizing: { basis: "quote_budget", amount: "1000" },
    leverage: "5",
    stop_out: [],
    ...over,
  }) as unknown as GridDocument;

// A wiring left running keeps beating and publishes on the shared grid bus.
const mounted: Array<ReturnType<typeof createLiveGridWiring>> = [];
afterEach(() => {
  for (const wiring of mounted.splice(0)) wiring.teardown();
});

function setup(over: Partial<LiveGridWiringDeps> = {}) {
  const listeners = new Set<(order: OMSOrder) => void>();
  const gapListeners = new Set<() => void>();
  const pushListeners = new Set<(outcome: OMSPositionPushOutcome) => void>();
  const admissions: Array<unknown> = [];
  const holds: Array<((intent: OrderIntent) => boolean) | null> = [];
  let tabHeld = true;
  const released = vi.fn();
  const grids: GridDocument[] = [grid()];
  const records: Record<string, GridRuntimeRecord> = {
    "g-1": { status: "active", liveAccountId: "acc-1" },
  };
  const deps: LiveGridWiringDeps = {
    base: { paperEnabled: () => false, bookUnreadable: () => false } as unknown as GridRuntimeEnvironment,
    subscribeGaps: (fn) => {
      gapListeners.add(fn);
      return () => gapListeners.delete(fn);
    },
    subscribePositionPushes: (fn) => {
      pushListeners.add(fn);
      return () => pushListeners.delete(fn);
    },
    limits: readyLimits,
    paperEnabled: () => false,
    activeAccount: () => ({ id: "acc-1", exchange: "bitunix" }),
    accountSession: () => 0,
    requires: () => false,
    tabLock: { held: () => tabHeld, release: released },
    omsPositions: () => [],
    subscribeOrders: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    readPendingPage: async () => [],
    readPositions: async () => [],
    readPositionTpSl: async () => [],
    readPositionHistory: async () => ({ data: [] }),
    readTrades: async () => ({ data: [] }),
    onExternalExit: () => undefined,
    fillMarks: { read: () => ({}), write: () => undefined },
    updateOmsPosition: () => undefined,
    removeOmsPosition: () => undefined,
    readOrderDetail: async () => null,
    readLeverageMarginMode: async () => ({ leverage: new Decimal(5), marginMode: "ISOLATION" }),
    positionMode: () => ({ mode: "HEDGE", at: Date.now() }),
    refreshPositionMode: async () => undefined,
    cancelOrder: async () => undefined,
    placePositionStop: async () => ({ kind: "sent" }),
    grids: () => grids,
    records: () => records,
    rangeStops: () => ({}),
    journal: { addEntry: () => true, has: () => false, persist: () => true },
    openings: { read: () => ({}), write: () => undefined },
    accountSize: () => new Decimal(10000),
    liveBalance: () => new Decimal(5000),
    liveFeeRate: () => new Decimal("0.0006"),
    strategyHash: () => "ab".repeat(32),
    nextJournalId: () => "j-1",
    registerAdmission: (fn) => {
      admissions.push(fn);
    },
    registerHold: (fn) => {
      holds.push(fn);
    },
    ...over,
  };
  const wiring = createLiveGridWiring(deps);
  mounted.push(wiring);
  return {
    wiring,
    listeners,
    gapListeners,
    pushListeners,
    holds,
    admissions,
    released,
    grids,
    records,
    setTabHeld: (held: boolean) => {
      tabHeld = held;
    },
  };
}

describe("FEAT-0879 stage 3b — the account a live grid executes on", () => {
  it("names the active exchange account while paper is off and this tab holds the lock", () => {
    const s = setup();

    expect(s.wiring.env.live?.executingAccount()).toEqual({ id: "acc-1", venue: "bitunix" });
  });

  it("names none in a second tab: one tab trades live (H9)", () => {
    const s = setup();
    s.setTabHeld(false);

    expect(s.wiring.env.live?.executingAccount()).toBeNull();
  });

  it("names none while paper executes", () => {
    const s = setup({ paperEnabled: () => true });

    expect(s.wiring.env.live?.executingAccount()).toBeNull();
  });
});

describe("FEAT-0879 stage 3c — the venue's settings for the grid's own symbol", () => {
  it("reads leverage and margin mode for the symbol asked, with the account's position mode", async () => {
    const read = vi.fn(async () => ({ leverage: new Decimal(7), marginMode: "CROSS" }));
    const s = setup({ readLeverageMarginMode: read, positionMode: () => ({ mode: "HEDGE", at: Date.now() }) });

    expect(await s.wiring.env.live?.venueSettings("ETHUSDT", "acc-1")).toEqual({
      leverage: new Decimal(7),
      marginMode: "CROSS",
      positionMode: "HEDGE",
    });
    expect(read).toHaveBeenCalledWith("ETHUSDT");
  });

  it("answers nothing for an account that is not the one executing (M8)", async () => {
    const read = vi.fn();
    const s = setup({ readLeverageMarginMode: read });

    expect(await s.wiring.env.live?.venueSettings("BTCUSDT", "acc-2")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("answers nothing when any of the three is unknown, and never guesses", async () => {
    const noMode = setup({ positionMode: () => ({ mode: undefined, at: Date.now() }) });
    const noRead = setup({ readLeverageMarginMode: async () => null });
    const thrown = setup({
      readLeverageMarginMode: async () => {
        throw new Error("down");
      },
    });

    expect(await noMode.wiring.env.live?.venueSettings("BTCUSDT", "acc-1")).toBeNull();
    expect(await noRead.wiring.env.live?.venueSettings("BTCUSDT", "acc-1")).toBeNull();
    expect(await thrown.wiring.env.live?.venueSettings("BTCUSDT", "acc-1")).toBeNull();
  });
});

describe("BUG-0918 — whether the venue's book is owed", () => {
  it("is owed before the first read, current after it", async () => {
    const s = setup();
    expect(s.wiring.env.live?.bookOwed()).toBe(true);

    await s.wiring.reconcile();

    expect(s.wiring.env.live?.bookOwed()).toBe(false);
  });
});

describe("FEAT-0879 stage 3b — the slot check reads the venue", () => {
  it("refuses to answer while the venue's book has not been read: unseen is not free", () => {
    const s = setup();

    expect(() => s.wiring.env.live?.slotConflict(grid({ id: "g-2" }), { includePositions: true })).toThrow(
      "book-unreadable",
    );
  });

  it("finds another running live grid on the same symbol and side", async () => {
    const s = setup();
    await s.wiring.reconcile();

    expect(s.wiring.env.live?.slotConflict(grid({ id: "g-2" }), { includePositions: true })).toEqual({
      reason: "other-grid",
      ownerId: "g-1",
    });
  });
});

describe("FEAT-0879 stage 3b — the gate's admission", () => {
  it("is registered with the wiring and withdrawn with it", () => {
    const s = setup();

    expect(typeof s.admissions[0]).toBe("function");
    s.wiring.teardown();
    expect(s.admissions.at(-1)).toBeNull();
  });

  it("refuses an opening while the budgets cannot be read (M7)", () => {
    const s = setup();
    // Another running live grid whose budget does not read as a number.
    s.grids.push(grid({ id: "g-2", symbol: "ETHUSDT", sizing: { basis: "quote_budget", amount: "n/a" } } as never));
    s.records["g-2"] = { status: "active", liveAccountId: "acc-1" };
    const admit = s.admissions[0] as (intent: unknown) => boolean;

    expect(
      admit({
        kind: "grid",
        attribution: { botId: "g-1", ruleId: "g-1" },
        displayed: { accountId: "acc-1" },
      }),
    ).toBe(false);
  });
});

describe("FEAT-0879 stage 3b — teardown", () => {
  it("detaches its own order listener, releases the tab and leaves nothing behind", () => {
    const s = setup();
    // The book's listener, and the one that drives the runtime after it.
    expect(s.listeners.size).toBe(2);

    s.wiring.teardown();

    expect(s.listeners.size).toBe(0);
    expect(s.released).toHaveBeenCalledTimes(1);
  });
});

describe("FEAT-0879 review #1 — the venue's book is read without anyone asking", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("reads the book on its own once an account executes, and says so", async () => {
    const readPendingPage = vi.fn(async () => []);
    const onBookCurrent = vi.fn();
    const s = setup({ readPendingPage, onBookCurrent });

    await vi.waitFor(() => expect(s.wiring.env.bookUnreadable()).toBe(false));
    expect(readPendingPage).toHaveBeenCalledTimes(1);
    expect(onBookCurrent).toHaveBeenCalledTimes(1);
  });

  it("reads nothing while paper executes: no signed read leaves for a paper session", async () => {
    const readPendingPage = vi.fn(async () => []);
    const s = setup({ readPendingPage, paperEnabled: () => true });

    s.wiring.env.bookUnreadable();
    await settle();

    expect(readPendingPage).not.toHaveBeenCalled();
  });

  it("reads again after the private stream dropped, because messages were missed", async () => {
    const readPendingPage = vi.fn(async () => []);
    const s = setup({ readPendingPage });
    await vi.waitFor(() => expect(readPendingPage).toHaveBeenCalledTimes(1));

    for (const gap of s.gapListeners) gap();

    await vi.waitFor(() => expect(readPendingPage).toHaveBeenCalledTimes(2));
  });

  it("reads again at once when a gap fell into the read that was running", async () => {
    let release: (orders: never[]) => void = () => undefined;
    const readPendingPage = vi
      .fn<(skip: number) => Promise<never[]>>()
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
      .mockResolvedValue([]);
    const onBookCurrent = vi.fn();
    const s = setup({ readPendingPage, onBookCurrent });
    await vi.waitFor(() => expect(readPendingPage).toHaveBeenCalledTimes(1));

    for (const gap of s.gapListeners) gap();
    release([]);

    await vi.waitFor(() => expect(onBookCurrent).toHaveBeenCalledTimes(1));
    expect(readPendingPage).toHaveBeenCalledTimes(2);
  });

  it("retries a failed read when asked again, but not before the back-off", async () => {
    let clock = 0;
    const readPendingPage = vi
      .fn<(skip: number) => Promise<never[]>>()
      .mockRejectedValueOnce(new Error("venue down"))
      .mockResolvedValue([]);
    const s = setup({ readPendingPage, now: () => clock });
    await vi.waitFor(() => expect(readPendingPage).toHaveBeenCalledTimes(1));
    await settle();

    clock = 1000;
    expect(s.wiring.env.bookUnreadable()).toBe(true);
    await settle();
    expect(readPendingPage).toHaveBeenCalledTimes(1);

    clock = 10_000;
    s.wiring.env.bookUnreadable();
    await vi.waitFor(() => expect(s.wiring.env.bookUnreadable()).toBe(false));
    expect(readPendingPage).toHaveBeenCalledTimes(2);
  });

  it("coalesces a burst of gaps into one read", async () => {
    const readPendingPage = vi.fn(async () => []);
    const s = setup({ readPendingPage });
    await vi.waitFor(() => expect(readPendingPage).toHaveBeenCalledTimes(1));

    for (const gap of s.gapListeners) gap();
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const gap of s.gapListeners) gap();

    await vi.waitFor(() => expect(readPendingPage).toHaveBeenCalledTimes(2));
    await settle();
    expect(readPendingPage).toHaveBeenCalledTimes(2);
  });

  it("drops a scheduled read when torn down", async () => {
    const readPendingPage = vi.fn(async () => []);
    const s = setup({ readPendingPage });
    await vi.waitFor(() => expect(s.wiring.env.bookUnreadable()).toBe(false));

    for (const gap of s.gapListeners) gap();
    s.wiring.teardown();
    await new Promise((resolve) => setTimeout(resolve, 350));

    expect(readPendingPage).toHaveBeenCalledTimes(1);
  });

  it("stops listening for gaps when torn down", () => {
    const s = setup();

    s.wiring.teardown();

    expect(s.gapListeners.size).toBe(0);
  });
});

describe("BUG-1037 — a position push that leaves something open is read at once", () => {
  const push = (over: Partial<OMSPositionPushOutcome> = {}): OMSPositionPushOutcome => ({
    symbol: "BTCUSDT",
    changed: true,
    needsRead: true,
    ...over,
  });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  async function current(over: Partial<LiveGridWiringDeps> = {}) {
    const readPositions = vi.fn(async (): Promise<never[]> => []);
    const s = setup({ readPositions, watchedSymbols: () => ["BTCUSDT"], ...over });
    await vi.waitFor(() => expect(s.wiring.env.live?.bookOwed()).toBe(false));
    const announce = (outcome: OMSPositionPushOutcome) => {
      for (const fn of s.pushListeners) fn(outcome);
    };
    return { s, readPositions, announce };
  }

  it("reads the positions once for a burst of pushes", async () => {
    const { readPositions, announce } = await current();
    readPositions.mockClear();

    for (let i = 0; i < 10; i++) announce(push());

    await vi.waitFor(() => expect(readPositions).toHaveBeenCalledTimes(1));
    await wait(400);
    expect(readPositions).toHaveBeenCalledTimes(1);
  });

  it("reads nothing for a push that leaves nothing open, or on a symbol no live grid trades", async () => {
    const { s, readPositions, announce } = await current();
    readPositions.mockClear();

    announce(push({ needsRead: false }));
    announce(push({ symbol: "ETHUSDT" }));

    await wait(400);
    expect(readPositions).not.toHaveBeenCalled();
    expect(s.wiring.env.live?.bookOwed()).toBe(false);
  });

  it("reads again when a position changed while the read ran", async () => {
    const { readPositions, announce } = await current();
    readPositions.mockClear();
    let answer: (rows: never[]) => void = () => undefined;
    readPositions.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    announce(push());
    await vi.waitFor(() => expect(readPositions).toHaveBeenCalledTimes(1));

    announce(push({ needsRead: false }));
    answer([]);

    await vi.waitFor(() => expect(readPositions).toHaveBeenCalledTimes(2));
  });

  it("keeps the book owed while the read lags behind the push, and reads again within seconds", async () => {
    const removeOmsPosition = vi.fn();
    const held: OMSPosition[] = [];
    const { s, readPositions, announce } = await current({ omsPositions: () => held, removeOmsPosition });
    held.push({
      symbol: "BTCUSDT",
      side: "long",
      amount: new Decimal(1),
      entryPrice: new Decimal(0),
      positionId: "pos-1",
      pushedAt: Date.now(),
    } as OMSPosition);
    readPositions.mockClear();

    announce(push());
    await vi.waitFor(() => expect(readPositions).toHaveBeenCalledTimes(1));
    await wait(50);
    expect(s.wiring.env.live?.bookOwed()).toBe(true);
    expect(removeOmsPosition).not.toHaveBeenCalled();

    readPositions.mockResolvedValue([
      { positionId: "pos-1", symbol: "BTCUSDT", side: "LONG", size: "1", entryPrice: "41000" },
    ] as never);
    await vi.waitFor(() => expect(s.wiring.env.live?.bookOwed()).toBe(false), { timeout: 3_500 });
  });

  it("does not take a slow read's old answer for the venue's word on a push", async () => {
    let at = 1_000;
    const held: OMSPosition[] = [];
    const removeOmsPosition = vi.fn();
    const { s, readPositions, announce } = await current({
      now: () => at,
      omsPositions: () => held,
      removeOmsPosition,
    });
    held.push({
      symbol: "BTCUSDT",
      side: "long",
      amount: new Decimal(1),
      entryPrice: new Decimal(0),
      positionId: "pos-1",
      pushedAt: at,
    } as OMSPosition);
    readPositions.mockClear();
    // Asked right after the push, answered much later.
    readPositions.mockImplementationOnce(async () => {
      at += 10_000;
      return [];
    });

    announce(push());

    await vi.waitFor(() => expect(readPositions).toHaveBeenCalledTimes(1));
    await wait(50);
    expect(removeOmsPosition).not.toHaveBeenCalled();
    expect(s.wiring.env.live?.bookOwed()).toBe(true);
  });

  it("does not let earlier refusals delay the read a missing stop waits for", async () => {
    let at = 1_000;
    const resting = {
      orderId: "o-9",
      clientId: "grid:g-1:s2:open",
      symbol: "BTCUSDT",
      side: "BUY",
      amount: "0.01",
      price: "41000",
      filled: "0",
      fee: "0",
      status: "NEW",
    };
    const { s, announce } = await current({
      now: () => at,
      readPendingPage: async () => [resting] as never,
      cancelOrder: async () => {
        throw new Error("refused");
      },
    });
    for (let i = 0; i < 3; i++) {
      s.wiring.env.cancelOrdersOwnedBy("g-1");
      await s.wiring.env.settleCancels?.("g-1");
    }
    at += RECONCILE_RETRY_MS;
    expect(await s.wiring.reconcile()).toBe(false);

    announce(push());

    expect(await s.wiring.reconcile()).toBe(true);
  });

  it("stops listening when torn down", async () => {
    const { s } = await current();

    s.wiring.teardown();

    expect(s.pushListeners.size).toBe(0);
  });
});

describe("FEAT-0879 review #7 — the positions in the book come from the venue's own read", () => {
  it("keeps the book unread while the account's positions cannot be read", async () => {
    const readPositions = vi.fn(async () => {
      throw new Error("venue down");
    });
    const s = setup({ readPositions });
    await vi.waitFor(() => expect(readPositions).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A manual position nobody has seen yet must not read as a free slot.
    expect(s.wiring.env.bookUnreadable()).toBe(true);
  });

  it("syncs nothing when paper switched on while the positions were read (review 2 N12)", async () => {
    // The position read answers from the paper feed once paper is on: synced
    // into the live OMS, it would remove every live position it lacks.
    let paper = false;
    let answer: (rows: never[]) => void = () => undefined;
    const readPositions = vi.fn(() => new Promise<never[]>((resolve) => (answer = resolve)));
    const removeOmsPosition = vi.fn();
    const updateOmsPosition = vi.fn();
    const s = setup({
      paperEnabled: () => paper,
      readPositions,
      updateOmsPosition,
      removeOmsPosition,
      omsPositions: () =>
        [{ symbol: "BTCUSDT", side: "long", amount: new Decimal(1), positionId: "pos-live" }] as unknown as ReturnType<
          LiveGridWiringDeps["omsPositions"]
        >,
    });
    await vi.waitFor(() => expect(readPositions).toHaveBeenCalled());

    paper = true;
    answer([]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(removeOmsPosition).not.toHaveBeenCalled();
    expect(updateOmsPosition).not.toHaveBeenCalled();
    paper = false;
    expect(s.wiring.env.bookUnreadable()).toBe(true);
  });

  it("writes the venue's positions into the OMS and drops the ones it no longer lists", async () => {
    const updateOmsPosition = vi.fn();
    const removeOmsPosition = vi.fn();
    const s = setup({
      readPositions: async () => [
        { positionId: "pos-1", symbol: "BTCUSDT", side: "LONG", size: "0.05", marginMode: "ISOLATION" },
      ],
      omsPositions: () =>
        [{ symbol: "ETHUSDT", side: "short", amount: new Decimal(1) }] as unknown as ReturnType<
          LiveGridWiringDeps["omsPositions"]
        >,
      updateOmsPosition,
      removeOmsPosition,
    });

    await vi.waitFor(() => expect(s.wiring.env.bookUnreadable()).toBe(false));
    expect(updateOmsPosition.mock.calls.map(([p]) => p.positionId)).toEqual(["pos-1"]);
    expect(removeOmsPosition.mock.calls).toEqual([["ETHUSDT", "short"]]);
  });
});

describe("FEAT-0879 review #6 — the wiring checks a placed stop at the venue", () => {
  it("asks the venue for the TP/SL of the position it put the stop on", async () => {
    let clock = 1000;
    const placePositionStop = vi.fn(async () => ({ kind: "sent" as const }));
    // A bracket: only the position's size tells that it covers the position (BUG-1040).
    const readPositionTpSl = vi.fn(async () => [
      { positionId: "pos-1", slPrice: "38000", slQty: "0.01", tpPrice: "46000", tpStopType: "MARK_PRICE", tpQty: "0.01" },
    ]);
    const readPositions = vi.fn(async () => [] as never[]);
    const stopped = grid({
      stop_out: [
        {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "lt",
          right: { kind: "constant", value: "38000" },
          timeframe: "1h",
        },
      ],
    } as never);
    const s = setup({
      base: {
        paperEnabled: () => false,
        bookUnreadable: () => false,
        now: () => clock,
        fills: () => [],
        markPrice: () => null,
      } as unknown as GridRuntimeEnvironment,
      grids: () => [stopped],
      omsPositions: () =>
        [
          {
            symbol: "BTCUSDT",
            side: "long",
            amount: new Decimal("0.01"),
            entryPrice: new Decimal(41000),
            leverage: new Decimal(5),
            unrealizedPnl: new Decimal(0),
            marginMode: "isolated",
            positionId: "pos-1",
          },
        ] as never,
      placePositionStop,
      readPositionTpSl,
      readPositions,
    });
    await vi.waitFor(() => expect(s.wiring.env.bookUnreadable()).toBe(false));

    s.wiring.env.fills();
    await vi.waitFor(() => expect(placePositionStop).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    clock += 60_000;
    readPositions.mockClear();
    s.wiring.env.fills();

    await vi.waitFor(() => expect(readPositionTpSl).toHaveBeenCalledWith("BTCUSDT", "pos-1"));
    await vi.waitFor(() => expect(readPositions).toHaveBeenCalled());
  });

  it("tells whose plan a bracket is by the position's size (BUG-1040)", async () => {
    const bracket = { positionId: "pos-1", slPrice: "38000", slQty: "0.01", tpPrice: "46000", tpStopType: "MARK_PRICE", tpQty: "0.01" };
    const read = (rows: unknown[], positions: unknown[]) => {
      const readPositions = vi.fn(async () => positions as never);
      return { readPositions, plan: readVenueStops({ readPositionTpSl: async () => rows, readPositions }, "BTCUSDT", "pos-1") };
    };

    const whole = await read([bracket], [{ positionId: "pos-1", size: "0.01" }]).plan;
    expect(whole).toMatchObject({ stop: { price: new Decimal(38000) }, partialStops: [] });
    await expect(read([bracket], []).plan).rejects.toThrow("tradeErrors.tpSlScopeUnclear");

    const plain = read([{ positionId: "pos-1", slPrice: "38000" }], []);
    expect((await plain.plan).stop?.price).toEqual(new Decimal(38000));
    expect(plain.readPositions).not.toHaveBeenCalled();
  });
});


describe("FEAT-0879 review #5 — the wiring reads a vanished position's trades", () => {
  it("books the venue's own close and asks the runtime to stop the grid", async () => {
    const held = [
      {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.01"),
        entryPrice: new Decimal(41000),
        leverage: new Decimal(5),
        unrealizedPnl: new Decimal(0),
        marginMode: "isolated",
        positionId: "pos-1",
      },
    ];
    const readTrades = vi.fn(async () => ({
      data: [
        { tradeId: "t-2", orderId: "o-stop", qty: "0.01", price: "38000", side: "SELL", fee: "0.19", ctime: 9000 },
        {
          tradeId: "t-1",
          orderId: "o-1",
          clientId: "grid:g-1:s0:open",
          qty: "0.01",
          price: "41000",
          side: "BUY",
          fee: "0.2",
          ctime: 5000,
        },
      ],
    }));
    const onExternalExit = vi.fn();
    const addEntry = vi.fn(() => true);
    const s = setup({
      base: { paperEnabled: () => false, bookUnreadable: () => false, now: () => 1000, fills: () => [] } as never,
      omsPositions: () => held as never,
      readTrades,
      onExternalExit,
      journal: { addEntry, has: () => false, persist: () => true },
    });
    await vi.waitFor(() => expect(s.wiring.env.bookUnreadable()).toBe(false));
    s.wiring.env.fills();

    held.splice(0);
    s.wiring.env.fills();

    await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledWith("g-1"));
    expect(readTrades).toHaveBeenCalledWith({ positionId: "pos-1" });
    expect(addEntry).toHaveBeenCalledWith(expect.objectContaining({ id: "live:exit:pos-1", status: "Lost" }));
  });
});

describe("FEAT-0879 review 2 N10/N11 — trades read without their side, page by page", () => {
  it("recognises the venue's own close from reduce-only trades that name no side", async () => {
    const held = [
      {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.01"),
        entryPrice: new Decimal(41000),
        leverage: new Decimal(5),
        unrealizedPnl: new Decimal(0),
        marginMode: "isolated",
        positionId: "pos-1",
      },
    ];
    // The venue's documented example: `type`, no `side`.
    const readTrades = vi.fn(async (_filter: { skip?: number }) => ({
      data: [
        { tradeId: "t-2", orderId: "o-stop", qty: "0.01", price: "38000", type: "MARKET", reduceOnly: true, fee: "0.19", ctime: 9000 },
        { tradeId: "t-1", orderId: "o-1", clientId: "grid:g-1:s0:open", qty: "0.01", price: "41000", type: "LIMIT", fee: "0.2", ctime: 5000 },
      ],
    }));
    const onExternalExit = vi.fn();
    const s = setup({
      base: { paperEnabled: () => false, bookUnreadable: () => false, now: () => 1000, fills: () => [] } as never,
      omsPositions: () => held as never,
      readTrades,
      onExternalExit,
    });
    await vi.waitFor(() => expect(s.wiring.env.bookUnreadable()).toBe(false));
    s.wiring.env.fills();

    held.splice(0);
    s.wiring.env.fills();

    await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledWith("g-1"));
    expect(readTrades.mock.calls.map(([filter]) => filter.skip)).toEqual([undefined]);
  });
});

describe("FEAT-0879 review 3 R1 — the venue drives the runtime", () => {
  const omsOrder = (over: Record<string, unknown> = {}) =>
    ({
      id: "o-1",
      clientOrderId: "grid:g-1:s0:open",
      symbol: "BTCUSDT",
      side: "buy",
      type: "limit",
      status: "filled",
      price: new Decimal(41000),
      amount: new Decimal("0.01"),
      filledAmount: new Decimal("0.01"),
      timestamp: 1,
      ...over,
    }) as unknown as OMSOrder;

  it("tells the runtime when a grid order fills, after the book has it", async () => {
    const seen: number[] = [];
    let wiring: ReturnType<typeof setup>["wiring"] | undefined;
    const s = setup({
      onOrderActivity: () => {
        seen.push(wiring?.env.fills().length ?? -1);
      },
    });
    wiring = s.wiring;
    await s.wiring.reconcile();

    s.listeners.forEach((fn) => fn(omsOrder()));

    expect(seen).toEqual([1]);
  });

  it("stays quiet for the echo of a resting order, its own placements included", async () => {
    const onOrderActivity = vi.fn();
    const s = setup({ onOrderActivity });
    await s.wiring.reconcile();

    s.listeners.forEach((fn) => fn(omsOrder({ status: "pending", filledAmount: new Decimal(0) })));

    expect(onOrderActivity).not.toHaveBeenCalled();
  });

  it("reads the venue again at once when an order without a grid moves, e.g. its stop (R8)", async () => {
    const onBookCurrent = vi.fn();
    const readPendingPage = vi.fn(async () => []);
    const s = setup({ onBookCurrent, readPendingPage });
    await s.wiring.reconcile();
    onBookCurrent.mockClear();

    s.listeners.forEach((fn) => fn(omsOrder({ id: "v-1", clientOrderId: undefined })));

    await vi.waitFor(() => expect(onBookCurrent).toHaveBeenCalledTimes(1));
    expect(readPendingPage).toHaveBeenCalledTimes(2);
  });

  it("drops the funding notes of ended runs on every beat, with nothing running (FEAT-0904)", async () => {
    vi.useFakeTimers();
    try {
      const { wiring, records } = setup();
      records["g-1"] = { status: "closed", liveAccountId: "acc-1" };
      const forget = vi.fn();
      wiring.env.forgetDroppedFunding = forget;
      await vi.advanceTimersByTimeAsync(LIVE_GRID_BEAT_MS);

      expect(forget).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles the funding of ended runs on a beat with nothing running (FEAT-0904)", async () => {
    vi.useFakeTimers();
    try {
      const { wiring, records } = setup();
      records["g-1"] = { status: "closed", liveAccountId: "acc-1" };
      const settle = vi.fn();
      wiring.env.settleEndedFunding = settle;
      await vi.advanceTimersByTimeAsync(LIVE_GRID_BEAT_MS);

      expect(settle).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("feeds the live price to the symbols a grid waits on, on every beat", async () => {
    vi.useFakeTimers();
    try {
      const onPrice = vi.fn();
      const s = setup({
        watchedSymbols: () => ["BTCUSDT", "ETHUSDT"],
        lastPrice: (symbol) => (symbol === "BTCUSDT" ? new Decimal(41500) : null),
        onPrice,
      });

      await vi.advanceTimersByTimeAsync(LIVE_GRID_BEAT_MS);

      expect(onPrice.mock.calls.map(([symbol, price]) => [symbol, price.toString()])).toEqual([["BTCUSDT", "41500"]]);
      onPrice.mockClear();
      s.wiring.teardown();
      await vi.advanceTimersByTimeAsync(LIVE_GRID_BEAT_MS * 3);
      expect(onPrice).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("places the venue stop for a position that arrives after its fill, without another event", async () => {
    vi.useFakeTimers();
    try {
      const held: unknown[] = [];
      const placePositionStop = vi.fn(async () => ({ kind: "sent" as const }));
      const s = setup({
        omsPositions: () => held as never,
        readPositions: async () => [],
        placePositionStop,
        rangeStops: () => ({ stop: new Decimal(38000) }),
      });
      await vi.advanceTimersByTimeAsync(0);
      s.listeners.forEach((fn) => fn(omsOrder()));
      held.push({
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.01"),
        entryPrice: new Decimal(41000),
        leverage: new Decimal(5),
        unrealizedPnl: new Decimal(0),
        marginMode: "isolated",
        positionId: "pos-1",
      });

      await vi.advanceTimersByTimeAsync(LIVE_GRID_BEAT_MS);

      expect(placePositionStop).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("FEAT-0879 review 3 R6/R10 — when the venue is read at all", () => {
  it("reads nothing while an account of another venue is active", async () => {
    const readPositions = vi.fn(async () => []);
    const readPendingPage = vi.fn(async () => []);
    const removeOmsPosition = vi.fn();
    const s = setup({
      activeAccount: () => ({ id: "acc-1", exchange: "bitget" }),
      readPositions,
      readPendingPage,
      removeOmsPosition,
    });

    expect(await s.wiring.reconcile()).toBe(false);
    expect(readPositions).not.toHaveBeenCalled();
    expect(readPendingPage).not.toHaveBeenCalled();
    expect(removeOmsPosition).not.toHaveBeenCalled();
  });

  it("reads nothing for a trader without live grids", async () => {
    const readPendingPage = vi.fn(async () => []);
    const s = setup({
      limits: () => ({ ...readyLimits(), enabled: false }),
      grids: () => [],
      readPendingPage,
    });

    expect(await s.wiring.reconcile()).toBe(false);
    expect(readPendingPage).not.toHaveBeenCalled();
  });

  it("waits longer after each refused cancel before it reads again", async () => {
    let at = 1_000;
    const resting = {
      orderId: "o-9",
      clientId: "grid:g-1:s2:open",
      symbol: "BTCUSDT",
      side: "BUY",
      amount: "0.01",
      price: "41000",
      filled: "0",
      fee: "0",
      status: "NEW",
    };
    const readPendingPage = vi.fn(async () => [resting] as never);
    const s = setup({
      now: () => at,
      readPendingPage,
      cancelOrder: async () => {
        throw new Error("refused");
      },
    });
    await s.wiring.reconcile();
    s.wiring.env.cancelOrdersOwnedBy("g-1");
    await s.wiring.env.settleCancels?.("g-1");

    expect(await s.wiring.reconcile()).toBe(false);
    at += RECONCILE_RETRY_MS;
    expect(await s.wiring.reconcile()).toBe(true);
    expect(readPendingPage).toHaveBeenCalledTimes(2);

    // A second refusal in a row waits twice as long.
    s.wiring.env.cancelOrdersOwnedBy("g-1");
    await s.wiring.env.settleCancels?.("g-1");
    at += RECONCILE_RETRY_MS;
    expect(await s.wiring.reconcile()).toBe(false);
    at += RECONCILE_RETRY_MS;
    expect(await s.wiring.reconcile()).toBe(true);
  });
});

describe("FEAT-0879 review 3 R7 — each live opening carries a fresh read of its symbol", () => {
  const opening = {
    symbol: "BTCUSDT",
    gridSide: "long" as const,
    leg: "open" as const,
    price: new Decimal(40000),
    qty: new Decimal("0.01"),
    clientId: "grid:g-1:s0:open",
    attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
  };
  async function ready(over: Partial<LiveGridWiringDeps> = {}) {
    let at = 1_000_000;
    const place = vi.fn(async (_params: unknown) => ({ clientId: "c", result: { orderId: "o-1" } }));
    const read = vi.fn(async () => ({ leverage: new Decimal(5), marginMode: "ISOLATION" }));
    const s = setup({
      base: { paperEnabled: () => false, bookUnreadable: () => false, now: () => at, placeGridOrder: place } as never,
      now: () => at,
      readLeverageMarginMode: read,
      ...over,
    });
    await s.wiring.reconcile();
    return { s, place, read, advance: (ms: number) => (at += ms), at: () => at };
  }

  it("dates the opening by the read, reuses it briefly and reads again once it has aged", async () => {
    const r = await ready();

    await r.s.wiring.env.placeGridOrder(opening);
    expect(r.place.mock.calls[0][0]).toMatchObject({ accountStateAt: r.at() });
    r.advance(10_000);
    await r.s.wiring.env.placeGridOrder({ ...opening, clientId: "grid:g-1:s1:open" });
    expect(r.read).toHaveBeenCalledTimes(1);
    r.advance(61_000);
    await r.s.wiring.env.placeGridOrder({ ...opening, clientId: "grid:g-1:s2:open" });

    expect(r.read).toHaveBeenCalledTimes(2);
    expect(r.place.mock.calls[2][0]).toMatchObject({ accountStateAt: r.at() });
  });

  it("opens nothing once the account's leverage no longer matches the grid's", async () => {
    const r = await ready({ readLeverageMarginMode: async () => ({ leverage: new Decimal(20), marginMode: "ISOLATION" }) });

    await expect(r.s.wiring.env.placeGridOrder(opening)).rejects.toThrow("live-leverage-mismatch");
    expect(r.place).not.toHaveBeenCalled();
  });
});

describe("BUG-1057 — a live grid trusts no old position mode", () => {
  const opening = {
    symbol: "BTCUSDT",
    gridSide: "long" as const,
    leg: "open" as const,
    price: new Decimal(40000),
    qty: new Decimal("0.01"),
    clientId: "grid:g-1:s0:open",
    attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
  };
  /** A wiring over a remembered mode that a new read may or may not replace. */
  async function remembering(ageMs: number | undefined, over: Partial<LiveGridWiringDeps> = {}) {
    let reading = {
      mode: "HEDGE" as string,
      at: ageMs === undefined ? undefined : Date.now() - ageMs,
    };
    const refresh = vi.fn(async () => undefined as void);
    const place = vi.fn(async (_params: unknown) => ({ clientId: "c", result: { orderId: "o-1" } }));
    const s = setup({
      base: { paperEnabled: () => false, bookUnreadable: () => false, now: () => Date.now(), placeGridOrder: place } as never,
      positionMode: () => reading,
      refreshPositionMode: refresh,
      ...over,
    });
    await s.wiring.reconcile();
    const reread = (mode: string) =>
      refresh.mockImplementation(async () => {
        reading = { mode, at: Date.now() };
      });
    return { s, refresh, place, reread, at: () => reading.at };
  }
  // A start and a resume both ask `venueSettings`; an opening asks on its own.
  const outdated: Array<[string, number | undefined]> = [
    ["older than a minute", 61_000],
    ["from an earlier account session", undefined],
    ["stamped ahead of the clock", -5_000],
  ];

  it.each(outdated)("starts and resumes nothing on a mode %s that cannot be read again", async (_label, age) => {
    const r = await remembering(age);

    expect(await r.s.wiring.env.live?.venueSettings("BTCUSDT", "acc-1")).toBeNull();
    expect(r.refresh).toHaveBeenCalledTimes(1);
  });

  it.each(outdated)("sends no opening on a mode %s that cannot be read again", async (_label, age) => {
    const r = await remembering(age);
    r.refresh.mockRejectedValue(new Error("offline"));

    await expect(r.s.wiring.env.placeGridOrder(opening)).rejects.toThrow("live-venue-settings-unknown");
    expect(r.refresh).toHaveBeenCalledTimes(1);
    expect(r.place).not.toHaveBeenCalled();
  });

  it("goes on with the mode read again", async () => {
    const r = await remembering(61_000);
    r.reread("HEDGE");

    expect(await r.s.wiring.env.live?.venueSettings("BTCUSDT", "acc-1")).toMatchObject({ positionMode: "HEDGE" });
    await r.s.wiring.env.placeGridOrder(opening);

    expect(r.refresh).toHaveBeenCalledTimes(1);
    expect(r.place).toHaveBeenCalledTimes(1);
  });

  it("sends no opening once the account turns out to be one-way", async () => {
    const r = await remembering(61_000);
    r.reread("ONE_WAY");

    await expect(r.s.wiring.env.placeGridOrder(opening)).rejects.toThrow("live-hedge-mode-required");
    expect(r.place).not.toHaveBeenCalled();
  });

  it("checks the mode against reused leverage and margin mode as well", async () => {
    let reading = { mode: "HEDGE", at: Date.now() };
    const r = await remembering(0, { positionMode: () => reading });
    await r.s.wiring.env.placeGridOrder(opening);

    reading = { mode: "ONE_WAY", at: Date.now() };

    await expect(r.s.wiring.env.placeGridOrder({ ...opening, clientId: "grid:g-1:s1:open" })).rejects.toThrow(
      "live-hedge-mode-required",
    );
    expect(r.place).toHaveBeenCalledTimes(1);
  });

  it("never dates an opening newer than the position mode", async () => {
    const r = await remembering(45_000);

    await r.s.wiring.env.placeGridOrder(opening);

    expect(r.refresh).not.toHaveBeenCalled();
    expect(r.place.mock.calls[0][0]).toMatchObject({ accountStateAt: r.at() });
  });

  it("reads a mode that cannot be read once per pass, and again later", async () => {
    let clock = Date.now();
    const r = await remembering(61_000, { now: () => clock });

    for (const slot of [0, 1, 2]) {
      await expect(r.s.wiring.env.placeGridOrder({ ...opening, clientId: `grid:g-1:s${slot}:open` })).rejects.toThrow(
        "live-venue-settings-unknown",
      );
    }
    expect(r.refresh).toHaveBeenCalledTimes(1);

    // A press of "Run live" is not held back by it.
    await r.s.wiring.env.live?.venueSettings("BTCUSDT", "acc-1");
    expect(r.refresh).toHaveBeenCalledTimes(2);

    clock += POSITION_MODE_RETRY_MS;
    r.reread("HEDGE");
    await r.s.wiring.env.placeGridOrder(opening);
    expect(r.refresh).toHaveBeenCalledTimes(3);
    expect(r.place).toHaveBeenCalledTimes(1);
  });

  it("lets a fresh mode through although the last read failed", async () => {
    let reading = { mode: "HEDGE", at: Date.now() - 61_000 };
    const r = await remembering(61_000, { positionMode: () => reading });
    await expect(r.s.wiring.env.placeGridOrder(opening)).rejects.toThrow("live-venue-settings-unknown");

    reading = { mode: "HEDGE", at: Date.now() };
    await r.s.wiring.env.placeGridOrder(opening);

    expect(r.place).toHaveBeenCalledTimes(1);
  });

  it("shares one read between callers", async () => {
    let release = () => {};
    const r = await remembering(61_000);
    r.refresh.mockImplementation(() => new Promise<void>((done) => (release = done)));

    const first = r.s.wiring.env.live?.venueSettings("BTCUSDT", "acc-1");
    const second = r.s.wiring.env.live?.venueSettings("ETHUSDT", "acc-1");
    release();

    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(r.refresh).toHaveBeenCalledTimes(1);
  });

  it("sends no opening when the account changes while the settings are read", async () => {
    let account = "acc-1";
    const r = await remembering(0, {
      activeAccount: () => ({ id: account, exchange: "bitunix" }),
      readLeverageMarginMode: async () => {
        account = "acc-2";
        return { leverage: new Decimal(5), marginMode: "ISOLATION" };
      },
    });

    await expect(r.s.wiring.env.placeGridOrder(opening)).rejects.toThrow("account_unavailable");
    expect(r.place).not.toHaveBeenCalled();
  });

  it("does not hold up a close", async () => {
    const r = await remembering(61_000);

    await r.s.wiring.env.placeGridOrder({ ...opening, leg: "close" as never, clientId: "grid:g-1:s0:close" });

    expect(r.refresh).not.toHaveBeenCalled();
    expect(r.place).toHaveBeenCalledTimes(1);
  });
});

describe("FEAT-0879 review 3 R11 — a tab lock granted after the mount", () => {
  it("reads the book on a later beat, with no grid running yet", async () => {
    vi.useFakeTimers();
    try {
      let held = false;
      const readPendingPage = vi.fn(async () => []);
      const s = setup({ grids: () => [], readPendingPage, tabLock: { held: () => held, release: () => undefined } });
      await vi.advanceTimersByTimeAsync(0);
      expect(readPendingPage).not.toHaveBeenCalled();

      held = true;
      await vi.advanceTimersByTimeAsync(LIVE_GRID_BEAT_MS);

      expect(readPendingPage).toHaveBeenCalledTimes(1);
      expect(s.wiring.env.bookUnreadable()).toBe(false);
      s.wiring.teardown();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("FEAT-0879 review 3 R14 — a resume does not take over a manual position", () => {
  const held = [
    {
      symbol: "BTCUSDT",
      side: "long",
      amount: new Decimal("0.01"),
      entryPrice: new Decimal(41000),
      leverage: new Decimal(5),
      unrealizedPnl: new Decimal(0),
      marginMode: "isolated",
      positionId: "pos-1",
    },
  ];

  it("refuses a position on the slot the grid opened nothing of", async () => {
    const s = setup({ omsPositions: () => held as never });
    await s.wiring.reconcile();

    expect(s.wiring.env.live?.slotConflict(grid(), { includePositions: false })).toEqual({ reason: "manual-position" });
  });

  it("resumes over the position its own openings hold", async () => {
    const s = setup({
      omsPositions: () => held as never,
      openings: { read: () => ({ "g-1:0": { direction: "long", price: "41000", qty: "0.01", at: 1 } }), write: () => undefined },
    });
    await s.wiring.reconcile();

    expect(s.wiring.env.live?.slotConflict(grid(), { includePositions: false })).toBeNull();
  });

  it("refuses again once every opening of that side has closed", async () => {
    const s = setup({
      omsPositions: () => held as never,
      openings: { read: () => ({ "g-1:0": { direction: "long", price: "41000", qty: "0.01", at: 1, closed: true } }), write: () => undefined },
    });
    await s.wiring.reconcile();

    expect(s.wiring.env.live?.slotConflict(grid(), { includePositions: false })).toEqual({ reason: "manual-position" });
  });
});

describe("FEAT-0879 — a side a live grid holds takes no manual add", () => {
  const manualOpen = (side: "BUY" | "SELL", symbol = "BTCUSDT") =>
    ({
      kind: "open",
      endpoint: "/api/orders",
      payload: { symbol, side },
      displayed: { provider: "bitunix", accountFingerprint: "fp", paperMode: false, accountId: "acc-1", symbol, side },
    }) as OrderIntent;
  const running = (status: "active" | "paused" | "stopping" | "stopped") => ({
    grids: () => [grid({ id: "g-1" })],
    records: () => ({ "g-1": { status, openSlots: [], liveAccountId: "acc-1" } }),
  });

  it("holds the grid's side while it runs, and only that side and symbol", () => {
    for (const status of ["active", "paused", "stopping"] as const) {
      const held = setup(running(status)).holds[0]!;

      expect(held(manualOpen("BUY"))).toBe(true);
      expect(held(manualOpen("SELL"))).toBe(false);
      expect(held(manualOpen("BUY", "ETHUSDT"))).toBe(false);
    }
    expect(setup(running("stopped")).holds[0]!(manualOpen("BUY"))).toBe(false);
  });

  it("holds it in a tab that does not own the runtime too", () => {
    const s = setup({ ...running("active"), tabLock: { held: () => false, release: () => undefined } as never });

    expect(s.holds[0]!(manualOpen("BUY"))).toBe(true);
  });

  it("holds everything while the grids cannot be read: unread is not free", () => {
    const s = setup({
      records: () => {
        throw new Error("corrupt");
      },
    });

    expect(s.holds[0]!(manualOpen("BUY"))).toBe(true);
  });

  it("lets go at teardown", () => {
    const s = setup();

    s.wiring.teardown();

    expect(s.holds.at(-1)).toBeNull();
  });
});

describe("FEAT-0879 — a withdrawal never goes out under another account", () => {
  it("sends no further cancel once the executing account changed, and counts the rest", async () => {
    let account = "acc-1";
    const sent: string[] = [];
    const resting = (n: number) => ({
      orderId: `o-${n}`,
      clientId: `grid:g-1:s${n}:open`,
      symbol: "BTCUSDT",
      side: "BUY",
      amount: "0.01",
      price: "41000",
      filled: "0",
      fee: "0",
      status: "NEW",
    });
    const s = setup({
      activeAccount: () => ({ id: account, exchange: "bitunix" }),
      readPendingPage: async () => [resting(1), resting(2)] as never,
      cancelOrder: async (_symbol, orderId) => {
        sent.push(orderId);
        account = "acc-2";
      },
    });
    await s.wiring.reconcile();

    s.wiring.env.cancelOrdersOwnedBy("g-1");

    expect(await s.wiring.env.settleCancels?.("g-1")).toMatchObject({ failed: 1 });
    expect(sent).toEqual(["o-1"]);
  });

  it("names the active account only in a tab that does not trade it", () => {
    const owner = setup();
    const other = setup({ tabLock: { held: () => false, release: () => undefined } as never });
    const paper = setup({
      paperEnabled: () => true,
      tabLock: { held: () => false, release: () => undefined } as never,
    });

    expect(owner.wiring.env.live?.accountTradedElsewhere?.()).toBeUndefined();
    expect(other.wiring.env.live?.accountTradedElsewhere?.()).toBe("acc-1");
    expect(paper.wiring.env.live?.accountTradedElsewhere?.()).toBeUndefined();
  });
});

describe("BUG-0883 — the trader settles an order the venue forgot", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  function forgotten(over: Partial<LiveGridWiringDeps> = {}) {
    const pending = {
      orderId: "o-1",
      clientId: "grid:g-1:s0:open",
      symbol: "BTCUSDT",
      side: "BUY",
      amount: "0.01",
      price: "41000",
      filled: "0",
      fee: "0",
      status: "NEW",
    };
    const readPendingPage = vi.fn(async () => [] as never[]).mockResolvedValueOnce([pending] as never);
    const s = setup({
      readPendingPage,
      readOrderDetail: async () => {
        throw new Error("order not found");
      },
      ...over,
    });
    const dropStream = () => {
      for (const gap of s.gapListeners) gap();
    };
    return { s, readPendingPage, dropStream };
  }

  it("publishes the halting order and settles it on the trader's word", async () => {
    const f = forgotten();
    await vi.waitFor(() => expect(f.readPendingPage).toHaveBeenCalledTimes(1));
    await flush();
    f.dropStream();

    await vi.waitFor(() =>
      expect(unsettledGridOrders()).toEqual([
        { orderId: "o-1", gridId: "g-1", symbol: "BTCUSDT", leg: "open", qty: "0.01" },
      ]),
    );

    expect(await settleGridOrder("o-1")).toBe(true);
    expect(unsettledGridOrders()).toEqual([]);
    f.s.wiring.teardown();
  });

  it("offers and settles nothing for a grid bound to another account", async () => {
    let active = "acc-1";
    const f = forgotten({ activeAccount: () => ({ id: active, exchange: "bitunix" }) });
    await vi.waitFor(() => expect(f.readPendingPage).toHaveBeenCalledTimes(1));
    await flush();
    active = "acc-2";
    f.dropStream();
    await vi.waitFor(() => expect(f.readPendingPage.mock.calls.length).toBeGreaterThan(1));
    await flush();

    expect(unsettledGridOrders()).toEqual([]);
    expect(await settleGridOrder("o-1")).toBe(false);
    f.s.wiring.teardown();
  });

  it("withdraws the list and the way to settle on teardown", async () => {
    const f = forgotten();
    await vi.waitFor(() => expect(f.readPendingPage).toHaveBeenCalledTimes(1));
    await flush();
    f.dropStream();
    await vi.waitFor(() => expect(unsettledGridOrders()).toHaveLength(1));

    f.s.wiring.teardown();

    expect(unsettledGridOrders()).toEqual([]);
    expect(await settleGridOrder("o-1")).toBe(false);
  });
});

describe("BUG-0883 — an order whose grid names no account", () => {
  it.each([
    ["has no binding", { status: "active" as const }],
    ["has no record", undefined],
  ])("is still offered to the account that cached it when the grid %s", async (_case, record) => {
    const readPendingPage = vi.fn(async () => [] as never[]).mockResolvedValueOnce([
      { orderId: "o-n", clientId: "grid:g-1:s0:open", symbol: "BTCUSDT", side: "BUY", amount: "0.01", price: "41000", filled: "0", fee: "0", status: "NEW" },
    ] as never);
    const s = setup({
      readPendingPage,
      readOrderDetail: async () => {
        throw new Error("order not found");
      },
    });
    await vi.waitFor(() => expect(readPendingPage).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (record === undefined) delete s.records["g-1"];
    else s.records["g-1"] = record;

    for (const gap of s.gapListeners) gap();
    await s.wiring.reconcile(true);

    await vi.waitFor(() => expect(unsettledGridOrders().map((o) => o.orderId)).toEqual(["o-n"]));
    s.wiring.teardown();
  });
});

describe("BUG-0884 — the live book belongs to the account that executes", () => {
  const resting = {
    orderId: "o-a",
    clientId: "grid:g-1:s0:close",
    symbol: "BTCUSDT",
    side: "SELL",
    amount: "0.01",
    price: "43000",
    filled: "0",
    fee: "0",
    status: "NEW",
  };

  function twoAccounts() {
    let active = "acc-1";
    const venue = { pendingA: [resting] as unknown[] };
    const readOrderDetail = vi.fn(async () => {
      // Another account's keys know nothing about this order.
      if (active !== "acc-1") throw new Error("order not found");
      return { ...resting, filled: "0.01", avgPrice: "43000", status: "FILLED" } as never;
    });
    const s = setup({
      activeAccount: () => ({ id: active, exchange: "bitunix" }),
      readPendingPage: async () => (active === "acc-1" ? venue.pendingA : []) as never[],
      readOrderDetail,
    });
    const read = async () => {
      for (const gap of s.gapListeners) gap();
      return s.wiring.reconcile(true);
    };
    return {
      s,
      venue,
      readOrderDetail,
      read,
      switchTo: (id: string) => {
        active = id;
      },
    };
  }

  it("reads the second account without asking for the first one's orders", async () => {
    const t = twoAccounts();
    await vi.waitFor(async () => expect(await t.read()).toBe(true));

    t.switchTo("acc-2");

    await vi.waitFor(async () => expect(await t.read()).toBe(true));
    expect(t.readOrderDetail).not.toHaveBeenCalled();
    t.s.wiring.teardown();
  });

  it("still books a fill that happened while the other account executed", async () => {
    const t = twoAccounts();
    await vi.waitFor(async () => expect(await t.read()).toBe(true));
    t.switchTo("acc-2");
    await vi.waitFor(async () => expect(await t.read()).toBe(true));

    t.venue.pendingA = [];
    t.switchTo("acc-1");

    await vi.waitFor(async () => expect(await t.read()).toBe(true));
    expect(t.readOrderDetail).toHaveBeenCalledWith("o-a");
    t.s.wiring.teardown();
  });
});

describe("BUG-0884 — an account session, a settlement and another venue", () => {
  const resting = {
    orderId: "o-1",
    clientId: "grid:g-1:s0:open",
    symbol: "BTCUSDT",
    side: "BUY",
    amount: "0.01",
    price: "41000",
    filled: "0",
    fee: "0",
    status: "NEW",
  };

  it("does not report an order settled when the account switched under the settlement", async () => {
    let active = "acc-1";
    const readPendingPage = vi.fn(async () => [] as never[]).mockResolvedValueOnce([resting] as never);
    const s = setup({
      activeAccount: () => ({ id: active, exchange: "bitunix" }),
      readPendingPage,
      readOrderDetail: async () => {
        throw new Error("order not found");
      },
      readTrades: async () => {
        active = "acc-2";
        return { data: [] };
      },
    });
    await vi.waitFor(() => expect(readPendingPage).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const gap of s.gapListeners) gap();
    await s.wiring.reconcile(true);
    expect(unsettledGridOrders()).toHaveLength(1);

    expect(await settleGridOrder("o-1")).toBe(false);
  });

  it("reads again after the account session rotated", async () => {
    let session = 0;
    const readPendingPage = vi.fn(async () => [] as never[]);
    const s = setup({ accountSession: () => session, readPendingPage });
    expect(await s.wiring.reconcile(true)).toBe(true);
    const before = readPendingPage.mock.calls.length;

    session += 1;

    expect(await s.wiring.reconcile(true)).toBe(true);
    expect(readPendingPage.mock.calls.length).toBeGreaterThan(before);
  });

  it("keeps the cache through a visit to another venue", async () => {
    let active = { id: "acc-1", exchange: "bitunix" };
    const readPendingPage = vi.fn(async () => [] as never[]);
    const s = setup({ activeAccount: () => active, readPendingPage });
    expect(await s.wiring.reconcile(true)).toBe(true);
    const before = readPendingPage.mock.calls.length;

    active = { id: "bg-1", exchange: "bitget" };
    s.wiring.env.orders();
    active = { id: "acc-1", exchange: "bitunix" };

    expect(await s.wiring.reconcile(true)).toBe(true);
    expect(readPendingPage.mock.calls.length).toBe(before);
  });
});

describe("BUG-0884 — the back-off belongs to the account session it grew in", () => {
  const resting = {
    orderId: "o-9",
    clientId: "grid:g-1:s2:open",
    symbol: "BTCUSDT",
    side: "BUY",
    amount: "0.01",
    price: "41000",
    filled: "0",
    fee: "0",
    status: "NEW",
  };

  it("reads again at once after a read the switch dropped", async () => {
    let session = 0;
    const readPendingPage = vi
      .fn(async () => [] as never[])
      .mockImplementationOnce(async () => {
        session += 1;
        return [];
      });
    const s = setup({ now: () => 1_000, accountSession: () => session, readPendingPage });
    expect(await s.wiring.reconcile(true)).toBe(false);

    expect(await s.wiring.reconcile()).toBe(true);
  });

  it("starts the new session without the refusals of the old one", async () => {
    let at = 1_000;
    let session = 0;
    const s = setup({
      now: () => at,
      accountSession: () => session,
      readPendingPage: async () => [resting] as never,
      cancelOrder: async () => {
        throw new Error("refused");
      },
    });
    await s.wiring.reconcile();
    const refuse = async () => {
      s.wiring.env.cancelOrdersOwnedBy("g-1");
      await s.wiring.env.settleCancels?.("g-1");
    };
    await refuse();
    at += RECONCILE_RETRY_MS;
    expect(await s.wiring.reconcile()).toBe(true);
    await refuse();

    session += 1;

    expect(await s.wiring.reconcile()).toBe(true);
    await refuse();
    at += RECONCILE_RETRY_MS;
    expect(await s.wiring.reconcile()).toBe(true);
  });
});

describe("BUG-0885 — a fill waiting on the device is journalled without a running grid", () => {
  it("books it on the next beat after a reload", async () => {
    vi.useFakeTimers();
    try {
      let stored: Record<string, unknown> = {};
      const fillMarks = {
        read: () => stored,
        write: (all: unknown) => {
          stored = JSON.parse(JSON.stringify(all));
        },
      };
      createLiveFillBook(fillMarks).apply({
        clientId: "grid:g-1:s0:open",
        orderId: "o-1",
        side: "BUY",
        status: "FILLED",
        filledQty: "0.01",
        avgPrice: "40000",
        at: 1,
        account: "acc-1",
      });
      const addEntry = vi.fn(() => true);
      setup({
        fillMarks,
        records: () => ({}),
        journal: { addEntry, has: () => false, persist: () => true },
      });

      await vi.advanceTimersByTimeAsync(5000);

      expect(addEntry).toHaveBeenCalledTimes(1);
      expect(createLiveFillBook(fillMarks).hasQueued("g-1")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("BUG-0885 — a waiting fill nothing can drain leaves the beat idle", () => {
  it.each([
    ["of a grid that is gone", "grid:g-gone:s0:open", "acc-1"],
    ["of another account", "grid:g-1:s0:open", "acc-2"],
  ])("does not read the book for a fill %s", async (_, clientId, account) => {
    vi.useFakeTimers();
    try {
      let stored: Record<string, unknown> = {};
      const fillMarks = {
        read: () => stored,
        write: (all: unknown) => {
          stored = JSON.parse(JSON.stringify(all));
        },
      };
      createLiveFillBook(fillMarks).apply({
        clientId,
        orderId: "o-1",
        side: "BUY",
        status: "FILLED",
        filledQty: "0.01",
        avgPrice: "40000",
        at: 1,
        account,
      });
      const s = setup({ fillMarks, records: () => ({}) });
      const fills = vi.spyOn(s.wiring.env, "fills");

      await vi.advanceTimersByTimeAsync(5000);

      expect(fills).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("BUG-0887 — a grid with a fill the journal lacks", () => {
  const storedMarks = {
    read: () => JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY) ?? "{}"),
    write: (all: unknown) =>
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY, JSON.stringify(all)),
  };
  const storedJournal = (entries: JournalEntry[]) => ({
    addEntry: (entry: JournalEntry) => {
      entries.push(entry);
      return true;
    },
    has: (id: string) => entries.some((entry) => String(entry.id) === id),
    persist: () => {
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(entries));
      return true;
    },
  });

  beforeEach(() => {
    localStorage.clear();
    createLiveFillBook(storedMarks).apply({
      clientId: "grid:g-1:s0:open",
      orderId: "o-1",
      side: "BUY",
      status: "FILLED",
      filledQty: "0.01",
      avgPrice: "40000",
      at: 1,
      account: "gone",
    });
  });

  it("journals an orphaned grid's waiting fill under its old account, with no account active", () => {
    const entries: JournalEntry[] = [];
    setup({
      activeAccount: () => undefined,
      fillMarks: storedMarks,
      journal: storedJournal(entries),
      records: () => ({ "g-1": { status: "closed", liveAccountId: "gone" } }),
    });
    expect(gridJournalHold("g-1")).toBe("waiting");

    journalOrphanedGridFills("g-1", "gone");

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: "live:o-1:0.01", accountId: "gone", botId: "g-1", isPaper: false });
    // The venue named no fee: estimated at the taker rate, never left out.
    expect(entries[0].fees?.toString()).toBe("0.24");
    expect(gridJournalHold("g-1")).toBeNull();
  });

  it("books a fill observed under another account under the grid's removed one", () => {
    localStorage.clear();
    createLiveFillBook(storedMarks).apply({
      clientId: "grid:g-1:s0:open",
      orderId: "o-2",
      side: "BUY",
      status: "FILLED",
      filledQty: "0.01",
      avgPrice: "40000",
      at: 2,
      account: "other",
    });
    const entries: JournalEntry[] = [];
    setup({
      activeAccount: () => undefined,
      fillMarks: storedMarks,
      journal: storedJournal(entries),
      records: () => ({ "g-1": { status: "closed", liveAccountId: "gone" } }),
    });

    journalOrphanedGridFills("g-1", "gone");

    expect(entries.map((entry) => entry.accountId)).toEqual(["gone"]);
    expect(gridJournalHold("g-1")).toBeNull();
  });

  it("books it on a second try once the journal reaches the device again", () => {
    const entries: JournalEntry[] = [];
    const journal = storedJournal(entries);
    let full = true;
    setup({
      activeAccount: () => undefined,
      fillMarks: storedMarks,
      journal: { ...journal, persist: () => !full && journal.persist() },
      records: () => ({ "g-1": { status: "closed", liveAccountId: "gone" } }),
    });
    journalOrphanedGridFills("g-1", "gone");
    expect(gridJournalHold("g-1")).toBe("waiting");

    full = false;
    journalOrphanedGridFills("g-1", "gone");

    expect(entries).toHaveLength(1);
    expect(gridJournalHold("g-1")).toBeNull();
  });

  it("books it where the browser offers no tab locks at all: no tab could ever hold one", () => {
    const entries: JournalEntry[] = [];
    setup({
      activeAccount: () => undefined,
      fillMarks: storedMarks,
      journal: storedJournal(entries),
      records: () => ({ "g-1": { status: "closed", liveAccountId: "gone" } }),
      tabLock: acquireLiveTabLock(undefined),
    });

    journalOrphanedGridFills("g-1", "gone");

    expect(entries).toHaveLength(1);
    expect(gridJournalHold("g-1")).toBeNull();
  });

  it("writes no journal from a second tab, which would overwrite the first one's", () => {
    const entries: JournalEntry[] = [];
    const s = setup({
      activeAccount: () => undefined,
      fillMarks: storedMarks,
      journal: storedJournal(entries),
      records: () => ({ "g-1": { status: "closed", liveAccountId: "gone" } }),
    });
    s.setTabHeld(false);

    journalOrphanedGridFills("g-1", "gone");

    expect(entries).toHaveLength(0);
    expect(gridJournalHold("g-1")).toBe("waiting");
  });

  it("leaves the fill waiting when the journal does not reach the device", () => {
    const s = setup({
      activeAccount: () => undefined,
      fillMarks: storedMarks,
      journal: { addEntry: () => true, has: () => false, persist: () => false },
      records: () => ({ "g-1": { status: "closed", liveAccountId: "gone" } }),
    });

    journalOrphanedGridFills("g-1", "gone");

    expect(gridJournalHold("g-1")).toBe("waiting");
    s.wiring.teardown();
    expect(gridJournalHold("g-1")).toBe("waiting");
  });
});

describe("BUG-0888 — a grid bound to another account keeps its waiting fills", () => {
  const storedMarks = {
    read: () => JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY) ?? "{}"),
    write: (all: unknown) =>
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY, JSON.stringify(all)),
  };
  const entries: JournalEntry[] = [];
  let full = false;
  const journal = {
    addEntry: (entry: JournalEntry) => {
      entries.push(entry);
      return true;
    },
    has: (id: string) => entries.some((entry) => String(entry.id) === id),
    persist: () => {
      if (!full) localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(entries));
      return !full;
    },
  };
  const rebound = () => {
    const s = setup({
      fillMarks: storedMarks,
      journal,
      records: () => ({ "g-1": { status: "closed", liveAccountId: "acc-0" } }),
    });
    return () => s.wiring.env.releaseReboundFills?.("g-1", "acc-0", "acc-1");
  };

  beforeEach(() => {
    localStorage.clear();
    entries.length = 0;
    full = false;
    createLiveFillBook(storedMarks).apply({
      clientId: "grid:g-1:s0:open",
      orderId: "o-1",
      side: "BUY",
      status: "FILLED",
      filledQty: "0.01",
      avgPrice: "40000",
      at: 1,
      account: "acc-0",
    });
  });

  it("journals them under the account it leaves, never the new one", () => {
    expect(rebound()()).toBe(true);

    expect(entries.map((entry) => entry.accountId)).toEqual(["acc-0"]);
    expect(gridJournalHold("g-1")).toBeNull();
  });

  it("says no while the journal does not reach the device, and yes on a later try", () => {
    const release = rebound();
    full = true;
    expect(release()).toBe(false);
    expect(gridJournalHold("g-1")).toBe("waiting");

    full = false;
    expect(release()).toBe(true);
    expect(entries).toHaveLength(1);
  });
});
