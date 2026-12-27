import { describe, it, expect, vi, beforeEach } from "vitest";
import { dataRepairService } from "./dataRepairService";
import { journalState } from "../stores/journal.svelte";
import { apiService } from "./apiService";

// Mock the dependencies (same pattern as src/benchmarks/dataRepair.test.ts)
vi.mock("./apiService", () => {
  return {
    ApiStatusError: class extends Error {
      status = 500;
    },
    apiService: {
      fetchBitunixKlines: vi.fn(),
      fetchBitgetKlines: vi.fn(),
    },
  };
});

vi.mock("../lib/calculator", () => ({
  calculator: {
    calculateATR: vi.fn(() => ({ isNaN: () => false, toString: () => "123" })),
  },
}));

// Also mock logger to suppress noise
vi.mock("./logger", () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const MS_5M = 5 * 60 * 1000;

interface MockKline {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Builds an ascending kline series of `count` 5m candles ending at `endTs`. */
function buildSeries(endTs: number, count: number, high = 51000, low = 49000): MockKline[] {
  const out: MockKline[] = [];
  const first = endTs - (count - 1) * MS_5M;
  for (let i = 0; i < count; i++) {
    out.push({
      time: first + i * MS_5M,
      open: 50000,
      high,
      low,
      close: 50500,
      volume: 100,
    });
  }
  return out;
}

/**
 * Simulates an exchange that returns at most `limit` candles at/before `end`,
 * like a real (startTime, endTime, limit) windowed endpoint: older history
 * beyond the returned window is simply not included.
 */
function mockWindowedEndpoint(fullSeries: MockKline[]) {
  return async (
    _symbol: string,
    _interval: string,
    limit: number,
    _start?: number,
    end?: number,
  ) => {
    const endTs = end ?? Number.POSITIVE_INFINITY;
    const eligible = fullSeries.filter((k) => k.time <= endTs);
    return eligible.slice(-limit);
  };
}

function longTrade(entryDate: string, exitDate: string) {
  return {
    id: "long-trade-1",
    symbol: "BTCUSDT",
    status: "Won",
    entryDate,
    exitDate,
    tradeType: "Long",
    entryPrice: 50000,
    provider: "bitunix",
  };
}

const noop = () => {};

describe("dataRepairService truncation guards (BUG-0479)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    journalState.updateEntry = vi.fn();
    journalState.patchEntries = vi.fn((patches) => {
      let count = 0;
      for (const { id, partial } of patches) {
        const existing = journalState.entries.find(
          (e: { id: string | number }) => String(e.id) === String(id),
        );
        if (existing) {
          journalState.updateEntry({ ...existing, ...partial } as never);
          count++;
        }
      }
      return count;
    });
  });

  it("never persists MFE/MAE from a truncated window (partial coverage -> failed)", async () => {
    // Trade open for 4 days on 5m = 1152 candles, but the exchange only has
    // the most recent 1000 candles of history (e.g. recent listing).
    const exitTs = Date.parse("2026-09-10T00:00:00.000Z");
    const entryTs = exitTs - 1151 * MS_5M;
    const available = buildSeries(exitTs, 1000);

    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(mockWindowedEndpoint(available));

    journalState.entries = [longTrade(new Date(entryTs).toISOString(), new Date(exitTs).toISOString())] as never[];

    await dataRepairService.repairMfeMae(noop);

    // The 152 oldest candles are missing: writing would corrupt the journal.
    expect(journalState.updateEntry).not.toHaveBeenCalled();
  });

  it("writes correct MFE/MAE when the window is fully covered", async () => {
    const exitTs = Date.parse("2026-09-10T00:00:00.000Z");
    const entryTs = exitTs - 99 * MS_5M;
    const full = buildSeries(exitTs, 100);

    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(mockWindowedEndpoint(full));

    journalState.entries = [longTrade(new Date(entryTs).toISOString(), new Date(exitTs).toISOString())] as never[];

    await dataRepairService.repairMfeMae(noop);

    expect(journalState.updateEntry).toHaveBeenCalledTimes(1);
    const written = vi.mocked(journalState.updateEntry).mock.calls[0][0] as unknown as {
      mfe: { toString(): string };
      mae: { toString(): string };
    };
    expect(written.mfe.toString()).toBe("1000");
    expect(written.mae.toString()).toBe("1000");
  });

  it("measures no MFE/MAE without a direction or an entry price, also beside a trade that has both (BUG-1048)", async () => {
    const exitTs = Date.parse("2026-09-10T00:00:00.000Z");
    const entryTs = exitTs - 99 * MS_5M;
    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(mockWindowedEndpoint(buildSeries(exitTs, 100)));
    const trade = longTrade(new Date(entryTs).toISOString(), new Date(exitTs).toISOString());
    journalState.entries = [
      trade,
      { ...trade, id: "no-direction", tradeType: "unknown" },
      { ...trade, id: "no-price", entryPrice: undefined },
    ] as never[];

    const progress = vi.fn();
    await dataRepairService.repairMfeMae(progress);

    expect(vi.mocked(journalState.updateEntry).mock.calls.map(([e]) => e.id)).toEqual(["long-trade-1"]);
    expect(new Set(progress.mock.calls.map(([, total]) => total))).toEqual(new Set([1]));
  });

  it("batch-fetches history for trades longer than one request so extremes are not missed", async () => {
    // 1152-candle trade with full history available, but each request returns
    // at most 1000 candles. The all-time high sits in the oldest 152 candles.
    const exitTs = Date.parse("2026-09-10T00:00:00.000Z");
    const entryTs = exitTs - 1151 * MS_5M;
    const full = buildSeries(exitTs, 1152);
    for (let i = 0; i < 100; i++) full[i].high = 60000;

    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(mockWindowedEndpoint(full));

    journalState.entries = [longTrade(new Date(entryTs).toISOString(), new Date(exitTs).toISOString())] as never[];

    await dataRepairService.repairMfeMae(noop);

    expect(journalState.updateEntry).toHaveBeenCalledTimes(1);
    const written = vi.mocked(journalState.updateEntry).mock.calls[0][0] as unknown as {
      mfe: { toString(): string };
    };
    // A single 1000-candle fetch would yield mfe 1000; paged fetch sees 60000.
    expect(written.mfe.toString()).toBe("10000");
  });

  it("never persists ATR when fewer than 14 prior candles exist", async () => {
    const entryTs = Date.parse("2026-09-10T00:00:00.000Z");
    const available = buildSeries(entryTs, 10);

    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(mockWindowedEndpoint(available));

    journalState.entries = [
      {
        id: "atr-trade-1",
        symbol: "BTCUSDT",
        status: "Won",
        timeframe: "5m",
        entryDate: new Date(entryTs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "Long",
        entryPrice: 50000,
        provider: "bitunix",
      },
    ] as never[];

    await dataRepairService.repairMissingAtr(noop, true);

    expect(apiService.fetchBitunixKlines).toHaveBeenCalled();
    expect(journalState.updateEntry).not.toHaveBeenCalled();
  });

  it("is fail-closed on timeframe: skips trades without timeframe and uses each trade's own timeframe", async () => {
    const entryTs = Date.parse("2026-09-10T00:00:00.000Z");
    const available = buildSeries(entryTs, 30);

    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(mockWindowedEndpoint(available));

    journalState.entries = [
      {
        id: "no-tf-trade",
        symbol: "BTCUSDT",
        status: "Won",
        entryDate: new Date(entryTs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 50000,
        provider: "bitunix",
      },
      {
        id: "4h-trade",
        symbol: "BTCUSDT",
        status: "Closed",
        timeframe: "4h",
        entryDate: new Date(entryTs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 50000,
        provider: "bitunix",
      },
      {
        id: "15m-trade",
        symbol: "ETHUSDT",
        status: "Lost",
        timeframe: "15m",
        entryDate: new Date(entryTs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "short",
        entryPrice: 3000,
        provider: "bitunix",
      },
    ] as never[];

    expect(dataRepairService.scanForMissingAtr()).toBe(2);

    await dataRepairService.repairMissingAtr(noop);

    const calls = vi.mocked(apiService.fetchBitunixKlines).mock.calls;
    expect(calls.some(([sym, tf]) => sym === "BTCUSDT" && tf === "4h")).toBe(true);
    expect(calls.some(([sym, tf]) => sym === "ETHUSDT" && tf === "15m")).toBe(true);
    expect(journalState.updateEntry).toHaveBeenCalledTimes(2);
    const updatedIds = vi.mocked(journalState.updateEntry).mock.calls.map(([e]) => e.id);
    expect(updatedIds).toEqual(expect.arrayContaining(["4h-trade", "15m-trade"]));
    expect(updatedIds).not.toContain("no-tf-trade");
  });

  it("preserves explicit provider='custom', excludes paper trades, and keeps both ATR and MFE/MAE across sequential repairs", async () => {
    const entryTs = Date.parse("2026-09-10T00:00:00.000Z");
    const exitTs = entryTs + 30 * 60_000;
    const available = buildSeries(exitTs, 60);

    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(mockWindowedEndpoint(available));
    vi.mocked(apiService.fetchBitgetKlines).mockImplementation(mockWindowedEndpoint(available));
    vi.mocked(journalState.updateEntry).mockImplementation((updated) => {
      const idx = journalState.entries.findIndex((e: { id: string }) => e.id === updated.id);
      if (idx !== -1) journalState.entries[idx] = updated;
    });

    journalState.entries = [
      {
        id: "real-custom",
        symbol: "BTCUSDT",
        status: "Won",
        timeframe: "5m",
        entryDate: new Date(entryTs).toISOString(),
        exitDate: new Date(exitTs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 100,
        provider: "custom",
        isPaper: false,
      },
      {
        id: "paper-trade",
        symbol: "btc/usdt",
        status: "Won",
        timeframe: "5m",
        entryDate: new Date(entryTs).toISOString(),
        exitDate: new Date(exitTs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 100,
        isPaper: true,
      },
    ] as never[];

    expect(dataRepairService.scanForMissingAtr()).toBe(1);
    expect(dataRepairService.scanForMissingMfeMae()).toBe(1);
    expect(dataRepairService.scanForInvalidSymbols()).toBe(0);

    await dataRepairService.repairMissingAtr(noop);
    await dataRepairService.repairMfeMae(noop);

    const repaired = journalState.entries[0] as {
      atrValue?: unknown;
      mfe?: unknown;
      mae?: unknown;
      provider?: string;
    };
    expect(repaired.atrValue).toBeDefined();
    expect(repaired.mfe).toBeDefined();
    expect(repaired.mae).toBeDefined();
    expect(repaired.provider).toBe("custom");
  });

  it("getRepairDiagnostic checks live trade facts before cooldown reasons", async () => {
    const { clearAllRepairCooldowns, markRepairCooldown } = await import("./repairCooldown");
    clearAllRepairCooldowns();

    markRepairCooldown("atr", "diag-1", "api-error");
    markRepairCooldown("mfe", "diag-1", "truncated-window");

    // Missing timeframe beats stored atr cooldown
    const missingTf = dataRepairService.getRepairDiagnostic({
      id: "diag-1",
      symbol: "BTCUSDT",
      status: "Won",
      date: "2026-01-10T10:00:00.000Z",
      entryDate: "2026-01-10T10:00:00.000Z",
      isPaper: false,
    } as never);
    expect(missingTf.atr).toEqual({ status: "missing-timeframe" });
    expect(missingTf.mfeMae).toEqual({ status: "missing-exit-date" });

    // With all prerequisites present, stored cooldown reason surfaces
    const withPrereqs = dataRepairService.getRepairDiagnostic({
      id: "diag-1",
      symbol: "BTCUSDT",
      status: "Won",
      timeframe: "15m",
      date: "2026-01-10T10:00:00.000Z",
      entryDate: "2026-01-10T10:00:00.000Z",
      exitDate: "2026-01-10T11:00:00.000Z",
      tradeType: "long",
      entryPrice: "100",
      isPaper: false,
    } as never);
    expect(withPrereqs.atr).toEqual({ status: "failed", reason: "api-error" });
    expect(withPrereqs.mfeMae).toEqual({ status: "failed", reason: "truncated-window" });

    // Paper & Open always take precedence
    expect(
      dataRepairService.getRepairDiagnostic({
        id: "diag-1",
        status: "Open",
        isPaper: true,
      } as never).atr,
    ).toEqual({ status: "paper-trade" });
    expect(
      dataRepairService.getRepairDiagnostic({
        id: "diag-1",
        status: "Open",
        isPaper: false,
      } as never).atr,
    ).toEqual({ status: "open-trade" });
  });

  it.each([{ tradeType: "unknown" }, { entryPrice: undefined }, { entryPrice: "0" }])(
    "measures no MFE/MAE without a direction or an entry price (BUG-1048): %j",
    (over) => {
      const trade = {
        id: "dir-1", symbol: "BTCUSDT", status: "Won", tradeType: "short", entryPrice: "100", isPaper: false,
        date: "2026-01-10T10:00:00.000Z", entryDate: "2026-01-10T10:00:00.000Z", exitDate: "2026-01-10T11:00:00.000Z",
      };
      journalState.entries = [trade] as never[];
      expect(dataRepairService.scanForMissingMfeMae()).toBe(1);

      journalState.entries = [{ ...trade, ...over }] as never[];
      expect(dataRepairService.scanForMissingMfeMae()).toBe(0);
      expect(dataRepairService.getRepairDiagnostic({ ...trade, ...over } as never).mfeMae).toEqual({
        status: "missing-direction-or-entry",
      });
    },
  );

  it("repairTradeAtr repairs only the requested trade and discards stale results if timeframe changes mid-flight", async () => {
    const entryTs = Date.UTC(2026, 2, 1, 10, 0, 0);
    const stepMs = 5 * 60_000;
    const candles = buildSeries(entryTs, 210);

    journalState.entries = [
      {
        id: "target-1",
        symbol: "BTCUSDT",
        status: "Won",
        timeframe: "5m",
        entryDate: new Date(entryTs).toISOString(),
        exitDate: new Date(entryTs + stepMs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 100,
        isPaper: false,
      },
      {
        id: "other-2",
        symbol: "ETHUSDT",
        status: "Won",
        timeframe: "15m",
        entryDate: new Date(entryTs).toISOString(),
        exitDate: new Date(entryTs + stepMs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 100,
        isPaper: false,
      },
    ] as never[];

    vi.mocked(apiService.fetchBitunixKlines).mockResolvedValue(candles as never);
    vi.mocked(apiService.fetchBitgetKlines).mockResolvedValue([]);

    const res = await dataRepairService.repairTradeAtr("target-1");
    expect(res).toEqual({ ok: true });
    expect(journalState.updateEntry).toHaveBeenCalledTimes(1);
    expect(journalState.updateEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "target-1",
        atrValue: expect.anything(),
      }),
    );

    // Stale fetch: timeframe changes while fetch is pending -> must not overwrite atrValue
    vi.mocked(journalState.updateEntry).mockClear();
    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(async () => {
      (journalState.entries[0] as { timeframe?: string }).timeframe = "1h";
      return candles as never;
    });
    const staleTfRes = await dataRepairService.repairTradeAtr("target-1");
    expect(staleTfRes).toEqual({ ok: false, reason: "stale" });
    expect(journalState.updateEntry).not.toHaveBeenCalled();

    // Stale fetch: entryDate changes while fetch is pending -> must not overwrite atrValue
    vi.mocked(apiService.fetchBitunixKlines).mockImplementation(async () => {
      (journalState.entries[0] as { entryDate?: string }).entryDate = new Date(
        entryTs - 3600_000,
      ).toISOString();
      return candles as never;
    });
    const staleDateRes = await dataRepairService.repairTradeAtr("target-1");
    expect(staleDateRes).toEqual({ ok: false, reason: "stale" });
    expect(journalState.updateEntry).not.toHaveBeenCalled();

    // Invalid entryDate returns invalid-date-range instead of falling back to no-klines
    (journalState.entries[0] as { entryDate?: string; date?: string }).entryDate = "invalid";
    (journalState.entries[0] as { date?: string }).date = "invalid";
    const invalidDateRes = await dataRepairService.repairTradeAtr("target-1");
    expect(invalidDateRes).toEqual({ ok: false, reason: "invalid-date-range" });
  });

  it("repairs ATR only for explicitly requested closed real trades in repairTradesAtr (FEAT-0958)", async () => {
    const entryTs = new Date("2026-02-01T10:00:00.000Z").getTime();
    const stepMs = 60 * 60 * 1000;
    const candles = Array.from({ length: 30 }, (_, i) => ({
      time: entryTs - (29 - i) * stepMs,
      open: 100,
      high: 102,
      low: 98,
      close: 101,
      volume: 10,
    }));

    journalState.entries = [
      {
        id: "bulk-1",
        symbol: "BTCUSDT",
        status: "Won",
        timeframe: "1h",
        entryDate: new Date(entryTs).toISOString(),
        exitDate: new Date(entryTs + stepMs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 100,
        isPaper: false,
      },
      {
        id: "bulk-1b",
        symbol: "BTCUSDT",
        status: "Lost",
        timeframe: "1h",
        entryDate: new Date(entryTs + stepMs).toISOString(),
        exitDate: new Date(entryTs + 2 * stepMs).toISOString(),
        date: new Date(entryTs + stepMs).toISOString(),
        tradeType: "short",
        entryPrice: 100,
        isPaper: false,
      },
      {
        id: "bulk-2-paper",
        symbol: "BTCUSDT",
        status: "Won",
        timeframe: "1h",
        entryDate: new Date(entryTs).toISOString(),
        exitDate: new Date(entryTs + stepMs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 100,
        isPaper: true,
      },
      {
        id: "unselected-3",
        symbol: "ETHUSDT",
        status: "Won",
        timeframe: "1h",
        entryDate: new Date(entryTs).toISOString(),
        exitDate: new Date(entryTs + stepMs).toISOString(),
        date: new Date(entryTs).toISOString(),
        tradeType: "long",
        entryPrice: 100,
        isPaper: false,
      },
    ] as never[];

    vi.mocked(apiService.fetchBitunixKlines).mockResolvedValue(candles as never);
    vi.mocked(apiService.fetchBitgetKlines).mockResolvedValue([]);
    vi.mocked(journalState.updateEntry).mockClear();
    vi.mocked(journalState.patchEntries).mockClear();

    const summary = await dataRepairService.repairTradesAtr([
      "bulk-1",
      "bulk-1b",
      "bulk-2-paper",
    ]);

    expect(summary).toEqual({
      processed: 2,
      failed: 0,
      repaired: 2,
      lastFailureReason: undefined,
    });
    // Both trades in the BTCUSDT 1h chunk are flushed in one batch call
    expect(journalState.patchEntries).toHaveBeenCalledTimes(1);
    expect(journalState.updateEntry).toHaveBeenCalledTimes(2);
    expect(journalState.updateEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "bulk-1",
        atrValue: expect.anything(),
      }),
    );

    // Failure propagates lastFailureReason for accurate UI diagnostics
    vi.mocked(apiService.fetchBitunixKlines).mockRejectedValue(
      new Error("rate limit 429"),
    );
    vi.mocked(apiService.fetchBitgetKlines).mockRejectedValue(
      new Error("rate limit 429"),
    );
    const failedSummary = await dataRepairService.repairTradesAtr(["bulk-1"]);
    expect(failedSummary).toEqual({
      processed: 1,
      failed: 1,
      repaired: 0,
      lastFailureReason: "api-error",
    });
  });
});
