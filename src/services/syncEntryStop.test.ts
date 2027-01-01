import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { entryStopOf, entryStopOutcomeOf, type EntryOrder } from "./syncEntryStop";

const openedAt = Date.parse("2026-12-01T10:00:00.000Z");
const position = {
  positionId: "POS-1",
  symbol: "BTCUSDT",
  side: "long" as const,
  openedAt,
  entryPrice: new Decimal("50000"),
};
const order = (over: Partial<EntryOrder> = {}): EntryOrder => ({
  symbol: "BTCUSDT",
  side: "BUY",
  status: "FILLED",
  price: "50000",
  slPrice: "49000",
  ctime: openedAt - 60_000,
  mtime: openedAt,
  ...over,
});
const stop = (orders: EntryOrder[], completeFrom = 0, of = position) =>
  entryStopOf(orders, of, completeFrom)?.toString();

describe("BUG-1045 — the stop used for R comes from the entry order only", () => {
  it("takes the stop of the single matching order", () => {
    expect(stop([order()])).toBe("49000");
  });

  it("takes the stop of the order that names the position, without a price to compare", () => {
    expect(stop([order({ positionId: "POS-1", price: undefined })])).toBe("49000");
  });

  it("prefers the order that names the position over one that only looks alike", () => {
    expect(stop([order({ positionId: "POS-1" }), order({ slPrice: "48000" })])).toBe("49000");
  });

  it("is unknown when two orders match and neither names the position", () => {
    expect(stop([order(), order({ slPrice: "48000" })])).toBeUndefined();
  });

  it("is unknown when the orders naming the position carry different stops", () => {
    expect(stop([order({ positionId: "POS-1" }), order({ positionId: "POS-1", slPrice: "48000" })])).toBeUndefined();
  });

  it("counts the first fill's stop, not that of an order added later", () => {
    const added = order({ positionId: "POS-1", slPrice: "49500", ctime: openedAt + 600_000, mtime: openedAt + 600_000 });
    expect(stop([added, order({ positionId: "POS-1" })])).toBe("49000");
  });

  it.each<[string, Partial<EntryOrder>]>([
    ["another symbol", { symbol: "ETHUSDT" }],
    ["the closing side", { side: "SELL" }],
    ["a reduce-only order", { reduceOnly: true }],
    ["a closing order", { tradeSide: "CLOSE" }],
    ["another position", { positionId: "POS-2" }],
    ["an order that never filled", { status: "CANCELED" }],
    ["a fill long before the opening", { mtime: openedAt - 60_000 }],
    ["another entry price", { price: "50001" }],
    ["no price, as a market order", { price: undefined }],
    ["no stop", { slPrice: undefined }],
    ["a stop of zero", { slPrice: "0" }],
    ["a stop on the winning side", { slPrice: "51000" }],
  ])("is unknown for %s", (_case, over) => {
    expect(stop([order(over)])).toBeUndefined();
  });

  it("reads a short's entry order as a sell with its stop above", () => {
    const short = { ...position, side: "short" as const };
    expect(stop([order({ side: "SELL", slPrice: "51000" })], 0, short)).toBe("51000");
  });

  it("is unknown without a side, an opening time or an entry price to compare", () => {
    expect(stop([order()], 0, { ...position, side: undefined as never })).toBeUndefined();
    expect(stop([order()], 0, { ...position, openedAt: 0 })).toBeUndefined();
    expect(stop([order()], 0, { ...position, entryPrice: undefined as never })).toBeUndefined();
  });

  it("trusts a match by looks only where no order can be missing", () => {
    expect(stop([order()], openedAt)).toBeUndefined();
    expect(stop([order({ positionId: "POS-1" })], openedAt)).toBe("49000");
  });

  it("matches a market order by the price it filled at", () => {
    expect(stop([order({ price: undefined, avgPrice: "50000" })])).toBe("49000");
    expect(stop([order({ price: "0", averagePrice: "50000" })])).toBe("49000");
  });

  it("goes by the fill price, not the limit price, where the order names both", () => {
    expect(stop([order({ price: "50010", avgPrice: "50000" })])).toBe("49000");
    expect(stop([order({ avgPrice: "49990" })])).toBeUndefined();
  });

  it("is unknown when an order without any price filled at the same moment", () => {
    expect(stop([order(), order({ price: undefined, slPrice: undefined })])).toBeUndefined();
  });

  it.each(["PART_FILLED", "PART_FILLED_CANCELED"])("counts a %s order", (status) => {
    expect(stop([order({ status })])).toBe("49000");
  });

  it("reads the creation time under its other name", () => {
    const named = order({ ctime: undefined, createTime: openedAt - 1_000 });
    expect(stop([named], openedAt - 2_000)).toBe("49000");
    expect(stop([named], openedAt)).toBeUndefined();
  });

  it("is unknown for a stop at the entry price", () => {
    expect(stop([order({ slPrice: "50000" })])).toBeUndefined();
  });

  it("flags a stop it could not assign, including an unreadable one, but not another position's", () => {
    const unassigned = (orders: EntryOrder[]) => entryStopOutcomeOf(orders, position, 0).unassigned;
    expect(unassigned([order({ slPrice: undefined })])).toBe(false);
    expect(unassigned([order()])).toBe(false);
    expect(unassigned([order(), order({ slPrice: "48000" })])).toBe(true);
    expect(unassigned([order({ slPrice: "abc" })])).toBe(true);
    expect(unassigned([order({ positionId: "POS-9", slPrice: "48000" })])).toBe(false);
  });

  it("flags linked stops that disagree or cannot be an entry stop, not a zero in any spelling", () => {
    const linked = (slPrice: string | undefined) => order({ positionId: "POS-1", slPrice });
    const unassigned = (...orders: EntryOrder[]) => entryStopOutcomeOf(orders, position, 0).unassigned;
    expect(unassigned(linked("49000"), linked("48000"))).toBe(true);
    expect(unassigned(linked("51000"))).toBe(true);
    for (const none of ["0", "0.00", "-0", "", null as unknown as string]) expect(unassigned(linked(none))).toBe(false);
  });

  it("flags a named order's stop where the position cannot be matched at all", () => {
    const named = order({ positionId: "POS-1" });
    expect(entryStopOutcomeOf([named], { ...position, openedAt: 0 }, 0)).toEqual({ stop: undefined, unassigned: true });
    expect(entryStopOutcomeOf([order()], { ...position, openedAt: 0 }, 0).unassigned).toBe(false);
  });

  it("does not let an unnamed order win over a named one where the position names no id", () => {
    const unnamed = { ...position, positionId: undefined as never };
    expect(stop([order({ positionId: "POS-1" }), order({ slPrice: "48000" })], 0, unnamed)).toBeUndefined();
  });
});
