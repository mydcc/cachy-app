// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/*
 * FEAT-0057 — the shared TP/SL plan cache.
 *
 * The point of this store is that showing a stop on a position card does not
 * cost a second fetch. Most of what is asserted here is about *not* calling
 * the endpoint.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true, dev: true }));
vi.mock("../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fetchTpSl = vi.hoisted(() => vi.fn());
vi.mock("../services/tradeService", () => ({
    tradeService: { fetchTpSlOrders: fetchTpSl },
}));

import { tpSlState, MAX_AGE_MS, type RawWsTpSl } from "./tpsl.svelte";
import { normalizeTpSlRows, TpSlPartialReadError } from "../services/tpslNormalize";
import { logger } from "../services/logger";

function plan(symbol: string, planType: string, triggerPrice: string, id = "1") {
    return { orderId: `${symbol}-${planType}-${id}`, symbol, planType, triggerPrice, status: "NEW" };
}

beforeEach(() => {
    fetchTpSl.mockReset();
    fetchTpSl.mockResolvedValue([]);
    tpSlState.reset();
});

describe("tpSlState — fetching", () => {
    it("fetches pending plans on first use", async () => {
        fetchTpSl.mockResolvedValue([plan("BTCUSDT", "PROFIT", "60000")]);
        await tpSlState.ensureFresh();

        expect(fetchTpSl).toHaveBeenCalledTimes(1);
        expect(fetchTpSl).toHaveBeenCalledWith("pending", { background: false });
        expect(tpSlState.orders).toHaveLength(1);
    });

    it("does not refetch inside the cache window", async () => {
        const t0 = 1_000_000;
        await tpSlState.ensureFresh(t0);
        await tpSlState.ensureFresh(t0 + MAX_AGE_MS - 1);
        expect(fetchTpSl).toHaveBeenCalledTimes(1);
    });

    it("refetches once the window has passed", async () => {
        const t0 = 1_000_000;
        await tpSlState.ensureFresh(t0);
        await tpSlState.ensureFresh(t0 + MAX_AGE_MS + 1);
        expect(fetchTpSl).toHaveBeenCalledTimes(2);
    });

    it("collapses concurrent callers into one request", async () => {
        // Both the position cards and the TP/SL tab can ask at the same
        // moment; that must not be two round trips.
        let release: (v: unknown[]) => void = () => {};
        fetchTpSl.mockReturnValue(new Promise((resolve) => (release = resolve)));

        const a = tpSlState.ensureFresh();
        const b = tpSlState.ensureFresh();
        release([plan("BTCUSDT", "LOSS", "45000")]);
        await Promise.all([a, b]);

        expect(fetchTpSl).toHaveBeenCalledTimes(1);
        expect(tpSlState.orders).toHaveLength(1);
    });

    it("refetches after invalidate", async () => {
        const t0 = 1_000_000;
        await tpSlState.ensureFresh(t0);
        tpSlState.invalidate();
        await tpSlState.ensureFresh(t0 + 1);
        expect(fetchTpSl).toHaveBeenCalledTimes(2);
    });

    it("records a failure instead of throwing", async () => {
        fetchTpSl.mockRejectedValue(new Error("network down"));
        // A position card must still render when this endpoint is unavailable.
        await expect(tpSlState.ensureFresh()).resolves.toBeUndefined();
        expect(tpSlState.error).toBe("network down");
        expect(tpSlState.orders).toEqual([]);
    });

    it("retries after a failure rather than caching the emptiness", async () => {
        fetchTpSl.mockRejectedValueOnce(new Error("boom"));
        await tpSlState.ensureFresh(1_000);
        fetchTpSl.mockResolvedValue([plan("BTCUSDT", "PROFIT", "60000")]);
        await tpSlState.ensureFresh(1_001);

        expect(fetchTpSl).toHaveBeenCalledTimes(2);
        expect(tpSlState.orders).toHaveLength(1);
        expect(tpSlState.error).toBeNull();
    });

    it("clears everything on reset", async () => {
        fetchTpSl.mockResolvedValue([plan("BTCUSDT", "PROFIT", "60000")]);
        await tpSlState.ensureFresh();
        tpSlState.reset();
        expect(tpSlState.orders).toEqual([]);
        expect(tpSlState.loadedAt).toBeNull();
    });
});

/*
 * BUG-0661 — a mutation's refetch must not be swallowed by an older request.
 *
 * `ensureFresh` collapses concurrent callers onto one request, which is right
 * for readers. After a *mutation* it is wrong: the TP/SL chart calls
 * `ensureFresh` on every effect run, so a read is frequently already in flight
 * when a drag lands. The post-mutation read joined that request, the response
 * carried rows that predate the mutation, and it was written into `_orders`
 * with a fresh `_loadedAt` — so the chart showed the old trigger price as if
 * it were the resting one, for the whole 30s window.
 */
describe("tpSlState — a mutation's refetch cannot be swallowed (BUG-0661)", () => {
    it("does not let an in-flight pre-mutation fetch stamp stale rows as fresh", async () => {
        const t0 = 1_000_000;
        let releaseStale: (rows: unknown[]) => void = () => {};
        fetchTpSl.mockReturnValueOnce(new Promise((resolve) => (releaseStale = resolve)));

        // A reader is already in flight (the chart effect does this on every run).
        const inFlight = tpSlState.ensureFresh(t0);

        // The drag lands: invalidate, then an unconditional read.
        tpSlState.invalidate();
        fetchTpSl.mockResolvedValue([plan("BTCUSDT", "PROFIT", "61000")]);
        const afterMutation = tpSlState.ensureFresh(t0 + 1, true);

        /*
         * The newer read has to land FIRST. Releasing the stale response before
         * awaiting means it writes first and the fresh read overwrites it —
         * which makes the assertions below hold whether or not the generation
         * guard exists, i.e. a test that cannot fail. The real race is the
         * older response arriving last, because only then does it threaten to
         * overwrite what the trader should now be seeing.
         */
        await afterMutation;
        releaseStale([plan("BTCUSDT", "LOSS", "45000")]);
        await inFlight;

        expect(tpSlState.orders).toEqual([
            expect.objectContaining({ planType: "PROFIT", triggerPrice: "61000" }),
        ]);
        // Not merely the right rows — not stamped as a fresh read either.
        expect(tpSlState.loadedAt).toBe(t0 + 1);
    });

    it("does not record the failure of a request a newer read superseded", async () => {
        /*
         * Ordering matters here, twice over. The superseded request must
         * actually REJECT — a resolved promise never enters the catch — and it
         * must do so *after* the newer read has landed. An immediate rejection
         * would be overwritten by the newer read's `this._error = null`, and
         * the assertion would pass with the catch-side guard deleted. Same
         * shape as the success case above, which releases its stale response
         * last for the same reason.
         */
        let rejectStale: (reason: Error) => void = () => {};
        fetchTpSl.mockReturnValueOnce(
            new Promise((_resolve, reject) => (rejectStale = reject)),
        );
        const inFlight = tpSlState.ensureFresh(1_000);

        tpSlState.invalidate();
        fetchTpSl.mockResolvedValueOnce([plan("BTCUSDT", "PROFIT", "61000")]);
        await tpSlState.ensureFresh(1_001, true);

        rejectStale(new Error("stale boom"));

        // Swallowed, not rethrown: the store's contract is that a failure is
        // recorded rather than thrown.
        await expect(inFlight).resolves.toBeUndefined();
        expect(tpSlState.error).toBeNull();
        expect(tpSlState.orders).toHaveLength(1);
    });

    it("still records a failure the store itself reported", async () => {
        fetchTpSl.mockRejectedValue(new Error("endpoint down"));
        await tpSlState.ensureFresh(1_000);
        expect(tpSlState.error).toBe("endpoint down");
    });

    it("refetches on a forced read even while the freshness window is open", async () => {
        // The production shape of the drag: the previous read settled seconds
        // ago, so the window is open and nothing has been invalidated. `force`
        // has to bypass the window too, not just the in-flight check — a
        // regression dropping it from the staleness guard would leave every
        // other test here green.
        const t0 = 1_000_000;
        fetchTpSl.mockResolvedValue([plan("BTCUSDT", "PROFIT", "60000")]);
        await tpSlState.ensureFresh(t0);
        expect(fetchTpSl).toHaveBeenCalledTimes(1);

        await tpSlState.ensureFresh(t0 + 1, true);

        expect(fetchTpSl).toHaveBeenCalledTimes(2);
        expect(tpSlState.loadedAt).toBe(t0 + 1);
    });

    it("does not let an in-flight request write into a store that was reset", async () => {
        // `reset()` is the account boundary. A request issued against the
        // account being dropped must not land its rows (or its error) in the
        // fresh store, where they would read as the new account's current
        // plans.
        let release: (rows: unknown[]) => void = () => {};
        fetchTpSl.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
        const inFlight = tpSlState.ensureFresh(1_000);

        tpSlState.reset();
        release([plan("BTCUSDT", "PROFIT", "60000")]);
        await inFlight;

        expect(tpSlState.orders).toEqual([]);
        expect(tpSlState.loadedAt).toBeNull();
        expect(tpSlState.error).toBeNull();
    });
});

describe("tpSlState — plansFor", () => {
    beforeEach(async () => {
        fetchTpSl.mockResolvedValue([
            plan("BTCUSDT", "PROFIT", "60000"),
            plan("BTCUSDT", "LOSS", "45000"),
            plan("ETHUSDT", "LOSS", "2800"),
        ]);
        await tpSlState.ensureFresh();
    });

    it("groups a symbol's plans by type", () => {
        const plans = tpSlState.plansFor("BTCUSDT");
        expect(plans.profit?.triggerPrice).toBe("60000");
        expect(plans.loss?.triggerPrice).toBe("45000");
    });

    it("returns only the type a symbol actually has", () => {
        const plans = tpSlState.plansFor("ETHUSDT");
        expect(plans.profit).toBeUndefined();
        expect(plans.loss?.triggerPrice).toBe("2800");
    });

    it("returns an empty object for a symbol with no plans", () => {
        expect(tpSlState.plansFor("SOLUSDT")).toEqual({});
        expect(tpSlState.hasPlansFor("SOLUSDT")).toBe(false);
    });

    it("recognises the plan types Bitunix actually sends", async () => {
        // The endpoint has used both bare and suffixed forms.
        fetchTpSl.mockResolvedValue([
            plan("SOLUSDT", "profit_plan", "200"),
            plan("SOLUSDT", "loss_plan", "150"),
        ]);
        tpSlState.invalidate();
        await tpSlState.ensureFresh();

        const plans = tpSlState.plansFor("SOLUSDT");
        expect(plans.profit?.triggerPrice).toBe("200");
        expect(plans.loss?.triggerPrice).toBe("150");
    });

    it("ignores a plan type it does not recognise rather than guessing", async () => {
        fetchTpSl.mockResolvedValue([plan("SOLUSDT", "something-else", "1")]);
        tpSlState.invalidate();
        await tpSlState.ensureFresh();

        const plans = tpSlState.plansFor("SOLUSDT");
        expect(plans.profit).toBeUndefined();
        expect(plans.loss).toBeUndefined();
        // It is still known to belong to the symbol, so the row is not hidden
        // on the strength of a field this code failed to parse.
        expect(tpSlState.hasPlansFor("SOLUSDT")).toBe(true);
    });

    it("keeps the first plan of each type when the exchange sends several", () => {
        expect(tpSlState.plansFor("BTCUSDT").profit?.orderId).toBe(
            "BTCUSDT-PROFIT-1",
        );
    });
});

describe("tpSlState — restingStopPrice (BUG-0510, scoped BUG-0524)", () => {
    beforeEach(async () => {
        fetchTpSl.mockResolvedValue([
            { ...plan("BTCUSDT", "LOSS", "45000"), side: "BUY", positionId: "pos-1" },
            { ...plan("ETHUSDT", "LOSS", "2800"), side: "SELL", positionId: "pos-9" },
        ]);
        await tpSlState.ensureFresh();
    });

    it("returns the loss trigger of the matching position as a Decimal", () => {
        expect(tpSlState.restingStopPrice("BTCUSDT", "long", "pos-1")?.toString()).toBe("45000");
    });

    it("excludes a stop carrying another position's id", () => {
        expect(tpSlState.restingStopPrice("BTCUSDT", "long", "pos-2")).toBeNull();
    });

    it("cannot attribute an id-less leg to a known position", () => {
        // The venue did not say which position this stop protects — for
        // risk measurement that is unmeasurable, not unprotected.
        tpSlState.updateFromWs({ orderId: "9", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });
        expect(tpSlState.restingStopPrice("SOLUSDT", "long", "pos-1")).toBeNull();
    });

    it("attributes an id-less leg when the position is unknown (display fallback)", () => {
        tpSlState.updateFromWs({ orderId: "9", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });
        expect(tpSlState.restingStopPrice("SOLUSDT", "long")?.toString()).toBe("85");
    });

    it("picks the position's own stop in hedge mode, not the first leg", async () => {
        fetchTpSl.mockResolvedValue([
            { ...plan("BTCUSDT", "LOSS", "44000"), positionId: "pos-short" },
            { ...plan("BTCUSDT", "LOSS", "45000"), positionId: "pos-1" },
        ]);
        tpSlState.invalidate();
        await tpSlState.ensureFresh();

        expect(tpSlState.restingStopPrice("BTCUSDT", "long", "pos-1")?.toString()).toBe("45000");
        expect(tpSlState.restingStopPrice("BTCUSDT", "short", "pos-short")?.toString()).toBe("44000");
    });

    it("excludes a stop on the opposite side (BUG-0502)", () => {
        // A SELL-side stop cannot belong to a long: sizing risk off it is
        // worse than reporting none.
        expect(tpSlState.restingStopPrice("ETHUSDT", "long", "pos-9")).toBeNull();
        expect(tpSlState.restingStopPrice("ETHUSDT", "short", "pos-9")?.toString()).toBe("2800");
    });

    it("returns null when the symbol has no loss plan", () => {
        expect(tpSlState.restingStopPrice("SOLUSDT", "long", "pos-1")).toBeNull();
    });

    it("returns null for an unparseable or non-positive trigger", async () => {
        fetchTpSl.mockResolvedValue([
            { ...plan("XRPUSDT", "LOSS", "not-a-price"), positionId: "pos-1" },
            { ...plan("DOGEUSDT", "LOSS", "0"), positionId: "pos-1" },
        ]);
        tpSlState.invalidate();
        await tpSlState.ensureFresh();

        expect(tpSlState.restingStopPrice("XRPUSDT", "long", "pos-1")).toBeNull();
        expect(tpSlState.restingStopPrice("DOGEUSDT", "long", "pos-1")).toBeNull();
    });
});

describe("tpSlState — updateFromWs (Tp Sl Channel)", () => {
    it("adds a take-profit leg from a push carrying only tpPrice", () => {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", tpPrice: "93" });

        const plans = tpSlState.plansFor("SOLUSDT");
        expect(plans.profit?.triggerPrice).toBe("93");
        expect(plans.loss).toBeUndefined();
    });

    it("adds a stop-loss leg from a push carrying only slPrice", () => {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });

        const plans = tpSlState.plansFor("SOLUSDT");
        expect(plans.loss?.triggerPrice).toBe("85");
        expect(plans.profit).toBeUndefined();
    });

    it("fills in the other leg on a later push, without dropping the first", () => {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", tpPrice: "93" });
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });

        const plans = tpSlState.plansFor("SOLUSDT");
        expect(plans.profit?.triggerPrice).toBe("93");
        expect(plans.loss?.triggerPrice).toBe("85");
    });

    it("updates a leg's price in place rather than duplicating it", () => {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", tpPrice: "93" });
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", tpPrice: "95" });

        expect(tpSlState.orders).toHaveLength(1);
        expect(tpSlState.plansFor("SOLUSDT").profit?.triggerPrice).toBe("95");
    });

    it("removes a leg on event CLOSE", () => {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", tpPrice: "93" });
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", event: "CLOSE", tpPrice: "93" });

        expect(tpSlState.plansFor("SOLUSDT").profit).toBeUndefined();
    });

    it("removes a leg once its status is CANCELED or FILLED", () => {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "CANCELED", slPrice: "85" });

        expect(tpSlState.plansFor("SOLUSDT").loss).toBeUndefined();
    });

    it("ignores a push with neither an orderId nor a symbol", () => {
        tpSlState.updateFromWs({ tpPrice: "93" });
        expect(tpSlState.orders).toEqual([]);
    });

    it("carries the venue position id onto both legs (BUG-0524)", () => {
        tpSlState.updateFromWs({
            orderId: "42",
            symbol: "SOLUSDT",
            status: "NEW",
            tpPrice: "93",
            slPrice: "85",
            positionId: "1836413742817685504",
        });

        const legs = tpSlState.ordersFor("SOLUSDT");
        expect(legs).toHaveLength(2);
        expect(legs.map((l) => l.positionId)).toEqual([
            "1836413742817685504",
            "1836413742817685504",
        ]);
    });

    it("leaves positionId absent when the push carries none and creates the leg", () => {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });

        expect(tpSlState.ordersFor("SOLUSDT")[0].positionId).toBeUndefined();
    });

    it("lists every plan for a symbol, not first-pick per leg (BUG-0524)", () => {
        tpSlState.updateFromWs({ orderId: "1", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });
        tpSlState.updateFromWs({ orderId: "2", symbol: "SOLUSDT", status: "NEW", slPrice: "84" });

        const legs = tpSlState.ordersFor("SOLUSDT").filter((l) => l.planType === "LOSS");
        expect(legs.map((l) => l.orderId).sort()).toEqual(["1-sl", "2-sl"]);
    });
});

/*
 * BUG-0697 — the venue can cancel a stop on its own, and on this channel it
 * says so in a status the store did not recognise.
 *
 * `docs/bitunix-api/08_websocket.md:366` lists five statuses; the store tested
 * two of them. A `SYSTEM_CANCELED` — a liquidation, a filled bracket, an ADL
 * event — therefore read as an ordinary update: the leg stayed in the store,
 * the position card kept rendering it, and `restingStopPrice()` went on
 * returning a trigger the venue no longer held. That number is what the risk
 * engine measures, so the display and the sizing were both wrong with nothing
 * saying so.
 *
 * The venue pushes one status per frame, so each test pushes one.
 */
describe("tpSlState — a venue-initiated cancel is terminal (BUG-0697)", () => {
    /**
     * Pushes the venue's own "a stop is resting" frame and proves it landed.
     *
     * The positive assertion is the point: every test below asserts a leg is
     * *gone*, and an assertion about nothing passes on a store that never held
     * the leg.
     */
    function seedRestingStop(): void {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });
        expect(tpSlState.plansFor("SOLUSDT").loss?.triggerPrice).toBe("85");
    }

    it("removes a leg the venue cancelled itself (SYSTEM_CANCELED)", () => {
        seedRestingStop();
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "SYSTEM_CANCELED" });

        expect(tpSlState.plansFor("SOLUSDT").loss).toBeUndefined();
    });

    it("removes a leg the venue reports as FAILED", () => {
        seedRestingStop();
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "FAILED" });

        expect(tpSlState.plansFor("SOLUSDT").loss).toBeUndefined();
    });

    it("removes it on a terminal frame that still echoes the price", () => {
        // The other frame shape. A cancel need not be price-less, and one that
        // carries a price must not reach the merge path below the terminal
        // check.
        seedRestingStop();
        tpSlState.updateFromWs({
            orderId: "42",
            symbol: "SOLUSDT",
            status: "SYSTEM_CANCELED",
            slPrice: "85",
        });

        expect(tpSlState.plansFor("SOLUSDT").loss).toBeUndefined();
    });

    it("removes it on a status this app has never seen", () => {
        // What "terminal unless NEW" buys over a longer list: a value the enum
        // grows after this test was written is terminal with no code change.
        // A whitelist of the five documented statuses keeps every other test
        // here green, this one red.
        seedRestingStop();
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "EXPIRED" });

        expect(tpSlState.plansFor("SOLUSDT").loss).toBeUndefined();
    });

    it("keeps the leg when a push names no status", () => {
        // `status` is optional on this channel, and a frame that says nothing
        // about the leg leaves it as it was. `status !== "NEW"` without the
        // `undefined` term would delete the leg on every such push, and no
        // other test here would notice.
        seedRestingStop();
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", slPrice: "86" });

        expect(tpSlState.plansFor("SOLUSDT").loss?.triggerPrice).toBe("86");
    });

    it("keeps the leg when a push names an empty status", () => {
        // An empty string says as little as a missing one, so it gets the same
        // reading.
        seedRestingStop();
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "", slPrice: "86" });

        expect(tpSlState.plansFor("SOLUSDT").loss?.triggerPrice).toBe("86");
    });

    it("removes both legs, because the status is the row's and not a leg's", () => {
        // One venue row holds both legs and one `orderId` names it, so a
        // terminal status ends the row. Pinned rather than left to the reader:
        // a later leg-scoped change would otherwise pass unnoticed.
        seedRestingStop();
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", tpPrice: "93" });
        expect(tpSlState.plansFor("SOLUSDT").profit?.triggerPrice).toBe("93");

        // The frame names the take-profit price only; the stop-loss leg has to
        // go with it.
        tpSlState.updateFromWs({
            orderId: "42",
            symbol: "SOLUSDT",
            status: "SYSTEM_CANCELED",
            tpPrice: "93",
        });

        const plans = tpSlState.plansFor("SOLUSDT");
        expect(plans.profit).toBeUndefined();
        expect(plans.loss).toBeUndefined();
    });

    it("is not undone by a fetch that was already in flight", async () => {
        // A read issued before the cancel carries the row as it stood then, and
        // `ensureFresh` writes the whole list back. Without the generation bump
        // that re-stamps the cancelled leg as current for a whole window — this
        // item's consequence, reached through the fetch path instead of the
        // status test.
        seedRestingStop();

        // The snapshot the venue would have returned a moment before the
        // cancel: it still lists the leg.
        let release: (rows: unknown[]) => void = () => {};
        fetchTpSl.mockReturnValue(new Promise((resolve) => (release = resolve)));
        const inFlight = tpSlState.ensureFresh();

        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "SYSTEM_CANCELED" });
        expect(tpSlState.plansFor("SOLUSDT").loss).toBeUndefined();

        release([
            {
                orderId: "42-sl",
                symbol: "SOLUSDT",
                planType: "LOSS",
                triggerPrice: "85",
                status: "NEW",
            },
        ]);
        await inFlight;

        expect(tpSlState.plansFor("SOLUSDT").loss).toBeUndefined();
    });

    it("stops reporting a stop the venue no longer holds", () => {
        // What the risk engine reads, in both the position-scoped and the
        // unscoped form.
        tpSlState.updateFromWs({
            orderId: "42",
            symbol: "SOLUSDT",
            status: "NEW",
            slPrice: "85",
            positionId: "pos-1",
        });
        expect(tpSlState.restingStopPrice("SOLUSDT", "long", "pos-1")?.toString()).toBe("85");
        expect(tpSlState.restingStopPrice("SOLUSDT", "long")?.toString()).toBe("85");

        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "SYSTEM_CANCELED" });

        expect(tpSlState.restingStopPrice("SOLUSDT", "long", "pos-1")).toBeNull();
        expect(tpSlState.restingStopPrice("SOLUSDT", "long")).toBeNull();
    });
});

/*
 * BUG-0699 — a `CLOSE` event ends the row even when the status beside it says
 * the order is still active.
 *
 * `docs/bitunix-api/08_websocket.md:404` warns that a `CLOSE` on its own is not
 * a final state, and this store reads the event alone anyway. That is kept
 * deliberately, not by oversight — see the block comment in `tpsl.svelte.ts`.
 * The vendor sentence is about reading the event *alone*, this channel pushes a
 * status that is terminal in practice, and erring terminal is the cheap
 * direction: a leg wrongly removed only refuses an `add` until the cache window
 * expires, while a leg wrongly kept is a phantom stop the risk engine measures
 * against.
 *
 * Pinned here so the decision is a test the next reader finds rather than a
 * behaviour that drifts.
 */
describe("tpSlState — a CLOSE event wins over a non-terminal status (BUG-0699)", () => {
    it("removes the row on CLOSE even though the status says NEW", () => {
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", slPrice: "85" });
        tpSlState.updateFromWs({ orderId: "42", symbol: "SOLUSDT", status: "NEW", tpPrice: "93" });
        expect(tpSlState.plansFor("SOLUSDT").loss?.triggerPrice).toBe("85");
        expect(tpSlState.plansFor("SOLUSDT").profit?.triggerPrice).toBe("93");

        tpSlState.updateFromWs({
            orderId: "42",
            symbol: "SOLUSDT",
            event: "CLOSE",
            status: "NEW",
            tpPrice: "93",
        });

        const plans = tpSlState.plansFor("SOLUSDT");
        expect(plans.profit).toBeUndefined();
        expect(plans.loss).toBeUndefined();
    });
});

/*
 * BUG-0700 — the same handler's unvalidated input and its quiet drops.
 */
describe("tpSlState — a malformed or unreadable push (BUG-0700)", () => {
    it("creates no leg when the frame's orderId is null", () => {
        // `String(null)` is the truthy `"null"`, which walked through the
        // `!== undefined` guard and produced a `null-tp` leg the venue has never
        // heard of. `channelDispatch` forwards the frame verbatim, so the wire
        // can carry `null` even though `RawWsTpSl` says it cannot.
        tpSlState.updateFromWs({
            orderId: null,
            symbol: "SOLUSDT",
            status: "NEW",
            tpPrice: "93",
        } as unknown as RawWsTpSl);

        expect(tpSlState.orders).toEqual([]);
    });

    it("reports no stop and says why when a stored trigger cannot be read", () => {
        tpSlState.updateFromWs({
            orderId: "42",
            symbol: "SOLUSDT",
            status: "NEW",
            slPrice: "not-a-number",
            positionId: "pos-1",
        });
        // Positive anchor first: the log below would also be absent if the leg
        // had never been stored.
        expect(tpSlState.plansFor("SOLUSDT").loss?.triggerPrice).toBe("not-a-number");

        logger.debug.mockClear();

        expect(tpSlState.restingStopPrice("SOLUSDT", "long", "pos-1")).toBeNull();
        expect(logger.debug).toHaveBeenCalledWith(
            "api",
            "[TpSl] unreadable trigger skipped",
            expect.objectContaining({ orderId: "42-sl" }),
        );
    });
});

/*
 * BUG-0665 — a push says what changed about one leg; it is not the whole
 * truth about that leg.
 *
 * The frame names the venue row and carries the fields that moved.
 * Everything the fetch recorded *about* the row — above all `sourceOrderId`,
 * the id cancel and edit address the venue with — the push does not repeat,
 * because it cannot: it names the row, not the leg this app split out of it.
 * A handler that rebuilds the leg from the frame therefore drops it, and
 * every consumer reading it falls back to the invented leg id.
 *
 * These tests hydrate the way the fetch path does, then push. They assert at
 * the store boundary — the field the consumer reads — rather than through the
 * component, which is the gap IDEA-0564 records.
 */
describe("tpSlState — a push keeps what the fetch recorded (BUG-0665)", () => {
    /** A leg as `normalizeTpSlRow` builds it, i.e. after a fetch. */
    const FETCHED_LEG = {
        orderId: "123-tp",
        symbol: "BTCUSDT",
        planType: "PROFIT" as const,
        triggerPrice: "50000",
        status: "NEW",
        sourceOrderId: "123",
        scopeGuess: "position" as const,
        ctime: 1_700_000_000_000,
    };

    /** The one field the frame does carry that the fetch also recorded. */
    const PUSH = {
        orderId: "123",
        symbol: "BTCUSDT",
        status: "NEW",
        tpPrice: "51000",
    };

    async function hydrateFetchedLeg(): Promise<void> {
        fetchTpSl.mockResolvedValue([{ ...FETCHED_LEG }]);
        await tpSlState.ensureFresh();
    }

    it("keeps the fields the push does not repeat", async () => {
        await hydrateFetchedLeg();

        tpSlState.updateFromWs({ ...PUSH });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg?.triggerPrice).toBe("51000");
        expect(leg?.sourceOrderId).toBe("123");
        expect(leg?.scopeGuess).toBe("position");
        // Pins the *store*: it preserves the numeric ctime the fetch handed
        // it. Whether a real fetch produces one is `normalizeTpSlRow`'s rule
        // (`typeof row.ctime === "number"`), pinned in that file's own test.
        expect(leg?.ctime).toBe(1_700_000_000_000);
    });

    it("still resolves the venue's row id rather than the invented leg id", async () => {
        // The chain `tpSlService.cancelTpSlOrder` and `TpSlEditModal.handleSave`
        // both resolve with ("`sourceOrderId` first (BUG-0292)"). Without the
        // merge this reads "123-tp" — a row the venue has never heard of.
        await hydrateFetchedLeg();

        tpSlState.updateFromWs({ ...PUSH });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg?.sourceOrderId || leg?.orderId || leg?.id).toBe("123");
    });

    it("still reads as position-wide, so create offers an edit", async () => {
        // What `TpSlCreateModal` gates its create-vs-edit decision on. Dropped,
        // an existing position-wide plan reads as absent and the trader is
        // offered a second one beside it (BUG-0665, consequence B).
        await hydrateFetchedLeg();

        tpSlState.updateFromWs({ ...PUSH });

        const legs = tpSlState.ordersFor("BTCUSDT");
        expect(legs.map((l) => l.scopeGuess)).toEqual(["position"]);
    });

    it("carries the venue's stop type across the push", async () => {
        // `workingType` is read: `TpSlCreateModal.stopTypeOf` prefills the
        // trigger type from it, so losing it on the first push would silently
        // reset a stop's type to the venue default.
        fetchTpSl.mockResolvedValue([{ ...FETCHED_LEG, workingType: "MARK_PRICE" }]);
        await tpSlState.ensureFresh();

        tpSlState.updateFromWs({ ...PUSH });

        expect(tpSlState.plansFor("BTCUSDT").profit?.workingType).toBe("MARK_PRICE");
    });

    it("keeps the position a push does not mention", async () => {
        // A frame that names no position says nothing about which position the
        // leg protects, so the fetched one stands — otherwise a push would
        // un-scope a stop that `restingStopPrice` needs scoped (BUG-0524).
        fetchTpSl.mockResolvedValue([{ ...FETCHED_LEG, positionId: "pos-1" }]);
        await tpSlState.ensureFresh();

        tpSlState.updateFromWs({ ...PUSH });

        expect(tpSlState.plansFor("BTCUSDT").profit?.positionId).toBe("pos-1");
    });

    it("gives a leg the push creates the row id the frame names", async () => {
        // Nothing was hydrated, so there is no fetched row to inherit from —
        // but `sourceOrderId` is not inherited, it is *named by the frame*:
        // `data.orderId` is the row `normalizeTpSlRow` records as
        // `sourceOrderId`. Without it, a plan that arrives by push before the
        // first fetch succeeds can be neither cancelled nor edited.
        tpSlState.updateFromWs({ ...PUSH });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg?.triggerPrice).toBe("51000");
        expect(leg?.sourceOrderId).toBe("123");
    });

    it("forgets the row when the plan closes, so a later leg inherits nothing", async () => {
        await hydrateFetchedLeg();

        tpSlState.updateFromWs({ ...PUSH, event: "CLOSE" });
        expect(tpSlState.plansFor("BTCUSDT").profit).toBeUndefined();

        tpSlState.updateFromWs({ ...PUSH });
        const leg = tpSlState.plansFor("BTCUSDT").profit;
        // The positive assertion goes first: without it everything below is
        // `undefined` behind `?.` and would pass on an empty store too.
        expect(leg?.triggerPrice).toBe("51000");
        expect(leg?.ctime).toBeUndefined();
        expect(leg?.scopeGuess).toBeUndefined();
    });

    it("removes the leg on a close that carries no price", async () => {
        // A close frame need not echo the leg's price. With the price guard
        // ahead of the terminal check this was a silent no-op: the leg stayed
        // resting in the store with its `sourceOrderId` and its `positionId`,
        // and the next push for that row merged into it rather than creating
        // it — which is what makes the retained `positionId` dangerous.
        await hydrateFetchedLeg();

        tpSlState.updateFromWs({ orderId: "123", symbol: "BTCUSDT", status: "CANCELED" });

        expect(tpSlState.plansFor("BTCUSDT").profit).toBeUndefined();
    });
});

/*
 * BUG-0292 — the regression this file previously could not have caught.
 *
 * Every other test here builds its plans with the `plan()` helper above:
 * `{orderId, symbol, planType, triggerPrice, status}`. Bitunix sends none of
 * those three middle fields — its rows carry `id`, `tpPrice` and `slPrice`,
 * and no `planType` at all. So the store's grouping was proven correct on a
 * shape it never receives, and against live data `plansFor()` returned nothing
 * for every symbol.
 *
 * These tests feed the documented response through the same normalisation the
 * fetch path applies, so they fail if that split is removed or renamed.
 */
describe("tpSlState — against the venue's actual response shape (BUG-0292)", () => {
    /** Verbatim from `06_tp_sl.md` §Get Pending TP/SL Order → Response Example. */
    const DOCUMENTED_ROW = {
        id: "123",
        positionId: "12345678",
        symbol: "BTCUSDT",
        base: "BTC",
        quote: "USDT",
        tpPrice: "50000",
        tpStopType: "LAST_PRICE",
        slPrice: "70000",
        slStopType: "LAST_PRICE",
        tpOrderType: "LIMIT",
        tpOrderPrice: "50000",
        slOrderType: "LIMIT",
        slOrderPrice: "70000",
        tpQty: "0.01",
        slQty: "0.01",
    };

    it("finds both plans for a position the venue reports as covered", async () => {
        fetchTpSl.mockResolvedValue(normalizeTpSlRows([DOCUMENTED_ROW]));
        await tpSlState.ensureFresh();

        const plans = tpSlState.plansFor("BTCUSDT");
        expect(plans.profit?.triggerPrice).toBe("50000");
        expect(plans.loss?.triggerPrice).toBe("70000");
    });

    it("reports the symbol as having plans", async () => {
        // What a create-vs-edit decision asks. It answered false for every
        // covered position before the split existed.
        fetchTpSl.mockResolvedValue(normalizeTpSlRows([DOCUMENTED_ROW]));
        await tpSlState.ensureFresh();

        expect(tpSlState.hasPlansFor("BTCUSDT")).toBe(true);
    });

    it("lets a live push update the fetched leg instead of duplicating it", async () => {
        // The reason the leg id scheme has to match `updateFromWs`: the WS
        // push names the leg `${orderId}-tp`, and the fetch has to have used
        // the same name or the list ends up holding both.
        fetchTpSl.mockResolvedValue(normalizeTpSlRows([DOCUMENTED_ROW]));
        await tpSlState.ensureFresh();
        expect(tpSlState.orders).toHaveLength(2);

        tpSlState.updateFromWs({
            orderId: "123",
            symbol: "BTCUSDT",
            tpPrice: "51000",
            status: "NEW",
        });

        expect(tpSlState.orders).toHaveLength(2);
        expect(tpSlState.plansFor("BTCUSDT").profit?.triggerPrice).toBe("51000");
    });

    it("keeps the venue's own row id, so an edit can still address the plan", async () => {
        fetchTpSl.mockResolvedValue(normalizeTpSlRows([DOCUMENTED_ROW]));
        await tpSlState.ensureFresh();

        expect(tpSlState.plansFor("BTCUSDT").profit?.sourceOrderId).toBe("123");
    });
});

/*
 * BUG-0698 — the push carries the live truth of the per-leg fields BUG-0665
 * taught the merge to preserve from the fetch.
 *
 * A modify that changes a stop's trigger type, its order type, its quantity or
 * its order price arrives on this channel; before this fix the store kept the
 * fetched value until the 30 s cache expired. `TpSlCreateModal` prefills from
 * `workingType` and `TpSlList` renders `qty`, so a trader could save an edit
 * against a value the venue no longer used.
 *
 * `orderType` and `price` have no consumer today — these assertions are the
 * store-boundary proof, as with BUG-0665.
 */
describe("tpSlState — a push updates the fields it carries (BUG-0698)", () => {
    /** A fetched leg carrying all four fields the frame can also carry. */
    const FETCHED = {
        orderId: "88-tp",
        symbol: "BTCUSDT",
        planType: "PROFIT" as const,
        triggerPrice: "50000",
        status: "NEW",
        sourceOrderId: "88",
        qty: "0.5",
        workingType: "MARK_PRICE",
        orderType: "LIMIT",
        price: "49990",
        scopeGuess: "partial" as const,
        ctime: 1_700_000_000_000,
    };

    async function hydrate(): Promise<void> {
        fetchTpSl.mockResolvedValue([{ ...FETCHED }]);
        await tpSlState.ensureFresh();
    }

    it("replaces stop type, order type, quantity and order price from the frame", async () => {
        await hydrate();

        tpSlState.updateFromWs({
            orderId: "88",
            symbol: "BTCUSDT",
            status: "NEW",
            tpPrice: "50000",
            tpStopType: "LAST_PRICE",
            tpOrderType: "MARKET",
            tpQty: "1.25",
            tpOrderPrice: "49980",
        });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg?.workingType).toBe("LAST_PRICE");
        expect(leg?.orderType).toBe("MARKET");
        expect(leg?.qty).toBe("1.25");
        expect(leg?.price).toBe("49980");
    });

    it("gives a leg the push creates the fields it names", () => {
        tpSlState.updateFromWs({
            orderId: "99",
            symbol: "BTCUSDT",
            status: "NEW",
            tpPrice: "60000",
            tpStopType: "MARK_PRICE",
            tpOrderType: "LIMIT",
            tpQty: "0.1",
            tpOrderPrice: "59990",
        });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg).toMatchObject({
            triggerPrice: "60000",
            workingType: "MARK_PRICE",
            orderType: "LIMIT",
            qty: "0.1",
            price: "59990",
            scopeGuess: "partial",
        });
    });

    it("merges a field-only frame into an existing leg without a price", async () => {
        // The frame is sparse: it may name what moved and nothing else. A
        // price guard ahead of the merge would drop exactly this update.
        await hydrate();

        tpSlState.updateFromWs({
            orderId: "88",
            symbol: "BTCUSDT",
            status: "NEW",
            tpStopType: "LAST_PRICE",
        });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg?.workingType).toBe("LAST_PRICE");
        expect(leg?.triggerPrice).toBe("50000");
    });

    it("still drops a price-less frame that matches no stored leg", () => {
        // Creating a leg needs a trigger; a type alone would put a stop on
        // screen that the venue does not hold.
        tpSlState.updateFromWs({
            orderId: "55",
            symbol: "BTCUSDT",
            status: "NEW",
            tpStopType: "MARK_PRICE",
        });

        expect(tpSlState.orders).toEqual([]);
    });

    it("keeps the fetched values on a push that omits them (BUG-0665 no-regress)", async () => {
        await hydrate();

        tpSlState.updateFromWs({
            orderId: "88",
            symbol: "BTCUSDT",
            status: "NEW",
            tpPrice: "51000",
        });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg?.triggerPrice).toBe("51000");
        expect(leg?.workingType).toBe("MARK_PRICE");
        expect(leg?.orderType).toBe("LIMIT");
        expect(leg?.qty).toBe("0.5");
        expect(leg?.price).toBe("49990");
    });

    it("does not blank a live value with an empty string or a null", async () => {
        await hydrate();

        tpSlState.updateFromWs({
            orderId: "88",
            symbol: "BTCUSDT",
            status: "NEW",
            tpStopType: "LAST_PRICE",
        });
        tpSlState.updateFromWs({
            orderId: "88",
            symbol: "BTCUSDT",
            status: "NEW",
            tpStopType: "",
            tpOrderPrice: null,
        });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg?.workingType).toBe("LAST_PRICE");
        expect(leg?.price).toBe("49990");
    });

    it("stores a zero quantity as sent, and reads it as naming none (BUG-1040)", async () => {
        tpSlState.updateFromWs({
            orderId: "77",
            symbol: "BTCUSDT",
            status: "NEW",
            tpPrice: "60000",
            tpQty: "0",
        });

        const leg = tpSlState.plansFor("BTCUSDT").profit;
        expect(leg?.qty).toBe("0");
        expect(leg?.scopeGuess).toBe("position");
    });

    it("keeps a position plan one when the frame names a quantity (BUG-1040)", async () => {
        fetchTpSl.mockResolvedValue(
            normalizeTpSlRows([
                { orderId: "88", symbol: "BTCUSDT", status: "NEW", tpPrice: "50000" },
            ]),
        );
        await tpSlState.ensureFresh();
        expect(tpSlState.plansFor("BTCUSDT").profit?.scopeGuess).toBe("position");

        tpSlState.updateFromWs({
            orderId: "88",
            symbol: "BTCUSDT",
            status: "NEW",
            tpPrice: "50000",
            tpQty: "0.25",
        });

        expect(tpSlState.plansFor("BTCUSDT").profit).toMatchObject({ qty: "0.25", scopeGuess: "position" });
    });

    it("counts a level a push adds to a position plan as part of it (BUG-1040)", async () => {
        fetchTpSl.mockResolvedValue(
            normalizeTpSlRows([
                { orderId: "88", symbol: "BTCUSDT", status: "NEW", tpPrice: "50000", tpQty: "1", slQty: "1" },
            ]),
        );
        await tpSlState.ensureFresh();

        tpSlState.updateFromWs({ orderId: "88", symbol: "BTCUSDT", status: "NEW", slPrice: "40000", slQty: "1" });

        expect(tpSlState.ordersFor("BTCUSDT").map((o) => o.scopeGuess)).toEqual(["position", "position"]);
    });

    it("judges a pushed row by both of its levels (BUG-1040)", () => {
        const push = (fields: Record<string, string>) => {
            tpSlState.updateFromWs({ orderId: "90", symbol: "BTCUSDT", status: "NEW", ...fields });
            return tpSlState.ordersFor("BTCUSDT").map((o) => o.scopeGuess);
        };

        expect(push({ tpPrice: "50000", tpQty: "1" })).toEqual(["partial"]);
        // The other level at the same quantity: only the position size can tell now.
        expect(push({ slPrice: "40000", slQty: "1" })).toEqual(["unclear", "unclear"]);
        expect(push({ slQty: "0.4" })).toEqual(["partial", "partial"]);
    });

    it("updates only the leg the frame names", async () => {
        fetchTpSl.mockResolvedValue(
            normalizeTpSlRows([
                {
                    orderId: "77",
                    symbol: "BTCUSDT",
                    status: "NEW",
                    tpPrice: "60000",
                    tpStopType: "MARK_PRICE",
                    tpOrderType: "LIMIT",
                    tpQty: "0.5",
                    tpOrderPrice: "59990",
                    slPrice: "50000",
                    slStopType: "LAST_PRICE",
                    slOrderType: "LIMIT",
                    slQty: "0.5",
                    slOrderPrice: "49990",
                },
            ]),
        );
        await tpSlState.ensureFresh();

        tpSlState.updateFromWs({
            orderId: "77",
            symbol: "BTCUSDT",
            status: "NEW",
            tpOrderType: "MARKET",
        });

        const loss = tpSlState.plansFor("BTCUSDT").loss;
        expect(loss?.workingType).toBe("LAST_PRICE");
        expect(loss?.orderType).toBe("LIMIT");
        expect(loss?.qty).toBe("0.5");
        expect(loss?.price).toBe("49990");
        expect(tpSlState.plansFor("BTCUSDT").profit?.orderType).toBe("MARKET");
    });

    it("updates an sl leg from an sl-prefixed frame and leaves the tp leg alone", async () => {
        await hydrate();

        tpSlState.updateFromWs({
            orderId: "88",
            symbol: "BTCUSDT",
            status: "NEW",
            slPrice: "40000",
            slStopType: "MARK_PRICE",
            slOrderType: "LIMIT",
            slQty: "0.5",
            slOrderPrice: "39990",
        });
        tpSlState.updateFromWs({
            orderId: "88",
            symbol: "BTCUSDT",
            status: "NEW",
            slStopType: "LAST_PRICE",
        });

        const loss = tpSlState.plansFor("BTCUSDT").loss;
        expect(loss?.workingType).toBe("LAST_PRICE");
        expect(loss?.triggerPrice).toBe("40000");
        expect(tpSlState.plansFor("BTCUSDT").profit?.workingType).toBe("MARK_PRICE");
    });

    it("does not rewrite the other leg's status with a frame that names none", async () => {
        // A TP-only push still runs `applyLeg` for the stop leg. Before the
        // review fix that stamped `status: "NEW"` onto a leg the frame said
        // nothing about, contradicting the handler's own contract.
        fetchTpSl.mockResolvedValue([
            {
                orderId: "77-sl",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "50000",
                status: "PENDING_CANCEL",
                sourceOrderId: "77",
            },
        ]);
        await tpSlState.ensureFresh();

        tpSlState.updateFromWs({
            orderId: "77",
            symbol: "BTCUSDT",
            tpPrice: "60000",
        });

        expect(tpSlState.plansFor("BTCUSDT").loss?.status).toBe("PENDING_CANCEL");
        expect(tpSlState.plansFor("BTCUSDT").profit?.status).toBe("NEW");
    });
});

describe("tpSlState — a symbol that could not be read (BUG-0941)", () => {
    const btcStop = plan("BTCUSDT", "LOSS", "50000");
    const ethStop = plan("ETHUSDT", "LOSS", "2000");

    async function readThenFailEth() {
        fetchTpSl.mockResolvedValueOnce([btcStop, ethStop]);
        await tpSlState.ensureFresh();
        fetchTpSl.mockRejectedValueOnce(new TpSlPartialReadError([btcStop], ["ETHUSDT"]));
        await tpSlState.ensureFresh(Date.now(), true);
    }

    it("keeps the failed symbol's rows and marks only that symbol stale", async () => {
        await readThenFailEth();

        expect(tpSlState.ordersFor("ETHUSDT")).toHaveLength(1);
        expect(tpSlState.ordersFor("BTCUSDT")).toHaveLength(1);
        expect(tpSlState.isStale("ETHUSDT")).toBe(true);
        expect(tpSlState.isStale("BTCUSDT")).toBe(false);
        // The list tab gates its incomplete note on this getter; pin it here
        // where the real store runs, not only on a component-test double.
        expect(tpSlState.hasStaleSymbols).toBe(true);
    });

    it("does not measure risk from a stale stop", async () => {
        await readThenFailEth();

        expect(tpSlState.restingStopPrice("ETHUSDT", "long")).toBeNull();
        expect(tpSlState.restingStopPrice("BTCUSDT", "long")?.toString()).toBe("50000");
    });

    it("clears the mark on the next complete read and pauses until then", async () => {
        await readThenFailEth();
        const calls = fetchTpSl.mock.calls.length;
        await tpSlState.ensureFresh();
        expect(fetchTpSl).toHaveBeenCalledTimes(calls);

        fetchTpSl.mockResolvedValueOnce([btcStop, ethStop]);
        await tpSlState.ensureFresh(Date.now(), true);
        expect(tpSlState.isStale("ETHUSDT")).toBe(false);
        expect(tpSlState.hasStaleSymbols).toBe(false);
    });

    it("clears stale marks on reset (account boundary)", async () => {
        await readThenFailEth();
        expect(tpSlState.hasStaleSymbols).toBe(true);

        tpSlState.reset();

        expect(tpSlState.hasStaleSymbols).toBe(false);
        expect(tpSlState.isStale("ETHUSDT")).toBe(false);
    });

    it("treats a whole failed read as unknown for every symbol", async () => {
        fetchTpSl.mockResolvedValueOnce([btcStop]);
        await tpSlState.ensureFresh();
        fetchTpSl.mockRejectedValueOnce(new Error("boom"));
        await tpSlState.ensureFresh(Date.now(), true);

        expect(tpSlState.isStale("BTCUSDT")).toBe(true);
        expect(tpSlState.isStale("ETHUSDT")).toBe(true);
        expect(tpSlState.restingStopPrice("BTCUSDT", "long")).toBeNull();
    });
});
