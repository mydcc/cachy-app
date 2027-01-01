import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { calculatePerformanceStats, calculateTradeRMultiple, isRiskUnknown } from "./stats";
import { getExecutionEfficiencyData, getSystemQualityData } from "./charts";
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

  it("has no R where the position size is missing, and keeps the stop in the export", () => {
    const unsized = entry({ stopLossPrice: new Decimal("61"), positionSize: zero });
    expect(isRiskUnknown(unsized)).toBe(true);
    expect(calculateTradeRMultiple(unsized)).toBeNull();
    const csv = csvService.generateCSVContent([unsized]);
    const [header, row] = csv.split("\n").map((line) => line.split(","));
    expect(row[header.indexOf("Stop Loss")]).toBe("61.0000");
    // Exported and read back it still has no R.
    const [read] = csvService.parseCSVContentDetailed(csv).entries;
    expect(String(read.stopLossPrice)).toBe("61");
    expect(calculateTradeRMultiple(read)).toBeNull();
    // An entry that states no size at all keeps the R its prices give.
    expect(isRiskUnknown(entry({ stopLossPrice: new Decimal("61") }))).toBe(false);
    expect(isRiskUnknown(entry({ stopLossPrice: new Decimal("61"), positionSize: zero, isManual: true }))).toBe(false);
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

  it.each<[string, Partial<JournalEntry>]>([
    ["a stop", { stopLossPrice: new Decimal("61") }],
    ["a risk amount", { riskAmount: new Decimal("1") }],
    ["an R/R", { totalRR: new Decimal("-2") }],
    ["a bot id", { botId: "g-1" }],
    ["no word on where it came from", { isManual: undefined }],
  ])("is not unknown with %s alone", (_case, over) => {
    expect(isRiskUnknown(entry(over))).toBe(false);
  });

  it("gives an average of 0, not a division by zero, when no trade has a known R", () => {
    expect(calculatePerformanceStats([entry()])?.avgRR.toString()).toBe("0");
  });

  it("does not move it when another column is sorted", () => {
    const later = entry({ id: "later", date: "2026-12-02T10:00:00.000Z", riskAmount: new Decimal("1") });
    expect(sortJournalRows([later, entry({ id: "unknown" })], "date", "asc").map((row) => row.id)).toEqual(["unknown", "later"]);
    expect(sortJournalEntries([later, entry({ id: "unknown" })], "date", "asc").map((row) => row.id)).toEqual(["unknown", "later"]);
  });

  it.each(["asc", "desc"] as const)("sorts a group without any known R last, %s", (direction) => {
    const group = (id: string, rr: string, rrUnknown: boolean) => ({ id, isGroup: true, totalRR: new Decimal(rr), rrUnknown });
    const sorted = sortJournalRows([group("none", "0", true), group("up", "1", false), group("down", "-1", false)], "totalRR", direction);
    expect(sorted.at(-1)?.id).toBe("none");
  });

  it("keeps its absolute prices off the chart that counts in R", () => {
    const measured = { mfe: new Decimal("3"), mae: new Decimal("1") };
    const known = entry({ id: "2", ...measured, riskAmount: new Decimal("1") });
    expect(getExecutionEfficiencyData([known, entry(measured)]).scatterPoints).toHaveLength(1);
  });

  it("does not write R beside a chart point that has no risk", () => {
    const manual = entry({ isManual: true, mfe: new Decimal("3"), mae: new Decimal("1") });
    expect(getExecutionEfficiencyData([manual]).scatterPoints[0]?.l).not.toMatch(/\dR/);
  });

  it("takes the sample size of the SQN from the trades that have an R", () => {
    const rated = Array.from({ length: 30 }, (_, i) =>
      entry({ id: `r${i}`, riskAmount: new Decimal("1"), totalNetProfit: new Decimal(i % 2 === 0 ? 2 : -1) }),
    );
    const unknown = Array.from({ length: 30 }, (_, i) => entry({ id: `u${i}` }));
    expect(getSystemQualityData([...rated, ...unknown])).toEqual(getSystemQualityData(rated));
    expect(getSystemQualityData([...rated.slice(1), ...unknown])).toBeNull();
  });

  it("keeps a known stop through CSV export and import", () => {
    const known = entry({ stopLossPrice: new Decimal("61"), riskAmount: new Decimal("1"), totalRR: new Decimal("-2") });
    const [read] = csvService.parseCSVContentDetailed(csvService.generateCSVContent([known])).entries;
    expect([read.stopLossPrice, read.riskAmount, read.totalRR].map(String)).toEqual(["61", "1", "-2"]);
  });

  it("leaves an entry that still waits for its result out of the average R/R", () => {
    const known = entry({ id: "2", stopLossPrice: new Decimal("61"), riskAmount: new Decimal("1"), totalRR: new Decimal("-2") });
    const waiting = entry({ id: "3", stopLossPrice: new Decimal("59"), riskAmount: new Decimal("1"), totalRR: new Decimal("-5"), unresolvedSince: "2026-12-26T09:00:00.000Z" });
    expect(calculatePerformanceStats([known, waiting])?.avgRR.toString()).toBe("-2");
  });

  it("sorts a zero stop as missing in the SL/ATR column", () => {
    const known = entry({ id: "known", stopLossPrice: new Decimal("61") });
    const rows = [entry({ id: "none" }), known];
    expect(sortJournalEntries(rows, "slAtr", "desc").map((row) => row.id)).toEqual(["known", "none"]);
    expect(sortJournalEntries(rows, "slAtr", "asc").map((row) => row.id)).toEqual(["none", "known"]);
  });
});
