// @vitest-environment jsdom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/** BUG-1045 — the drawer shows the exchange's stop apart from the one R counts with. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../../../stores/types";

vi.mock("../../../services/dataRepairService", () => ({
  dataRepairService: { getRepairDiagnostic: vi.fn(), repairTradeAtr: vi.fn(), repairMissingAtr: vi.fn() },
}));

vi.mock("../../../locales/i18n", () => ({
  _: {
    subscribe: (fn: (t: (key: string) => string) => void) => {
      fn((key: string) => key);
      return () => {};
    },
  },
  locale: {
    subscribe: (fn: (value: string) => void) => {
      fn("en");
      return () => {};
    },
  },
}));

import TradeDetailDrawer from "./TradeDetailDrawer.svelte";

const trade = (currentStopPrice?: Decimal) =>
  ({
    id: "trade-stop-1",
    date: "2026-02-01T10:00:00.000Z",
    symbol: "BTCUSDT",
    tradeType: "long",
    status: "Won",
    accountSize: new Decimal(0),
    riskPercentage: new Decimal(0),
    leverage: new Decimal(10),
    fees: new Decimal(0),
    entryPrice: new Decimal(50000),
    stopLossPrice: new Decimal(0),
    currentStopPrice,
    totalRR: new Decimal(0),
    totalNetProfit: new Decimal(200),
    riskAmount: new Decimal(0),
    totalFees: new Decimal(0),
    maxPotentialProfit: new Decimal(0),
    notes: "",
    targets: [],
    calculatedTpDetails: [],
    isPaper: false,
  }) as unknown as JournalEntry;

describe("TradeDetailDrawer — current stop", () => {
  let mounted: ReturnType<typeof mount> | null = null;
  const show = (entry: JournalEntry) => {
    const host = document.body.appendChild(document.createElement("div"));
    mounted = mount(TradeDetailDrawer, { target: host, props: { trade: entry, isOpen: true, onClose: () => {} } });
    flushSync();
    return () => document.querySelector('[data-testid="trade-detail-current-stop"]');
  };

  afterEach(() => {
    if (mounted) unmount(mounted);
    mounted = null;
    document.body.innerHTML = "";
  });

  it("shows it when it is known", () => {
    const field = show(trade(new Decimal("49700")))();
    expect(field).not.toBeNull();
    expect(field!.textContent).toMatch(/49[,.]?700/);
  });

  it("shows no such field when it is unknown", () => {
    const field = show(trade());
    expect(document.querySelector('[data-testid="trade-detail-entry"]')).not.toBeNull();
    expect(field()).toBeNull();
  });
});
