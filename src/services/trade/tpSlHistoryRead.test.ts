/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, expect, it, vi } from "vitest";
import { HISTORY_MAX_PAGES, readTpSlHistory, type HistoryPageReader } from "./tpSlHistoryRead";

const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: String(from + i) }));
const answering = (...answers: Record<string, unknown>[]) =>
    vi.fn<HistoryPageReader>(async () => answers.shift() ?? { total: 0, orderList: [] });

describe("readTpSlHistory (BUG-1017)", () => {
    it("reads the rows the venue sends in orderList", async () => {
        const read = answering({ total: 2, orderList: rows(2) });
        expect(await readTpSlHistory("BTCUSDT", read)).toEqual({ rows: rows(2), complete: true });
        expect(read.mock.calls[0][0]).toEqual({ symbol: "BTCUSDT", limit: "100" });
    });

    it("reads further pages until the total is there", async () => {
        const read = answering({ total: "150", orderList: rows(100) }, { total: "150", orderList: rows(50, 100) });
        const result = await readTpSlHistory("BTCUSDT", read);
        expect(result.complete).toBe(true);
        expect(result.rows).toHaveLength(150);
        expect(read.mock.calls[1][0]).toEqual({ symbol: "BTCUSDT", limit: "100", skip: "100" });
    });

    it("takes an empty list with a total of 0 for no plans", async () => {
        expect(await readTpSlHistory("BTCUSDT", answering({ total: 0, orderList: [] }))).toEqual({
            rows: [],
            complete: true,
        });
    });

    it.each<[string, Record<string, unknown>]>([
        ["the pending list's shape", { rows: rows(1) }],
        ["an empty object", {}],
    ])("fails on %s", async (_name, answer) => {
        const result = await readTpSlHistory("BTCUSDT", answering(answer));
        expect(result).toMatchObject({ rows: [], complete: false, error: expect.any(String) });
    });

    it("hands on the venue's error", async () => {
        const result = await readTpSlHistory("BTCUSDT", answering({ error: "Bitunix API error code: 2 - x" }));
        expect(result.error).toBe("Bitunix API error code: 2 - x");
    });

    it.each<[string, Record<string, unknown>[], number]>([
        ["fewer rows than the total", [{ total: 3, orderList: rows(2) }, { total: 3, orderList: [] }], 2],
        ["an empty list with a total", [{ total: 3, orderList: [] }], 0],
        ["no total", [{ orderList: rows(2) }], 2],
        ["a later page failing", [{ total: 101, orderList: rows(100) }, { error: "timeout" }], 100],
    ])("reports %s as incomplete and keeps what was read", async (_name, answers, count) => {
        const result = await readTpSlHistory("BTCUSDT", answering(...answers));
        expect(result.complete).toBe(false);
        expect(result.error).toBeUndefined();
        expect(result.rows).toHaveLength(count);
    });

    it("stops after the page limit and says so", async () => {
        const read = vi.fn<HistoryPageReader>(async () => ({ total: 100000, orderList: rows(100) }));
        const result = await readTpSlHistory("BTCUSDT", read);
        expect(result.complete).toBe(false);
        expect(read).toHaveBeenCalledTimes(HISTORY_MAX_PAGES);
    });
});
