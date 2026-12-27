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
 * FEAT-0879 stage 2 — ADR-0031 decisions 3, 6, 7 and 11 in the grid runtime:
 * a live grid is refused while no venue runtime exists; with its ports, the
 * trader's arming binds the executing account, and a trigger or a resume
 * holds to that binding.
 */

import { RuleRefusedError } from "../../lib/rules/ruleSchema";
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
import { paperState } from "../../stores/paperTrading.svelte";
import { gridRuntimeEnvironment } from "../../stores/alerts.svelte";
import { omsService } from "../omsService";
import { OrderRefusedError, registerConfirmationCheck, registerKillSwitch, registerRiskLimitCheck } from "../orderGate";
import { paperExchange } from "../paperExchange";
import { paperTradingService } from "../paperTradingService";
import { tradeService } from "../tradeService";
import { externalFeedStore } from "./externalFeedStore";
import { notifyGridBookReset, setGridBookChangeListener, setGridJournalPort } from "./gridBookBus";
import {
  gridConfirmationRevision,
  gridRuntime,
  type GridRuntimeEnvironment,
  type LiveGridPorts,
} from "./gridRuntime";
import {
  GRID_STATE_STORAGE_KEY,
  patchGridState,
  readGridState,
  readGridStates,
  readGrids,
  saveGrid,
  subscribeGridStore,
} from "./gridStore";
import { isLiveGrid } from "./botAccount";
import { runGridLive, type RunGridLiveOptions } from "./runGridLive";
import { createLiveGridEnvironment } from "./liveGridEnvironment";
import { createLiveVenueBook } from "./liveVenueBook";
import type { LiveBookPosition } from "./liveGridBook";
import type { JournalEntry } from "../../stores/types";
import { LIVE_GRID_LIMIT_KEYS, type LiveGridLimits } from "./liveGridReadiness";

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

function readyLimits(): LiveGridLimits {
  const limits = { enabled: true } as LiveGridLimits;
  for (const key of LIVE_GRID_LIMIT_KEYS) limits[key] = new Decimal(100000);
  limits.maxLeverage = new Decimal(20);
  return limits;
}

function livePorts(overrides: Partial<LiveGridPorts> = {}): LiveGridPorts {
  return {
    limits: readyLimits,
    executingAccount: () => ({ id: "acc-1", venue: "bitunix" }),
    confirmations: () => ({ "place-order": false, "cancel-order": false }),
    slotConflict: () => null,
    bookOwed: () => false,
    venueSettings: async () => ({
      marginMode: "ISOLATION",
      leverage: new Decimal(10),
      positionMode: "HEDGE",
    }),
    ...overrides,
  };
}

const closeAbove = (value: string): Condition => ({
  kind: "compare",
  left: { kind: "price", field: "close" },
  op: "gt",
  right: { kind: "constant", value },
  timeframe: "1h",
});

const liveGrid = (overrides: Partial<GridDocument> = {}) =>
  makeGrid({ consequence_level: "send", ...overrides });

describe("BUG-0918 — the book a live grid edit is judged against", () => {
  it.each([true, false])("is unreadable exactly when the venue's book is owed (%s)", (owed) => {
    gridRuntime.configure(
      buildTestEnv({ paperEnabled: () => false, live: livePorts({ bookOwed: () => owed }) }),
    );

    expect(gridRuntime.liveEditBook()?.bookUnreadable).toBe(owed);
  });

  it("is absent without a venue runtime", () => {
    gridRuntime.configure(buildTestEnv({ paperEnabled: () => false }));

    expect(gridRuntime.liveEditBook()).toBeNull();
  });
});

describe("BUG-1039 — a live grid's stop notices and stopless positions", () => {
  const notice = { kind: "passed" as const, side: "long" as const };
  const open = { side: "long" as const, positionId: "pos-1" };
  const listed = (status: "active" | "closed", liveAccountId = "acc-1") => {
    gridRuntime.configure(
      buildTestEnv({
        paperEnabled: () => false,
        live: livePorts(),
        stopNotices: () => [notice],
        stopless: { list: () => [open], checkClose: async () => "ok" },
      }),
    );
    saveGrid(liveGrid());
    patchGridState("grid-1", { status, liveAccountId });
    return { grid: readGrids()[0], record: readGridState("grid-1") };
  };

  it("come without another store read for a caller that has just read the stores", () => {
    const seen = listed("active");
    // The test setup's storage is a mock already; only calls from here on count.
    const read = vi.mocked(localStorage.getItem);
    read.mockClear();

    expect(gridRuntime.stopNotices("grid-1", seen)).toEqual([notice]);
    expect(gridRuntime.stoplessPositions("grid-1", seen)).toEqual([open]);
    const states = { "grid-1": seen.record! };
    const book = gridRuntime.liveBook({ grids: [seen.grid], states });
    expect(book?.activeGrids).toEqual([{ grid: seen.grid, status: "active" }]);
    expect(read).not.toHaveBeenCalled();
    // The mock sees the store: without the caller's reading it is asked.
    expect(gridRuntime.stopNotices("grid-1")).toEqual([notice]);
    expect(read).toHaveBeenCalled();
  });

  it("ask the store when the caller hands over another grid's reading", () => {
    const { grid, record } = listed("active");
    const other = { grid: { ...grid, id: "grid-2" }, record: { ...record!, status: "closed" as const } };

    expect(gridRuntime.stoplessPositions("grid-1", other)).toEqual([open]);
  });

  it.each([
    ["an ended run", "closed", "acc-1"],
    ["a run bound to another account", "active", "acc-2"],
  ] as const)("stay silent for %s, whoever read the stores", (_case, status, account) => {
    const seen = listed(status, account);

    for (const args of [["grid-1", seen], ["grid-1"]] as const) {
      expect(gridRuntime.stopNotices(...args)).toEqual([]);
      expect(gridRuntime.stoplessPositions(...args)).toEqual([]);
    }
  });
});

describe("FEAT-0879 — a live grid in the grid runtime (ADR-0031)", () => {
  let clockMs = 0;

  beforeEach(() => {
    clockMs = 2.5 * HOUR_MS;
    // A live grid runs while an exchange account executes, never next to the
    // paper book (ADR-0031 decision 3).
    paperTradingService.setEnabled(false);
  });

  const configure = (live?: LiveGridPorts) =>
    gridRuntime.configure(buildTestEnv({ now: () => clockMs, ...(live ? { live } : {}) }));

  it("refuses every live start, arming and resume while no venue runtime exists", async () => {
    configure();
    saveGrid(liveGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "live-runtime-missing",
    });
    expect(readGridState("grid-1")).toBeUndefined();
    expect(paperState.orders).toHaveLength(0);

    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
    expect((await gridRuntime.startGrid("grid-1")).reason).toBe("live-runtime-missing");

    patchGridState("grid-1", { status: "paused", liveAccountId: "acc-1" });
    expect((await gridRuntime.resumeGrid("grid-1")).reason).toBe("live-runtime-missing");
    expect(readGridState("grid-1")?.status).toBe("paused");
  });

  it("tracks a live run's funding from its start (FEAT-0904)", async () => {
    gridRuntime.configure(
      buildTestEnv({
        now: () => clockMs,
        live: livePorts(),
        placeGridOrder: async () => ({ clientId: "c", result: { orderId: "o" } }) as never,
      }),
    );
    saveGrid(liveGrid());

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    expect(readGridState("grid-1")?.funding).toEqual({});
  });

  it("drops the ended run's funding when the grid is armed again (FEAT-0904)", async () => {
    configure(livePorts());
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
    patchGridState("grid-1", {
      status: "closed",
      liveAccountId: "acc-1",
      funding: { "pos-1": { side: "long", amount: "-8", verified: "-8" } },
    });

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    expect(readGridState("grid-1")?.status).toBe("waiting");
    expect(readGridState("grid-1")?.funding).toBeUndefined();
  });

  it("binds the executing account when the trader arms a live trigger", async () => {
    configure(livePorts());
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    expect(readGridState("grid-1")).toMatchObject({ status: "waiting", liveAccountId: "acc-1" });
  });

  it("names an unset limit and arms nothing (decision 6)", async () => {
    configure(livePorts({ limits: () => ({ ...readyLimits(), maxLiveGridBudgetUsdt: null }) }));
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "live-not-ready:limit-unset:maxLiveGridBudgetUsdt",
    });
    expect(readGridState("grid-1")).toBeUndefined();
  });

  it("counts the budgets of the other running live grids against the total", async () => {
    configure(
      livePorts({
        limits: () => ({ ...readyLimits(), maxLiveGridsTotalBudgetUsdt: new Decimal(6000) }),
      }),
    );
    saveGrid(liveGrid({ id: "grid-2", symbol: "ETHUSDT" }));
    patchGridState("grid-2", { status: "active", liveAccountId: "acc-1" });
    // A paper grid and a waiting live grid hold no live budget.
    saveGrid(makeGrid({ id: "grid-3", symbol: "SOLUSDT" }));
    patchGridState("grid-3", { status: "active" });
    saveGrid(liveGrid({ id: "grid-4", symbol: "XRPUSDT" }));
    patchGridState("grid-4", { status: "waiting", liveAccountId: "acc-1" });
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "live-not-ready:budget-above-total-limit",
    });

    patchGridState("grid-2", { status: "closed" });
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
  });

  it("checks one live start at a time, so two cannot both fit the same budget (H9)", async () => {
    const order: string[] = [];
    const releases: Array<() => void> = [];
    configure(
      livePorts({
        venueSettings: async (symbol) => {
          order.push(`read:${symbol}`);
          await new Promise<void>((resolve) => releases.push(resolve));
          order.push(`answer:${symbol}`);
          return { marginMode: "ISOLATION", leverage: new Decimal(2), positionMode: "HEDGE" };
        },
      }),
    );
    // Both at the venue's one leverage for the symbol; the short's stop above
    // its range then sits before its liquidation.
    saveGrid(liveGrid({ leverage: "2", start_trigger: closeAbove("46000") }));
    saveGrid(
      liveGrid({
        id: "grid-2",
        side: "short",
        leverage: "2",
        stop_out: [{ ...closeAbove("47000"), timeframe: "1h" }],
        start_trigger: closeAbove("46000"),
      }),
    );

    const first = gridRuntime.startGrid("grid-1");
    const second = gridRuntime.startGrid("grid-2");
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    // The second start has not read anything while the first is undecided:
    // both would otherwise count the same free budget.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(releases).toHaveLength(1);
    releases[0]();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases[1]();

    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(order).toEqual(["read:BTCUSDT", "answer:BTCUSDT", "read:BTCUSDT", "answer:BTCUSDT"]);
  });

  describe("BUG-1034 — a grid keeps why it places nothing", () => {
    const killSwitch = () =>
      new OrderRefusedError({
        field: "killSwitch",
        reason: "killSwitch",
        messageKey: "orderGate.killSwitch",
        values: {},
      });
    const KILL_SWITCH = { reason: "orderGate.killSwitch", field: "killSwitch", values: {} };
    /** A live environment whose orders never rest, so every pass tries again. */
    const configureWith = (
      placeGridOrder: GridRuntimeEnvironment["placeGridOrder"],
      env: Partial<GridRuntimeEnvironment> = {},
    ) =>
      gridRuntime.configure(
        buildTestEnv({ now: () => clockMs, live: livePorts(), placeGridOrder, ...env }),
      );
    const accepts = async () => ({ clientId: "c", result: { orderId: "o" } }) as never;
    const refuses = async () => {
      throw killSwitch();
    };

    it("returns the gate's refusal from a refused start", async () => {
      configureWith(refuses);
      saveGrid(liveGrid());

      expect(await gridRuntime.startGrid("grid-1")).toMatchObject({ ok: false, refusal: KILL_SWITCH });
      expect(readGridState("grid-1")).toBeUndefined();
    });

    it("keeps a running grid's refusal until a pass goes through", async () => {
      configureWith(accepts);
      saveGrid(liveGrid());
      expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
      expect(readGridState("grid-1")?.placementRefused).toBeUndefined();

      configureWith(refuses);
      expect(await gridRuntime.reconcileGrid("grid-1")).toMatchObject({ ok: false, refusal: KILL_SWITCH });
      expect(readGridState("grid-1")).toMatchObject({ status: "active", placementRefused: KILL_SWITCH });

      configureWith(accepts);
      expect(await gridRuntime.reconcileGrid("grid-1")).toEqual({ ok: true });
      expect(readGridState("grid-1")?.placementRefused).toBeUndefined();
    });

    it("keeps that a running grid's stored document no longer validates", async () => {
      configureWith(accepts);
      saveGrid(liveGrid());
      await gridRuntime.startGrid("grid-1");
      const check = vi.spyOn(ruleSchema, "validateGrid").mockImplementation(() => {
        throw new Error("core unavailable");
      });
      try {
        await gridRuntime.reconcileGrid("grid-1");
      } finally {
        check.mockRestore();
      }

      expect(readGridState("grid-1")?.placementRefused).toEqual({ reason: "reconcile-validation-failed" });
    });

    it("keeps which rule refuses a running grid's stored document", async () => {
      configureWith(accepts);
      saveGrid(liveGrid());
      await gridRuntime.startGrid("grid-1");
      const check = vi.spyOn(ruleSchema, "validateGrid").mockImplementation(() => {
        throw new RuleRefusedError([
          { code: "x", field: "range.upper", detail: "x", i18n_key: "rules.refusal.invalidDecimal" },
        ] as never);
      });
      try {
        expect(await gridRuntime.reconcileGrid("grid-1")).toEqual({ ok: false, reason: "reconcile-validation-failed" });
      } finally {
        check.mockRestore();
      }

      expect(readGridState("grid-1")?.placementRefused).toEqual({
        reason: "rules.refusal.invalidDecimal",
        values: { field: "range.upper" },
      });
    });

    it("keeps the rule of a refusal that names no field", async () => {
      configureWith(accepts);
      saveGrid(liveGrid());
      await gridRuntime.startGrid("grid-1");
      const check = vi.spyOn(ruleSchema, "validateGrid").mockImplementation(() => {
        throw new RuleRefusedError([{ code: "x", detail: "x", i18n_key: "rules.refusal.invalidDecimal" }] as never);
      });
      try {
        await gridRuntime.reconcileGrid("grid-1");
      } finally {
        check.mockRestore();
      }

      expect(readGridState("grid-1")?.placementRefused).toEqual({ reason: "rules.refusal.invalidDecimal" });
    });

    it("hands on the field of a rule refused at start and at resume", async () => {
      configureWith(accepts);
      saveGrid(liveGrid());
      const refused = () =>
        vi.spyOn(ruleSchema, "validateGrid").mockImplementation(() => {
          throw new RuleRefusedError([
            { code: "x", field: "range.upper", detail: "x", i18n_key: "rules.refusal.invalidDecimal" },
          ] as never);
        });
      const expected = {
        ok: false,
        reason: "rules.refusal.invalidDecimal",
        refusal: { reason: "rules.refusal.invalidDecimal", values: { field: "range.upper" } },
      };

      let check = refused();
      expect(await gridRuntime.startGrid("grid-1")).toMatchObject(expected);
      check.mockRestore();

      await gridRuntime.startGrid("grid-1");
      await gridRuntime.pauseGrid("grid-1");
      check = refused();
      expect(await gridRuntime.resumeGrid("grid-1")).toMatchObject(expected);
      check.mockRestore();
    });

    it("writes the same refusal once", async () => {
      configureWith(accepts);
      saveGrid(liveGrid());
      await gridRuntime.startGrid("grid-1");
      configureWith(refuses);
      await gridRuntime.reconcileGrid("grid-1");
      const changed = vi.fn();
      const stop = subscribeGridStore(changed);

      await gridRuntime.reconcileGrid("grid-1");
      stop();

      expect(changed).not.toHaveBeenCalled();
    });

    it("keeps the refusal of a resume on the paused grid, not the one before it", async () => {
      configureWith(accepts);
      saveGrid(liveGrid());
      await gridRuntime.startGrid("grid-1");
      await gridRuntime.pauseGrid("grid-1");
      patchGridState("grid-1", { placementRefused: { reason: "venue-stop-missing" }, openingsWait: "price" });
      configureWith(refuses);

      expect(await gridRuntime.resumeGrid("grid-1")).toMatchObject({ ok: false, refusal: KILL_SWITCH });

      expect(readGridState("grid-1")).toMatchObject({ status: "paused", placementRefused: KILL_SWITCH });
      expect(readGridState("grid-1")?.openingsWait).toBeUndefined();
    });

    it("says that the levels wait for the price, or for any price at all", async () => {
      let price: Decimal | null = new Decimal("39000");
      configureWith(accepts, { referencePrice: () => price });
      saveGrid(liveGrid());

      expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
      expect(readGridState("grid-1")?.openingsWait).toBe("price");

      price = null;
      await gridRuntime.reconcileGrid("grid-1");
      expect(readGridState("grid-1")?.openingsWait).toBe("no-price");

      price = new Decimal("45000");
      patchGridState("grid-1", { lastTouch: undefined });
      await gridRuntime.reconcileGrid("grid-1");
      expect(readGridState("grid-1")?.openingsWait).toBeUndefined();
    });

    it("starts a grid whose hint cannot be stored", async () => {
      const place = vi.fn(accepts);
      configureWith(place, { referencePrice: () => new Decimal("41500") });
      saveGrid(liveGrid());
      const write = vi.mocked(localStorage.setItem);
      const stored = write.getMockImplementation()!;
      const refused = vi.fn();
      write.mockImplementation((key, value) => {
        if (key === GRID_STATE_STORAGE_KEY && value.includes("openingsWait")) {
          refused();
          throw new Error("quota exceeded");
        }
        stored(key, value);
      });
      try {
        expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
      } finally {
        write.mockImplementation(stored);
      }

      expect(refused).toHaveBeenCalled();
      expect(place).toHaveBeenCalled();
      expect(readGridState("grid-1")?.status).toBe("active");
    });

    it.each(["active", "paused"] as const)("keeps why a closing order was refused on an %s grid", async (status) => {
      const place = vi.fn(async (_params: Parameters<GridRuntimeEnvironment["placeGridOrder"]>[0]) => {
        throw new Error("fills-unreadable");
      });
      const position = {
        positionId: "pos-1",
        symbol: "BTCUSDT",
        side: "long",
        amount: "1",
        entryPrice: "40000",
        leverage: "10",
        origin: "bot",
        botId: "grid-1",
        ruleId: "grid-1",
        gridOwnedAmount: "1",
      } as unknown as ReturnType<GridRuntimeEnvironment["positions"]>[number];
      // No price: the openings are held back, only the close is tried.
      configureWith(place, { positions: () => [position], orders: () => [], referencePrice: () => null });
      saveGrid(liveGrid());
      patchGridState("grid-1", { status, liveAccountId: "acc-1", openSlots: [0] });

      await gridRuntime.reconcileGrid("grid-1");

      expect(place.mock.calls.map(([params]) => params.leg)).toEqual(["close"]);
      expect(readGridState("grid-1")).toMatchObject({ status, placementRefused: { reason: "fills-unreadable" } });
    });

    it("keeps that the range of a run cannot be determined", async () => {
      const place = vi.fn(accepts);
      configureWith(place);
      const { lower_price: _lower, upper_price: _upper, ...rest } = liveGrid();
      saveGrid({ ...rest, stop_out: [], relative_range: { below_pct: "5", above_pct: "5", stop_pct: "7" } } as unknown as GridDocument);
      patchGridState("grid-1", { status: "active", liveAccountId: "acc-1" });

      const result = await gridRuntime.reconcileGrid("grid-1");

      expect(result).toEqual({ ok: false, reason: "range-anchor-missing" });
      expect(place).not.toHaveBeenCalled();
      expect(readGridState("grid-1")?.placementRefused).toEqual({ reason: "range-anchor-missing" });
    });

    it("keeps the refusal of a triggered start", async () => {
      configureWith(refuses);
      saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
      expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
      expect(readGridState("grid-1")?.status).toBe("waiting");

      testCandles.push(makeCandle(2, "46500"));
      clockMs = 3 * HOUR_MS + 60_000;
      await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

      expect(readGridState("grid-1")).toMatchObject({
        status: "closed",
        stopReason: "start_refused",
        placementRefused: KILL_SWITCH,
      });
    });

    it("drops the last run's refusal when the grid is started or armed again", async () => {
      configureWith(accepts);
      for (const trigger of [undefined, closeAbove("46000")]) {
        saveGrid(liveGrid(trigger ? { start_trigger: trigger } : {}));
        patchGridState("grid-1", {
          status: "closed",
          liveAccountId: "acc-1",
          placementRefused: KILL_SWITCH,
          openingsWait: "price",
        });

        expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

        expect(readGridState("grid-1")?.placementRefused).toBeUndefined();
        expect(readGridState("grid-1")?.openingsWait).toBeUndefined();
      }
    });
  });

  describe("BUG-1033 — Run live shows its copy only once the start passed", () => {
    /** Presses "Run live" on the paper grid and notes what a list would have shown meanwhile. */
    const runLive = async (paper: Partial<GridDocument> = {}, options?: RunGridLiveOptions) => {
      saveGrid(makeGrid(paper));
      const shown: Array<string | undefined> = [];
      const stop = subscribeGridStore(() => {
        const live = readGrids().find(isLiveGrid);
        if (live !== undefined) shown.push(readGridState(live.id)?.status);
      });
      try {
        const result = await runGridLive(
          "grid-1",
          {
            start: (id, startOptions) => gridRuntime.startGrid(id, startOptions),
            newId: () => "grid-live",
            now: () => clockMs,
          },
          options,
        );
        return { result, shown };
      } finally {
        stop();
      }
    };
    const configureLive = (
      live: Partial<LiveGridPorts> = {},
      env: Partial<GridRuntimeEnvironment> = {},
    ) => {
      const placeGridOrder = vi.fn(async () => ({ clientId: "c", result: { orderId: "o" } }) as never);
      gridRuntime.configure(
        buildTestEnv({ now: () => clockMs, live: livePorts(live), placeGridOrder, ...env }),
      );
      return placeGridOrder;
    };
    const oneWay: LiveGridPorts["venueSettings"] = async () => ({
      marginMode: "ISOLATION",
      leverage: new Decimal(10),
      positionMode: "ONE_WAY",
    });

    it("never shows one while a one-way account refuses it", async () => {
      const place = configureLive({ venueSettings: oneWay });

      const { result, shown } = await runLive();

      expect(result).toEqual({ ok: false, reason: "live-hedge-mode-required" });
      expect(shown).toEqual([]);
      expect(readGrids().map((grid) => grid.id)).toEqual(["grid-1"]);
      expect(place).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<LiveGridPorts>, Partial<GridRuntimeEnvironment>, string]>([
      ["a held slot", { slotConflict: () => ({ reason: "manual-position" }) as never }, {}, "slot-conflict:manual-position"],
      ["no price", {}, { referencePrice: () => null }, "price-unavailable"],
      ["too little balance", {}, { availableBalance: () => new Decimal(0) }, "insufficient-balance"],
    ])("never shows one refused late, for %s", async (_name, live, env, reason) => {
      configureLive(live, env);

      const { result, shown } = await runLive();

      expect(result).toEqual({ ok: false, reason });
      expect(shown).toEqual([]);
    });

    it("stores the copy with its run before the first order goes out", async () => {
      let atFirstOrder: string | undefined;
      configureLive({}, {
        placeGridOrder: async () => {
          atFirstOrder ??= readGrids().some((grid) => grid.id === "grid-live")
            ? readGridState("grid-live")?.status
            : "not stored";
          return { clientId: "c", result: { orderId: "o" } } as never;
        },
      });

      const { result } = await runLive();

      expect(result).toEqual({ ok: true });
      expect(atFirstOrder).toBe("active");
      expect(readGrids().map((grid) => grid.id)).toEqual(["grid-1", "grid-live"]);
      expect(readGridState("grid-live")).toMatchObject({ status: "active", liveAccountId: "acc-1" });
    });

    it("stores an armed copy that waits for its trigger", async () => {
      const place = configureLive();

      const { result } = await runLive({ start_trigger: closeAbove("46000") });

      expect(result).toEqual({ ok: true });
      expect(place).not.toHaveBeenCalled();
      expect(readGrids().map((grid) => grid.id)).toEqual(["grid-1", "grid-live"]);
      expect(readGridState("grid-live")).toMatchObject({ status: "waiting", liveAccountId: "acc-1" });
    });

    it("waits for another live start, so two cannot both fit the same budget (H9)", async () => {
      const releases: Array<() => void> = [];
      configureLive({
        limits: () => ({ ...readyLimits(), maxLiveGridsTotalBudgetUsdt: new Decimal(6000) }),
        venueSettings: async () => {
          await new Promise<void>((resolve) => releases.push(resolve));
          return { marginMode: "ISOLATION", leverage: new Decimal(10), positionMode: "HEDGE" };
        },
      });
      saveGrid(liveGrid({ id: "grid-2", symbol: "BTCUSDT", side: "long" }));
      const first = gridRuntime.startGrid("grid-2");
      await vi.waitFor(() => expect(releases).toHaveLength(1));
      const second = runLive();
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The copy has not read the budget while the other start is undecided.
      expect(releases).toHaveLength(1);
      releases[0]();

      expect(await first).toEqual({ ok: true });
      expect((await second).result).toEqual({
        ok: false,
        reason: "live-not-ready:budget-above-total-limit",
      });
    });

    it("refuses a copy that is not the one the trader confirmed", async () => {
      configureLive();
      const copy = liveGrid({ id: "grid-live" });

      expect(
        await gridRuntime.startGrid("grid-live", {
          unsavedGrid: copy,
          expectedGridRevision: gridConfirmationRevision({ ...copy, name: "Another" }),
        }),
      ).toEqual({ ok: false, reason: "grid-changed" });
      expect(readGrids()).toEqual([]);
    });

    it.each([
      ["carries another id", "grid-live", "grid-2"],
      ["has the id of a stored grid", "grid-2", "grid-2"],
    ])("never overwrites a stored grid with a copy that %s", async (_name, asked, copyId) => {
      const place = configureLive();
      const stored = liveGrid({ id: "grid-2", name: "Stored" });
      saveGrid(stored);

      expect(
        await gridRuntime.startGrid(asked, { unsavedGrid: liveGrid({ id: copyId, name: "Copy" }) }),
      ).toEqual({ ok: false, reason: "grid-changed" });
      expect(readGrids().map((grid) => grid.name)).toEqual(["Stored"]);
      expect(place).not.toHaveBeenCalled();
    });

    it("keeps the copy, bound to its account, when the exchange refuses its orders", async () => {
      configureLive({}, {
        placeGridOrder: async () => {
          throw new Error("venue refused");
        },
      });

      const { result } = await runLive();

      expect(result).toEqual({
        ok: false,
        reason: "venue refused",
        ordersSentOn: "acc-1",
        refusal: { reason: "order-unconfirmed", detail: "venue refused" },
      });
      expect(readGridState("grid-live")).toMatchObject({ status: "closed", liveAccountId: "acc-1" });
      expect(readGrids().map((grid) => grid.id)).toEqual(["grid-1", "grid-live"]);
    });

    it("sends nothing and leaves no copy when its run cannot be stored", async () => {
      const place = configureLive();
      const write = vi.mocked(localStorage.setItem);
      const stored = write.getMockImplementation()!;
      const refused = vi.fn();
      write.mockImplementation((key, value) => {
        if (key === GRID_STATE_STORAGE_KEY) {
          refused();
          throw new Error("quota exceeded");
        }
        stored(key, value);
      });
      try {
        const { result } = await runLive();

        expect(refused).toHaveBeenCalled();
        expect(result).toEqual({ ok: false, reason: "start-failed" });
      } finally {
        write.mockImplementation(stored);
      }
      expect(place).not.toHaveBeenCalled();
      expect(readGrids().map((grid) => grid.id)).toEqual(["grid-1"]);
    });

    it("leaves no active run behind when the start breaks off before its first order", async () => {
      const place = configureLive({}, {
        bindOpenings: () => {
          throw new Error("binding failed");
        },
      });

      const { result } = await runLive();

      expect(result).toEqual({ ok: false, reason: "start-failed" });
      expect(place).not.toHaveBeenCalled();
      expect(readGridState("grid-live")).toBeUndefined();
      expect(readGrids().map((grid) => grid.id)).toEqual(["grid-1"]);
    });

    it.each<[string, Partial<GridRuntimeEnvironment>]>([
      ["its account is bound", { bindOpenings: () => { throw new Error("binding failed"); } }],
      ["its candles are subscribed", { syncSubscriptions: () => { throw new Error("no socket"); } }],
    ])("leaves no waiting copy behind when arming breaks off while %s", async (_name, env) => {
      const place = configureLive({}, env);

      const { result } = await runLive({ start_trigger: closeAbove("46000") });

      expect(result).toEqual({ ok: false, reason: "start-failed" });
      expect(place).not.toHaveBeenCalled();
      expect(readGridState("grid-live")).toBeUndefined();
      expect(readGrids().map((grid) => grid.id)).toEqual(["grid-1"]);
    });

    it("gives a stored grid its former state back when arming breaks off", async () => {
      configureLive({}, {
        bindOpenings: () => {
          throw new Error("binding failed");
        },
      });
      saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
      patchGridState("grid-1", { status: "closed", liveAccountId: "acc-1", stopReason: "manual" });
      const before = readGridState("grid-1");

      expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "start-failed" });

      expect(readGridState("grid-1")).toEqual(before);
    });

    it("keeps the copy, bound to its account, when the start breaks off after orders went out", async () => {
      const place = configureLive({}, {
        syncBook: () => {
          throw new Error("book write failed");
        },
      });

      const { result } = await runLive();

      expect(place).toHaveBeenCalled();
      expect(result).toEqual({ ok: false, reason: "start-failed", ordersSentOn: "acc-1" });
      expect(readGrids().map((grid) => grid.id)).toEqual(["grid-1", "grid-live"]);
      expect(readGridState("grid-live")).toMatchObject({ status: "closed", liveAccountId: "acc-1" });
    });
  });

  describe("BUG-0976 — the account and grid the trader confirmed", () => {
    let executing = "acc-1";
    const ports = (overrides: Partial<LiveGridPorts> = {}) =>
      livePorts({ executingAccount: () => ({ id: executing, venue: "bitunix" }), ...overrides });
    const confirmed = { expectedAccountId: "acc-1" };
    const refused = { ok: false, reason: "account_unavailable" };
    const configureWith = (
      liveOverrides: Partial<LiveGridPorts> = {},
      envOverrides: Partial<GridRuntimeEnvironment> = {},
    ) => {
      const spies = {
        placeGridOrder: vi.fn(async () => ({ result: { orderId: "o-1" } })),
        bindOpenings: vi.fn(),
        releaseReboundFills: vi.fn(() => true),
      };
      gridRuntime.configure(
        buildTestEnv({
          now: () => clockMs,
          live: ports(liveOverrides),
          placeGridOrder: spies.placeGridOrder,
          bindOpenings: spies.bindOpenings,
          releaseReboundFills: spies.releaseReboundFills,
          ...envOverrides,
        }),
      );
      return spies;
    };
    const refusedChecks = (spies: ReturnType<typeof configureWith>, gridId: string) => {
      expect(spies.placeGridOrder).not.toHaveBeenCalled();
      expect(spies.releaseReboundFills.mock.calls.some(([id]) => id === gridId)).toBe(false);
      expect(spies.bindOpenings.mock.calls.some(([id]) => id === gridId)).toBe(false);
    };

    beforeEach(() => {
      executing = "acc-1";
    });

    it.each([
      ["a start", {}],
      ["an arming", { start_trigger: closeAbove("46000") }],
    ])("refuses %s on any other account and sends and binds nothing", async (_label, overrides) => {
      executing = "acc-2";
      const spies = configureWith();
      saveGrid(liveGrid(overrides));

      expect(await gridRuntime.startGrid("grid-1", confirmed)).toEqual(refused);
      expect(readGridState("grid-1")).toBeUndefined();
      refusedChecks(spies, "grid-1");
    });

    it.each([
      ["a start", {}],
      ["an arming", { start_trigger: closeAbove("46000") }],
    ])("refuses %s when the account changes while it still loads", async (_label, overrides) => {
      const spies = configureWith({}, {
        ensureSymbolMeta: async () => {
          executing = "acc-2";
        },
      });
      saveGrid(liveGrid(overrides));

      expect(await gridRuntime.startGrid("grid-1", confirmed)).toEqual(refused);
      expect(readGridState("grid-1")).toBeUndefined();
      refusedChecks(spies, "grid-1");
    });

    it("starts on the confirmed account", async () => {
      configureWith();
      saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

      expect(await gridRuntime.startGrid("grid-1", confirmed)).toEqual({ ok: true });
      expect(readGridState("grid-1")?.liveAccountId).toBe("acc-1");
    });

    it("refuses a start that waited behind the live lock while the account changed", async () => {
      const releases: Array<() => void> = [];
      const spies = configureWith({
        venueSettings: async () => {
          await new Promise<void>((resolve) => releases.push(resolve));
          return { marginMode: "ISOLATION", leverage: new Decimal(10), positionMode: "HEDGE" };
        },
      });
      saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
      saveGrid(liveGrid({ id: "grid-2", symbol: "ETHUSDT", start_trigger: closeAbove("46000") }));

      const first = gridRuntime.startGrid("grid-1", confirmed);
      const queued = gridRuntime.startGrid("grid-2", confirmed);
      await vi.waitFor(() => expect(releases).toHaveLength(1));
      executing = "acc-2";
      releases[0]();

      // The first one's venue read spanned the switch; the second never asked.
      expect(await first).toEqual(refused);
      expect(await queued).toEqual(refused);
      expect(readGridState("grid-1")).toBeUndefined();
      expect(readGridState("grid-2")).toBeUndefined();
      expect(spies.placeGridOrder).not.toHaveBeenCalled();
      expect(spies.releaseReboundFills).not.toHaveBeenCalled();
      expect(spies.bindOpenings).not.toHaveBeenCalled();
    });

    it("refuses a start queued behind the live lock once the grid was edited", async () => {
      const releases: Array<() => void> = [];
      const spies = configureWith({
        venueSettings: async () => {
          await new Promise<void>((resolve) => releases.push(resolve));
          return { marginMode: "ISOLATION", leverage: new Decimal(10), positionMode: "HEDGE" };
        },
      });
      const queuedGrid = liveGrid({ id: "grid-2", symbol: "ETHUSDT" });
      saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
      saveGrid(queuedGrid);

      const first = gridRuntime.startGrid("grid-1", confirmed);
      const queued = gridRuntime.startGrid("grid-2", {
        ...confirmed,
        expectedGridRevision: gridConfirmationRevision(queuedGrid),
      });
      await vi.waitFor(() => expect(releases).toHaveLength(1));
      saveGrid({ ...queuedGrid, name: "Edited while queued" });
      releases[0]();

      expect(await first).toEqual({ ok: true });
      expect(await queued).toEqual({ ok: false, reason: "grid-changed" });
      expect(readGridState("grid-2")).toBeUndefined();
      refusedChecks(spies, "grid-2");
    });

    it("refuses a start edited while its loads yield", async () => {
      const confirmedGrid = liveGrid();
      const spies = configureWith({}, {
        ensureSymbolMeta: async () => {
          saveGrid({ ...confirmedGrid, leverage: "20" });
        },
      });
      saveGrid(confirmedGrid);

      expect(
        await gridRuntime.startGrid("grid-1", {
          ...confirmed,
          expectedGridRevision: gridConfirmationRevision(confirmedGrid),
        }),
      ).toEqual({ ok: false, reason: "grid-changed" });
      expect(readGridState("grid-1")).toBeUndefined();
      refusedChecks(spies, "grid-1");
    });

    it("refuses a resume confirmed for another account and stays paused", async () => {
      const spies = configureWith();
      saveGrid(liveGrid());
      patchGridState("grid-1", { status: "paused", liveAccountId: "acc-1" });

      expect(await gridRuntime.resumeGrid("grid-1", { expectedAccountId: "acc-2" })).toEqual(refused);
      expect(readGridState("grid-1")?.status).toBe("paused");
      expect(spies.placeGridOrder).not.toHaveBeenCalled();
    });

    it("refuses a resume when the account changes while it still loads", async () => {
      const spies = configureWith({}, {
        ensureSymbolMeta: async () => {
          executing = "acc-2";
        },
      });
      saveGrid(liveGrid());
      patchGridState("grid-1", { status: "paused", liveAccountId: "acc-1" });

      expect(await gridRuntime.resumeGrid("grid-1", confirmed)).toEqual(refused);
      expect(readGridState("grid-1")).toMatchObject({ status: "paused", liveAccountId: "acc-1" });
      expect(spies.placeGridOrder).not.toHaveBeenCalled();
      expect(spies.bindOpenings).not.toHaveBeenCalled();
    });

    it("refuses a resume confirmed for an edited grid and stays paused", async () => {
      const spies = configureWith();
      const paused = liveGrid();
      saveGrid(paused);
      patchGridState("grid-1", { status: "paused", liveAccountId: "acc-1" });
      saveGrid({ ...paused, name: "Edited after the question" });

      expect(
        await gridRuntime.resumeGrid("grid-1", {
          ...confirmed,
          expectedGridRevision: gridConfirmationRevision(paused),
        }),
      ).toEqual({ ok: false, reason: "grid-changed" });
      expect(readGridState("grid-1")).toMatchObject({ status: "paused", liveAccountId: "acc-1" });
      expect(spies.placeGridOrder).not.toHaveBeenCalled();
    });

    it("refuses a resume queued behind the live lock once the grid was edited", async () => {
      const releases: Array<() => void> = [];
      const spies = configureWith({
        venueSettings: async () => {
          await new Promise<void>((resolve) => releases.push(resolve));
          return { marginMode: "ISOLATION", leverage: new Decimal(10), positionMode: "HEDGE" };
        },
      });
      const pausedGrid = liveGrid({ id: "grid-2", symbol: "ETHUSDT" });
      saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
      saveGrid(pausedGrid);
      patchGridState("grid-2", { status: "paused", liveAccountId: "acc-1" });

      const first = gridRuntime.startGrid("grid-1", confirmed);
      const queued = gridRuntime.resumeGrid("grid-2", {
        ...confirmed,
        expectedGridRevision: gridConfirmationRevision(pausedGrid),
      });
      await vi.waitFor(() => expect(releases).toHaveLength(1));
      saveGrid({ ...pausedGrid, name: "Edited while queued" });
      releases[0]();

      expect(await first).toEqual({ ok: true });
      expect(await queued).toEqual({ ok: false, reason: "grid-changed" });
      expect(readGridState("grid-2")).toMatchObject({ status: "paused", liveAccountId: "acc-1" });
      refusedChecks(spies, "grid-2");
    });
  });

  it("refuses a triggered start on any account but the bound one, never rebinding", async () => {
    let executing = "acc-1";
    configure(livePorts({ executingAccount: () => ({ id: executing, venue: "bitunix" }) }));
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
    await gridRuntime.startGrid("grid-1");

    executing = "acc-2";
    testCandles.push(makeCandle(2, "46500"));
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    expect(readGridState("grid-1")).toMatchObject({
      status: "closed",
      stopReason: "start_refused",
      startRefusedReason: "account_unavailable",
      liveAccountId: "acc-1",
    });
    expect(paperState.orders).toHaveLength(0);
  });

  it("keeps an armed live grid on an unreadable venue book and asks again on the next close", async () => {
    let unreadable = false;
    let asks = 0;
    configure(
      livePorts({
        slotConflict: () => {
          asks++;
          if (unreadable) throw new Error("book not loaded");
          return null;
        },
      }),
    );
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
    expect(readGridState("grid-1")?.status).toBe("waiting");
    const asksAtArming = asks;

    // A transient gap in the venue book: the trigger fires, the start may not run.
    unreadable = true;
    testCandles.push(makeCandle(2, "46500"));
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);
    expect(readGridState("grid-1")).toMatchObject({ status: "waiting" });
    expect(readGridState("grid-1")?.stopReason).toBeUndefined();
    expect(asks).toBeGreaterThan(asksAtArming);

    // The book is current again: the trigger is asked again, not burnt.
    unreadable = false;
    const asksAfterGap = asks;
    testCandles.push(makeCandle(3, "46600"));
    clockMs = 4 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 3 * HOUR_MS);
    expect(asks).toBeGreaterThan(asksAfterGap);
  });

  it("does not let the frozen paper ancestor block or tie up money of its live copy", async () => {
    configure(livePorts());
    // Left running on paper when paper trading was switched off: same slot,
    // on another account's book.
    saveGrid(makeGrid({ id: "grid-paper", sizing: { basis: "quote_budget", amount: "40000" } }));
    patchGridState("grid-paper", { status: "active", openSlots: [] });
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
  });

  it.each([
    ["a start", {}],
    ["an arming", { start_trigger: closeAbove("46000") }],
  ])("refuses %s on another account than the one the grid is bound to (ADR-0031 decision 3)", async (_name, over) => {
    const placeGridOrder = vi.fn(async () => ({ result: { orderId: "o-1" } }));
    const releaseReboundFills = vi.fn(() => true);
    const bindOpenings = vi.fn();
    gridRuntime.configure(
      buildTestEnv({
        now: () => clockMs,
        live: livePorts(),
        releaseReboundFills,
        bindOpenings,
        placeGridOrder,
      }),
    );
    setLivePrice("42000");
    saveGrid(liveGrid(over));
    patchGridState("grid-1", { status: "closed", liveAccountId: "acc-0", openSlots: [] });

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "account_unavailable" });

    // Nothing moved: not the binding, not a waiting fill, not an opening, not an order.
    expect(readGridState("grid-1")).toMatchObject({ status: "closed", liveAccountId: "acc-0" });
    expect(releaseReboundFills).not.toHaveBeenCalled();
    expect(bindOpenings).not.toHaveBeenCalled();
    expect(placeGridOrder).not.toHaveBeenCalled();
  });

  it("resumes only on the account stored beside the grid", async () => {
    configure(livePorts());
    saveGrid(liveGrid());
    patchGridState("grid-1", { status: "paused", liveAccountId: "acc-2", openSlots: [] });

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({
      ok: false,
      reason: "account_unavailable",
    });
    expect(readGridState("grid-1")).toMatchObject({ status: "paused", liveAccountId: "acc-2" });
  });

  it("pauses a grid the venue reduced and refuses its resume (BUG-0900)", async () => {
    configure(livePorts());
    saveGrid(liveGrid());
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [] });

    expect(await gridRuntime.haltGrid("grid-1", "position_mismatch")).toEqual({ ok: true });
    expect(readGridState("grid-1")).toMatchObject({ status: "paused", stopReason: "position_mismatch" });

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({ ok: false, reason: "position-mismatch" });
    expect(readGridState("grid-1")).toMatchObject({ status: "paused", stopReason: "position_mismatch" });
  });

  it("refuses a start on a slot the venue's book shows taken (C4, decision 7)", async () => {
    const asked: boolean[] = [];
    configure(
      livePorts({
        slotConflict: (_grid, options) => {
          asked.push(options.includePositions);
          return { reason: "manual-position" };
        },
      }),
    );
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "slot-conflict:manual-position",
    });
    expect(asked).toEqual([true]);
    expect(readGridState("grid-1")).toBeUndefined();
  });

  it("checks a resume's slot against orders and other grids, not its own position (C4)", async () => {
    const asked: boolean[] = [];
    configure(
      livePorts({
        slotConflict: (_grid, options) => {
          asked.push(options.includePositions);
          return { reason: "manual-order" };
        },
      }),
    );
    saveGrid(liveGrid());
    patchGridState("grid-1", { status: "paused", liveAccountId: "acc-1", openSlots: [] });

    expect(await gridRuntime.resumeGrid("grid-1")).toEqual({
      ok: false,
      reason: "slot-conflict:manual-order",
    });
    expect(asked).toEqual([false]);
    expect(readGridState("grid-1")?.status).toBe("paused");
  });

  it("refuses a start whose venue slot check cannot be read: unseen is not free", async () => {
    configure(
      livePorts({
        slotConflict: () => {
          throw new Error("book not loaded");
        },
      }),
    );
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "slot-conflict:unreadable",
    });
  });

  it("refuses a start while the symbol's tick size or quantity step is unknown (BUG-0898)", async () => {
    configure(livePorts());
    saveGrid(liveGrid());

    for (const gone of ["quotePrecision", "basePrecision"] as const) {
      marketState.symbolMeta["BTCUSDT"] = {
        ...marketState.symbolMeta["BTCUSDT"],
        [gone]: undefined,
      };
      expect(await gridRuntime.startGrid("grid-1")).toEqual({
        ok: false,
        reason: "symbol-steps-unknown",
      });
      expect(readGridState("grid-1")).toBeUndefined();
      expect(paperState.orders).toHaveLength(0);
    }
  });

  it("refuses a start where a level falls under the venue's minimum quantity (BUG-0899)", async () => {
    configure(livePorts());
    saveGrid(liveGrid());
    marketState.symbolMeta["BTCUSDT"] = {
      ...marketState.symbolMeta["BTCUSDT"],
      minTradeVolume: new Decimal("1"),
    };

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "grid-below-min-quantity",
    });
    expect(readGridState("grid-1")).toBeUndefined();
    expect(paperState.orders).toHaveLength(0);
  });

  it("refuses a start while the venue's minimum quantity is unknown", async () => {
    configure(livePorts());
    saveGrid(liveGrid());

    // Not stated, and a stated zero: neither is a minimum a level can be held to.
    for (const minTradeVolume of [undefined, new Decimal(0)]) {
      marketState.symbolMeta["BTCUSDT"] = {
        ...marketState.symbolMeta["BTCUSDT"],
        minTradeVolume,
      };
      expect(await gridRuntime.startGrid("grid-1")).toEqual({
        ok: false,
        reason: "min-quantity-unknown",
      });
      expect(readGridState("grid-1")).toBeUndefined();
    }

    // Arming is refused too: the grid does not even reach `waiting`.
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "min-quantity-unknown",
    });
    expect(readGridState("grid-1")).toBeUndefined();
  });

  const dropMinimum = () => {
    marketState.symbolMeta["BTCUSDT"] = { ...marketState.symbolMeta["BTCUSDT"], minTradeVolume: undefined };
  };

  it("names the symbol steps when the metadata is missing as a whole", async () => {
    configure(livePorts());
    saveGrid(liveGrid());
    dropMinimum();
    marketState.symbolMeta["BTCUSDT"] = { ...marketState.symbolMeta["BTCUSDT"], quotePrecision: undefined };

    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: false, reason: "symbol-steps-unknown" });
  });

  it("closes an armed grid whose minimum is unknown when its trigger fires", async () => {
    configure(livePorts());
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));
    expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });

    dropMinimum();
    testCandles.push(makeCandle(2, "46500"));
    clockMs = 3 * HOUR_MS + 60_000;
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    expect(readGridState("grid-1")).toMatchObject({
      status: "closed",
      stopReason: "start_refused",
      startRefusedReason: "min-quantity-unknown",
    });
    expect(paperState.orders).toHaveLength(0);
  });

  it("refuses when the venue's settings cannot be read, and assumes nothing (decision 7)", async () => {
    configure(
      livePorts({
        venueSettings: async () => {
          throw new Error("network");
        },
      }),
    );
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "live-venue-settings-unknown",
    });
  });

  it("reads a running live grid unavailable on any account but its own", async () => {
    configure(livePorts());
    saveGrid(liveGrid());
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-2", openSlots: [] });

    expect(await gridRuntime.reconcileGrid("grid-1")).toEqual({
      ok: false,
      reason: "account_unavailable",
    });
  });
});

describe("FEAT-0879 — a live grid through a paper book action", () => {
  beforeEach(() => {
    paperTradingService.setEnabled(false);
    gridRuntime.configure(buildTestEnv({ live: livePorts() }));
  });

  it("keeps a running live grid open when the paper book is reset", async () => {
    saveGrid(liveGrid());
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [0] });

    notifyGridBookReset();

    expect(readGridState("grid-1")).toMatchObject({
      status: "active",
      liveAccountId: "acc-1",
      openSlots: [0],
    });
  });

  it("still closes a paper grid on the same reset", () => {
    saveGrid(makeGrid());
    patchGridState("grid-1", { status: "active", openSlots: [0] });

    notifyGridBookReset();

    expect(readGridState("grid-1")?.status).toBe("closed");
  });

  it("evaluates a running live grid's candles with paper off", async () => {
    const close = (value: string) => ({
      kind: "compare" as const,
      left: { kind: "price" as const, field: "close" as const },
      op: "gt" as const,
      right: { kind: "constant" as const, value },
      timeframe: "1h",
    });
    saveGrid(liveGrid({ trend_filter: close("99999") }));
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [] });

    testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000"), makeCandle(2, "45000")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);

    // The trend filter reads false, so the run's openings are withdrawn.
    expect(readGridState("grid-1")?.lastTrendFilter).toBe(false);
  });

  it.each([
    ["one that would stop it", "37000"],
    ["an ordinary one", "45000"],
  ])("leaves a close unread for a running grid on another account: %s (BUG-0910)", async (_name, price) => {
    const closePosition = vi.fn(async () => ({}));
    gridRuntime.configure(
      buildTestEnv({
        now: () => 3 * HOUR_MS,
        live: livePorts({ executingAccount: () => ({ id: "acc-2", venue: "bitunix" }) }),
        closePosition,
      }),
    );
    saveGrid(
      liveGrid({
        stop_out: [
          {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "lt",
            right: { kind: "constant", value: "38000" },
            timeframe: "1h",
          },
        ],
      }),
    );
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [] });

    testCandles = [makeCandle(0, price), makeCandle(1, price), makeCandle(2, price)];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);

    expect(readGridState("grid-1")).toMatchObject({ status: "active" });
    expect(readGridState("grid-1")?.lastEvaluatedAnchorMs).toBeUndefined();
    expect(closePosition).not.toHaveBeenCalled();
  });

  it("lays no opening on a trend answer it could not renew on another account (BUG-0910)", async () => {
    let executing = "acc-2";
    gridRuntime.configure(
      buildTestEnv({
        now: () => 3 * HOUR_MS,
        live: livePorts({ executingAccount: () => ({ id: executing, venue: "bitunix" }) }),
      }),
    );
    saveGrid(
      liveGrid({
        trend_filter: {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "gt",
          right: { kind: "constant", value: "1" },
          timeframe: "1h",
        },
      }),
    );
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [], lastTrendFilter: true });

    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 1 * HOUR_MS);

    expect(readGridState("grid-1")?.lastTrendFilter).toBe(false);
    expect(readGridState("grid-1")?.lastEvaluatedAnchorMs).toBeUndefined();

    // Back on its own account, the next close reads the filter and lifts it.
    executing = "acc-1";
    testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000"), makeCandle(2, "45000")];
    await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 2 * HOUR_MS);

    expect(readGridState("grid-1")?.lastTrendFilter).toBe(true);
  });

  it("withdraws a live grid's openings on a false answer read at once (BUG-0911)", async () => {
    const cancelOpeningOrdersOwnedBy = vi.fn();
    gridRuntime.configure(
      buildTestEnv({ now: () => 3 * HOUR_MS, live: livePorts(), cancelOpeningOrdersOwnedBy }),
    );
    saveGrid(
      liveGrid({
        trend_filter: {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "gt",
          right: { kind: "constant", value: "99999" },
          timeframe: "1h",
        },
      }),
    );
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [] });
    testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000"), makeCandle(2, "45000")];

    await gridRuntime.reconcileGrid("grid-1");

    expect(cancelOpeningOrdersOwnedBy).toHaveBeenCalledWith("grid-1");
    expect(readGridState("grid-1")).toMatchObject({ lastTrendFilter: false, trendAnchorMs: 2 * HOUR_MS });
  });

  it("stops a live grid with paper off", async () => {
    saveGrid(liveGrid());
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [] });

    expect((await gridRuntime.stopGrid("grid-1")).ok).toBe(true);
    expect(readGridState("grid-1")?.status).toBe("closed");
  });

  it("names a live stop-out's close per side, so the venue fill is journalled (C5)", async () => {
    const priceStop = (op: "lt" | "gt", value: string): Condition => ({
      kind: "compare",
      left: { kind: "price", field: "close" },
      op,
      right: { kind: "constant", value },
      timeframe: "1h",
    });
    saveGrid(
      liveGrid({ side: "neutral", stop_out: [priceStop("lt", "38000"), priceStop("gt", "46000")] }),
    );
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [] });
    const held = (side: "long" | "short") => ({
      positionId: `pos-${side}`,
      symbol: "BTCUSDT",
      side,
      amount: "0.01",
      entryPrice: "45000",
      leverage: "10",
      marginMode: "cross" as const,
      realizedPnl: "0",
      openedAt: 0,
      origin: "bot" as const,
      botId: "grid-1",
      ruleId: "grid-1",
      strategyHash: "hash-1",
      gridOwnedAmount: "0.01",
      gridEntryPrice: "45000",
    });
    let book = [held("long"), held("short")];
    const closePosition = vi.fn(async (params: { positionSide: "long" | "short" }) => {
      book = book.filter((p) => p.side !== params.positionSide);
      return {};
    });
    gridRuntime.configure(
      buildTestEnv({
        now: () => 3 * HOUR_MS,
        live: livePorts(),
        positions: () => book,
        closePosition,
      }),
    );

    expect((await gridRuntime.stopGrid("grid-1")).ok).toBe(true);
    expect(closePosition.mock.calls.map(([p]) => (p as { clientId?: string }).clientId).sort()).toEqual([
      "grid:grid-1:s-1:close",
      "grid:grid-1:s-2:close",
    ]);
  });

  it("sends no second close of a neutral grid once the account switched (BUG-0910)", async () => {
    const stop = (op: "lt" | "gt", value: string): Condition => ({
      kind: "compare",
      left: { kind: "price", field: "close" },
      op,
      right: { kind: "constant", value },
      timeframe: "1h",
    });
    saveGrid(liveGrid({ side: "neutral", stop_out: [stop("lt", "38000"), stop("gt", "46000")] }));
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", openSlots: [] });
    const held = (["long", "short"] as const).map((side) => ({
      positionId: `pos-${side}`,
      symbol: "BTCUSDT",
      side,
      amount: "0.01",
      entryPrice: "45000",
      leverage: "10",
      marginMode: "cross" as const,
      realizedPnl: "0",
      openedAt: 0,
      origin: "bot" as const,
      botId: "grid-1",
      gridOwnedAmount: "0.01",
    }));
    let executing = "acc-1";
    const closePosition = vi.fn(async () => {
      executing = "acc-2";
      return {};
    });
    gridRuntime.configure(
      buildTestEnv({
        now: () => 3 * HOUR_MS,
        live: livePorts({ executingAccount: () => ({ id: executing, venue: "bitunix" }) }),
        positions: () => held,
        closePosition,
      }),
    );

    expect(await gridRuntime.stopGrid("grid-1")).toEqual({ ok: false, reason: "account_unavailable" });
    expect(closePosition).toHaveBeenCalledTimes(1);
    expect(readGridState("grid-1")?.status).toBe("stopping");
  });

  it("refuses a live start while the paper book executes", async () => {
    paperTradingService.setEnabled(true);
    gridRuntime.configure(buildTestEnv({ live: livePorts() }));
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "account_unavailable",
    });
    expect(readGridState("grid-1")).toBeUndefined();
  });

  it("asks the venue nothing when a limit is unset", async () => {
    let reads = 0;
    gridRuntime.configure(
      buildTestEnv({
        live: livePorts({
          limits: () => ({ ...readyLimits(), maxDailyLossUsdt: null }),
          venueSettings: async () => {
            reads += 1;
            return null;
          },
        }),
      }),
    );
    saveGrid(liveGrid({ start_trigger: closeAbove("46000") }));

    expect(await gridRuntime.startGrid("grid-1")).toEqual({
      ok: false,
      reason: "live-not-ready:limit-unset:maxDailyLossUsdt",
    });
    expect(reads).toBe(0);
  });
});

/**
 * FEAT-0879 stage 3b — the runtime on the live environment, against a venue
 * book driven like the order channel. The units above each hold their part;
 * this holds the seams between them, where a live fill was once invisible to
 * the runtime and a second read of the fills came back empty.
 */
describe("FEAT-0879 — a live grid runs a cycle on the venue's book", () => {
  function harness(live: Partial<LiveGridPorts> = {}, overrides: Partial<GridRuntimeEnvironment> = {}) {
    const book = createLiveVenueBook(() => Date.now());
    book.applySnapshot({ orders: [], positions: [] });
    const placed: string[] = [];
    const cancelled: string[] = [];
    const hooks: {
      onCancel?: () => void;
      hangCancel?: boolean;
      refuseCancel?: boolean;
      refusePlacement?: boolean;
      /** One per cancel batch, in order: the batch waits for it. */
      gates?: Promise<void>[];
      reconcile?: () => Promise<boolean>;
    } = {};
    let seq = 0;
    let positions: LiveBookPosition[] = [];
    const journal: JournalEntry[] = [];
    const base = buildTestEnv({
      paperEnabled: () => false,
      placeGridOrder: async (params) => {
        if (hooks.refusePlacement) throw new Error("venue refused");
        placed.push(params.clientId);
        const orderId = `v-${++seq}`;
        const buying = (params.gridSide === "long") === (params.leg === "open");
        book.applyOrderMessage({
          clientId: params.clientId,
          orderId,
          status: "NEW",
          filledQty: "0",
          symbol: params.symbol,
          side: buying ? "BUY" : "SELL",
          tradeSide: params.leg === "open" ? "OPEN" : "CLOSE",
          qty: params.qty.toString(),
          price: params.price.toString(),
          at: Date.now(),
        });
        // The venue's answer names the order, as the trade service returns it.
        return { result: { orderId } };
      },
      ...overrides,
    });
    const env = createLiveGridEnvironment(
      { ...base, live: livePorts(live) },
      {
        isLiveActive: () => true,
        venue: {
          orders: () => book.orders(),
          positions: () => positions,
          bookUnreadable: () => book.bookUnreadable(),
          needsReconcile: () => book.needsReconcile(),
          fillsUnreadable: (gridId) => book.fillsUnreadable(gridId),
          // The fake venue lists the order on its channel before it answers.
          notePlaced: () => undefined,
          markGap: () => book.markGap(),
          drainFills: (gridId, account) => book.drainFills(gridId, account),
          unsettledFills: (gridId) => book.unsettledFills(gridId),
          takeReboundFills: (gridId, previous, bound) => book.takeReboundFills(gridId, previous, bound),
          settleFill: (fill) => book.settleFill(fill),
          markFillDelivered: (fill) => book.markFillDelivered(fill),
        },
        grids: () => readGrids(),
        records: () => readGridStates(),
        cancelOrders: async (targets) => {
          if (hooks.hangCancel) await new Promise(() => {});
          await hooks.gates?.shift();
          if (hooks.refuseCancel) {
            cancelled.push(...targets.map((target) => target.clientId ?? ""));
            // As the wiring does: a refusal leaves the book owing a read.
            book.markRefused();
            return { failed: [...targets] };
          }
          cancelled.push(...targets.map((target) => target.clientId ?? ""));
          // The venue answers the cancel on the order channel.
          for (const target of targets) {
            const order = book.orders().find((o) => o.orderId === target.orderId);
            if (order === undefined) continue;
            book.applyOrderMessage({
              clientId: order.clientId ?? "",
              orderId: order.orderId,
              status: "CANCELED",
              filledQty: "0",
              symbol: order.symbol,
              side: order.side,
              tradeSide: order.tradeSide,
              qty: order.qty,
              price: order.price,
              at: Date.now(),
            });
          }
          hooks.onCancel?.();
          return { failed: [] };
        },
        placePositionStop: async () => ({ kind: "sent" }),
        reconcile: async () => (hooks.reconcile ? hooks.reconcile() : false),
        journal: {
          addEntry: (entry) => {
            journal.push(entry);
            return true;
          },
          has: (id) => journal.some((entry) => String(entry.id) === id),
          persist: () => true,
        },
        accountSize: () => new Decimal(10000),
        liveBalance: () => new Decimal(100000),
        liveFeeRate: () => new Decimal(0),
        accountId: () => "acc-1",
        strategyHash: () => "ab".repeat(32),
        nextJournalId: () => `j-${journal.length + 1}`,
        throttle: { place: (run) => run() },
      },
    );
    gridRuntime.configure(env);

    const fill = (clientId: string) => {
      const order = book.orders().find((o) => o.clientId === clientId && o.status === "NEW");
      if (order === undefined) throw new Error(`no resting ${clientId}`);
      book.applyOrderMessage({
        clientId,
        orderId: order.orderId,
        status: "FILLED",
        filledQty: order.qty,
        avgPrice: order.price,
        symbol: order.symbol,
        side: order.side,
        tradeSide: order.tradeSide,
        qty: order.qty,
        price: order.price,
        at: Date.now(),
      });
    };
    return {
      placed,
      cancelled,
      hooks,
      journal,
      fill,
      env,
      book,
      reread: () =>
        book.applySnapshot({ orders: book.orders().filter((o) => o.status === "NEW"), positions: [] }),
      setPositions: (next: LiveBookPosition[]) => {
        positions = next;
      },
    };
  }

  // Each grid binds 4000; the total fits one of them only.
  const totalForOne = {
    limits: () => ({ ...readyLimits(), maxLiveGridsTotalBudgetUsdt: new Decimal(6000) }),
  };
  const saveTwoLiveGrids = () => {
    setLivePrice("42000");
    saveGrid(liveGrid());
    saveGrid(
      liveGrid({
        id: "grid-2",
        side: "short",
        stop_out: [{ ...closeAbove("44500"), timeframe: "1h" }],
      }),
    );
  };

  it("lets only one of two starts in one tick take the last of the total budget", async () => {
    harness(totalForOne);
    saveTwoLiveGrids();

    const results = await Promise.all([gridRuntime.startGrid("grid-1"), gridRuntime.startGrid("grid-2")]);

    expect(results).toEqual([{ ok: true }, { ok: false, reason: "live-not-ready:budget-above-total-limit" }]);
  });

  it("releases the budget of a start the venue refused", async () => {
    const h = harness(totalForOne);
    saveTwoLiveGrids();
    h.hooks.refusePlacement = true;
    // BUG-0887: a thrown placement may still have reached the venue.
    expect(await gridRuntime.startGrid("grid-1")).toMatchObject({ ok: false, ordersSentOn: "acc-1" });
    expect(readGridState("grid-1")).toBeUndefined();

    h.hooks.refusePlacement = false;
    expect(await gridRuntime.startGrid("grid-2")).toEqual({ ok: true });
  });

  it("lays the ladder, and after a fill lays the slot's close instead of its opening again", async () => {
    const h = harness();
    saveGrid(liveGrid());

    expect(await gridRuntime.startGrid("grid-1", { confirmLive: true } as never)).toEqual({ ok: true });
    const ladder = [...h.placed];
    expect(ladder.length).toBeGreaterThan(0);
    expect(ladder.every((id) => id.endsWith(":open"))).toBe(true);

    const first = ladder[0];
    h.fill(first);
    h.setPositions([{ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" }]);
    h.placed.length = 0;
    await gridRuntime.reconcileGrid("grid-1");

    const slot = first.replace(/:open$/, "");
    expect(h.placed).toContain(`${slot}:close`);
    expect(h.placed).not.toContain(first);
    expect(h.journal.map((entry) => entry.status)).toEqual(["Open"]);
  });

  it("keeps a running grid's legs, pause and resume while the minimum is unknown", async () => {
    const h = harness();
    saveGrid(liveGrid());
    await gridRuntime.startGrid("grid-1");
    const opening = h.placed[0];
    h.fill(opening);
    h.setPositions([{ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" }]);
    marketState.symbolMeta["BTCUSDT"] = { ...marketState.symbolMeta["BTCUSDT"], minTradeVolume: undefined };
    h.placed.length = 0;

    expect(await gridRuntime.reconcileGrid("grid-1")).toEqual({ ok: true });
    expect(h.placed).toContain(`${opening.replace(/:open$/, "")}:close`);
    expect(await gridRuntime.pauseGrid("grid-1")).toMatchObject({ ok: true });
    expect(await gridRuntime.resumeGrid("grid-1")).toMatchObject({ ok: true });
  });

  describe("a refused trend withdrawal (BUG-0912)", () => {
    const filtered = () =>
      liveGrid({
        trend_filter: {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "gt",
          right: { kind: "constant", value: "41500" },
          timeframe: "1h",
        },
      });

    /** A running ladder whose filter has just turned false, the venue refusing the cancel. */
    async function blocked() {
      const clock = { ms: 3 * HOUR_MS };
      const h = harness({}, { now: () => clock.ms });
      testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000"), makeCandle(2, "45000")];
      saveGrid(filtered());
      expect(await gridRuntime.startGrid("grid-1")).toEqual({ ok: true });
      const ladder = [...h.placed];
      expect(ladder.length).toBeGreaterThan(0);

      h.hooks.refuseCancel = true;
      testCandles = [...testCandles, makeCandle(3, "40000")];
      clock.ms = 4 * HOUR_MS;
      await gridRuntime.onGridCandleClose("BTCUSDT", "1h", 3 * HOUR_MS);
      expect(readGridState("grid-1")?.lastTrendFilter).toBe(false);
      expect(h.cancelled.sort()).toEqual([...ladder].sort());
      h.cancelled.length = 0;
      return { h, clock, ladder };
    }

    it("is repeated while the filter blocks, at most every 10 s", async () => {
      const { h, clock, ladder } = await blocked();

      await gridRuntime.reconcileGrid("grid-1");
      expect(h.cancelled).toEqual([]);

      h.hooks.refuseCancel = false;
      clock.ms += 10_000;
      await gridRuntime.reconcileGrid("grid-1");
      expect(h.cancelled.sort()).toEqual([...ladder].sort());

      // Gone now: nothing left to withdraw.
      h.cancelled.length = 0;
      clock.ms += 10_000;
      await gridRuntime.reconcileGrid("grid-1");
      expect(h.cancelled).toEqual([]);
    });

    it("is repeated on a price tick", async () => {
      const { h, clock, ladder } = await blocked();
      h.hooks.refuseCancel = false;
      clock.ms += 10_000;

      gridRuntime.notifyPrice("BTCUSDT", new Decimal("42000"));

      await vi.waitFor(() => expect(h.cancelled.sort()).toEqual([...ladder].sort()));
    });

    it("does not fail the next stop", async () => {
      const { h } = await blocked();
      h.hooks.refuseCancel = false;
      h.reread();

      expect(await gridRuntime.stopGrid("grid-1")).toEqual({ ok: true });
    });

    it("lays a filled opening's close before it asks for the cancel again", async () => {
      const { h, clock, ladder } = await blocked();
      h.fill(ladder[0]);
      h.setPositions([{ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" }]);
      h.reread();
      clock.ms += 10_000;
      h.placed.length = 0;

      await gridRuntime.reconcileGrid("grid-1");

      expect(h.placed).toContain(`${ladder[0].replace(/:open$/, "")}:close`);
      expect(h.cancelled.length).toBeGreaterThan(0);
    });

    it("backs off while the venue keeps refusing", async () => {
      const { h, clock } = await blocked();
      clock.ms += 10_000;
      await gridRuntime.reconcileGrid("grid-1");
      expect(h.cancelled.length).toBeGreaterThan(0);
      h.cancelled.length = 0;

      clock.ms += 10_000;
      await gridRuntime.reconcileGrid("grid-1");
      expect(h.cancelled).toEqual([]);

      clock.ms += 10_000;
      await gridRuntime.reconcileGrid("grid-1");
      expect(h.cancelled.length).toBeGreaterThan(0);
    });

    it("is repeated for a paused grid", async () => {
      const { h, clock, ladder } = await blocked();
      expect(await gridRuntime.pauseGrid("grid-1")).toMatchObject({ ok: true });
      h.hooks.refuseCancel = false;
      clock.ms += 10_000;

      gridRuntime.notifyPrice("BTCUSDT", new Decimal("42000"));

      await vi.waitFor(() => expect(h.cancelled.sort()).toEqual([...ladder].sort()));
    });

    it("does not hold the grid on a cancel the venue never answers", async () => {
      const { h, clock } = await blocked();
      h.hooks.hangCancel = true;
      clock.ms += 10_000;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let done = false;
        void gridRuntime.reconcileGrid("grid-1").then(() => (done = true));
        await vi.advanceTimersByTimeAsync(20_000);
        expect(done).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("asks once on a close whose cancel is never answered", async () => {
      const clock = { ms: 3 * HOUR_MS };
      const h = harness({}, { now: () => clock.ms });
      testCandles = [makeCandle(0, "45000"), makeCandle(1, "45000"), makeCandle(2, "45000")];
      saveGrid(filtered());
      await gridRuntime.startGrid("grid-1");
      h.hooks.hangCancel = true;
      testCandles = [...testCandles, makeCandle(3, "40000")];
      clock.ms = 4 * HOUR_MS;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let done = false;
        void gridRuntime.onGridCandleClose("BTCUSDT", "1h", 3 * HOUR_MS).then(() => (done = true));
        await vi.advanceTimersByTimeAsync(0);
        clock.ms += 20_000;
        await vi.advanceTimersByTimeAsync(20_000);
        expect(done).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not count another withdrawal's refusal against a stop", async () => {
      const h = harness();
      saveGrid(liveGrid());
      await gridRuntime.startGrid("grid-1");
      h.hooks.refuseCancel = true;
      // A withdrawal nobody settles, as a refused venue stop sends it.
      h.env.cancelOpeningOrdersOwnedBy("grid-1");
      await new Promise((resolve) => setTimeout(resolve, 0));
      h.hooks.refuseCancel = false;
      h.reread();

      expect(await gridRuntime.stopGrid("grid-1")).toEqual({ ok: true });
    });
  });

  describe("a settle given up on, resumed beside a stop's (BUG-0912)", () => {
    const gate = () => {
      let open: () => void = () => undefined;
      const wait = new Promise<void>((resolve) => (open = resolve));
      return { wait, open };
    };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    /** A gapped book whose read turns up one order of the grid nobody listed. */
    async function gapped(leg: "open" | "close", read: Promise<void>) {
      const h = harness();
      saveGrid(liveGrid());
      await gridRuntime.startGrid("grid-1");
      h.book.markGap();
      let landed: Promise<boolean> | undefined;
      h.hooks.reconcile = () =>
        (landed ??= read.then(() => {
          h.book.beginRead();
          h.book.applySnapshot({
            orders: [
              ...h.book.orders().filter((o) => o.status === "NEW"),
              {
                clientId: `grid:grid-1:s0:${leg}`,
                orderId: "hidden-1",
                status: "NEW",
                filledQty: "0",
                symbol: "BTCUSDT",
                side: leg === "open" ? "BUY" : "SELL",
                tradeSide: leg === "open" ? "OPEN" : "CLOSE",
                qty: "0.01",
                price: "41000",
              },
            ],
            positions: [],
          });
          return true;
        }));
      h.cancelled.length = 0;
      return h;
    }

    it("still withdraws a close the gap hid", async () => {
      const read = gate();
      const h = await gapped("close", read.wait);
      read.open();
      // Current while the old call finishes; the gap opens after it.
      h.book.beginRead();
      h.reread();
      const first = gate();
      const second = gate();
      h.hooks.gates = [first.wait, second.wait];
      h.env.cancelOpeningOrdersOwnedBy("grid-1");
      const abandoned = h.env.settleCancels?.("grid-1");
      await flush();
      h.env.cancelOrdersOwnedBy("grid-1");
      const stop = h.env.settleCancels?.("grid-1");

      first.open();
      await abandoned;
      h.book.markGap();
      second.open();
      await stop;

      expect(h.cancelled).toContain("grid:grid-1:s0:close");
    });

    it("counts a refused hidden opening against the stop", async () => {
      const read = gate();
      const h = await gapped("open", read.wait);
      h.env.cancelOpeningOrdersOwnedBy("grid-1");
      const abandoned = h.env.settleCancels?.("grid-1");
      await flush();
      h.env.cancelOrdersOwnedBy("grid-1");
      const stop = h.env.settleCancels?.("grid-1");
      await flush();

      h.hooks.refuseCancel = true;
      read.open();
      await abandoned;

      expect((await stop)?.failed).toBeGreaterThan(0);
    });
  });

  it("refuses a stop on another account than the grid's and keeps it running (BUG-0910)", async () => {
    let executing = "acc-1";
    const h = harness({ executingAccount: () => ({ id: executing, venue: "bitunix" }) });
    saveGrid(liveGrid());
    await gridRuntime.startGrid("grid-1");

    executing = "acc-2";
    expect(await gridRuntime.stopGrid("grid-1")).toEqual({ ok: false, reason: "account_unavailable" });
    expect(readGridState("grid-1")?.status).toBe("active");
    expect(h.cancelled).toEqual([]);
  });

  it("withdraws an ended run's orders without claiming the position there now (BUG-0910)", async () => {
    const h = harness();
    saveGrid(liveGrid());
    await gridRuntime.startGrid("grid-1");
    patchGridState("grid-1", { status: "closed", stopReason: "manual" });
    h.setPositions([{ symbol: "BTCUSDT", side: "long", qty: "0.5", positionId: "own", entryPrice: "41000" }]);
    h.placed.length = 0;

    expect(await gridRuntime.stopGrid("grid-1")).toEqual({ ok: true });
    expect(h.cancelled.length).toBeGreaterThan(0);
    expect(h.placed).toEqual([]);
    expect(readGridState("grid-1")).toMatchObject({ status: "closed", stopReason: "manual" });
  });

  it("names an ended run's leftover orders when their cancel fails (BUG-0910)", async () => {
    const h = harness();
    saveGrid(liveGrid());
    await gridRuntime.startGrid("grid-1");
    patchGridState("grid-1", { status: "closed", stopReason: "manual" });
    h.hooks.onCancel = () => {
      throw new Error("venue refused");
    };

    expect(await gridRuntime.stopGrid("grid-1")).toEqual({ ok: false, reason: "leftover-cancel-failed" });
    expect(readGridState("grid-1")?.status).toBe("closed");
  });

  it("counts a position whose entry the venue has not named at the ladder's top, never as nothing (BUG-1037)", async () => {
    const h = harness();
    const notionals: Decimal[] = [];
    // What the runtime reports to the risk limits, also where the missing stop refuses the opening.
    gridRuntime.configure({
      ...h.env,
      placeGridOrder: (params) => {
        if (params.leg === "open") notionals.push(new Decimal(params.pendingGridNotional ?? 0));
        return h.env.placeGridOrder(params);
      },
    });
    const grid = liveGrid();
    saveGrid(grid);
    await gridRuntime.startGrid("grid-1");
    const [first, second] = h.placed;
    h.fill(first);
    h.fill(second);
    h.setPositions([{ symbol: "BTCUSDT", side: "long", qty: "1", positionId: "pos-1", entryPrice: "41000" }]);
    await gridRuntime.reconcileGrid("grid-1");

    notionals.length = 0;
    h.fill(first.replace(/:open$/, ":close"));
    h.setPositions([{ symbol: "BTCUSDT", side: "long", qty: "1", positionId: "pos-1" }]);
    await gridRuntime.reconcileGrid("grid-1");

    expect(notionals.length).toBeGreaterThan(0);
    expect(notionals[0].gte(grid.upper_price as string)).toBe(true);
  });

  it("closes the slot at a profit, journals it, and lays its opening again", async () => {
    const h = harness();
    saveGrid(liveGrid());
    await gridRuntime.startGrid("grid-1");
    const opening = h.placed[0];
    const slot = opening.replace(/:open$/, "");
    h.fill(opening);
    h.setPositions([{ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" }]);
    await gridRuntime.reconcileGrid("grid-1");

    h.fill(`${slot}:close`);
    h.setPositions([]);
    h.placed.length = 0;
    await gridRuntime.reconcileGrid("grid-1");

    expect(h.journal.map((entry) => entry.status)).toEqual(["Open", "Won"]);
    // The same slot again, under its next cycle's id.
    expect(h.placed).toContain(`${opening}:c1`);
  });

  it("withdraws only its openings before the account is left, and places none meanwhile (decision 12)", async () => {
    const h = harness();
    saveGrid(liveGrid());
    await gridRuntime.startGrid("grid-1");
    const opening = h.placed[0];
    const slot = opening.replace(/:open$/, "");
    h.fill(opening);
    h.setPositions([{ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" }]);
    await gridRuntime.reconcileGrid("grid-1");
    const openings = h.placed.filter((id) => id.endsWith(":open") && id !== opening);
    expect(openings.length).toBeGreaterThan(0);
    h.placed.length = 0;

    // A tick arrives while the cancels are out: it must not lay them again.
    let tick: Promise<unknown> = Promise.resolve();
    h.hooks.onCancel = () => {
      tick = gridRuntime.reconcileGrid("grid-1");
    };
    let cancelledAtChange: string[] = [];
    let placedAtChange: string[] = ["change never ran"];
    const result = await gridRuntime.leaveLiveAccount(() => {
      cancelledAtChange = [...h.cancelled];
      placedAtChange = [...h.placed];
    });

    expect(result).toEqual({ failed: 0 });
    expect([...cancelledAtChange].sort()).toEqual([...openings].sort());
    expect(cancelledAtChange).not.toContain(`${slot}:close`);
    expect(placedAtChange).toEqual([]);
    expect(readGridState("grid-1")?.status).toBe("active");
    await tick;
  });

  it("changes the account at once when no live grid runs on it", () => {
    harness();
    const change = vi.fn();

    void gridRuntime.leaveLiveAccount(change);

    expect(change).toHaveBeenCalledTimes(1);
  });

  it("withdraws what a start already under way lays, before the account is left (decision 12)", async () => {
    const h = harness();
    saveGrid(liveGrid());
    const starting = gridRuntime.startGrid("grid-1");
    let cancelledAtChange: string[] = [];
    let placedAtChange: string[] = [];

    await gridRuntime.leaveLiveAccount(() => {
      cancelledAtChange = [...h.cancelled];
      placedAtChange = [...h.placed];
    });
    await starting;

    expect(placedAtChange.length).toBeGreaterThan(0);
    expect([...cancelledAtChange].sort()).toEqual([...placedAtChange].sort());
  });

  it("switches after a bounded wait and counts what may still rest when cancels hang", async () => {
    const h = harness();
    saveGrid(liveGrid());
    await gridRuntime.startGrid("grid-1");
    const openings = h.placed.length;
    h.hooks.hangCancel = true;
    const change = vi.fn();
    vi.useFakeTimers();
    try {
      const leaving = gridRuntime.leaveLiveAccount(change);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(change).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(change).toHaveBeenCalledTimes(1);
      expect(await leaving).toEqual({ failed: openings });
    } finally {
      vi.useRealTimers();
    }
  });

  const configureLive = (over: Partial<LiveGridPorts> = {}) =>
    gridRuntime.configure(buildTestEnv({ paperEnabled: () => false, live: livePorts(over) }));

  it("refuses to leave the account from a tab that does not run its live grid (decision 12)", async () => {
    configureLive({ executingAccount: () => null, accountTradedElsewhere: () => "acc-1" });
    saveGrid(liveGrid());
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1" });
    const change = vi.fn();

    expect(await gridRuntime.leaveLiveAccount(change)).toEqual({ failed: 0, refused: true });
    expect(change).not.toHaveBeenCalled();

    patchGridState("grid-1", { status: "closed" });
    expect(await gridRuntime.leaveLiveAccount(change)).toEqual({ failed: 0 });
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("keeps an account's keys while a live grid runs on it", async () => {
    configureLive();
    saveGrid(liveGrid());
    const remove = vi.fn();
    for (const status of ["active", "paused", "stopping"] as const) {
      patchGridState("grid-1", { status, liveAccountId: "acc-1" });
      expect(await gridRuntime.removeAccountUnlessHeld("acc-1", remove)).toBe(false);
    }
    expect(remove).not.toHaveBeenCalled();

    expect(await gridRuntime.removeAccountUnlessHeld("acc-2", remove)).toBe(true);
    patchGridState("grid-1", { status: "closed" });
    expect(await gridRuntime.removeAccountUnlessHeld("acc-1", remove)).toBe(true);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("does not remove an account a start under way is binding", async () => {
    harness();
    saveGrid(liveGrid());
    const starting = gridRuntime.startGrid("grid-1");
    const remove = vi.fn();

    expect(await gridRuntime.removeAccountUnlessHeld("acc-1", remove)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    await starting;
  });

  it("ends a grid locally once its account is gone, and only then", async () => {
    configureLive();
    saveGrid(liveGrid());
    patchGridState("grid-1", { status: "active", liveAccountId: "gone", openSlots: [1] });

    expect(await gridRuntime.endOrphanedGrid("grid-1", () => true)).toEqual({
      ok: false,
      reason: "account-still-exists",
    });
    expect(readGridState("grid-1")?.status).toBe("active");

    const journalOrphaned = vi.fn();
    setGridJournalPort({ queued: () => [], journalOrphaned });
    expect(await gridRuntime.endOrphanedGrid("grid-1", (id) => id !== "gone")).toEqual({ ok: true });
    setGridJournalPort(null);
    // BUG-0887: what still waits is booked under the account that is gone.
    expect(journalOrphaned).toHaveBeenCalledExactlyOnceWith("grid-1", "gone");
    expect(readGridState("grid-1")).toMatchObject({ status: "closed", openSlots: [] });
    expect(paperState.orders).toHaveLength(0);
  });

  it("names the run's resolved range stop, which the grid document does not carry (C2)", () => {
    saveGrid(
      liveGrid({
        lower_price: undefined,
        upper_price: undefined,
        relative_range: { below_pct: "5", above_pct: "5", stop_pct: "10" },
        stop_out: [],
      }),
    );
    patchGridState("grid-1", { status: "active", liveAccountId: "acc-1", rangeAnchor: "40000" });

    // 40000 less 10 %: the stop the venue must hold for this run.
    expect(gridRuntime.runRangeStops("grid-1").stop?.toString()).toBe("36000");
    expect(gridRuntime.runRangeStops("missing")).toEqual({});
  });
});

