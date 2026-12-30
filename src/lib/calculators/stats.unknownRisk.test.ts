import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { calculatePerformanceStats, calculateTradeRMultiple } from "./stats";
import { sortJournalEntries, sortJournalRows } from "../journalSort";
import { csvService } from "../../services/csvService";
import type { JournalEntry } from "../../stores/types";

const zero = new Decimal(0);
const entry = (over: Partial<JournalEntry> = {}): JournalEntry =>
  ({
    id: "1",
    tradeId: "POS-1",
    date: "2026-12-01T10:00:00.000Z",
    exitDate: "2026-12-01T10:00:00.000Z",
    symbol: "BTCUSDT",
    tradeType: "short",
    status: "Lost",
    isManual: false,
    entryPrice: new Decimal("60"),
    exitPrice: new Decimal("62"),
    atrValue: new Decimal("0.6"),
    stopLossPrice: zero,
    riskAmount: zero,
    totalRR: zero,
    totalNetProfit: new Decimal("-2"),
    ...over,
  }) as JournalEntry;

describe("BUG-1045 — a synced trade without a known stop has no R", () => {
  it("takes no R from the ATR", () => {
    expect(calculateTradeRMultiple(entry())).toBeNull();
  });

  it.each<[string, Partial<JournalEntry>]>([
    ["manual", { isManual: true }],
    ["paper", { isPaper: true }],
    ["bot", { origin: "bot" }],
  ])("leaves a %s entry's ATR R as it was", (_case, over) => {
    expect(calculateTradeRMultiple(entry(over))?.toFixed(2)).toBe("-2.22");
  });

  it("keeps the R of a synced entry with a stop", () => {
    const known = entry({ stopLossPrice: new Decimal("61"), riskAmount: new Decimal("1"), totalRR: new Decimal("-2") });
    expect(calculateTradeRMultiple(known)?.toString()).toBe("-2");
  });

  it("leaves it out of the average R/R", () => {
    const known = entry({ id: "2", stopLossPrice: new Decimal("61"), riskAmount: new Decimal("1"), totalRR: new Decimal("-2") });
    const stats = calculatePerformanceStats([known, entry()]);
    expect(stats?.avgRR.toString()).toBe("-2");
  });

  it.each(["asc", "desc"] as const)("sorts it after the known ones, %s", (direction) => {
    const win = entry({ id: "win", totalRR: new Decimal("2"), riskAmount: new Decimal("1") });
    const loss = entry({ id: "loss", totalRR: new Decimal("-1"), riskAmount: new Decimal("1") });
    const sorted = sortJournalEntries([entry({ id: "unknown" }), win, loss], "totalRR", direction);
    expect(sorted.at(-1)?.id).toBe("unknown");
  });

  it.each(["asc", "desc"] as const)("sorts it last among the table's rows too, %s", (direction) => {
    const win = entry({ id: "win", totalRR: new Decimal("2"), riskAmount: new Decimal("1") });
    const loss = entry({ id: "loss", totalRR: new Decimal("-1"), riskAmount: new Decimal("1") });
    const sorted = sortJournalRows([entry({ id: "unknown" }), win, loss], "totalRR", direction);
    expect(sorted.map((row) => row.id)).toEqual(direction === "asc" ? ["loss", "win", "unknown"] : ["win", "loss", "unknown"]);
  });

  it("stays blank through CSV export and import", () => {
    const [header, row] = csvService.generateCSVContent([entry()]).split("\n");
    const cells = Object.fromEntries(header.split(",").map((name, i) => [name, row.split(",")[i]]));
    expect([cells["Stop Loss"], cells["Gewichtetes R/R"], cells["Risiko pro Trade (Waehrung)"]]).toEqual(["", "", ""]);
    const [read] = csvService.parseCSVContentDetailed([header, row].join("\n")).entries;
    expect(calculateTradeRMultiple(read)).toBeNull();
  });
});
