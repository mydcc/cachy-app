// @vitest-environment jsdom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../../../stores/types";

const repairMocks = vi.hoisted(() => ({
  getRepairDiagnostic: vi.fn(),
  repairTradeAtr: vi.fn(),
  repairMissingAtr: vi.fn(),
}));

vi.mock("../../../services/dataRepairService", () => ({
  dataRepairService: repairMocks,
}));

const uiLocale = vi.hoisted(() => ({ current: "en" }));

vi.mock("../../../locales/i18n", () => ({
  _: {
    subscribe: (fn: (t: (key: string) => string) => void) => {
      fn((key: string) => key);
      return () => {};
    },
  },
  locale: {
    subscribe: (fn: (value: string) => void) => {
      fn(uiLocale.current);
      return () => {};
    },
  },
}));

import TradeDetailDrawer from "./TradeDetailDrawer.svelte";

function makeTrade(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: "trade-diag-1",
    date: "2026-02-01T10:00:00.000Z",
    entryDate: "2026-02-01T10:00:00.000Z",
    symbol: "BTCUSDT",
    tradeType: "long",
    status: "Won",
    accountSize: new Decimal(10000),
    riskPercentage: new Decimal(1),
    leverage: new Decimal(10),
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
  } as JournalEntry;
}

describe("FEAT-0957 — TradeDetailDrawer repair diagnostics & single-trade ATR repair", () => {
  let host: HTMLDivElement;
  let mounted: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    uiLocale.current = "en";
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (mounted) {
      unmount(mounted);
      mounted = null;
    }
    host.remove();
  });

  it("renders localized diagnostics for missing timeframe and missing exitDate", () => {
    repairMocks.getRepairDiagnostic.mockReturnValue({
      atr: { status: "missing-timeframe" },
      mfeMae: { status: "missing-exit-date" },
    });

    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: {
        trade: makeTrade(),
        isOpen: true,
        onClose: vi.fn(),
      },
    });
    flushSync();

    expect(host.textContent).toContain("journal.drawer.repairDiagnostics.missingTimeframe");
    expect(host.textContent).toContain("journal.drawer.repairDiagnostics.missingExitDate");
  });

  it.each([
    ["long", "50000", "journal.labels.long", "bg-success-paired", "50,000 USDT"],
    ["short", "50000", "journal.labels.short", "bg-danger-paired", "50,000 USDT"],
    ["unknown", undefined, "journal.labels.directionUnknown", "bg-warning-paired", "—"],
    ["unknown", "0", "journal.labels.directionUnknown", "bg-warning-paired", "—"],
  ])("shows direction %s with entry price %s, and neither where it is not known (BUG-1048)", (tradeType, entryPrice, label, tone, price) => {
    repairMocks.getRepairDiagnostic.mockReturnValue({ atr: { status: "ok" }, mfeMae: { status: "missing-direction-or-entry" } });
    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: { trade: makeTrade({ tradeType, entryPrice: entryPrice === undefined ? undefined : new Decimal(entryPrice) }), isOpen: true, onClose: vi.fn() },
    });
    flushSync();

    const badge = host.querySelector('[data-testid="trade-detail-direction"]')!;
    expect(badge.textContent?.trim()).toBe(label);
    expect([...badge.classList].filter((name) => name.endsWith("-paired"))).toEqual([tone]);
    expect(host.querySelector('[data-testid="trade-detail-entry"]')!.textContent).toBe(price);
    expect(host.textContent).toContain("journal.drawer.repairDiagnostics.missingDirectionOrEntry");
  });

  it.each([
    ["synced without a stop", { isManual: false, stopLossPrice: new Decimal(0), riskAmount: new Decimal(0), totalRR: new Decimal(0) }, "—", "—"],
    ["synced with a stop", { isManual: false }, "49,000 USDT", "100 USDT"],
  ])("shows stop and risk of a trade %s (BUG-1045)", (_case, over, stopShown, riskShown) => {
    repairMocks.getRepairDiagnostic.mockReturnValue({ atr: { status: "ok" }, mfeMae: { status: "ok" } });
    mounted = mount(TradeDetailDrawer, { target: host, props: { trade: makeTrade(over), isOpen: true, onClose: vi.fn() } });
    flushSync();

    const beside = (label: string) =>
      [...host.querySelectorAll("span")].find((span) => span.textContent?.trim() === label)?.nextElementSibling?.textContent?.trim();
    expect(beside("journal.table.sl")).toBe(stopShown);
    expect(beside("journal.riskAmount")).toBe(riskShown);
  });

  // FEAT-0998 slice 2 — a German trader must not read 61.500,5 as 61.5005.
  it("writes English-format numbers in the German UI", () => {
    uiLocale.current = "de";
    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: {
        trade: makeTrade({
          entryPrice: new Decimal("61500.5"),
          totalNetProfit: new Decimal("1234.5"),
        }),
        isOpen: true,
        onClose: vi.fn(),
      },
    });
    flushSync();

    expect(host.textContent).toContain("+1,234.5");
    expect(host.textContent).toContain("61,500.5");
  });

  // BUG-1014 — the live example, and the same position while it was open.
  it.each([
    ["a closed position", { status: "Won", totalNetProfit: "0.0322276", totalFees: "0.03683799", fundingFee: "-0.00336559", resultIsNet: true }, "+0.07 USDT", "+0.0034 USDT"],
    ["an open position", { status: "Open", totalNetProfit: "0.0657", totalFees: "0", fundingFee: "-0.00336559", resultIsNet: true }, "+0.07 USDT", "+0.0034 USDT"],
    ["an open paper position, as before", { status: "Open", totalNetProfit: "-0.02", totalFees: "0.02", fundingFee: undefined, isPaper: true }, "+0 USDT", "—"],
  ])("states the price result as gross and received funding as income for %s", (_case, over, gross, funding) => {
    const amounts = Object.fromEntries(
      Object.entries(over).map(([key, value]) => [key, key.startsWith("total") || key === "fundingFee" ? value && new Decimal(value as string) : value]),
    );
    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: { trade: makeTrade(amounts), isOpen: true, onClose: vi.fn() },
    });
    flushSync();

    const shown = (testid: string) => host.querySelector(`[data-testid="${testid}"]`)?.textContent?.trim() ?? null;
    expect([shown("trade-detail-gross-pnl"), shown("trade-detail-funding")]).toEqual([gross, funding]);
  });

  // BUG-1044 — none, small and not read are three different things.
  it.each([
    ["a fee of zero", new Decimal(0), "0 USDT"],
    ["a small fee", new Decimal("0.0034"), "-0.0034 USDT"],
    ["no figure", undefined, "—"],
  ])("shows the funding row for %s", (_case, fundingFee, text) => {
    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: { trade: makeTrade({ fundingFee }), isOpen: true, onClose: vi.fn() },
    });
    flushSync();

    expect(host.querySelector('[data-testid="trade-detail-funding"]')?.textContent?.trim()).toBe(text);
  });

  it("calls repairTradeAtr(id) instead of repairMissingAtr when timeframe changes, and shows loading text", async () => {
    let resolveRepair!: (val: { ok: boolean }) => void;
    repairMocks.repairTradeAtr.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRepair = resolve;
        }),
    );
    repairMocks.getRepairDiagnostic.mockReturnValue({
      atr: { status: "missing-timeframe" },
      mfeMae: { status: "pending" },
    });

    const onUpdateTrade = vi.fn();
    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: {
        trade: makeTrade({ exitDate: "2026-02-01T11:00:00.000Z" }),
        isOpen: true,
        onClose: vi.fn(),
        onUpdateTrade,
      },
    });
    flushSync();

    const tfTrigger = host.querySelector("#drawer-trade-timeframe") as HTMLButtonElement;
    expect(tfTrigger).toBeTruthy();
    tfTrigger.click();
    flushSync();

    const options = Array.from(host.querySelectorAll('[role="option"]')) as HTMLElement[];
    const opt15m = options.find((el) => el.textContent?.trim() === "15m");
    expect(opt15m).toBeTruthy();
    opt15m!.click();
    flushSync();

    expect(onUpdateTrade).toHaveBeenCalledWith("trade-diag-1", {
      timeframe: "15m",
      atrValue: undefined,
    });
    expect(repairMocks.repairTradeAtr).toHaveBeenCalledWith("trade-diag-1");
    expect(repairMocks.repairMissingAtr).not.toHaveBeenCalled();
    expect(host.textContent).toContain("journal.drawer.repairDiagnostics.loadingAtr");

    resolveRepair({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(host.textContent).not.toContain("journal.drawer.repairDiagnostics.loadingAtr");
  });

  it("shows retry button on failed ATR diagnostic and triggers repairTradeAtr", async () => {
    repairMocks.getRepairDiagnostic.mockReturnValue({
      atr: { status: "failed", reason: "no-klines" },
      mfeMae: { status: "ok" },
    });
    repairMocks.repairTradeAtr.mockResolvedValue({ ok: true });

    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: {
        trade: makeTrade({
          timeframe: "15m",
          exitDate: "2026-02-01T11:00:00.000Z",
          mae: new Decimal(10),
          mfe: new Decimal(50),
        }),
        isOpen: true,
        onClose: vi.fn(),
      },
    });
    flushSync();

    expect(host.textContent).toContain("journal.drawer.repairDiagnostics.noKlines");
    const retryBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "journal.drawer.repairDiagnostics.retryAtr",
    );
    expect(retryBtn).toBeTruthy();
    retryBtn!.click();
    flushSync();

    expect(repairMocks.repairTradeAtr).toHaveBeenCalledWith("trade-diag-1");
  });

  it("updates the ATR diagnostic label immediately when an in-session retry fails", async () => {
    repairMocks.getRepairDiagnostic.mockReturnValue({
      atr: { status: "pending" },
      mfeMae: { status: "ok" },
    });
    repairMocks.repairTradeAtr.mockResolvedValue({
      ok: false,
      reason: "api-error",
    });

    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: {
        trade: makeTrade({
          exitDate: "2026-02-01T11:00:00.000Z",
          mae: new Decimal(10),
          mfe: new Decimal(50),
        }),
        isOpen: true,
        onClose: vi.fn(),
      },
    });
    flushSync();

    const tfTrigger = host.querySelector("#drawer-trade-timeframe") as HTMLButtonElement;
    tfTrigger.click();
    flushSync();
    const opt15m = Array.from(host.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent?.trim() === "15m",
    ) as HTMLElement;
    opt15m.click();
    flushSync();

    await new Promise((r) => setTimeout(r, 0));
    flushSync();

    expect(host.textContent).toContain("journal.drawer.repairDiagnostics.apiError");
    expect(host.textContent).not.toContain("journal.drawer.repairDiagnostics.pending");

    // Editing symbol on the same trade clears the stale error overlay
    unmount(mounted);
    mounted = mount(TradeDetailDrawer, {
      target: host,
      props: {
        trade: makeTrade({
          symbol: "ETHUSDT",
          exitDate: "2026-02-01T11:00:00.000Z",
          mae: new Decimal(10),
          mfe: new Decimal(50),
        }),
        isOpen: true,
        onClose: vi.fn(),
      },
    });
    flushSync();
    expect(host.textContent).not.toContain("journal.drawer.repairDiagnostics.apiError");
  });
});
