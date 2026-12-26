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

/**
 * FEAT-0819 stage 4 — end-to-end integration suite for the grid bot runtime:
 * placement through OrderGate, counter-order rebalancing, Decimal fees,
 * pause/resume, trend_filter withdraw & rebuild, strict cancel-before-close
 * stop & stop_out, crash recovery from `"stopping"`, reload reconciliation,
 * `(symbol, side)` slot collision / opposite-side independence, paper-only
 * enforcement, and `account_unavailable`.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

vi.mock("../logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../toastService.svelte", () => ({
  toastService: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), add: vi.fn() },
}));

const appFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/appAuth", () => ({
  appFetch: appFetchMock,
  appAuthHeaders: () => ({}),
}));

import { migrateAccounts } from "../../stores/settings/accounts";
vi.mock("../../stores/settings.svelte", async () => {
  const actual = await vi.importActual<typeof import("../../stores/settings.svelte")>(
    "../../stores/settings.svelte",
  );
  return {
    settingsState: {
      ...actual.settingsState,
      apiProvider: "bitunix",
      ...migrateAccounts({
        apiKeys: { bitunix: { key: "paper-test-key", secret: "paper-test-secret" } },
      }),
    },
  };
});

import { ruleSchema } from "../../lib/rules/ruleSchema";
import type { FeedReading } from "../../lib/rules/feedReadings";
import type { Condition, EvaluationCandle, GridDocument } from "../../lib/rules/types";
import { marketState } from "../../stores/market.svelte";
import { settingsState } from "../../stores/settings.svelte";
import { paperState } from "../../stores/paperTrading.svelte";
import { tradeState } from "../../stores/trade.svelte";
import { botsState } from "../../stores/botsState.svelte";
import type { PaperPosition } from "../../stores/paperTrading.svelte";
import {
  botOrderEnvironment,
  gridRuntimeEnvironment,
  syncGridMarketSubscriptions,
} from "../../stores/alerts.svelte";
import { omsService } from "../omsService";
import { registerConfirmationCheck, registerKillSwitch, registerRiskLimitCheck } from "../orderGate";
import { paperExchange } from "../paperExchange";
import { paperTradingService } from "../paperTradingService";
import { tradeService } from "../tradeService";
import { externalFeedStore } from "./externalFeedStore";
import { RuleEvaluationLoop } from "./ruleEvaluationLoop";
import { isGridEntryRefused, isGridSlotReservedForOther, setGridBookChangeListener } from "./gridBookBus";
import {
  combineAccountSnapshots,
  defaultAccountSnapshot,
  gridRuntime,
  gridSlotCloseClientId,
  gridSlotOpenClientId,
  type GridRuntimeEnvironment,
} from "./gridRuntime";
import { deriveGridReplay } from "./gridBacktestDocument";
import { deleteGrid, patchGridState, readGridState, saveGrid, writeGridState } from "./gridStore";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");
const HOUR_MS = 3_600_000;

let testCandles: EvaluationCandle[] = [];
let testMarkCandles: EvaluationCandle[] = [];
let testFeeds: readonly FeedReading[] = [];

function makeCandle(index: number, close: string, low = close, high = close): EvaluationCandle {
  return {
    open_time_ms: index * HOUR_MS,
    open: close,
    high,
    low,
    close,
    volume: "10",
  };
}

function makeGrid(overrides: Partial<GridDocument> = {}): GridDocument {
  return {
    kind: "grid",
    schema_version: 1,
    id: "grid-1",
    name: "BTC Range Grid",
    symbol: "BTCUSDT",
    side: "long",
    evaluation_timeframe: "1h",
    lower_price: "40000",
    upper_price: "44000",
    level_count: 4,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "4000" },
    stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: "38000" },
        timeframe: "1h",
      },
    ],
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1700000000000 },
    // FEAT-0876: every grid states its own leverage; the account default is 10.
    leverage: "10",
    ...overrides,
  };
}

function buildTestEnv(
  overrides: Partial<GridRuntimeEnvironment> = {},
): GridRuntimeEnvironment {
  const base = gridRuntimeEnvironment({
    tradeService,
    paperExchange,
    paperTradingService,
    externalFeedStore,
    readCandles: (_s, tf) => (tf === "1h" ? testCandles : []),
    readMarkCandles: (_s, tf) => (tf === "1h" ? testMarkCandles : []),
  });
  return {
    ...base,
    readFeeds: () => testFeeds,
    ensureSymbolMeta: async () => {},
    ...overrides,
  };
}

/** BUG-0911: the clock stands where the newest test candle has just closed. */
const atLastCandle = () => (testCandles.at(-1)?.open_time_ms ?? 0) + HOUR_MS;

function setLivePrice(price: string): void {
  const p = new Decimal(price);
  const now = Date.now();
  const entry = marketState.getOrCreateSymbol("BTCUSDT");
  entry.lastPrice = p;
  entry.markPrice = p;
  entry.indexPrice = p;
  entry.lastUpdated = now;
  entry.lastPriceUpdatedAt = now;
  entry.markPriceUpdatedAt = now;
  entry.lastPriceSource = "ws";
  paperTradingService.onPrice("BTCUSDT", p);
}

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
    default: (binary: BufferSource) => Promise<unknown>;
  };
  await mod.default(readFileSync(WASM_BINARY));
  ruleSchema.setLoader(async () => mod as never);
  await ruleSchema.load();
});

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  appFetchMock.mockReset();

  paperTradingService.destroy();
  paperState.reloadFromStorage();
  paperState.resetBook();
  paperState.setConfig("failureMode", "none");
  paperState.setConfig("slippageBps", "0");
  paperState.setConfig("takerFeeBps", "0");
  paperState.setConfig("makerFeeBps", "0");
  paperState.setConfig("startingBalance", "10000");
  paperState.resetBook();
  paperTradingService.install();
  paperTradingService.setEnabled(true);

  registerKillSwitch(null);
  registerRiskLimitCheck(null);
  registerConfirmationCheck(null);
  omsService.reset();

  marketState.symbolMeta["BTCUSDT"] = {
    venue: "bitunix",
    symbol: "BTCUSDT",
    basePrecision: 2,
    quotePrecision: 1,
    minTradeVolume: new Decimal("0.01"),
    maxLimitOrderVolume: new Decimal("100"),
    symbolStatus: "OPEN",
    isApiSupported: true,
  };
  // FEAT-0874 — the liquidation gate reads the venue's tiers; a known tier lets
  // a start with a price stop beyond its liquidation go without a confirmation.
  marketState.setPositionTiers("BTCUSDT", [
    {
      level: 1,
      startValue: null,
      endValue: null,
      leverage: 125,
      maintenanceMarginRate: new Decimal("0.004"),
    },
  ]);
  setLivePrice("45000");
  paperTradingService.syncToStores();

  testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000")];
  testMarkCandles = [];
  testFeeds = [];

  gridRuntime.configure(buildTestEnv());
  setGridBookChangeListener(() => {
    gridRuntime.notifyBookChanged();
  });
});

afterEach(() => {
  setGridBookChangeListener(null);
  gridRuntime.configure(null);
  paperTradingService.destroy();
});

describe("FEAT-0820 — manual adds into a grid-owned position", () => {
  function seedOwnedPosition(botId = "grid-1"): void {
    saveGrid(makeGrid({ id: botId }));
    patchGridState(botId, { status: "active" });
    paperState.setPositions([
      {
        positionId: "paper-pos-owned",
        symbol: "BTCUSDT",
        side: "long",
        amount: "1",
        entryPrice: "50000",
        leverage: "10",
        marginMode: "cross",
        realizedPnl: "0",
        openedAt: Date.now(),
        origin: "bot",
        botId,
        ruleId: botId,
        strategyHash: "hash-1",
        gridOwnedAmount: "1",
        gridEntryPrice: "50000",
      },
    ]);
  }

  it("allows an add only into the grid's own position while the policy is on", () => {
    seedOwnedPosition();
    paperState.setConfig("allowManualAddsToGridPositions", true);

    expect(
      isGridSlotReservedForOther("BTCUSDT", "long", undefined, "paper-pos-owned"),
    ).toBe(false);
    expect(
      isGridSlotReservedForOther("BTCUSDT", "long", undefined, "paper-pos-other"),
    ).toBe(true);
    expect(isGridSlotReservedForOther("BTCUSDT", "long")).toBe(true);
  });

  it("blocks the add when the policy is off, but never blocks the grid's own order", () => {
    seedOwnedPosition();
    paperState.setConfig("allowManualAddsToGridPositions", false);

    expect(
      isGridSlotReservedForOther("BTCUSDT", "long", undefined, "paper-pos-owned"),
    ).toBe(true);
    expect(isGridSlotReservedForOther("BTCUSDT", "long", "grid-1")).toBe(false);
  });
});

describe("FEAT-0820 — stopping a grid with a manual remainder", () => {
  it("closes only the grid-owned amount and records the bot exit", async () => {
    saveGrid(makeGrid());
    patchGridState("grid-1", { status: "active" });
    paperState.setPositions([
      {
        positionId: "paper-pos-grid",
        symbol: "BTCUSDT",
        side: "long",
        amount: "2",
        entryPrice: "55000",
        leverage: "10",
        marginMode: "cross",
        realizedPnl: "0",
        openedAt: Date.now(),
        origin: "bot",
        botId: "grid-1",
        ruleId: "grid-1",
        strategyHash: "hash-1",
        gridOwnedAmount: "1",
        gridEntryPrice: "50000",
      },
    ]);
    const closePosition = vi.fn(async () => {
      paperState.setPositions([]);
      return {};
    });
    const recordBotExit = vi.fn();
    gridRuntime.configure(buildTestEnv({ closePosition, recordBotExit }));

    await expect(gridRuntime.stopGrid("grid-1", "manual")).resolves.toEqual({ ok: true });
    expect(closePosition).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: "BTCUSDT",
        positionSide: "long",
        amount: new Decimal("1"),
        origin: "bot",
        attribution: expect.objectContaining({ botId: "grid-1", ruleId: "grid-1" }),
      }),
    );
    expect(recordBotExit).toHaveBeenCalledWith("paper-pos-grid");
  });

  it("closes nothing while a cancel at the venue failed, and stays stopping (C3)", async () => {
    saveGrid(makeGrid());
    patchGridState("grid-1", { status: "active" });
    paperState.setPositions([
      {
        positionId: "paper-pos-grid",
        symbol: "BTCUSDT",
        side: "long",
        amount: "1",
        entryPrice: "55000",
        leverage: "10",
        marginMode: "cross",
        realizedPnl: "0",
        openedAt: Date.now(),
        origin: "bot",
        botId: "grid-1",
        ruleId: "grid-1",
        strategyHash: "hash-1",
        gridOwnedAmount: "1",
        gridEntryPrice: "50000",
      },
    ]);
    const closePosition = vi.fn(async () => ({}));
    const settleCancels = vi.fn(async () => ({ failed: 1 }));
    gridRuntime.configure(buildTestEnv({ closePosition, settleCancels }));

    expect(await gridRuntime.stopGrid("grid-1", "manual")).toEqual({
      ok: false,
      reason: "cancel-failed",
    });
    expect(settleCancels).toHaveBeenCalledWith("grid-1");
    expect(closePosition).not.toHaveBeenCalled();
    // The durable marker stays, so the stop is retried rather than forgotten.
    expect(readGridState("grid-1")?.status).toBe("stopping");
  });
});

describe("FEAT-0819 — a failed resume leaves the grid paused", () => {
  it("reverts to paused and reports the failure when the reconcile throws", async () => {
    saveGrid(makeGrid());
    const started = await gridRuntime.startGrid("grid-1");
    expect(started).toEqual({ ok: true });
    expect((await gridRuntime.pauseGrid("grid-1")).ok).toBe(true);

    // resume reads the metadata once; the reconcile that follows reads it again and throws.
    let metaCalls = 0;
    gridRuntime.configure(
      buildTestEnv({
        ensureSymbolMeta: async () => {
          metaCalls += 1;
          if (metaCalls >= 2) throw new Error("metadata unavailable mid-reconcile");
        },
      }),
    );

    await expect(gridRuntime.resumeGrid("grid-1")).resolves.toEqual({
      ok: false,
      reason: "resume-failed",
    });
    expect(readGridState("grid-1")?.status).toBe("paused");
  });
});

describe("FEAT-0819 — a grid changed while its start is pending", () => {
    /**
   * Holds the start at its only await (symbol metadata). `reached` resolves once the
   * start is genuinely pending there, so a test mutates the grid mid-start, not before
   * the lock has even handed the start its document.
   */
  function pauseStartAtMetadata(): {
    reached: Promise<void>;
    release: () => void;
    env: GridRuntimeEnvironment;
  } {
    let release = (): void => {};
    let markReached = (): void => {};
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const reached = new Promise<void>((resolveReached) => {
      markReached = resolveReached;
    });
    return {
      reached,
      release,
      env: buildTestEnv({
        ensureSymbolMeta: async () => {
          markReached();
          await gate;
        },
      }),
    };
  }

  it("refuses to start a grid that was deleted while the start was pending", async () => {
    saveGrid(makeGrid());
    const { reached, release, env } = pauseStartAtMetadata();
    gridRuntime.configure(env);

    const pending = gridRuntime.startGrid("grid-1");
    await reached;
    deleteGrid("grid-1");
    release();

    await expect(pending).resolves.toEqual({ ok: false, reason: "grid-not-found" });
    expect(paperState.orders.filter((o) => o.origin === "bot")).toHaveLength(0);
    expect(readGridState("grid-1")).toBeUndefined();
  });

  it("refuses to start with the old document when it was edited while the start was pending", async () => {
    saveGrid(makeGrid());
    const { reached, release, env } = pauseStartAtMetadata();
    gridRuntime.configure(env);

    const pending = gridRuntime.startGrid("grid-1");
    await reached;
    saveGrid(makeGrid({ level_count: 6 }));
    release();

    await expect(pending).resolves.toEqual({ ok: false, reason: "grid-changed" });
    expect(paperState.orders.filter((o) => o.origin === "bot")).toHaveLength(0);
    expect(readGridState("grid-1")).toBeUndefined();
  });
});

describe("BUG-0862 — a placement in flight across a book reset", () => {
  /**
   * Holds the `held`-th `placeGridOrder`, after the runtime has decided to
   * place it, so a book reset lands between the decision and the exchange.
   * `calls` counts every placement the runtime attempts.
   */
  function holdFirstPlacement(held = 1, options: { afterBooking?: boolean } = {}): {
    reached: Promise<void>;
    release: () => void;
    calls: () => number;
    env: GridRuntimeEnvironment;
  } {
    let release = (): void => {};
    let markReached = (): void => {};
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const reached = new Promise<void>((resolveReached) => {
      markReached = resolveReached;
    });
    let count = 0;
    const base = buildTestEnv();
    return {
      reached,
      release,
      calls: () => count,
      env: {
        ...base,
        placeGridOrder: async (params) => {
          count += 1;
          if (count === held && options.afterBooking !== true) {
            markReached();
            await gate;
          }
          const result = await base.placeGridOrder(params);
          // The exchange has booked it; the reset lands before the runtime hears back.
          if (count === held && options.afterBooking === true) {
            markReached();
            await gate;
          }
          return result;
        },
      },
    };
  }

  const gridOrders = () => paperState.orders.filter((o) => o.origin === "bot");

  it("refuses the late order beside a manual position opened after the reset", async () => {
    setLivePrice("44500");
    saveGrid(makeGrid());
    const held = holdFirstPlacement();
    gridRuntime.configure(held.env);

    const pending = gridRuntime.startGrid("grid-1");
    await held.reached;
    paperTradingService.resetBook();
    setLivePrice("44500");
    await paperExchange.handle("/api/orders", {
      type: "place-order",
      symbol: "BTCUSDT",
      side: "BUY",
      orderType: "MARKET",
      qty: "0.01",
      tradeSide: "OPEN",
      origin: "manual",
    });
    held.release();

    const result = await pending;
    expect(result.ok).toBe(false);
    expect(gridOrders()).toHaveLength(0);
    expect(paperState.positions.map((p) => p.origin)).toEqual(["manual"]);
    expect(readGridState("grid-1")?.status).toBe("closed");
    // The runtime stops at the reset instead of trying the rest of the ladder.
    expect(held.calls()).toBe(1);
  });

  it("refuses the late order of a grid deleted after the reset", async () => {
    setLivePrice("44500");
    saveGrid(makeGrid());
    const held = holdFirstPlacement();
    gridRuntime.configure(held.env);

    const pending = gridRuntime.startGrid("grid-1");
    await held.reached;
    paperTradingService.resetBook();
    expect(deleteGrid("grid-1")).toBe(true);
    held.release();

    const result = await pending;
    expect(result.ok).toBe(false);
    expect(gridOrders()).toHaveLength(0);
    expect(readGridState("grid-1")).toBeUndefined();
    expect(held.calls()).toBe(1);
  });

  it("reports a resume whose reconcile a reset interrupted after a booked order as not done", async () => {
    setLivePrice("44500");
    saveGrid(makeGrid());
    const held = holdFirstPlacement(5, { afterBooking: true });
    gridRuntime.configure(held.env);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    // A paused grid places no openings, so the resume has to place them again.
    paperExchange.cancelOrdersOwnedBy("grid-1");
    await gridRuntime.reconcileAllGrids();
    expect(gridOrders()).toHaveLength(0);

    // The resume's reconcile books its first order, then the reset lands.
    const pending = gridRuntime.resumeGrid("grid-1");
    await held.reached;
    paperTradingService.resetBook();
    held.release();

    expect(await pending).toEqual({ ok: false, reason: "invalid-state:interrupted" });
    expect(readGridState("grid-1")?.status).toBe("closed");
  });

  it("reports a start that a reset closed after its last order as not started", async () => {
    setLivePrice("44500");
    saveGrid(makeGrid());
    const held = holdFirstPlacement(4, { afterBooking: true });
    gridRuntime.configure(held.env);

    const pending = gridRuntime.startGrid("grid-1");
    await held.reached;
    paperTradingService.resetBook();
    held.release();

    expect(await pending).toEqual({ ok: false, reason: "invalid-state:interrupted" });
    expect(readGridState("grid-1")?.status).toBe("closed");
    expect(gridOrders()).toHaveLength(0);
  });

  it("lets a reset during a resume stand instead of reactivating the grid", async () => {
    setLivePrice("44500");
    saveGrid(makeGrid());
    let release = (): void => {};
    let markReached = (): void => {};
    let holding = false;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const reached = new Promise<void>((resolveReached) => {
      markReached = resolveReached;
    });
    gridRuntime.configure(
      buildTestEnv({
        ensureSymbolMeta: async () => {
          if (!holding) return;
          markReached();
          await gate;
        },
      }),
    );
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });

    holding = true;
    const pending = gridRuntime.resumeGrid("grid-1");
    await reached;
    paperTradingService.resetBook();
    release();

    expect((await pending).ok).toBe(false);
    expect(readGridState("grid-1")?.status).toBe("closed");
    expect(gridOrders()).toHaveLength(0);
  });

  it("leaves a grid deleted during its start without a record, whatever it held before", async () => {
    setLivePrice("44500");
    saveGrid(makeGrid());
    patchGridState("grid-1", { status: "closed", stopReason: "manual", openSlots: [] });
    const held = holdFirstPlacement();
    gridRuntime.configure(held.env);

    const pending = gridRuntime.startGrid("grid-1");
    await held.reached;
    expect(deleteGrid("grid-1")).toBe(true);
    held.release();

    expect((await pending).ok).toBe(false);
    expect(readGridState("grid-1")).toBeUndefined();
    expect(gridOrders()).toHaveLength(0);
  });

  it("refuses a grid's entry on a slot another grid occupies", () => {
    gridRuntime.configure(buildTestEnv());
    saveGrid(makeGrid());
    saveGrid(makeGrid({ id: "grid-2", name: "other" }));
    patchGridState("grid-1", { status: "active", openSlots: [] });
    patchGridState("grid-2", { status: "active", openSlots: [] });

    expect(isGridEntryRefused("grid-1", "BTCUSDT", "long")).toBe(true);
  });

  it("lets a frozen live grid hold no paper slot (ADR-0028)", () => {
    gridRuntime.configure(buildTestEnv());
    saveGrid(makeGrid());
    saveGrid(makeGrid({ id: "grid-live", name: "live copy", consequence_level: "send" }));
    patchGridState("grid-1", { status: "active", openSlots: [] });
    patchGridState("grid-live", { status: "active", liveAccountId: "acc-1", openSlots: [] });

    expect(isGridEntryRefused("grid-1", "BTCUSDT", "long")).toBe(false);
    patchGridState("grid-1", { status: "closed" });
    expect(isGridSlotReservedForOther("BTCUSDT", "long")).toBe(false);
  });

  it("names a stale placement as such, not as another bot's slot", async () => {
    setLivePrice("44500");
    gridRuntime.configure(buildTestEnv());
    await expect(
      paperExchange.handle("/api/orders", {
        type: "place-order",
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "LIMIT",
        qty: "0.01",
        price: "40000",
        tradeSide: "OPEN",
        clientId: "grid:gone:s0:open",
        origin: "bot",
        attribution: { botId: "gone", ruleId: "gone", strategyHash: "h" },
      }),
    ).rejects.toThrow("botsList.grid.refusal.stalePlacement");
  });

  it("refuses the late order of a running grid's reconcile, which rolls nothing back", async () => {
    setLivePrice("44500");
    saveGrid(makeGrid());
    const held = holdFirstPlacement(5);
    gridRuntime.configure(held.env);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(gridOrders()).toHaveLength(4);

    paperExchange.cancelOrdersOwnedBy("grid-1");
    const pending = gridRuntime.reconcileGrid("grid-1");
    await held.reached;
    paperTradingService.resetBook();
    setLivePrice("44500");
    await paperExchange.handle("/api/orders", {
      type: "place-order",
      symbol: "BTCUSDT",
      side: "BUY",
      orderType: "MARKET",
      qty: "0.01",
      tradeSide: "OPEN",
      origin: "manual",
    });
    held.release();
    await pending;
    await gridRuntime.reconcileAllGrids();

    expect(gridOrders()).toHaveLength(0);
    expect(paperState.positions.map((p) => p.origin)).toEqual(["manual"]);
    expect(readGridState("grid-1")?.status).toBe("closed");
  });
});

describe("gridRuntime (FEAT-0819 stage 4)", () => {
  it("places exactly level_count attributed opening LIMIT orders within range and budget", async () => {
    const grid = makeGrid();
    saveGrid(grid);

    const res = await gridRuntime.startGrid("grid-1");
    expect(res).toEqual({ ok: true });
    expect(appFetchMock).not.toHaveBeenCalled();

    // 4 levels over [40000, 44000]: open prices 40000, 41000, 42000, 43000.
    expect(paperState.orders).toHaveLength(4);
    const hash = ruleSchema.gridContentHash(grid);
    let totalNotional = new Decimal(0);

    for (let i = 0; i < 4; i += 1) {
      const order = paperState.orders.find(
        (o) => o.clientOrderId === gridSlotOpenClientId("grid-1", i),
      );
      expect(order).toBeDefined();
      expect(order?.origin).toBe("bot");
      expect(order?.botId).toBe("grid-1");
      expect(order?.ruleId).toBe("grid-1");
      expect(order?.strategyHash).toBe(hash);
      expect(order?.tradeSide).toBe("OPEN");
      expect(order?.reduceOnly).toBe(false);

      const price = new Decimal(order!.price!);
      expect(price.gte("40000") && price.lte("44000")).toBe(true);
      totalNotional = totalNotional.plus(price.times(order!.qty));
    }

    // Truncating budget split guarantees Σ qty × openPrice <= budget.
    expect(totalNotional.lte("4000")).toBe(true);
    expect(readGridState("grid-1")?.status).toBe("active");
    expect(botsState.gridStates.get("grid-1")?.openOrderCount).toBe(4);
  });

  it("starts a paper grid whose symbol states no minimum quantity (BUG-0899)", async () => {
    marketState.symbolMeta["BTCUSDT"] = {
      ...marketState.symbolMeta["BTCUSDT"],
      minTradeVolume: undefined,
    };
    saveGrid(makeGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
  });

  it("supports geometric spacing within range bounds", async () => {
    const grid = makeGrid({
      id: "grid-geo",
      spacing: "geometric",
      lower_price: "40000",
      upper_price: "48400",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
    });
    saveGrid(grid);

    const res = await gridRuntime.startGrid("grid-geo");
    expect(res).toEqual({ ok: true });
    expect(paperState.orders).toHaveLength(2);
    // Geometric 2-step between 40000 and 48400 -> lines [40000, 44000, 48400]
    expect(paperState.orders.map((o) => o.price)).toEqual(["40000", "44000"]);
  });

  it("refuses startup on budget exhaustion without leaving partial orders on the book", async () => {
    paperState.setConfig("startingBalance", "1000");
    paperTradingService.resetBook();

    const grid = makeGrid({ sizing: { basis: "quote_budget", amount: "4000" } });
    saveGrid(grid);

    const res = await gridRuntime.startGrid("grid-1");
    expect(res).toEqual({ ok: false, reason: "insufficient-balance" });
    expect(paperState.orders).toHaveLength(0);
    expect(readGridState("grid-1")).toBeUndefined();
  });

  it("refuses a live grid without a venue runtime, or disabled-paper execution, with zero network calls", async () => {
    const sendGrid: GridDocument = {
      ...makeGrid({ id: "grid-send" }),
      consequence_level: "send",
    };
    localStorage.setItem("cachy_grids_v1", JSON.stringify([sendGrid]));

    // FEAT-0879: the core accepts a live grid; the runtime has no venue to run it on.
    expect(await gridRuntime.startGrid("grid-send")).toEqual({
      ok: false,
      reason: "live-runtime-missing",
    });

    const paperGrid = makeGrid();
    saveGrid(paperGrid);
    paperTradingService.setEnabled(false);

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "paper-trading-off",
    });
    expect(botsState.gridStates.get("grid-1")?.status).toBe("account_unavailable");
    expect(appFetchMock).not.toHaveBeenCalled();
  });

  it("enforces (symbol, side) exclusivity against manual positions, other bots/grids, and allows opposite side", async () => {
    saveGrid(makeGrid({ id: "grid-long-1", side: "long" }));
    saveGrid(makeGrid({ id: "grid-long-2", side: "long" }));
    // FEAT-0874: a short grid's stop lies above it, or its liquidation is unchecked.
    saveGrid(
      makeGrid({
        id: "grid-short-1",
        side: "short",
        stop_out: [
        {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "gt",
          right: { kind: "constant", value: "46000" },
          timeframe: "1h",
        },
      ],
      }),
    );

    expect(await gridRuntime.startGrid("grid-long-1")).toEqual({ ok: true });

    // Second long grid on BTCUSDT is refused.
    expect(await gridRuntime.startGrid("grid-long-2")).toEqual({
      ok: false,
      reason: "slot-conflict:other-grid",
    });

    // Single-entry long bot sees reserved BTCUSDT|long slot.
    const singleBotEnv = botOrderEnvironment(
      () => new Decimal("42000"),
      () => new Decimal("42000"),
    );
    expect(singleBotEnv.hasOpenPosition("BTCUSDT", "long")).toBe(true);
    expect(singleBotEnv.hasOpenPosition("BTCUSDT", "short")).toBe(false);

    // Opposite short grid on the same symbol is allowed!
    expect(await gridRuntime.startGrid("grid-short-1")).toEqual({ ok: true });

    // Cleanup short grid and place a manual short position -> a second short grid refuses.
    expect(await gridRuntime.stopGrid("grid-short-1", "manual")).toEqual({ ok: true });
    await paperExchange.handle("/api/orders", {
      type: "place-order",
      symbol: "BTCUSDT",
      side: "SELL",
      orderType: "MARKET",
      qty: "0.01",
      tradeSide: "OPEN",
      origin: "manual",
    });
    expect(await gridRuntime.startGrid("grid-short-1")).toEqual({
      ok: false,
      reason: "slot-conflict:manual-position",
    });
  });

  it("rebalances filled levels into reduce-only counter-orders with Decimal maker fees, and re-opens on close", async () => {
    paperState.setConfig("takerFeeBps", "6"); // 0.06%
    // BUG-0864 — both legs rest in the book, so both pay the maker rate.
    paperState.setConfig("makerFeeBps", "2"); // 0.02%
    paperTradingService.resetBook();

    // 2 levels on [40000, 42000] -> slot 0: open 40000 / close 41000, slot 1: open 41000 / close 42000.
    // Budget 2000 -> 1000 per slot -> slot 0 qty 0.02 (0.025 floor to 0.01 step = 0.02), slot 1 qty 0.02.
    const grid = makeGrid({
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
    });
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // Price dips to 40900 -> slot 1 opening (41000) fills; slot 0 (40000) stays open.
    setLivePrice("40900");
    await vi.waitFor(() => {
      expect(
        paperState.orders.some(
          (o) => o.clientOrderId === gridSlotCloseClientId("grid-1", 1),
        ),
      ).toBe(true);
    });

    const openFill = paperState.fills.find(
      (f) => f.clientOrderId === gridSlotOpenClientId("grid-1", 1),
    );
    expect(openFill).toBeDefined();
    expect(openFill?.origin).toBe("bot");
    expect(openFill?.botId).toBe("grid-1");
    // BUG-0864 — the resting level trades at its own price, 41000, not at
    // the 40900 the feed jumped to. Fee: 41000 * 0.02 * 0.0002 = 0.164
    expect(openFill?.price).toBe("41000");
    expect(openFill?.fee).toBe(
      new Decimal("41000").times("0.02").times("0.0002").toString(),
    );

    const counterOrder = paperState.orders.find(
      (o) => o.clientOrderId === gridSlotCloseClientId("grid-1", 1),
    );
    expect(counterOrder?.price).toBe("42000"); // strictly within [40000, 42000]
    expect(counterOrder?.reduceOnly).toBe(true);
    expect(counterOrder?.tradeSide).toBe("CLOSE");

    // Price rises to 42000 -> counter-order fills -> position closes & slot 1 opening is re-placed!
    setLivePrice("42000");
    await vi.waitFor(() => {
      const openOrder = paperState.orders.find(
        (o) => o.clientOrderId === gridSlotOpenClientId("grid-1", 1),
      );
      expect(openOrder).toBeDefined();
    });

    const closeFill = paperState.fills.find(
      (f) => f.clientOrderId === gridSlotCloseClientId("grid-1", 1),
    );
    expect(closeFill).toBeDefined();
    expect(closeFill?.tradeSide).toBe("CLOSE");
    expect(paperState.positions).toHaveLength(0);

    const expectedCloseFee = new Decimal("42000").times("0.02").times("0.0002");
    expect(closeFill?.fee).toBe(expectedCloseFee.toString());
    const expectedNet = new Decimal("42000")
      .minus("41000")
      .times("0.02")
      .minus(expectedCloseFee);
    expect(closeFill?.realizedPnl).toBe(expectedNet.toString());
  });

  it("pauses new opening placements while keeping counter-orders and stop_out active, then resumes from the book", async () => {
    const grid = makeGrid({
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
    });
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // Fill slot 1 opening -> counter-order sits at 42000.
    setLivePrice("40900");
    await vi.waitFor(() => {
      expect(
        paperState.orders.some(
          (o) => o.clientOrderId === gridSlotCloseClientId("grid-1", 1),
        ),
      ).toBe(true);
    });

    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    expect(readGridState("grid-1")?.status).toBe("paused");

    // Counter-order still fills at 42000 while paused, but NO new s1:open order is placed!
    setLivePrice("42000");
    await vi.waitFor(() => {
      expect(paperState.positions).toHaveLength(0);
    });
    // Wait a tick for rebalance listener to settle cleanly.
    await gridRuntime.reconcileGrid("grid-1");
    expect(
      paperState.orders.some(
        (o) => o.clientOrderId === gridSlotOpenClientId("grid-1", 1),
      ),
    ).toBe(false);

    // Resuming rebuilds missing slot 1 opening order from document + book.
    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({ ok: true });
    expect(
      paperState.orders.map((o) => o.clientOrderId).sort(),
    ).toEqual([
      gridSlotOpenClientId("grid-1", 0),
      gridSlotOpenClientId("grid-1", 1),
    ]);
  });

  it("cancels only unfilled opening orders when trend_filter reads false and rebuilds when it reads true", async () => {
    gridRuntime.configure(buildTestEnv({ now: atLastCandle }));
    const filter: Condition = {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: "41500" },
      timeframe: "1h",
    };
    const grid = makeGrid({
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
      trend_filter: filter,
    });
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // Fill slot 1 (41000) -> counter-order rests at 42000, slot 0 open rests at 40000.
    setLivePrice("40900");
    await vi.waitFor(() => {
      expect(
        paperState.orders.some(
          (o) => o.clientOrderId === gridSlotCloseClientId("grid-1", 1),
        ),
      ).toBe(true);
    });

    // Close 1h candle at 40500 -> trend_filter false (40500 <= 41500), stop_out false (> 38000).
    testCandles = [makeCandle(0, "45000"), makeCandle(1, "40500")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);

    // Opening order s0:open cancelled, counter-order s1:close stays!
    expect(paperState.orders.map((o) => o.clientOrderId)).toEqual([
      gridSlotCloseClientId("grid-1", 1),
    ]);

    // Later candle closes at 41800 -> trend_filter true -> ladder opening s0:open rebuilt, counter-order preserved!
    testCandles.push(makeCandle(2, "41800"));
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    expect(paperState.orders.map((o) => o.clientOrderId).sort()).toEqual([
      gridSlotOpenClientId("grid-1", 0),
      gridSlotCloseClientId("grid-1", 1),
    ]);
  });

  describe("a trend answer has an age (BUG-0911)", () => {
    const filtered = (overrides: Partial<GridDocument> = {}) =>
      makeGrid({
        trend_filter: {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "gt",
          right: { kind: "constant", value: "41500" },
          timeframe: "1h",
        },
        ...overrides,
      });
    // Candles 0 and 1 closed ten hours ago.
    const later = () => gridRuntime.configure(buildTestEnv({ now: () => 12 * HOUR_MS }));
    const stored = () =>
      patchGridState("grid-1", { status: "active", openSlots: [], lastTrendFilter: true, trendAnchorMs: HOUR_MS });

    it("lays no opening on an answer older than the last closed candle", async () => {
      saveGrid(filtered());
      later();
      stored();

      await gridRuntime.reconcileGrid("grid-1");

      expect(paperState.orders).toHaveLength(0);
    });

    it("reads the filter at once from the last closed candle, and lays what it allows", async () => {
      saveGrid(filtered());
      later();
      stored();
      testCandles = [makeCandle(10, "45000"), makeCandle(11, "45000")];

      await gridRuntime.reconcileGrid("grid-1");

      expect(paperState.orders.length).toBeGreaterThan(0);
      expect(readGridState("grid-1")).toMatchObject({ lastTrendFilter: true, trendAnchorMs: 11 * HOUR_MS });
    });

    it("blocks on a false answer read at once", async () => {
      saveGrid(filtered());
      later();
      stored();
      testCandles = [makeCandle(10, "45000"), makeCandle(11, "40000")];

      await gridRuntime.reconcileGrid("grid-1");

      expect(paperState.orders).toHaveLength(0);
      expect(readGridState("grid-1")).toMatchObject({ lastTrendFilter: false, trendAnchorMs: 11 * HOUR_MS });
    });

    it("waits for a feed instead of dropping the filter, until a candle close does", async () => {
      saveGrid(
        makeGrid({ trend_filter: { kind: "external_feed", feed: "funding_rate", op: "lt", value: "0.01" } }),
      );
      later();
      testCandles = [makeCandle(10, "45000"), makeCandle(11, "45000")];
      patchGridState("grid-1", { status: "active", openSlots: [], lastTrendFilter: false });

      await gridRuntime.reconcileGrid("grid-1");

      expect(paperState.orders).toHaveLength(0);
      expect(readGridState("grid-1")?.lastTrendFilter).toBe(false);

      await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 11 * HOUR_MS);

      expect(readGridState("grid-1")).toMatchObject({ lastTrendFilter: true, trendAnchorMs: 11 * HOUR_MS });
      expect(paperState.orders.length).toBeGreaterThan(0);
    });

    const timed = (overrides: Partial<GridRuntimeEnvironment> = {}) => {
      const clock = { ms: 12 * HOUR_MS };
      gridRuntime.configure(buildTestEnv({ now: () => clock.ms, ...overrides }));
      return clock;
    };
    const fresh = () => [makeCandle(10, "45000"), makeCandle(11, "45000")];

    it("starts without openings while unreadable, and never opens through later", async () => {
      saveGrid(filtered({ open_on_start: true, upper_price: "42000", level_count: 2 }));
      const clock = timed();
      testCandles = [];
      setLivePrice("40900");
      expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
      expect(paperState.orders).toHaveLength(0);
      expect(readGridState("grid-1")?.trendUnread).toBe(true);

      testCandles = fresh();
      clock.ms += 20_000;
      setLivePrice("40890");

      await vi.waitFor(() => expect(paperState.orders.length).toBeGreaterThan(0));
      expect(paperState.orders.map((o) => o.clientOrderId)).toEqual([gridSlotOpenClientId("grid-1", 0)]);
      expect(readGridState("grid-1")?.trendUnread).toBeUndefined();
    });

    it("reads an unreadable filter again only after the retry delay", async () => {
      saveGrid(filtered());
      const readCandles = vi.fn(() => [] as EvaluationCandle[]);
      const clock = timed({ readCandles });
      stored();
      await gridRuntime.reconcileGrid("grid-1");
      readCandles.mockClear();

      setLivePrice("44990");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(readCandles).not.toHaveBeenCalled();

      clock.ms += 20_000;
      setLivePrice("44980");
      await vi.waitFor(() => expect(readCandles).toHaveBeenCalled());
    });

    it("withdraws resting openings on a false answer read at once", async () => {
      saveGrid(filtered());
      const clock = timed();
      testCandles = fresh();
      stored();
      await gridRuntime.reconcileGrid("grid-1");
      expect(paperState.orders.length).toBeGreaterThan(0);

      clock.ms = 13 * HOUR_MS;
      testCandles = [...fresh(), makeCandle(12, "40000")];
      await gridRuntime.reconcileGrid("grid-1");

      expect(paperState.orders).toHaveLength(0);
    });

    it("does not record a false answer whose withdrawal throws", async () => {
      saveGrid(filtered());
      timed({
        cancelOpeningOrdersOwnedBy: () => {
          throw new Error("cancel");
        },
      });
      testCandles = [makeCandle(10, "45000"), makeCandle(11, "40000")];
      stored();

      await gridRuntime.reconcileGrid("grid-1");

      expect(readGridState("grid-1")).toMatchObject({ trendAnchorMs: HOUR_MS, trendUnread: true });
      expect(paperState.orders).toHaveLength(0);
    });

    it("records a line crossed while unread", async () => {
      saveGrid(filtered());
      const clock = timed();
      testCandles = fresh();
      stored();
      // At 41500 the levels above the price are held back, so their lines are watched.
      setLivePrice("41500");
      await gridRuntime.reconcileGrid("grid-1");
      const before = readGridState("grid-1")?.lastTouch;

      clock.ms = 14 * HOUR_MS;
      await gridRuntime.reconcileGrid("grid-1");
      expect(readGridState("grid-1")?.trendUnread).toBe(true);
      setLivePrice("44500");

      await vi.waitFor(() => expect(readGridState("grid-1")?.lastTouch).not.toEqual(before));
      expect(readGridState("grid-1")?.lastTouch).toMatchObject({ price: "44500", direction: "up" });
      // Cleared once recorded: a further move does not write it again.
      setLivePrice("44600");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(readGridState("grid-1")?.lastTouch?.price).toBe("44500");
    });

    it("keeps a lagging series' true answer unrecorded and says unread", async () => {
      saveGrid(
        filtered({
          trend_filter: {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "constant", value: "41500" },
            timeframe: "4h",
          },
        }),
      );
      timed({ readCandles: (_s, tf) => (tf === "1h" ? fresh() : [makeCandle(0, "45000")]) });
      patchGridState("grid-1", { status: "active", openSlots: [], lastTrendFilter: true });

      await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 11 * HOUR_MS);

      expect(readGridState("grid-1")?.trendAnchorMs).toBeUndefined();
      expect(readGridState("grid-1")?.trendUnread).toBe(true);
      expect(paperState.orders).toHaveLength(0);
    });

    it("reads a lagging series' false answer again at once", async () => {
      saveGrid(
        filtered({
          trend_filter: {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "constant", value: "41500" },
            timeframe: "4h",
          },
        }),
      );
      timed({ readCandles: (_s, tf) => (tf === "1h" ? fresh() : [makeCandle(0, "40000")]) });
      patchGridState("grid-1", { status: "active", openSlots: [], lastTrendFilter: true });

      await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 11 * HOUR_MS);

      expect(readGridState("grid-1")).toMatchObject({ lastTrendFilter: false, trendUnread: true });
    });

    it("records a dropped feed filter although another series lags", async () => {
      saveGrid(
        filtered({
          trend_filter: { kind: "external_feed", feed: "funding_rate", op: "lt", value: "0.01" },
          stop_out: [
            {
              kind: "compare",
              left: { kind: "price", field: "close" },
              op: "lt",
              right: { kind: "constant", value: "38000" },
              timeframe: "4h",
            },
          ],
        }),
      );
      timed({ readCandles: (_s, tf) => (tf === "1h" ? fresh() : [makeCandle(0, "45000")]) });
      patchGridState("grid-1", { status: "active", openSlots: [], lastTrendFilter: false });

      await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 11 * HOUR_MS);

      expect(readGridState("grid-1")).toMatchObject({ lastTrendFilter: true, trendAnchorMs: 11 * HOUR_MS });
      expect(paperState.orders.length).toBeGreaterThan(0);
    });

    it("finishes the pass when the read throws", async () => {
      saveGrid(filtered());
      timed({
        accountSnapshot: () => {
          throw new Error("snapshot");
        },
      });
      testCandles = fresh();
      stored();

      await expect(gridRuntime.reconcileGrid("grid-1")).resolves.toEqual({ ok: true });
      expect(paperState.orders).toHaveLength(0);
      expect(readGridState("grid-1")?.trendUnread).toBe(true);
    });

    it("counts a lagging higher timeframe as unread", async () => {
      saveGrid(
        filtered({
          trend_filter: {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "constant", value: "41500" },
            timeframe: "4h",
          },
        }),
      );
      timed({ readCandles: (_s, tf) => (tf === "1h" ? fresh() : [makeCandle(0, "45000")]) });
      stored();

      await gridRuntime.reconcileGrid("grid-1");

      expect(paperState.orders).toHaveLength(0);
      expect(readGridState("grid-1")?.trendUnread).toBe(true);
    });

    it("reads the filter again on a resume", async () => {
      saveGrid(filtered());
      timed();
      testCandles = [makeCandle(10, "45000"), makeCandle(11, "40000")];
      patchGridState("grid-1", { status: "paused", openSlots: [], lastTrendFilter: true, trendAnchorMs: 11 * HOUR_MS });

      await gridRuntime.resumeGrid("grid-1");

      expect(readGridState("grid-1")?.lastTrendFilter).toBe(false);
      expect(paperState.orders).toHaveLength(0);
    });

    it("keeps a newer answer when an older close is replayed", async () => {
      saveGrid(filtered());
      timed();
      testCandles = [makeCandle(9, "40000"), makeCandle(10, "40000"), makeCandle(11, "45000")];
      patchGridState("grid-1", { status: "active", openSlots: [], lastTrendFilter: true, trendAnchorMs: 11 * HOUR_MS });

      await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 10 * HOUR_MS);

      expect(readGridState("grid-1")).toMatchObject({ lastTrendFilter: true, trendAnchorMs: 11 * HOUR_MS });
    });

    it("defers no candle close when the read lacks mark candles", async () => {
      saveGrid(
        filtered({
          trend_filter: {
            kind: "compare",
            left: { kind: "price", field: "close", source: "mark" },
            op: "gt",
            right: { kind: "constant", value: "41500" },
            timeframe: "1h",
          },
        }),
      );
      timed();
      testCandles = fresh();
      testMarkCandles = [];
      stored();
      await gridRuntime.reconcileGrid("grid-1");

      testMarkCandles = fresh();
      await gridRuntime.notifyMarkCandlesUpdated("BTCUSDT", "1h");

      expect(readGridState("grid-1")?.lastEvaluatedAnchorMs).toBeUndefined();
    });
  });

  it("enforces strict cancel-before-close ordering on stop and stop_out (even when paused)", async () => {
    const grid = makeGrid({
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
    });
    saveGrid(grid);

    const events: string[] = [];
    const env = buildTestEnv({
      cancelOrdersOwnedBy: (botId) => {
        events.push(`cancel:${botId}:orders=${paperState.orders.length}`);
        const count = paperExchange.cancelOrdersOwnedBy(botId);
        // Simulate an adverse price tick right between cancel and close:
        // because all resting entries were already cancelled, ZERO new fills can happen!
        setLivePrice("37000");
        events.push(`after-tick:orders=${paperState.orders.length}`);
        return count;
      },
      closePosition: async (params) => {
        events.push(`close:${params.symbol}:${params.positionSide}`);
        return tradeService.closePosition(params);
      },
    });
    gridRuntime.configure(env);

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    // Fill slot 1 at 41000 so grid holds a live position + resting slot 0 entry + resting slot 1 counter-order.
    setLivePrice("40900");
    await vi.waitFor(() => {
      expect(paperState.positions).toHaveLength(1);
    });

    // Pause the grid, then trigger stop_out via candle close below 38000.
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    testCandles = [makeCandle(0, "42000"), makeCandle(1, "37500")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);

    expect(events).toEqual([
      "cancel:grid-1:orders=2",
      "after-tick:orders=0",
      "close:BTCUSDT:long",
    ]);
    expect(paperState.orders).toHaveLength(0);
    expect(paperState.positions).toHaveLength(0);
    expect(readGridState("grid-1")?.status).toBe("closed");
    expect(readGridState("grid-1")?.stopReason).toBe("stop_out");
  });

  it("recovers cleanly from a persisted stopping state (crash between cancel and close) and mid-ladder reload", async () => {
    const grid = makeGrid({
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
    });
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // Fill slot 1 -> position open + counter-order resting + slot 0 open resting.
    setLivePrice("40900");
    await vi.waitFor(() => {
      expect(paperState.positions).toHaveLength(1);
      expect(
        paperState.orders.some(
          (o) => o.clientOrderId === gridSlotCloseClientId("grid-1", 1),
        ),
      ).toBe(true);
    });

    // Test reload mid-ladder recovery: simulate a lost order after reload with position + fill history.
    paperExchange.cancelOpeningOrdersOwnedBy("grid-1");
    expect(paperState.orders).toHaveLength(1); // only s1:close remains

    gridRuntime.configure(buildTestEnv());
    await gridRuntime.reconcileAllGrids();

    // Missing s0:open is rebuilt, existing s1:close is NOT duplicated!
    expect(paperState.orders.map((o) => o.clientOrderId).sort()).toEqual([
      gridSlotOpenClientId("grid-1", 0),
      gridSlotCloseClientId("grid-1", 1),
    ]);

    // Calling reconcileAllGrids again is strictly idempotent.
    await gridRuntime.reconcileAllGrids();
    expect(paperState.orders).toHaveLength(2);

    // Now simulate crash mid-stop (`status: "stopping"` persisted before close ran).
    patchGridState("grid-1", { status: "stopping", stopReason: "manual" });
    gridRuntime.configure(buildTestEnv());
    await gridRuntime.reconcileAllGrids();

    expect(paperState.orders).toHaveLength(0);
    expect(paperState.positions).toHaveLength(0);
    expect(readGridState("grid-1")?.status).toBe("closed");
    expect(readGridState("grid-1")?.stopReason).toBe("manual");
  });

  it("freezes evaluation and stop_out when paper trading turns off (account_unavailable)", async () => {
    const grid = makeGrid();
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    paperTradingService.setEnabled(false);
    expect(botsState.gridStates.get("grid-1")?.status).toBe("account_unavailable");

    // Candle below 38000 does NOT trigger stop_out while paper book is offline.
    testCandles = [makeCandle(0, "42000"), makeCandle(1, "35000")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);

    expect(readGridState("grid-1")?.status).toBe("active");
    expect(paperState.orders).toHaveLength(4);
  });

  it("supports short grids end to end with reduce-only BUY counter-orders", async () => {
    setLivePrice("39000");

    const shortGrid = makeGrid({
      id: "grid-short",
      side: "short",
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
      stop_out: [
        {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "gt",
          right: { kind: "constant", value: "44000" },
          timeframe: "1h",
        },
      ],
    });
    saveGrid(shortGrid);
    expect(await gridRuntime.startGrid("grid-short")).toEqual({ ok: true });

    // Short opens at upper lines: slot 0 @ 41000 (close 40000), slot 1 @ 42000 (close 41000).
    setLivePrice("41200");
    await vi.waitFor(() => {
      expect(
        paperState.orders.some(
          (o) => o.clientOrderId === gridSlotCloseClientId("grid-short", 0),
        ),
      ).toBe(true);
    });

    const closeOrd = paperState.orders.find(
      (o) => o.clientOrderId === gridSlotCloseClientId("grid-short", 0),
    );
    expect(closeOrd?.price).toBe("40000");

    // Price drops back to 40000 -> short counter-order fills cleanly.
    setLivePrice("40000");
    await vi.waitFor(() => {
      expect(paperState.positions).toHaveLength(0);
    });
    expect(paperState.fills.at(-1)?.clientOrderId).toBe(
      gridSlotCloseClientId("grid-short", 0),
    );
  });

  it("survives >500 fill eviction without duplicating open orders and ignores TP/SL plan legs", async () => {
    const grid = makeGrid({
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
    });
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // Fill slot 1 at 41000 -> openSlots: [1], counter-order placed.
    setLivePrice("40900");
    await vi.waitFor(() => {
      expect(readGridState("grid-1")?.openSlots).toEqual([1]);
    });

    // Attach unrelated TP/SL plan legs stamped with the same botId and evict fill history + delete counter-order.
    const posId = paperState.positions[0].positionId;
    paperState.setOrders([
      ...paperState.orders.filter(
        (o) => o.clientOrderId !== gridSlotCloseClientId("grid-1", 1),
      ),
      {
        orderId: "plan-sl",
        planGroupId: "grp-1",
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "MARKET",
        qty: "0.02",
        triggerPrice: "39000",
        triggerDirection: "below",
        planType: "SL",
        reduceOnly: true,
        tradeSide: "CLOSE",
        positionId: posId,
        origin: "bot",
        botId: "grid-1",
        createdAt: Date.now(),
      },
    ]);
    // Simulates MAX_FILLS (500) eviction of the grid's opening fill.
    for (let i = 0; i < 501; i += 1) {
      paperState.addFill({
        fillId: `evict-${i}`,
        orderId: `o-evict-${i}`,
        symbol: "ETHUSDT",
        side: "BUY",
        orderType: "MARKET",
        tradeSide: "OPEN",
        qty: "0.01",
        price: "2000",
        fee: "0",
        realizedPnl: "0",
        positionId: "p-evict",
        createdAt: Date.now(),
      });
    }
    expect(paperState.fills.some((f) => f.botId === "grid-1")).toBe(false);

    await gridRuntime.reconcileGrid("grid-1");

    // Must rebuild s1:close (NOT duplicate s1:open, NOT blocked by plan-sl!).
    expect(
      paperState.orders.some(
        (o) => o.clientOrderId === gridSlotCloseClientId("grid-1", 1),
      ),
    ).toBe(true);
    expect(
      paperState.orders.filter(
        (o) => o.clientOrderId === gridSlotOpenClientId("grid-1", 1),
      ),
    ).toHaveLength(0);

    // Even if counter-order is absent AND remainingCloseQty is already 0, NEVER place duplicate opening order.
    const pos = paperState.positions[0];
    paperState.setPositions([{ ...pos, amount: "0.01" }]);
    paperState.setOrders([
      ...paperState.orders.filter(
        (o) => o.clientOrderId !== gridSlotCloseClientId("grid-1", 1),
      ),
      {
        orderId: "existing-c0",
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "LIMIT",
        qty: "0.01",
        price: "41000",
        reduceOnly: true,
        tradeSide: "CLOSE",
        clientOrderId: gridSlotCloseClientId("grid-1", 0),
        origin: "bot",
        botId: "grid-1",
        createdAt: Date.now(),
      },
    ]);
    await gridRuntime.reconcileGrid("grid-1");
    expect(
      paperState.orders.filter(
        (o) => o.clientOrderId === gridSlotOpenClientId("grid-1", 1),
      ),
    ).toHaveLength(0);
  });

  it("rolls back partial orders and restores pre-start state on OrderGate startup refusal, and rejects resumeGrid on armed grids", async () => {
    const grid = makeGrid();
    saveGrid(grid);

    // Unstarted armed grid cannot be resumed directly.
    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({
      ok: false,
      reason: "invalid-state:armed",
    });

    // Fail the 2nd opening order via RMS hook -> must roll back the 1st placed order and state.
    let seen = 0;
    registerRiskLimitCheck(() => {
      seen += 1;
      if (seen >= 2) {
        return {
          field: "maxPositionSize",
          reason: "riskLimit",
          messageKey: "orderGate.riskLimit",
          values: { field: "maxPositionSize" },
        };
      }
      return null;
    });

    const res = await gridRuntime.startGrid("grid-1");
    expect(res.ok).toBe(false);
    expect(paperState.orders).toHaveLength(0);
    expect(readGridState("grid-1")).toBeUndefined();
  });

  it("respects warmup_candles, retains anchor on indeterminate mark candles, reads feeds, and replays backfill batches via onEachClose", async () => {
    gridRuntime.configure(buildTestEnv({ now: atLastCandle }));
    const crossFilter: Condition = {
      kind: "cross",
      left: { kind: "price", field: "close" },
      direction: "below",
      right: { kind: "constant", value: "41000" },
      timeframe: "1h",
    };
    const markStop: Condition = {
      kind: "compare",
      left: { kind: "price", field: "close", source: "mark" },
      op: "lt",
      right: { kind: "constant", value: "38000" },
      timeframe: "1h",
    };
    const feedFilter: Condition = {
      kind: "group",
      op: "all",
      of: [
        crossFilter,
        {
          kind: "external_feed",
          feed: "funding_rate",
          op: "lt",
          value: "0.01",
        },
      ],
    };

    const grid = makeGrid({
      trend_filter: feedFilter,
      stop_out: [markStop],
    });
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // Only 1 candle (< warmup 2 for cross_below) -> must neither evaluate nor stamp anchor.
    testCandles = [makeCandle(0, "40000")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 0);
    expect(readGridState("grid-1")?.lastEvaluatedAnchorMs).toBeUndefined();
    expect(paperState.orders).toHaveLength(4);

    // 2 candles arrive, mark candles initially empty (indeterminate) -> anchor must NOT lock out retry!
    testCandles = [makeCandle(0, "42000"), makeCandle(1, "40000")];
    testMarkCandles = [];
    testFeeds = [
      { feed: "funding_rate", symbol: "BTCUSDT", source: "bitunix", value: "0.001", asOfMs: Date.now() },
    ];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", HOUR_MS);
    expect(readGridState("grid-1")?.lastEvaluatedAnchorMs).toBeUndefined();

    // Once mark candles arrive (>= 38000), re-evaluating SAME anchor progresses cleanly!
    testMarkCandles = [makeCandle(0, "42000"), makeCandle(1, "40500")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", HOUR_MS);
    expect(readGridState("grid-1")?.lastEvaluatedAnchorMs).toBe(HOUR_MS);
    expect(readGridState("grid-1")?.lastTrendFilter).toBe(true);

    // Reconnect/backfill batch delivers intermediate candle dropping below 38000 before recovering -> onEachClose triggers stop_out!
    const series = [
      makeCandle(0, "42000"),
      makeCandle(1, "40500"),
      makeCandle(2, "37000"),
      makeCandle(3, "43000"),
    ];
    const loop = new RuleEvaluationLoop({
      readCandles: () => series,
      readRules: () => [],
      onEachClose: (sym, tf, anchorMs) => {
        testCandles = series.filter((c) => c.open_time_ms <= anchorMs);
        testMarkCandles = testCandles;
        void gridRuntime.onGridCandleClose(sym, tf, anchorMs);
      },
    });
    // Prime high-water mark at anchor 1 (HOUR_MS), then backfill batch closes 2 and 3.
    loop.observeCandles(
      "BTCUSDT",
      "1h",
      [
        { time: 0 },
        { time: HOUR_MS },
        { time: 2 * HOUR_MS },
      ],
    );
    loop.observeCandles(
      "BTCUSDT",
      "1h",
      [
        { time: 0 },
        { time: HOUR_MS },
        { time: 2 * HOUR_MS },
        { time: 3 * HOUR_MS },
        { time: 4 * HOUR_MS },
      ],
    );

    await vi.waitFor(() => {
      expect(readGridState("grid-1")?.status).toBe("closed");
      expect(readGridState("grid-1")?.stopReason).toBe("stop_out");
    });
  });

  it("coalesces concurrent fills arriving mid-self-mutation, protects recordBotExit on partial close, and reserves balance across grids", async () => {
    // 1. Cumulative balance reservation across two grids + disabled unstarted draft + manual order block.
    const draftDisabled = makeGrid({ id: "grid-draft", enabled: false });
    saveGrid(draftDisabled);

    const gridA = makeGrid({
      id: "grid-a",
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "6000" },
    });
    const gridB = makeGrid({
      id: "grid-b",
      side: "short",
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "5000" },
      stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "gt",
        right: { kind: "constant", value: "45000" },
        timeframe: "1h",
      },
    ],
    });
    saveGrid(gridA);
    saveGrid(gridB);

    expect(await gridRuntime.startGrid("grid-a")).toEqual({ ok: true });
    expect(botsState.gridStates.get("grid-draft")?.status).toBe("armed");
    expect(await gridRuntime.startGrid("grid-b")).toEqual({
      ok: false,
      reason: "insufficient-balance",
    });

    // 2. Concurrent fill during self-mutation queues a trailing reconcile.
    const smallB = makeGrid({
      id: "grid-b-small",
      side: "short",
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
      stop_out: [
        {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "gt",
          right: { kind: "constant", value: "45000" },
          timeframe: "1h",
        },
      ],
    });
    saveGrid(smallB);
    // BUG-0875: a short level rests only above the price, so the short grid
    // starts inside its range: slot 1 (42000) rests, slot 0 (41000) is held back.
    setLivePrice("41500");
    expect(await gridRuntime.startGrid("grid-b-small")).toEqual({ ok: true });

    const gridC = makeGrid({
      id: "grid-c-eth",
      symbol: "ETHUSDT",
      lower_price: "2000",
      upper_price: "2400",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "1000" },
    });
    marketState.symbolMeta["ETHUSDT"] = {
      venue: "bitunix",
      symbol: "ETHUSDT",
      basePrecision: 2,
      quotePrecision: 1,
      minTradeVolume: new Decimal("0.01"),
      maxLimitOrderVolume: new Decimal("100"),
      symbolStatus: "OPEN",
      isApiSupported: true,
    };
    marketState.setPositionTiers("ETHUSDT", [
      { level: 1, startValue: null, endValue: null, leverage: 100, maintenanceMarginRate: new Decimal("0.005") },
    ]);
    const ethEntry = marketState.getOrCreateSymbol("ETHUSDT");
    ethEntry.lastPrice = new Decimal("2500");
    ethEntry.markPrice = new Decimal("2500");
    ethEntry.indexPrice = new Decimal("2500");
    ethEntry.lastUpdated = Date.now();
    ethEntry.lastPriceUpdatedAt = ethEntry.lastUpdated;
    ethEntry.markPriceUpdatedAt = ethEntry.lastUpdated;
    ethEntry.lastPriceSource = "ws";
    paperTradingService.onPrice("ETHUSDT", new Decimal("2500"));
    saveGrid(gridC);

    let injectedFill = false;
    const realPlace = tradeService.placeGridOrder.bind(tradeService);
    gridRuntime.configure(
      buildTestEnv({
        placeGridOrder: async (params) => {
          const out = await realPlace(params);
          if (!injectedFill && params.attribution.botId === "grid-c-eth") {
            injectedFill = true;
            // Price rises to 42100 -> fills smallB short slot 1 while gridRuntime.isSelfMutating() is true!
            setLivePrice("42100");
          }
          return out;
        },
      }),
    );

    expect(await gridRuntime.startGrid("grid-c-eth")).toEqual({ ok: true });
    await vi.waitFor(() => {
      expect(
        paperState.orders.some(
          (o) => o.clientOrderId === gridSlotCloseClientId("grid-b-small", 1),
        ),
      ).toBe(true);
    });

    // 3. Partial close (both 0 and 0.5) leaves position open -> stopGrid refuses position-remaining
    // WITHOUT calling recordBotExit AND WITHOUT entering a microtask retry loop!
    const recordExitSpy = vi.fn();
    let closeCalls = 0;
    const origClose = tradeService.closePosition.bind(tradeService);
    gridRuntime.configure(
      buildTestEnv({
        recordBotExit: recordExitSpy,
        closePosition: async (params) => {
          closeCalls += 1;
          return origClose(params);
        },
      }),
    );

    paperState.setConfig("failureMode", "partial");
    paperState.setConfig("partialFillRatio", "0");
    expect(await gridRuntime.stopGrid("grid-b-small", "manual")).toEqual({
      ok: false,
      reason: "position-remaining",
    });
    // Flush microtasks while failureMode === "partial" (ratio 0) is STILL active.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(closeCalls).toBe(1);
    expect(recordExitSpy).not.toHaveBeenCalled();

    paperState.setConfig("partialFillRatio", "0.5");
    expect(await gridRuntime.stopGrid("grid-b-small", "manual")).toEqual({
      ok: false,
      reason: "position-remaining",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(closeCalls).toBe(2);
    expect(recordExitSpy).not.toHaveBeenCalled();

    // Once the full grid share closes on a manual stop, the grid reaches closed
    // and the exit is attributed to the bot (FEAT-0820 review fix).
    paperState.setConfig("failureMode", "none");
    expect(await gridRuntime.stopGrid("grid-b-small", "manual")).toEqual({ ok: true });
    expect(readGridState("grid-b-small")?.status).toBe("closed");
    expect(recordExitSpy).toHaveBeenCalledTimes(1);
  });

  it("blocks startGrid on active/paused/stopping grids and propagates resume/reconcile refusals", async () => {
    const grid = makeGrid({
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
    });
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "invalid-state:active",
    });

    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "invalid-state:paused",
    });

    // Simulate kill switch engaging while paused -> resumeGrid must fail and revert to paused.
    paperExchange.cancelOpeningOrdersOwnedBy("grid-1");
    registerKillSwitch(() => true);
    const resumeRes = await gridRuntime.resumeGrid("grid-1");
    expect(resumeRes.ok).toBe(false);
    expect(readGridState("grid-1")?.status).toBe("paused");
    registerKillSwitch(null);

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.stopGrid("grid-1", "manual")).toEqual({ ok: true });
  });

  it("fires price stop_out without waiting for unwarmed trend_filter indicators and replays mark-price stop_out on cache update", async () => {
    const emaFilter: Condition = {
      kind: "compare",
      left: { kind: "indicator", indicator: { id: "ema", params: { period: 20 }, output: "value" } },
      op: "gt",
      right: { kind: "constant", value: "39000" },
      timeframe: "1h",
    };
    const markStop: Condition = {
      kind: "compare",
      left: { kind: "price", field: "close", source: "mark" },
      op: "lt",
      right: { kind: "constant", value: "38000" },
      timeframe: "1h",
    };

    const ensured: Array<[string, string, number | undefined]> = [];
    gridRuntime.configure(
      buildTestEnv({
        ensureMarkCandles: (sym, tf, req) => {
          ensured.push([sym, tf, req]);
          return undefined;
        },
      }),
    );

    saveGrid(makeGrid({ id: "grid-warmup", trend_filter: emaFilter }));
    expect(await gridRuntime.startGrid("grid-warmup")).toEqual({ ok: true });

    // Only 2 candles (< EMA(20) warmup): price stop_out below 38000 MUST still fire immediately.
    testCandles = [makeCandle(0, "42000"), makeCandle(1, "37000")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);
    expect(readGridState("grid-warmup")?.status).toBe("closed");
    expect(readGridState("grid-warmup")?.stopReason).toBe("stop_out");

    // Stale mark candle cache (only bucket 0 while closing anchor is bucket 1): must withhold stale data and replay when bucket 1 arrives!
    saveGrid(makeGrid({ id: "grid-mark", stop_out: [markStop] }));
    expect(await gridRuntime.startGrid("grid-mark")).toEqual({ ok: true });
    testCandles = [makeCandle(0, "42000"), makeCandle(1, "40500")];
    testMarkCandles = [makeCandle(0, "42000")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);
    expect(readGridState("grid-mark")?.lastEvaluatedAnchorMs).toBeUndefined();
    expect(ensured).toEqual([["BTCUSDT", "1h", 1 * HOUR_MS]]);

    testMarkCandles = [makeCandle(0, "42000"), makeCandle(1, "37500")];
    await gridRuntime.notifyMarkCandlesUpdated("BTCUSDT", "1h");
    expect(readGridState("grid-mark")?.status).toBe("closed");
    expect(readGridState("grid-mark")?.stopReason).toBe("stop_out");
  });

  it("fails open on unavailable trend_filter feeds with once-per-outage notice, blocks manual collision, and closes grids on book reset", async () => {
    const droppedNotices: Array<{ ruleId: string; feeds: string[] }> = [];
    gridRuntime.configure(
      buildTestEnv({
        now: atLastCandle,
        onDroppedTrendFilter: (info) => droppedNotices.push({ ruleId: info.ruleId, feeds: info.feeds }),
      }),
    );

    const grid = makeGrid({
      id: "grid-adr29",
      lower_price: "40000",
      upper_price: "42000",
      level_count: 2,
      sizing: { basis: "quote_budget", amount: "2000" },
      trend_filter: {
        kind: "external_feed",
        feed: "funding_rate",
        op: "lt",
        value: "0.01",
      },
    });
    saveGrid(grid);
    expect(await gridRuntime.startGrid("grid-adr29")).toEqual({ ok: true });

    // 1. Live feed healthy -> negative check withdraws entries cleanly.
    testFeeds = [
      { feed: "funding_rate", symbol: "BTCUSDT", source: "bitunix", value: "0.05", asOfMs: 2 * HOUR_MS },
    ];
    testCandles = [makeCandle(0, "42000"), makeCandle(1, "42000")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);
    expect(paperState.orders).toHaveLength(0);

    // 2. Manual paper order on reserved active (BTCUSDT, long) slot must be blocked!
    await expect(
      paperExchange.handle("/api/orders", {
        type: "place-order",
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "MARKET",
        qty: "0.01",
        tradeSide: "OPEN",
        origin: "manual",
      }),
    ).rejects.toThrow("settings.automation.orderRefusedPositionOpen");

    // 3. Feed outage -> ADR-0029 fail-open rebuilds entries and signals ONCE per outage across consecutive closes.
    testFeeds = [];
    testCandles.push(makeCandle(2, "42100"), makeCandle(3, "42200"));
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 3 * HOUR_MS);
    expect(droppedNotices).toEqual([{ ruleId: "grid-adr29", feeds: ["funding_rate"] }]);
    expect(paperState.orders).toHaveLength(2);

    // 4. Book reset closes occupying grids rather than leaving stale active states.
    paperTradingService.resetBook();
    expect(readGridState("grid-adr29")?.status).toBe("closed");

    // 5. Active/paused grids maintain independent marketWatcher kline & price subscriptions across lifecycle and release on stop.
    const watcher = { register: vi.fn(), unregister: vi.fn() };
    gridRuntime.configure(
      buildTestEnv({
        syncSubscriptions: () => syncGridMarketSubscriptions(watcher),
      }),
    );
    saveGrid(makeGrid({ id: "grid-sub", evaluation_timeframe: "1h", stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: "38000" },
        timeframe: "4h",
      },
    ] }));
    expect(await gridRuntime.startGrid("grid-sub")).toEqual({ ok: true });
    expect(watcher.register).toHaveBeenCalledWith("BTCUSDT", "price", "stateless");
    expect(watcher.register).toHaveBeenCalledWith("BTCUSDT", "kline_4h", "stateless");
    expect(watcher.register).toHaveBeenCalledWith("BTCUSDT", "kline_1h", "stateless");

    expect(await gridRuntime.stopGrid("grid-sub", "manual")).toEqual({ ok: true });
    expect(watcher.unregister).toHaveBeenCalledWith("BTCUSDT", "price", "stateless");
    expect(watcher.unregister).toHaveBeenCalledWith("BTCUSDT", "kline_4h", "stateless");
    expect(watcher.unregister).toHaveBeenCalledWith("BTCUSDT", "kline_1h", "stateless");
    syncGridMarketSubscriptions(null);
  });
});

describe("FEAT-0879 review 3 R1 — a live grid watches the market while paper is off", () => {
  it("holds price and candle subscriptions for a running live grid only", () => {
    paperState.setEnabled(false);
    saveGrid(makeGrid({ id: "grid-paper-off" }));
    saveGrid(makeGrid({ id: "grid-live", symbol: "ETHUSDT", consequence_level: "send" }));
    writeGridState("grid-paper-off", { status: "active" });
    writeGridState("grid-live", { status: "active", liveAccountId: "acc-1" });
    const watcher = { register: vi.fn(), unregister: vi.fn() };

    syncGridMarketSubscriptions(watcher);

    expect(watcher.register).toHaveBeenCalledWith("ETHUSDT", "price", "stateless");
    expect(watcher.register).toHaveBeenCalledWith("ETHUSDT", "kline_1h", "stateless");
    expect(watcher.register).not.toHaveBeenCalledWith("BTCUSDT", "price", "stateless");
    syncGridMarketSubscriptions(null);
  });
});

describe("FEAT-0851 — one-shot start trigger and relative range (ADR-0027 points 11–12)", () => {
  /** Candle `i` closes at `(i + 1)` hours; the clock is set past the close under test. */
  let clockMs = 0;

  const closeAbove = (value: string): Condition => ({
    kind: "compare",
    left: { kind: "price", field: "close" },
    op: "gt",
    right: { kind: "constant", value },
    timeframe: "1h",
  });

  const RELATIVE = { below_pct: "5", above_pct: "5", stop_pct: "10" };

  function relativeGrid(overrides: Partial<GridDocument> = {}): GridDocument {
    const { lower_price: _lower, upper_price: _upper, ...rest } = makeGrid({
      stop_out: [],
      relative_range: RELATIVE,
      ...overrides,
    });
    return rest;
  }

  const ownOrders = () => paperState.orders.filter((o) => o.botId === "grid-1");

  beforeEach(() => {
    // Candles 0 and 1 closed; the trader arms half an hour after candle 1 closed.
    clockMs = 2.5 * HOUR_MS;
    gridRuntime.configure(buildTestEnv({ now: () => clockMs }));
  });

  it("arms a grid with a trigger: it waits, holds nothing, and can be disarmed", async () => {
    saveGrid(makeGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    const waiting = readGridState("grid-1");
    expect(waiting?.status).toBe("waiting");
    expect(waiting?.armedAt).toBe(clockMs);
    expect(ownOrders()).toHaveLength(0);
    expect(isGridSlotReservedForOther("BTCUSDT", "long", "other-bot")).toBe(false);
    // Nothing to pause while it waits.
    expect((await gridRuntime.pauseGrid("grid-1")).ok).toBe(false);

    expect(await gridRuntime.disarmGrid("grid-1")).toEqual({ ok: true });
    expect(readGridState("grid-1")?.status).toBe("armed");
  });

  it("starts on the first close the trigger reads true, not on a false one", async () => {
    saveGrid(makeGrid({ start_trigger: closeAbove("46000") }));
    await gridRuntime.startGrid("grid-1");

    testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000"), makeCandle(2, "45500")];
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);
    expect(readGridState("grid-1")?.status).toBe("waiting");
    expect(ownOrders()).toHaveLength(0);

    testCandles.push(makeCandle(3, "46500"));
    clockMs = 4 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 3 * HOUR_MS);
    expect(readGridState("grid-1")?.status).toBe("active");
    expect(ownOrders().length).toBeGreaterThan(0);
  });

  it("does not fire on a close from before it was armed, nor on a stale one", async () => {
    saveGrid(makeGrid({ start_trigger: closeAbove("44000") }));
    await gridRuntime.startGrid("grid-1");

    // Candle 1 closed at 2h, before arming at 2.5h: a backfill must not start it.
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);
    expect(readGridState("grid-1")?.status).toBe("waiting");

    // Candle 2 closed at 3h, but the clock is already past candle 3's close.
    testCandles.push(makeCandle(2, "45000"));
    clockMs = 4 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);
    expect(readGridState("grid-1")?.status).toBe("waiting");
    expect(ownOrders()).toHaveLength(0);
  });

  it("neither fires nor consumes the trigger on an indeterminate reading", async () => {
    const needsHistory: Condition = {
      kind: "compare",
      left: { kind: "indicator", indicator: { id: "sma", params: { period: 20 } } },
      op: "gt",
      right: { kind: "constant", value: "0" },
      timeframe: "1h",
    };
    saveGrid(makeGrid({ start_trigger: needsHistory }));
    await gridRuntime.startGrid("grid-1");

    testCandles.push(makeCandle(2, "45000"));
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    const state = readGridState("grid-1");
    expect(state?.status).toBe("waiting");
    expect(state?.lastEvaluatedAnchorMs).toBeUndefined();
  });

  it("closes a refused triggered start with start_refused, writes nothing, and does not retry", async () => {
    // A budget the 10 000 paper balance cannot carry.
    saveGrid(
      makeGrid({
        start_trigger: closeAbove("44000"),
        sizing: { basis: "quote_budget", amount: "40000" },
      }),
    );
    await gridRuntime.startGrid("grid-1");

    testCandles.push(makeCandle(2, "45000"));
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    const refused = readGridState("grid-1");
    expect(refused?.status).toBe("closed");
    expect(refused?.stopReason).toBe("start_refused");
    expect(refused?.startRefusedReason).toBe("insufficient-balance");
    expect(ownOrders()).toHaveLength(0);

    testCandles.push(makeCandle(3, "45500"));
    clockMs = 4 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 3 * HOUR_MS);
    expect(readGridState("grid-1")?.status).toBe("closed");

    // Starting it again arms it again: one shot per run.
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(readGridState("grid-1")?.status).toBe("waiting");
  });

  it("anchors a manual relative start on the last closed candle and keeps the ladder inside the range", async () => {
    saveGrid(relativeGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    const state = readGridState("grid-1");
    expect(state?.status).toBe("active");
    expect(state?.rangeAnchor).toBe("45000");
    const prices = ownOrders().map((o) => new Decimal(o.price ?? "0"));
    expect(prices.length).toBeGreaterThan(0);
    for (const price of prices) {
      expect(price.gte("42750") && price.lte("47250")).toBe(true);
    }
  });

  it("anchors a triggered relative start on the close the trigger fired on", async () => {
    saveGrid(relativeGrid({ start_trigger: closeAbove("45500") }));
    await gridRuntime.startGrid("grid-1");

    testCandles.push(makeCandle(2, "46000"));
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    expect(readGridState("grid-1")?.status).toBe("active");
    expect(readGridState("grid-1")?.rangeAnchor).toBe("46000");
  });

  it("stops a relative grid on a close through its resolved stop", async () => {
    saveGrid(relativeGrid());
    await gridRuntime.startGrid("grid-1"); // anchor 45000 -> stop 40500

    testCandles.push(makeCandle(2, "41000"));
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);
    expect(readGridState("grid-1")?.status).toBe("active");

    testCandles.push(makeCandle(3, "40400"));
    clockMs = 4 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 3 * HOUR_MS);
    const stopped = readGridState("grid-1");
    expect(stopped?.status).toBe("closed");
    expect(stopped?.stopReason).toBe("stop_out");
  });

  it("refuses a manual relative start without a closed candle to anchor on", async () => {
    testCandles = [];
    saveGrid(relativeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "range-anchor-unavailable",
    });
    expect(readGridState("grid-1")?.status ?? "armed").toBe("armed");
  });

  it("fetches the anchor of a manual relative start, so a symbol no chart follows still starts", async () => {
    const asked: Array<{ symbol: string; timeframe: string }> = [];
    gridRuntime.configure(
      buildTestEnv({
        now: () => clockMs,
        // Nothing subscribes an `armed` grid, so its observed series is empty.
        readCandles: () => [],
        fetchClosedClose: async (symbol, timeframe) => {
          asked.push({ symbol, timeframe });
          return "45500";
        },
      }),
    );
    saveGrid(relativeGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(asked).toEqual([{ symbol: "BTCUSDT", timeframe: "1h" }]);
    const state = readGridState("grid-1");
    expect(state?.status).toBe("active");
    expect(state?.rangeAnchor).toBe("45500");
  });

  it("refuses a manual relative start on a series no close has refreshed", async () => {
    // The series still holds candle 1, but four hours have passed since it closed.
    gridRuntime.configure(
      buildTestEnv({
        now: () => 6.5 * HOUR_MS,
        readCandles: () => [makeCandle(1, "45000")],
        fetchClosedClose: async () => undefined,
      }),
    );
    saveGrid(relativeGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "range-anchor-unavailable",
    });
    expect(readGridState("grid-1")?.status ?? "armed").toBe("armed");
  });

  it("falls back to the observed series when the anchor fetch fails", async () => {
    gridRuntime.configure(
      buildTestEnv({
        now: () => clockMs,
        fetchClosedClose: async () => {
          throw new Error("venue unreachable");
        },
      }),
    );
    saveGrid(relativeGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(readGridState("grid-1")?.rangeAnchor).toBe("45000");
  });
});

describe("BUG-0875 — a grid start never buys or sells through the market", () => {
  /** Opening orders of a grid, by the price of the line they rest on. */
  function restingOpens(gridId: string): string[] {
    return paperState.orders
      .filter((o) => o.botId === gridId && o.tradeSide === "OPEN")
      .map((o) => o.price ?? "")
      .sort();
  }

  it("places a long grid's opening orders only below the price it starts at", async () => {
    // Lines 40000 / 41000 / 42000 / 43000 / 44000; long slots open on 40000..43000.
    setLivePrice("42500");
    saveGrid(makeGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    expect(restingOpens("grid-1")).toEqual(["40000", "41000", "42000"]);
    setLivePrice("42500");
    expect(paperState.fills.filter((f) => f.botId === "grid-1")).toHaveLength(0);
    expect(paperState.positions.filter((p) => p.botId === "grid-1")).toHaveLength(0);
  });

  it("places a short grid's opening orders only above the price it starts at", async () => {
    // Short slots open on the upper lines 41000..44000.
    setLivePrice("41500");
    saveGrid(
      makeGrid({
        side: "short",
        stop_out: [
          {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "constant", value: "46000" },
            timeframe: "1h",
          },
        ],
      }),
    );

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    expect(restingOpens("grid-1")).toEqual(["42000", "43000", "44000"]);
    setLivePrice("41500");
    expect(paperState.fills.filter((f) => f.botId === "grid-1")).toHaveLength(0);
  });

  it("places a skipped level only once the price has reached the line above it", async () => {
    setLivePrice("42500");
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(restingOpens("grid-1")).not.toContain("43000");

    // Past 43000 but short of 44000: 43000 is the line last crossed, so it stays empty.
    setLivePrice("43500");
    await gridRuntime.reconcileGrid("grid-1");
    expect(restingOpens("grid-1")).not.toContain("43000");

    setLivePrice("44000");

    await vi.waitFor(() => {
      expect(restingOpens("grid-1")).toContain("43000");
    });
    expect(paperState.fills.filter((f) => f.botId === "grid-1")).toHaveLength(0);
  });

  it("never buys back on the line it just sold on, however the book is reconciled", async () => {
    // Long slot 2 buys on 42000 and sells on 43000; slot 3 opens on 43000.
    setLivePrice("42500");
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    setLivePrice("41900");
    await vi.waitFor(() => {
      expect(paperState.fills.filter((f) => f.clientOrderId === "grid:grid-1:s2:open")).toHaveLength(1);
      expect(paperState.orders.some((o) => o.clientOrderId === "grid:grid-1:s2:close")).toBe(true);
    });
    setLivePrice("43000");
    await vi.waitFor(() => {
      expect(paperState.fills.filter((f) => f.clientOrderId === "grid:grid-1:s2:close")).toHaveLength(1);
      expect(restingOpens("grid-1")).toContain("42000");
    });

    // A tick above the line sold on, a book reconcile, then a tick back down to it.
    setLivePrice("43100");
    await gridRuntime.reconcileGrid("grid-1");
    expect(restingOpens("grid-1")).not.toContain("43000");
    setLivePrice("43000");
    await gridRuntime.reconcileGrid("grid-1");

    expect(paperState.fills.filter((f) => f.clientOrderId === "grid:grid-1:s3:open")).toHaveLength(0);
    expect(restingOpens("grid-1")).not.toContain("43000");
  });

  async function sellOnFortyThreeThousand(): Promise<void> {
    setLivePrice("42500");
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    setLivePrice("41900");
    await vi.waitFor(() => {
      expect(paperState.orders.some((o) => o.clientOrderId === "grid:grid-1:s2:close")).toBe(true);
    });
    setLivePrice("43000");
    await vi.waitFor(() => {
      expect(paperState.fills.filter((f) => f.clientOrderId === "grid:grid-1:s2:close")).toHaveLength(1);
    });
  }

  it("releases the level again once the price reaches the line above it after the sell (BUG-0896)", async () => {
    await sellOnFortyThreeThousand();
    await gridRuntime.reconcileGrid("grid-1");
    expect(restingOpens("grid-1")).not.toContain("43000");

    setLivePrice("44000");

    await vi.waitFor(() => {
      expect(restingOpens("grid-1")).toContain("43000");
    });
  });

  it("does not let a price touch recorded before the latest own fill override that fill (BUG-0896)", async () => {
    await sellOnFortyThreeThousand();
    // A tick above the line sold on, so the level could rest as a maker.
    setLivePrice("43100");
    // A touch from before the sell, however its clock reads: an own fill is newer.
    patchGridState("grid-1", {
      lastTouch: { price: "45000", direction: "up", afterFillId: "a-fill-that-is-no-longer-the-latest" },
    });

    await gridRuntime.reconcileGrid("grid-1");

    expect(restingOpens("grid-1")).not.toContain("43000");
  });

  it("places a short grid's skipped level only once the price has reached the line below it", async () => {
    // Short slot 0 opens on 41000 and closes on 40000.
    setLivePrice("41500");
    saveGrid(
      makeGrid({
        side: "short",
        stop_out: [
          {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "constant", value: "46000" },
            timeframe: "1h",
          },
        ],
      }),
    );
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    setLivePrice("40500");
    await gridRuntime.reconcileGrid("grid-1");
    expect(restingOpens("grid-1")).not.toContain("41000");

    setLivePrice("40000");
    await vi.waitFor(() => {
      expect(restingOpens("grid-1")).toContain("41000");
    });
    expect(paperState.fills.filter((f) => f.botId === "grid-1")).toHaveLength(0);
  });

  it("refuses to start while the symbol has no price to place against", async () => {
    marketState.symbolMeta["SOLUSDT"] = {
      venue: "bitunix",
      symbol: "SOLUSDT",
      basePrecision: 2,
      quotePrecision: 2,
      minTradeVolume: new Decimal("0.01"),
      maxLimitOrderVolume: new Decimal("100000"),
      symbolStatus: "OPEN",
      isApiSupported: true,
    };
    saveGrid(
      makeGrid({
        id: "grid-sol",
        symbol: "SOLUSDT",
        lower_price: "60",
        upper_price: "70",
        sizing: { basis: "quote_budget", amount: "400" },
        stop_out: [
          {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "lt",
            right: { kind: "constant", value: "55" },
            timeframe: "1h",
          },
        ],
      }),
    );

    expect(await gridRuntime.startGrid("grid-sol")).toEqual({
      ok: false,
      reason: "price-unavailable",
    });
    expect(paperState.orders.filter((o) => o.botId === "grid-sol")).toHaveLength(0);
    expect(readGridState("grid-sol")?.status ?? "armed").not.toBe("active");
  });
});

describe("FEAT-0870 — open position on start", () => {
  function gridFills(gridId: string, clientOrderId?: string) {
    return paperState.fills.filter(
      (f) => f.botId === gridId && (clientOrderId === undefined || f.clientOrderId === clientOrderId),
    );
  }

  function restingByClientId(gridId: string): Map<string, string> {
    return new Map(
      paperState.orders
        .filter((o) => o.botId === gridId && o.clientOrderId)
        .map((o) => [o.clientOrderId as string, o.price ?? ""]),
    );
  }

  it("opens a long grid's levels above the start price at once and counters them", async () => {
    // Lines 40000..44000; slot 3 opens on 43000, above the 42500 start price.
    setLivePrice("42500");
    saveGrid(makeGrid({ open_on_start: true }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    // The paper book settles on the next price tick, as it does for any order.
    setLivePrice("42500");

    await vi.waitFor(() => {
      expect(gridFills("grid-1", "grid:grid-1:s3:open")).toHaveLength(1);
      expect(restingByClientId("grid-1").get("grid:grid-1:s3:close")).toBe("44000");
    });
    const resting = restingByClientId("grid-1");
    expect(resting.get("grid:grid-1:s0:open")).toBe("40000");
    expect(resting.get("grid:grid-1:s1:open")).toBe("41000");
    expect(resting.get("grid:grid-1:s2:open")).toBe("42000");
    expect(gridFills("grid-1")).toHaveLength(1);
  });

  it("opens a short grid's levels below the start price at once", async () => {
    setLivePrice("41500");
    saveGrid(
      makeGrid({
        side: "short",
        open_on_start: true,
        stop_out: [
          {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "constant", value: "46000" },
            timeframe: "1h",
          },
        ],
      }),
    );

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    setLivePrice("41500");

    // Short slot 0 opens on 41000, below 41500, and closes on 40000.
    await vi.waitFor(() => {
      expect(gridFills("grid-1", "grid:grid-1:s0:open")).toHaveLength(1);
      expect(restingByClientId("grid-1").get("grid:grid-1:s0:close")).toBe("40000");
    });
    expect(gridFills("grid-1")).toHaveLength(1);
  });

  it("buys through the price at the start only, never above a level afterwards", async () => {
    setLivePrice("42500");
    saveGrid(makeGrid({ open_on_start: true }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    setLivePrice("42500");
    await vi.waitFor(() => {
      expect(restingByClientId("grid-1").has("grid:grid-1:s3:close")).toBe(true);
    });
    // The start is the one entry that may fill above its own line (43000).
    expect(gridFills("grid-1", "grid:grid-1:s3:open")[0].price).toBe("42500");

    // The counter-order fills, the slot is flat again, and the price drops back.
    setLivePrice("44500");
    await vi.waitFor(() => {
      expect(gridFills("grid-1", "grid:grid-1:s3:close")).toHaveLength(1);
    });
    setLivePrice("42800");
    await gridRuntime.reconcileGrid("grid-1");
    setLivePrice("42900");
    await gridRuntime.reconcileGrid("grid-1");

    // Whatever happens after the start, an entry is never bought above 43000.
    for (const fill of gridFills("grid-1", "grid:grid-1:s3:open")) {
      expect(new Decimal(fill.price).lte("43000")).toBe(true);
    }
  });

  it("leaves the levels above the price waiting when the option is off", async () => {
    setLivePrice("42500");
    saveGrid(makeGrid({ open_on_start: false }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    setLivePrice("42500");
    await gridRuntime.reconcileGrid("grid-1");

    expect(gridFills("grid-1")).toHaveLength(0);
    expect(restingByClientId("grid-1").has("grid:grid-1:s3:open")).toBe(false);
  });
});

describe("FEAT-0873 — a price stop fires on the mark price inside the candle", () => {
  function tick(last: string, mark: string = last): void {
    const entry = marketState.getOrCreateSymbol("BTCUSDT");
    entry.lastPrice = new Decimal(last);
    entry.markPrice = new Decimal(mark);
    entry.lastUpdated = Date.now();
    entry.markPriceUpdatedAt = Date.now();
    paperTradingService.onPrice("BTCUSDT", new Decimal(last));
  }

  it("stops a long grid on a mark tick through its 38000 stop, before any close", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    tick("37990");

    await vi.waitFor(() => {
      expect(readGridState("grid-1")?.status).toBe("closed");
    });
    expect(readGridState("grid-1")?.stopReason).toBe("price_stop");
    expect(paperState.orders.filter((o) => o.botId === "grid-1")).toHaveLength(0);
    expect(
      paperState.positions.filter((p) => p.botId === "grid-1" && new Decimal(p.amount).gt(0)),
    ).toHaveLength(0);
  });

  it("keeps a refused price stop armed while the book cannot be read, and fires it later (review #12)", async () => {
    let unreadable = false;
    gridRuntime.configure(buildTestEnv({ bookUnreadable: () => unreadable }));
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // A live book owed a read: the stop is refused and nothing re-registers it.
    unreadable = true;
    const stop = vi.spyOn(gridRuntime, "stopGrid");
    tick("37990");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readGridState("grid-1")?.status).toBe("active");
    // Within the wait it is not fired on every tick.
    tick("37985");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stop).toHaveBeenCalledTimes(1);
    stop.mockRestore();

    unreadable = false;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
    try {
      tick("37980");
      await vi.waitFor(() => expect(readGridState("grid-1")?.status).toBe("closed"));
      expect(readGridState("grid-1")?.stopReason).toBe("price_stop");
    } finally {
      clock.mockRestore();
    }
  });

  it("backs off a price stop that keeps failing instead of retrying it every 2 s", async () => {
    let unreadable = false;
    gridRuntime.configure(buildTestEnv({ bookUnreadable: () => unreadable }));
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    unreadable = true;
    const stop = vi.spyOn(gridRuntime, "stopGrid");
    tick("37990");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stop).toHaveBeenCalledTimes(1);

    // The 2 s wait is over: a second try, which fails again.
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(Date.now() + 5_000);
    tick("37985");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stop).toHaveBeenCalledTimes(2);
    const secondFailure = Date.now();

    // 3 s after the second failure: the wait has doubled to 4 s, so no third try.
    clock.mockReturnValue(secondFailure + 3_000);
    tick("37980");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stop).toHaveBeenCalledTimes(2);
    clock.mockRestore();
    stop.mockRestore();
  });

  it("reads the mark price, not the last price", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    tick("37990", "38500");
    await gridRuntime.reconcileGrid("grid-1");

    expect(readGridState("grid-1")?.status).toBe("active");
  });

  it("leaves an indicator stop to the candle close", async () => {
    saveGrid(
      makeGrid({
        stop_out: [
          {
            kind: "compare",
            left: { kind: "indicator", indicator: { id: "sma", params: { period: 2 } } },
            op: "lt",
            right: { kind: "constant", value: "38000" },
            timeframe: "1h",
          },
        ],
      }),
    );
    // FEAT-0874: no price stop, so the liquidation is unchecked and needs the trader's word.
    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "liquidation-unconfirmed:no-price-stop",
    });
    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: true,
    });

    tick("30000");
    await gridRuntime.reconcileGrid("grid-1");

    expect(readGridState("grid-1")?.status).toBe("active");
  });

  it("stops once, however many ticks pass the line", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    const stopSpy = vi.spyOn(gridRuntime, "stopGrid");

    tick("37990");
    tick("37900");
    tick("37800");

    await vi.waitFor(() => {
      expect(readGridState("grid-1")?.status).toBe("closed");
    });
    tick("37700");
    expect(stopSpy).toHaveBeenCalledTimes(1);
    stopSpy.mockRestore();
  });
});

describe("FEAT-0873 — a price stop belongs to a running grid only", () => {
  // Guard, not a regression: the stopping path already finishes the stop and
  // drops the registration. The test pins that a stale "stopping" record can
  // never turn into a second stop.
  it("never turns a stale stopping record into a second stop", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // A crash between cancel and close leaves the record at "stopping"; the
    // registration from the start must not survive a reconcile in that state.
    patchGridState("grid-1", { status: "stopping", stopReason: "manual" });
    await gridRuntime.reconcileGrid("grid-1");

    const entry = marketState.getOrCreateSymbol("BTCUSDT");
    entry.lastPrice = new Decimal("37990");
    entry.markPrice = new Decimal("37990");
    paperTradingService.onPrice("BTCUSDT", new Decimal("37990"));
    await vi.waitFor(() => {
      expect(readGridState("grid-1")?.stopReason).toBe("manual");
    });
  });
});

describe("FEAT-0873 — a symbol without a mark price still honours its price stop", () => {
  it("stops on the last price when the feed carries no mark price", async () => {
    const entryBefore = marketState.getOrCreateSymbol("BTCUSDT");
    const savedMark = entryBefore.markPrice;
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // The paper account already falls back to the last price; so must the stop.
    const entry = marketState.getOrCreateSymbol("BTCUSDT");
    entry.markPrice = undefined;
    entry.lastPrice = new Decimal("37990");
    paperTradingService.onPrice("BTCUSDT", new Decimal("37990"));
    try {
      await vi.waitFor(() => {
        expect(readGridState("grid-1")?.status).toBe("closed");
      });
      expect(readGridState("grid-1")?.stopReason).toBe("price_stop");
    } finally {
      entry.markPrice = savedMark;
    }
  });
});

describe("FEAT-0869 — a grid books its fills at its own leverage", () => {
  const accountLeverage = tradeState.leverage;
  afterEach(() => {
    tradeState.leverage = accountLeverage;
  });

  it("rests its opening orders with the grid's leverage and opens the position at it", async () => {
    tradeState.leverage = "20";
    saveGrid(makeGrid({ leverage: "7" }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    const opening = paperState.orders.filter((o) => o.tradeSide === "OPEN");
    expect(opening.length).toBeGreaterThan(0);
    expect(opening.every((o) => o.leverage === "7")).toBe(true);

    setLivePrice("42900");
    await vi.waitFor(() => expect(paperState.positions).toHaveLength(1));
    expect(paperState.positions[0].leverage).toBe("7");
  });
});

describe("FEAT-0871 — a neutral grid trades both directions around a buffer line", () => {
  const LINES = ["40000", "41000", "42000", "43000", "44000"];
  const neutralStops: Condition[] = [
    {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "lt",
      right: { kind: "constant", value: "38000" },
      timeframe: "1h",
    },
    {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: "46000" },
      timeframe: "1h",
    },
  ];
  const neutralGrid = (overrides: Partial<GridDocument> = {}): GridDocument =>
    makeGrid({ side: "neutral", stop_out: neutralStops, ...overrides });

  function gridOrders(gridId: string, tradeSide: "OPEN" | "CLOSE") {
    return paperState.orders
      .filter((o) => o.botId === gridId && o.tradeSide === tradeSide)
      .map((o) => `${o.side}@${o.price}`)
      .sort();
  }

  it.each([
    // start price → buffer line (nearest line) and the opening orders it leaves
    ["42100", "42000", ["BUY@40000", "BUY@41000", "SELL@43000", "SELL@44000"]],
    ["41400", "41000", ["BUY@40000", "SELL@42000", "SELL@43000", "SELL@44000"]],
    ["43900", "44000", ["BUY@40000", "BUY@41000", "BUY@42000", "BUY@43000"]],
    ["39000", "40000", ["SELL@41000", "SELL@42000", "SELL@43000", "SELL@44000"]],
  ])("starting at %s rests no opening order on the buffer line %s", async (start, buffer, expected) => {
    setLivePrice(start);
    saveGrid(neutralGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    const opens = gridOrders("grid-1", "OPEN");
    expect(opens).toEqual([...expected].sort());
    expect(opens.some((o) => o.endsWith(`@${buffer}`))).toBe(false);
    expect(LINES).toContain(buffer);
    expect(readGridState("grid-1")?.startPrice).toBe(start);
    expect(paperState.fills.filter((f) => f.botId === "grid-1")).toHaveLength(0);
  });

  it("counters a long level one step up and a short level one step down, each on its own position", async () => {
    setLivePrice("42100");
    saveGrid(neutralGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    // Down through 41000: the long level opens and its close rests on the buffer line.
    // A close carries the side of the position it closes, as the paper book reads it.
    setLivePrice("40900");
    await vi.waitFor(() => {
      expect(gridOrders("grid-1", "CLOSE")).toEqual(["BUY@42000"]);
    });
    const long = paperState.positions.find((p) => p.botId === "grid-1");
    expect(long?.side).toBe("long");

    // Up through 43000: the long level closes at 42000, the short level opens at 43000
    // and its close rests on the buffer line, attributed to a short position of the grid.
    setLivePrice("43100");
    await vi.waitFor(() => {
      expect(gridOrders("grid-1", "CLOSE")).toEqual(["SELL@42000"]);
    });
    const owned = paperState.positions.filter((p) => p.botId === "grid-1");
    expect(owned.map((p) => p.side)).toEqual(["short"]);
    const gridFills = paperState.fills.filter((f) => f.botId === "grid-1");
    // Both fills of the last tick settle in book order; a close names its position's side.
    expect(gridFills.map((f) => `${f.tradeSide}:${f.side}@${f.price}`).sort()).toEqual([
      "CLOSE:BUY@42000",
      "OPEN:BUY@41000",
      "OPEN:SELL@43000",
    ]);
    // The long level is open again below the price, the short one is not duplicated.
    expect(gridOrders("grid-1", "OPEN")).toContain("BUY@41000");
    expect(gridOrders("grid-1", "OPEN")).not.toContain("SELL@43000");
  });

  function seedBothPositions(): void {
    saveGrid(neutralGrid());
    patchGridState("grid-1", { status: "active", startPrice: "42100" });
    const position = (side: "long" | "short", positionId: string) => ({
      positionId,
      symbol: "BTCUSDT",
      side,
      amount: "0.02",
      entryPrice: side === "long" ? "41000" : "43000",
      leverage: "10",
      marginMode: "cross" as const,
      realizedPnl: "0",
      openedAt: Date.now(),
      origin: "bot" as const,
      botId: "grid-1",
      ruleId: "grid-1",
      strategyHash: "hash-1",
    });
    paperState.setPositions([position("long", "pos-long"), position("short", "pos-short")]);
  }

  it("closes both positions on a stop and records each as the bot's exit", async () => {
    seedBothPositions();
    const closePosition = vi.fn(async (params: { positionSide: string }) => {
      paperState.setPositions(paperState.positions.filter((p) => p.side !== params.positionSide));
      return {};
    });
    const recordBotExit = vi.fn();
    gridRuntime.configure(buildTestEnv({ closePosition, recordBotExit }));

    await expect(gridRuntime.stopGrid("grid-1", "manual")).resolves.toEqual({ ok: true });
    expect(closePosition.mock.calls.map((c) => c[0].positionSide).sort()).toEqual(["long", "short"]);
    expect(recordBotExit.mock.calls.map((c) => c[0]).sort()).toEqual(["pos-long", "pos-short"]);
  });

  it("records the exit of the position it closed when the other close is refused", async () => {
    seedBothPositions();
    const closePosition = vi.fn(async (params: { positionSide: string }) => {
      if (params.positionSide === "short") throw new Error("refused");
      paperState.setPositions(paperState.positions.filter((p) => p.side !== params.positionSide));
      return {};
    });
    const recordBotExit = vi.fn();
    gridRuntime.configure(buildTestEnv({ closePosition, recordBotExit }));

    expect((await gridRuntime.stopGrid("grid-1", "manual")).ok).toBe(false);
    expect(recordBotExit.mock.calls.map((c) => c[0])).toEqual(["pos-long"]);
  });

  it("reads no profit or loss off an entry the venue has not named yet (BUG-1037)", () => {
    const short = { side: "short", amount: "10", entryPrice: "0", leverage: "5" } as unknown as PaperPosition;

    // Taken as a price, 0 would be a loss of 610 and could fire a PnL stop.
    expect(defaultAccountSnapshot(makeGrid(), short, new Decimal(9000), [makeCandle(0, "61")])).toEqual({
      position_size: "-10",
      unrealised_pnl: "0",
      unrealised_pnl_percent: "0",
      exposure: "610",
      available_balance: "9000",
    });
  });

  it("reads both positions as one account: net size, summed PnL, the worse percentage", () => {
    const account = combineAccountSnapshots([
      { position_size: "0.02", unrealised_pnl: "30", unrealised_pnl_percent: "4", exposure: "820", available_balance: "9000" },
      { position_size: "-0.03", unrealised_pnl: "-45", unrealised_pnl_percent: "-9", exposure: "1290", available_balance: "9000" },
    ]);
    expect(account).toEqual({
      position_size: "-0.01",
      unrealised_pnl: "-15",
      unrealised_pnl_percent: "-9",
      exposure: "2110",
      available_balance: "9000",
    });
  });

  it("refuses to start while either direction holds a foreign position", async () => {
    setLivePrice("42100");
    await paperExchange.handle("/api/orders", {
      type: "place-order",
      symbol: "BTCUSDT",
      side: "SELL",
      orderType: "MARKET",
      qty: "0.01",
      tradeSide: "OPEN",
      origin: "manual",
    });
    saveGrid(neutralGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "slot-conflict:manual-position",
    });
    expect(paperState.orders.filter((o) => o.botId === "grid-1")).toHaveLength(0);
  });

  it("reserves both directions, so neither a long nor a short grid starts beside it", async () => {
    setLivePrice("42100");
    saveGrid(neutralGrid());
    saveGrid(makeGrid({ id: "grid-long" }));
    saveGrid(makeGrid({ id: "grid-short", side: "short", stop_out: [neutralStops[1]] }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    expect(await gridRuntime.startGrid("grid-long")).toEqual({
      ok: false,
      reason: "slot-conflict:other-grid",
    });
    expect(await gridRuntime.startGrid("grid-short")).toEqual({
      ok: false,
      reason: "slot-conflict:other-grid",
    });
    expect(isGridSlotReservedForOther("BTCUSDT", "long", undefined)).toBe(true);
    expect(isGridSlotReservedForOther("BTCUSDT", "short", undefined)).toBe(true);
  });

  it("refuses to start beside a running grid of either direction", async () => {
    setLivePrice("42100");
    saveGrid(makeGrid({ id: "grid-short", side: "short", stop_out: [neutralStops[1]] }));
    saveGrid(neutralGrid());
    expect(await gridRuntime.startGrid("grid-short")).toEqual({ ok: true });

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "slot-conflict:other-grid",
    });
  });

  it("a stop cancels every order and closes the open position", async () => {
    setLivePrice("42100");
    saveGrid(neutralGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    setLivePrice("43100");
    await vi.waitFor(() => {
      expect(paperState.positions.filter((p) => p.botId === "grid-1")).toHaveLength(1);
    });

    expect(await gridRuntime.stopGrid("grid-1", "manual")).toEqual({ ok: true });

    expect(paperState.orders.filter((o) => o.botId === "grid-1")).toHaveLength(0);
    expect(paperState.positions.filter((p) => p.botId === "grid-1")).toHaveLength(0);
    expect(readGridState("grid-1")?.status).toBe("closed");
  });

  it("fires the price stop above the range as well as below it", async () => {
    setLivePrice("42100");
    saveGrid(neutralGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    setLivePrice("46100");

    await vi.waitFor(() => {
      expect(readGridState("grid-1")?.status).toBe("closed");
    });
    expect(readGridState("grid-1")?.stopReason).toBe("price_stop");
  });

  it("rebuilds the same split after a reload, from the stored start price", async () => {
    setLivePrice("42100");
    saveGrid(neutralGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    const before = gridOrders("grid-1", "OPEN");

    // Reload while the price has moved: the split must not follow it.
    gridRuntime.configure(buildTestEnv({ referencePrice: () => new Decimal("43600") }));
    expect(await gridRuntime.reconcileGrid("grid-1")).toEqual({ ok: true });

    expect(gridOrders("grid-1", "OPEN")).toEqual(before);
  });
});

describe("FEAT-0874 — a start whose liquidation comes before its stop is refused", () => {
  const indicatorStop: Condition = {
    kind: "compare",
    left: { kind: "indicator", indicator: { id: "sma", params: { period: 2 } } },
    op: "lt",
    right: { kind: "constant", value: "38000" },
    timeframe: "1h",
  };
  const ownOrders = () => paperState.orders.filter((o) => o.botId === "grid-1");

  it("refuses a grid whose own leverage liquidates it before its stop", async () => {
    // 50x: the top level alone liquidates within 2 %, far above the 38000 stop.
    saveGrid(makeGrid({ leverage: "50" }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "liquidation-before-stop",
    });
    expect(ownOrders()).toHaveLength(0);
    expect(readGridState("grid-1")?.status ?? "armed").not.toBe("active");
  });

  it("refuses a confirmed start too: a proven liquidation is not a risk to accept", async () => {
    saveGrid(makeGrid({ leverage: "50" }));
    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: false,
      reason: "liquidation-before-stop",
    });
  });

  it("refuses a leverage above the venue's limit for the ladder's notional", async () => {
    marketState.setPositionTiers("BTCUSDT", [
      { level: 1, startValue: null, endValue: null, leverage: 2, maintenanceMarginRate: new Decimal("0.004") },
    ]);
    saveGrid(makeGrid({ leverage: "3" }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "leverage-above-limit",
    });
  });

  it("asks for a confirmation while the tiers are unknown, and starts once given", async () => {
    marketState.setPositionTiers("BTCUSDT", []);
    saveGrid(makeGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "liquidation-unconfirmed:tiers-unknown",
    });
    expect(ownOrders()).toHaveLength(0);
    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: true,
    });
  });

  it("lets a triggered start take the risk the trader accepted when arming, for that strategy only", async () => {
    const trigger: Condition = {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: "46000" },
      timeframe: "1h",
    };
    let clockMs = 2.5 * HOUR_MS;
    gridRuntime.configure(buildTestEnv({ now: () => clockMs }));
    saveGrid(makeGrid({ start_trigger: trigger, stop_out: [indicatorStop] }));

    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: true,
    });
    expect(readGridState("grid-1")?.liquidationRiskAcceptedHash).toBe(
      ruleSchema.gridContentHash(ruleSchema.validateGrid(makeGrid({ start_trigger: trigger, stop_out: [indicatorStop] }))),
    );

    testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000"), makeCandle(2, "46500")];
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    expect(readGridState("grid-1")?.status).toBe("active");
    // FEAT-0876: the run keeps what was accepted, so a resume does not ask again.
    expect(readGridState("grid-1")?.liquidationRisksAccepted).toEqual(["no-price-stop"]);
  });

  const above46000: Condition = {
    kind: "compare",
    left: { kind: "price", field: "close" },
    op: "gt",
    right: { kind: "constant", value: "46000" },
    timeframe: "1h",
  };

  it("refuses a start whose grid was edited while the tiers were loading", async () => {
    saveGrid(makeGrid());
    gridRuntime.configure(
      buildTestEnv({
        ensurePositionTiers: async () => {
          // The trader saves an edit while the venue answers.
          saveGrid(makeGrid({ leverage: "50" }));
        },
      }),
    );

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "grid-changed" });
    expect(ownOrders()).toHaveLength(0);
    expect(readGridState("grid-1")?.status ?? "armed").not.toBe("active");
  });

  it("asks for the confirmation when arming, before any trigger fires", async () => {
    gridRuntime.configure(buildTestEnv({ now: () => 2.5 * HOUR_MS }));
    saveGrid(makeGrid({ start_trigger: above46000, stop_out: [indicatorStop] }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "liquidation-unconfirmed:no-price-stop",
    });
    expect(readGridState("grid-1")?.status ?? "armed").toBe("armed");
  });

  it("refuses to arm a grid whose liquidation provably comes before its stop", async () => {
    gridRuntime.configure(buildTestEnv({ now: () => 2.5 * HOUR_MS }));
    saveGrid(makeGrid({ start_trigger: above46000, leverage: "50" }));

    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: false,
      reason: "liquidation-before-stop",
    });
    expect(readGridState("grid-1")?.status ?? "armed").toBe("armed");
  });

  it("refuses a triggered start whose risk is not the one the trader accepted when arming", async () => {
    let clockMs = 2.5 * HOUR_MS;
    gridRuntime.configure(buildTestEnv({ now: () => clockMs, ensurePositionTiers: async () => {} }));
    saveGrid(makeGrid({ start_trigger: above46000, stop_out: [indicatorStop] }));
    // Accepted: no price stop. The tiers were known then.
    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: true,
    });

    marketState.setPositionTiers("BTCUSDT", []);
    testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000"), makeCandle(2, "46500")];
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    const state = readGridState("grid-1");
    expect(state?.status).toBe("closed");
    expect(state?.stopReason).toBe("start_refused");
    expect(state?.startRefusedReason).toBe("liquidation-unconfirmed:no-price-stop,tiers-unknown");
    expect(ownOrders()).toHaveLength(0);
  });
});

describe("FEAT-0876 — a grid states its own leverage, and a resume is gated", () => {
  const indicatorStop: Condition = {
    kind: "compare",
    left: { kind: "indicator", indicator: { id: "sma", params: { period: 2 } } },
    op: "lt",
    right: { kind: "constant", value: "38000" },
    timeframe: "1h",
  };
  const above46000: Condition = {
    kind: "compare",
    left: { kind: "price", field: "close" },
    op: "gt",
    right: { kind: "constant", value: "46000" },
    timeframe: "1h",
  };
  const ownOrders = () => paperState.orders.filter((o) => o.botId === "grid-1");
  const opening = () => ownOrders().filter((o) => (o.clientOrderId ?? "").endsWith(":open"));
  const closing = () => ownOrders().filter((o) => (o.clientOrderId ?? "").endsWith(":close"));

  it("refuses to start a grid that states no leverage", async () => {
    saveGrid(makeGrid({ leverage: undefined }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "leverage-required" });
    expect(ownOrders()).toHaveLength(0);
    expect(readGridState("grid-1")?.status ?? "armed").toBe("armed");
  });

  it("refuses to arm a grid that states no leverage", async () => {
    gridRuntime.configure(buildTestEnv({ now: () => 2.5 * HOUR_MS }));
    saveGrid(makeGrid({ leverage: undefined, start_trigger: above46000 }));

    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: false,
      reason: "leverage-required",
    });
    expect(readGridState("grid-1")?.status ?? "armed").toBe("armed");
  });

  it("opens nothing new for a running grid that states no leverage, but keeps closing", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    setLivePrice("42900");
    await vi.waitFor(() => expect(closing()).toHaveLength(1));

    // A run stored before every grid had to state its leverage: its resting
    // openings carry none and would fill at the account's.
    expect(opening().length).toBeGreaterThan(0);
    saveGrid(makeGrid({ leverage: undefined }));
    expect(await gridRuntime.reconcileGrid("grid-1")).toEqual({ ok: true });

    expect(opening()).toHaveLength(0);
    expect(closing()).toHaveLength(1);
  });

  it("refuses to arm a relative grid that states no leverage, before any gate — FEAT-0876 D8", async () => {
    gridRuntime.configure(buildTestEnv({ now: () => 2.5 * HOUR_MS }));
    const { lower_price: _lower, upper_price: _upper, ...relative } = makeGrid({
      leverage: undefined,
      start_trigger: above46000,
      relative_range: { below_pct: "5", above_pct: "5", stop_pct: "10" },
      stop_out: [],
    });
    saveGrid(relative);

    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: false,
      reason: "leverage-required",
    });
  });

  it("refuses to start a grid that states no leverage before it reads the price", async () => {
    gridRuntime.configure(buildTestEnv({ referencePrice: () => null }));
    saveGrid(makeGrid({ leverage: undefined }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "leverage-required" });
  });

  it("accepts only the risks the trader was shown", async () => {
    saveGrid(makeGrid({ stop_out: [indicatorStop] }));

    expect(
      await gridRuntime.startGrid("grid-1", {
        confirmLiquidationRisk: true,
        acceptedRisks: ["tiers-unknown"],
      }),
    ).toEqual({ ok: false, reason: "liquidation-unconfirmed:no-price-stop" });
    expect(
      await gridRuntime.startGrid("grid-1", {
        confirmLiquidationRisk: true,
        acceptedRisks: ["no-price-stop"],
      }),
    ).toEqual({ ok: true });
  });

  it("accepts on resume only the risks the trader was shown", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    saveGrid(makeGrid({ stop_out: [indicatorStop] }));

    expect(
      await gridRuntime.resumeGrid("grid-1", {
        confirmLiquidationRisk: true,
        acceptedRisks: ["tiers-unknown"],
      }),
    ).toEqual({ ok: false, reason: "liquidation-unconfirmed:no-price-stop" });
    expect(readGridState("grid-1")?.status).toBe("paused");
  });

  it("keeps what was accepted for the run when a resume fails", async () => {
    saveGrid(makeGrid({ stop_out: [indicatorStop] }));
    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: true,
    });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    const acceptedHash = readGridState("grid-1")?.liquidationRiskAcceptedHash;

    // The tiers are gone, and the reconcile after the gate throws.
    marketState.setPositionTiers("BTCUSDT", []);
    let metaCalls = 0;
    gridRuntime.configure(
      buildTestEnv({
        ensurePositionTiers: async () => {},
        ensureSymbolMeta: async () => {
          metaCalls += 1;
          if (metaCalls >= 2) throw new Error("metadata unavailable mid-reconcile");
        },
      }),
    );
    expect(await gridRuntime.resumeGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: false,
      reason: "resume-failed",
    });

    expect(readGridState("grid-1")?.status).toBe("paused");
    expect(readGridState("grid-1")?.liquidationRisksAccepted).toEqual(["no-price-stop"]);
    expect(readGridState("grid-1")?.liquidationRiskAcceptedHash).toBe(acceptedHash);
  });

  it("refuses to resume a grid that states no leverage", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    saveGrid(makeGrid({ leverage: undefined }));

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({ ok: false, reason: "leverage-required" });
    expect(readGridState("grid-1")?.status).toBe("paused");
  });

  it("refuses a resume whose liquidation comes before its stop", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    saveGrid(makeGrid({ leverage: "50" }));

    expect(await gridRuntime.resumeGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: false,
      reason: "liquidation-before-stop",
    });
    expect(readGridState("grid-1")?.status).toBe("paused");
  });

  it("asks before a resume whose risk cannot be checked, and resumes once given", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    marketState.setPositionTiers("BTCUSDT", []);
    gridRuntime.configure(buildTestEnv({ ensurePositionTiers: async () => {} }));

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({
      ok: false,
      reason: "liquidation-unconfirmed:tiers-unknown",
    });
    expect(readGridState("grid-1")?.status).toBe("paused");
    expect(await gridRuntime.resumeGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: true,
    });
    expect(readGridState("grid-1")?.status).toBe("active");
  });

  it("does not ask again on resume for the risk the trader accepted at start", async () => {
    saveGrid(makeGrid({ stop_out: [indicatorStop] }));
    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: true,
    });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({ ok: true });
  });

  it("asks again on resume once the strategy was edited", async () => {
    saveGrid(makeGrid({ stop_out: [indicatorStop] }));
    expect(await gridRuntime.startGrid("grid-1", { confirmLiquidationRisk: true })).toEqual({
      ok: true,
    });
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });
    saveGrid(makeGrid({ stop_out: [indicatorStop], leverage: "9" }));

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({
      ok: false,
      reason: "liquidation-unconfirmed:no-price-stop",
    });
  });
});

describe("FEAT-0872 — a trailing grid moves its window on a closed candle", () => {
  const ownOrders = () => paperState.orders.filter((o) => o.botId === "grid-1");
  const openingIds = () =>
    ownOrders()
      .map((o) => o.clientOrderId ?? "")
      .filter((id) => id.endsWith(":open"))
      .sort();
  const openIds = (indices: number[]) =>
    indices.map((i) => gridSlotOpenClientId("grid-1", i)).sort();

  async function closeCandle(index: number, close: string): Promise<void> {
    testCandles = [...testCandles, makeCandle(index, close)];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", index * HOUR_MS);
  }

  it("moves up one step on a close beyond the next line, keeping each level's base quantity", async () => {
    saveGrid(
      makeGrid({
        sizing: { basis: "quote_budget", amount: "8000" },
        leverage: "5", trailing: { max_shifts: 2, limit_price: "60000" },
      }),
    );
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(openingIds()).toEqual(openIds([0, 1, 2, 3]));

    // 45000 is the line one step past the top, not beyond it.
    await closeCandle(2, "45000");
    expect(readGridState("grid-1")?.trailShifts).toBeUndefined();

    // Far beyond the next line still moves one step.
    await closeCandle(3, "47500");
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
    expect(openingIds()).toEqual(openIds([1, 2, 3, 4]));
    const top = ownOrders().find((o) => o.clientOrderId === gridSlotOpenClientId("grid-1", 4));
    expect(top?.price).toBe("44000");
    // The level it replaced bought 0.05; a fresh level at 44000 would buy 0.04.
    expect(top?.qty).toBe("0.05");

    await closeCandle(4, "47500");
    expect(readGridState("grid-1")?.trailShifts).toBe(2);
    // max_shifts reached: no further step.
    await closeCandle(5, "49000");
    expect(readGridState("grid-1")?.trailShifts).toBe(2);
    // Slot 5 opens at 45000, the live price itself, so it waits (BUG-0875).
    expect(openingIds()).toEqual(openIds([2, 3, 4]));
  });

  it("holds the window when the shifted ladder would exceed the venue's leverage limit (BUG-0897)", async () => {
    // The start window opens on 40000..43000 (notional 7040), the shifted one
    // on 41000..44000 (7240): the venue's first tier ends between them.
    marketState.setPositionTiers("BTCUSDT", [
      { level: 1, startValue: null, endValue: 7100, leverage: 10, maintenanceMarginRate: new Decimal("0.004") },
      { level: 2, startValue: 7100, endValue: null, leverage: 2, maintenanceMarginRate: new Decimal("0.01") },
    ]);
    saveGrid(
      makeGrid({
        leverage: "5",
        sizing: { basis: "quote_budget", amount: "8000" },
        trailing: { max_shifts: 2, limit_price: "60000" },
      }),
    );
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(openingIds()).toEqual(openIds([0, 1, 2, 3]));

    await closeCandle(3, "47500");

    expect(readGridState("grid-1")?.trailShifts ?? 0).toBe(0);
    expect(openingIds()).toEqual(openIds([0, 1, 2, 3]));
  });

  it("never moves on a tick, only on a close", async () => {
    saveGrid(makeGrid({ leverage: "5", trailing: { max_shifts: 5, limit_price: "60000" } }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    setLivePrice("47500");
    await gridRuntime.reconcileGrid("grid-1");
    expect(readGridState("grid-1")?.trailShifts).toBeUndefined();
    expect(openingIds()).toEqual(openIds([0, 1, 2, 3]));
  });

  it("stops before the outer line would pass the limit price", async () => {
    saveGrid(makeGrid({ leverage: "5", trailing: { max_shifts: 5, limit_price: "45500" } }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    await closeCandle(2, "47500");
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
    // The next outer line, 46000, lies past 45500.
    await closeCandle(3, "47500");
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
  });

  it("keeps the close of a level it moved past while that level holds a position", async () => {
    setLivePrice("40500");
    saveGrid(makeGrid({ leverage: "5", trailing: { max_shifts: 5, limit_price: "60000" } }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(openingIds()).toEqual(openIds([0]));

    setLivePrice("39990");
    await vi.waitFor(() =>
      expect(ownOrders().map((o) => o.clientOrderId)).toContain(gridSlotCloseClientId("grid-1", 0)),
    );

    await closeCandle(2, "45100");
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
    const ids = ownOrders().map((o) => o.clientOrderId);
    expect(ids).toContain(gridSlotCloseClientId("grid-1", 0));
    expect(ids).not.toContain(gridSlotOpenClientId("grid-1", 0));

    // Its close fills; the level it stood for never opens again.
    setLivePrice("41100");
    await vi.waitFor(() =>
      expect(ownOrders().map((o) => o.clientOrderId)).not.toContain(
        gridSlotCloseClientId("grid-1", 0),
      ),
    );
    await gridRuntime.reconcileGrid("grid-1");
    expect(ownOrders().map((o) => o.clientOrderId)).not.toContain(
      gridSlotOpenClientId("grid-1", 0),
    );
    expect(readGridState("grid-1")?.openSlots ?? []).not.toContain(0);
  });

  it("moves once per close even when the same close is evaluated again", async () => {
    // A stop on the mark price with no mark candles yet: the close stays
    // unrecorded and is replayed once the mark candles arrive.
    const markStop: Condition = {
      kind: "compare",
      left: { kind: "price", field: "close", source: "mark" },
      op: "lt",
      right: { kind: "constant", value: "38000" },
      timeframe: "1h",
    };
    saveGrid(makeGrid({ stop_out: [markStop], leverage: "5", trailing: { max_shifts: 5, limit_price: "60000" } }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    await closeCandle(2, "47500");
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
    expect(readGridState("grid-1")?.lastEvaluatedAnchorMs).toBeUndefined();

    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
  });

  it("caps a stored shift count at the document's max_shifts", async () => {
    saveGrid(makeGrid({ leverage: "5", trailing: { max_shifts: 2, limit_price: "60000" } }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    patchGridState("grid-1", { trailShifts: 7 });
    buildTestEnv().cancelOpeningOrdersOwnedBy("grid-1");

    expect(await gridRuntime.reconcileGrid("grid-1")).toEqual({ ok: true });
    expect(openingIds()).toEqual(openIds([2, 3, 4]));
  });

  it("rebuilds the moved window from the runtime record", async () => {
    saveGrid(makeGrid({ leverage: "5", trailing: { max_shifts: 5, limit_price: "60000" } }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    await closeCandle(2, "46500");
    expect(readGridState("grid-1")?.trailShifts).toBe(1);

    // A reload finds no opening orders and only the record.
    buildTestEnv().cancelOpeningOrdersOwnedBy("grid-1");
    expect(openingIds()).toEqual([]);
    gridRuntime.configure(buildTestEnv());
    expect(await gridRuntime.reconcileGrid("grid-1")).toEqual({ ok: true });
    expect(openingIds()).toEqual(openIds([1, 2, 3, 4]));
  });

  it("leaves stop_out where the trader set it", async () => {
    saveGrid(makeGrid({ leverage: "5", trailing: { max_shifts: 5, limit_price: "60000" } }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    await closeCandle(2, "45100");
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
    // Moved by the step, the stop would sit at 39000 and fire here.
    await closeCandle(3, "38500");
    expect(readGridState("grid-1")?.status).toBe("active");
    await closeCandle(4, "37900");
    expect(readGridState("grid-1")?.status).toBe("closed");
    expect(readGridState("grid-1")?.stopReason).toBe("stop_out");
  });

  it("moves a short grid down with the window below its start range", async () => {
    setLivePrice("39000");
    saveGrid(
      makeGrid({
        side: "short",
        stop_out: [
          {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "constant", value: "46000" },
            timeframe: "1h",
          },
        ],
        leverage: "5", trailing: { max_shifts: 5, limit_price: "30000" },
      }),
    );
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(openingIds()).toEqual(openIds([0, 1, 2, 3]));
    await closeCandle(2, "38900");
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
    expect(openingIds()).toEqual(openIds([-1, 0, 1, 2]));
    const bottom = ownOrders().find((o) => o.clientOrderId === gridSlotOpenClientId("grid-1", -1));
    expect(bottom?.price).toBe("40000");
    expect(bottom?.side).toBe("SELL");
  });
});

describe("FEAT-0872 — a trailing relative range moves its stop along", () => {
  let clockMs = 0;
  // Anchor 45000: range 42750–47250 in steps of 1125, stop at 40500.
  function relativeTrailingGrid(): GridDocument {
    const { lower_price: _lower, upper_price: _upper, ...rest } = makeGrid({
      stop_out: [],
      relative_range: { below_pct: "5", above_pct: "5", stop_pct: "10" },
      leverage: "5", trailing: { max_shifts: 5, limit_price: "60000" },
    });
    return rest;
  }

  beforeEach(() => {
    clockMs = 2.5 * HOUR_MS;
    gridRuntime.configure(buildTestEnv({ now: () => clockMs }));
  });

  async function shiftOnce(): Promise<void> {
    saveGrid(relativeTrailingGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    testCandles = [...testCandles, makeCandle(2, "48400")];
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);
    expect(readGridState("grid-1")?.trailShifts).toBe(1);
  }

  it("gates a resume against the moved stop, not the one it started with — FEAT-0876", async () => {
    await shiftOnce();
    expect(await gridRuntime.pauseGrid("grid-1")).toEqual({ ok: true });

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({ ok: true });
    expect(readGridState("grid-1")?.status).toBe("active");
  });

  it("fires the moved stop on the mark price", async () => {
    await shiftOnce();
    // Above the start stop (40500), below the moved one (41625).
    setLivePrice("41600");
    await vi.waitFor(() => expect(readGridState("grid-1")?.status).toBe("closed"));
    expect(readGridState("grid-1")?.stopReason).toBe("price_stop");
  });

  it("fires the moved stop on a close the core would not stop on", async () => {
    await shiftOnce();
    testCandles = [...testCandles, makeCandle(3, "41600")];
    clockMs = 4 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 3 * HOUR_MS);
    expect(readGridState("grid-1")?.status).toBe("closed");
    expect(readGridState("grid-1")?.stopReason).toBe("stop_out");
  });
});

describe("FEAT-0880 — the backtest places the same openings as the runtime (ADR-0033)", () => {
  // One document, one start price: the orders the runtime rests and the openings the
  // replay derives must be the same set, at the same prices and quantities. A drift
  // between the two rule paths would make every backtest report a different grid.
  const stop = (op: "lt" | "gt", value: string): Condition => ({
    kind: "compare",
    left: { kind: "price", field: "close" },
    op,
    right: { kind: "constant", value },
    timeframe: "1h",
  });
  const cases: [string, Partial<GridDocument>, string][] = [
    ["a long grid below the price", {}, "45000"],
    ["a long grid with levels on both sides of the price", {}, "42500"],
    ["a short grid", { side: "short", id: "grid-s", stop_out: [stop("gt", "46000")] }, "42500"],
    [
      "a neutral grid",
      { side: "neutral", id: "grid-n", stop_out: [stop("lt", "38000"), stop("gt", "46000")] },
      "42500",
    ],
  ];

  it.each(cases)("%s", async (_name, overrides, price) => {
    setLivePrice(price);
    const grid = makeGrid(overrides);
    saveGrid(grid);

    const env = buildTestEnv();
    const started = await gridRuntime.startGrid(grid.id);
    expect(started).toEqual({ ok: true });

    const derived = deriveGridReplay(grid, {
      startPrice: new Decimal(price),
      steps: env.symbolSteps(grid.symbol),
      candles: [],
      candleMs: HOUR_MS,
      asOfMs: 0,
      makerFeeRate: new Decimal(0),
      takerFeeRate: new Decimal(0),
    });
    if (!derived.ok) throw new Error(derived.reason);

    const runtimeOpenings = derived.input.slots
      .map((slot) => {
        const order = paperState.orders.find(
          (o) => o.clientOrderId === gridSlotOpenClientId(grid.id, slot.index),
        );
        return order === undefined
          ? null
          : [slot.index, new Decimal(order.price!).toString(), new Decimal(order.qty).toString()];
      })
      .filter((row) => row !== null);
    const replayOpenings = derived.input.slots
      .filter((slot) => derived.input.restingOpenings.includes(slot.index))
      .map((slot) => [slot.index, slot.openPrice.toString(), slot.quantity.toString()]);

    expect(replayOpenings.length).toBeGreaterThan(0);
    expect(runtimeOpenings).toEqual(replayOpenings);
  });
});

describe("A start whose every cycle loses to its fees is refused", () => {
  // 40000…40100 in 4 levels: 25 apart, 0.0625 % — below the 0.12 % two taker
  // fees of 0.06 % take out of a round trip.
  const tight = { lower_price: "40000", upper_price: "40100" };
  const ownOrders = () => paperState.orders.filter((o) => o.botId === "grid-1");

  beforeEach(() => {
    paperState.setConfig("takerFeeBps", "6"); // 0.06%
  });

  it("refuses the start and places nothing", async () => {
    saveGrid(makeGrid(tight));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "spacing-below-fee" });
    expect(ownOrders()).toHaveLength(0);
    expect(readGridState("grid-1")?.status ?? "armed").not.toBe("active");
  });

  it("refuses the arming of an absolute ladder, before the trigger can fire", async () => {
    const trigger: Condition = {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: "46000" },
      timeframe: "1h",
    };
    saveGrid(makeGrid({ ...tight, start_trigger: trigger }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "spacing-below-fee" });
    expect(readGridState("grid-1")?.status ?? "armed").not.toBe("waiting");
  });

  it("refuses the arming of a neutral or relative ladder on the price it would start from (FEAT-0907)", async () => {
    const trigger: Condition = {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: "46000" },
      timeframe: "1h",
    };
    setLivePrice("40050");
    const stop = (op: "lt" | "gt", value: string): Condition => ({
      kind: "compare",
      left: { kind: "price", field: "close" },
      op,
      right: { kind: "constant", value },
      timeframe: "1h",
    });
    saveGrid(
      makeGrid({
        ...tight,
        side: "neutral",
        stop_out: [stop("lt", "38000"), stop("gt", "46000")],
        start_trigger: trigger,
      }),
    );
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "spacing-below-fee" });
    expect(readGridState("grid-1")?.status ?? "armed").not.toBe("waiting");

    const { lower_price: _l, upper_price: _u, ...open } = makeGrid();
    saveGrid({
      ...open,
      relative_range: { below_pct: "0.1", above_pct: "0.1", stop_pct: "10" },
      stop_out: [],
      start_trigger: trigger,
    } as GridDocument);
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "spacing-below-fee" });
    expect(readGridState("grid-1")?.status ?? "armed").not.toBe("waiting");
  });

  it("starts a ladder whose cycle earns more than its fees", async () => {
    saveGrid(makeGrid());
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
  });
});

// BUG-0961 — the environment reads metadata for the venue that will sign the
// order, and a cached entry from the other venue is not that venue's steps.
describe("BUG-0961 — grid environment metadata follows the active venue", () => {
  const deps = () => ({
    tradeService,
    paperExchange,
    paperTradingService,
    externalFeedStore,
    readCandles: () => [],
    readMarkCandles: () => [],
  });

  afterEach(() => {
    settingsState.apiProvider = "bitunix";
    delete marketState.symbolMeta.METAUSDT;
    delete marketState.metaFetchState["bitunix:METAUSDT"];
    delete marketState.metaFetchState["bitget:METAUSDT"];
  });

  it("refetches while the cached entry belongs to the other venue", async () => {
    const fetchMeta = vi.spyOn(tradeService, "fetchTradingPairInfo").mockResolvedValue();
    try {
      settingsState.apiProvider = "bitunix";
      marketState.setSymbolMeta("METAUSDT", {
        symbol: "METAUSDT",
        venue: "bitget",
        basePrecision: 4,
        quotePrecision: 1,
      });

      await gridRuntimeEnvironment(deps()).ensureSymbolMeta?.("METAUSDT");

      expect(fetchMeta).toHaveBeenCalledWith("METAUSDT");
    } finally {
      fetchMeta.mockRestore();
    }
  });

  it("does not read while the active venue's entry is current", async () => {
    const fetchMeta = vi.spyOn(tradeService, "fetchTradingPairInfo").mockResolvedValue();
    try {
      settingsState.apiProvider = "bitunix";
      marketState.setSymbolMeta("METAUSDT", {
        symbol: "METAUSDT",
        venue: "bitunix",
        basePrecision: 4,
        quotePrecision: 2,
      });

      await gridRuntimeEnvironment(deps()).ensureSymbolMeta?.("METAUSDT");

      expect(fetchMeta).not.toHaveBeenCalled();
    } finally {
      fetchMeta.mockRestore();
    }
  });

  it("reports no steps for an entry the other venue wrote", () => {
    settingsState.apiProvider = "bitunix";
    marketState.setSymbolMeta("METAUSDT", {
      symbol: "METAUSDT",
      venue: "bitget",
      basePrecision: 4,
      quotePrecision: 1,
    });

    expect(gridRuntimeEnvironment(deps()).symbolSteps("METAUSDT").priceStep).toBeUndefined();
  });
});
