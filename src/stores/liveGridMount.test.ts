import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { closedOpeningRow, journalHasEntry, leverageMarginOf, storedOpeningsOf } from "./liveGridMount";
import { VENUE_DEFAULT_FEE_RATES } from "../lib/constants";
import { liveFeeFraction } from "./liveFeeRates";

describe("FEAT-0879 — what the live grid reads from the stores", () => {
    describe("the fee rate", () => {
        it("turns the venue's own taker percentage into the fraction the runtime multiplies by", () => {
            expect(liveFeeFraction(new Decimal("0.05"), "0.0420").toString()).toBe("0.0005");
        });

        it("falls back to the trader's settings rate when the venue has not told one", () => {
            expect(liveFeeFraction(undefined, "0.06").toString()).toBe("0.0006");
        });

        it("falls back to the documented maker rate for a maker fill", () => {
            const documented = new Decimal(VENUE_DEFAULT_FEE_RATES.bitunix.maker).div(100).toString();

            expect(liveFeeFraction(undefined, undefined, "maker").toString()).toBe(documented);
        });

        it("falls back to the venue's documented taker rate when neither is readable", () => {
            expect(liveFeeFraction(undefined, "not a number").toString()).toBe("0.00042");
            expect(liveFeeFraction(new Decimal(NaN), undefined).toString()).toBe("0.00042");
        });
    });

    describe("the venue's leverage and margin mode", () => {
        it("reads both off the response envelope", () => {
            const read = leverageMarginOf({
                success: true,
                data: { symbol: "BTCUSDT", marginCoin: "USDT", leverage: "10", marginMode: "ISOLATION" },
            });

            expect(read?.leverage.toString()).toBe("10");
            expect(read?.marginMode).toBe("ISOLATION");
        });

        it("assumes nothing from a refusal or a malformed answer", () => {
            expect(leverageMarginOf({ success: false, error: { code: 1, message: "no" } })).toBeNull();
            expect(leverageMarginOf({ success: true, data: { leverage: "10" } })).toBeNull();
            expect(leverageMarginOf(null)).toBeNull();
        });
    });

    describe("the stored openings", () => {
        it("reads the record the last session left", () => {
            const raw = JSON.stringify({ "g-1:0": { direction: "long", price: "40000", qty: "0.01", at: 1 } });

            expect(Object.keys(storedOpeningsOf(raw))).toEqual(["g-1:0"]);
        });

        it("reads nothing from an absent, malformed or non-object record", () => {
            expect(storedOpeningsOf(null)).toEqual({});
            expect(storedOpeningsOf("{nope")).toEqual({});
            expect(storedOpeningsOf("[1,2]")).toEqual({});
        });
    });

    it("finds a journal entry by id whatever its type", () => {
        const entries = [{ id: 7 }, { id: "live:o-1:0.01" }];

        expect(journalHasEntry(entries, "live:o-1:0.01")).toBe(true);
        expect(journalHasEntry(entries, "7")).toBe(true);
        expect(journalHasEntry(entries, "live:o-2:0.01")).toBe(false);
    });

    describe("an opening's row once its slot has closed (N7)", () => {
        const row = (over: Record<string, unknown> = {}) =>
            ({ id: "live:o-1:0.01", status: "Open", origin: "bot", botId: "g-1", ...over }) as never;

        it("turns the grid's open row into a closed one, its result left to the close's row", () => {
            expect(closedOpeningRow([row()], "live:o-1:0.01")).toMatchObject({ id: "live:o-1:0.01", status: "Closed" });
        });

        it("leaves a row alone that is not an open bot row, or is not there", () => {
            expect(closedOpeningRow([row({ status: "Won" })], "live:o-1:0.01")).toBeNull();
            expect(closedOpeningRow([row({ origin: "manual" })], "live:o-1:0.01")).toBeNull();
            expect(closedOpeningRow([], "live:o-1:0.01")).toBeNull();
        });
    });
});
