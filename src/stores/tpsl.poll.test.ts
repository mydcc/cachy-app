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

/** BUG-1060 — when the timer of a visible TP/SL list reads, and when not. */

import { describe, it, expect, beforeEach, vi } from "vitest";

const fetchOrders = vi.hoisted(() => vi.fn());
vi.mock("../services/exchange", () => ({
    activeExchange: () => ({ trading: { fetchTpSlOrders: fetchOrders } }),
}));
vi.mock("../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { TpSlPartialReadError } from "../services/tpslNormalize";
import { tpSlState, POLL_INTERVAL_MS, POLL_INTERVAL_MAX_MS } from "./tpsl.svelte";

const START = 1_800_000_000_000;

beforeEach(() => {
    tpSlState.reset();
    fetchOrders.mockReset().mockResolvedValue([]);
    vi.useFakeTimers({ toFake: ["Date"], now: START });
});

async function pollAt(ms: number): Promise<number> {
    vi.setSystemTime(START + ms);
    await tpSlState.poll();
    return fetchOrders.mock.calls.length;
}

describe("tpSlState.poll (BUG-1060)", () => {
    it("reads at most once per interval", async () => {
        expect(await pollAt(0)).toBe(1);
        expect(await pollAt(POLL_INTERVAL_MS - 1)).toBe(1);
        expect(await pollAt(POLL_INTERVAL_MS)).toBe(2);
    });

    it("never starts a second read while one runs", async () => {
        let answer = (_rows: unknown[]) => {};
        fetchOrders.mockImplementation(() => new Promise((resolve) => (answer = resolve)));

        const first = tpSlState.poll();
        await Promise.resolve();
        vi.setSystemTime(START + 10 * POLL_INTERVAL_MS);
        void tpSlState.poll();
        await Promise.resolve();

        expect(fetchOrders).toHaveBeenCalledTimes(1);
        answer([]);
        await first;
    });

    it("waits while the socket has just reported a plan", async () => {
        vi.setSystemTime(START);
        tpSlState.updateFromWs({ orderId: "1", symbol: "BTCUSDT", status: "NEW", slPrice: "90" });

        expect(await pollAt(POLL_INTERVAL_MS - 1)).toBe(0);
        expect(await pollAt(POLL_INTERVAL_MS)).toBe(1);
    });

    it.each([
        ["refused", () => Promise.reject(new Error("Bitunix API error: 429 too many"))],
        ["refused by code", () => Promise.reject(new Error("Bitunix API error code: 10006 - Request too frequently"))],
        ["refused for one symbol", () => Promise.reject(new TpSlPartialReadError([], ["BTCUSDT"], true))],
    ])("slows down when a read was %s for asking too often, and recovers", async (_name, refusal) => {
        fetchOrders.mockImplementationOnce(refusal).mockImplementationOnce(refusal);

        expect(await pollAt(0)).toBe(1);
        expect(await pollAt(2 * POLL_INTERVAL_MS - 1)).toBe(1);
        expect(await pollAt(2 * POLL_INTERVAL_MS)).toBe(2);
        expect(await pollAt(6 * POLL_INTERVAL_MS - 1)).toBe(2);
        expect(await pollAt(6 * POLL_INTERVAL_MS)).toBe(3);
        // The third answered: back to the usual pace.
        expect(await pollAt(7 * POLL_INTERVAL_MS)).toBe(4);
    });

    it("never waits longer than the upper bound", async () => {
        fetchOrders.mockRejectedValue(new Error("429"));
        let at = 0;
        for (let i = 0; i < 8; i++) await pollAt((at += POLL_INTERVAL_MAX_MS));
        expect(fetchOrders).toHaveBeenCalledTimes(8);
    });

    it("keeps the usual pace after any other failure", async () => {
        fetchOrders.mockRejectedValue(new Error("Bitunix API error code: 100061 - other"));

        expect(await pollAt(0)).toBe(1);
        expect(await pollAt(POLL_INTERVAL_MS)).toBe(2);
    });

    it("dates the shown data by the last complete read, and forgets it with the account", async () => {
        expect(tpSlState.dataAt).toBeNull();
        await pollAt(0);
        fetchOrders.mockRejectedValue(new Error("down"));
        await pollAt(5_000);

        expect(tpSlState.dataAt).toBe(START);
        tpSlState.reset();
        expect(tpSlState.dataAt).toBeNull();
    });
});

describe("tpSlState — a push that arrives during a read (BUG-1060)", () => {
    const leg = (triggerPrice: string) => ({
        orderId: "1-sl",
        id: "1",
        sourceOrderId: "1",
        symbol: "BTCUSDT",
        planType: "LOSS",
        triggerPrice,
    });
    const push = (slPrice: string) =>
        tpSlState.updateFromWs({ orderId: "1", symbol: "BTCUSDT", status: "NEW", slPrice });

    /** A read that answers when told to. */
    async function runningRead() {
        let answer = (_rows: unknown[]) => {};
        let fail = (_error: unknown) => {};
        fetchOrders.mockImplementation(
            () => new Promise((resolve, reject) => ((answer = resolve), (fail = reject))),
        );
        const done = tpSlState.ensureFresh(START, true);
        await Promise.resolve();
        return { done, answer: (rows: unknown[]) => answer(rows), fail: (e: unknown) => fail(e) };
    }

    const stops = () => tpSlState.orders.map((o) => String(o.triggerPrice));

    it("keeps the pushed stop when the older read answers", async () => {
        const read = await runningRead();
        push("61000");
        read.answer([leg("60000")]);
        await read.done;

        expect(stops()).toEqual(["61000"]);
    });

    it("keeps it over a partial read as well", async () => {
        const read = await runningRead();
        push("61000");
        read.fail(new TpSlPartialReadError([leg("60000")] as never, ["ETHUSDT"]));
        await read.done;

        expect(stops()).toEqual(["61000"]);
    });

    it("does not lay an earlier push over a later read", async () => {
        const first = await runningRead();
        push("61000");
        first.answer([leg("60000")]);
        await first.done;

        const second = await runningRead();
        second.answer([leg("62000")]);
        await second.done;

        expect(stops()).toEqual(["62000"]);
    });
});
