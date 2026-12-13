/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const appFetch = vi.hoisted(() => vi.fn());
vi.mock("../../lib/appAuth", () => ({ appFetch }));

import { createPairMetaLoader, type PairMetaSink } from "./pairMeta";

const BITUNIX_ROW = {
    code: 0,
    data: [
        {
            symbol: "BTCUSDT",
            basePrecision: 8,
            quotePrecision: 2,
            minLeverage: 1,
            maxLeverage: 100,
            defaultLeverage: 10,
            symbolStatus: "OPEN",
            isApiSupported: true,
        },
    ],
};

const BITGET_ROWS = {
    code: "00000",
    data: [
        {
            symbol: "BTCUSDT",
            volumePlace: "3",
            pricePlace: "1",
            minTradeNum: "0.001",
            minLever: "1",
            maxLever: "75",
            // V2 says "normal"; the gate and the panel speak Bitunix.
            symbolStatus: "normal",
        },
    ],
};

function jsonResponse(body: unknown, ok = true) {
    return Promise.resolve({
        ok,
        json: () => Promise.resolve(body),
    } as Response);
}

function makeSink(overrides: Partial<PairMetaSink> = {}) {
    const sink = {
        shouldFetchMeta: vi.fn(() => true),
        noteMetaFetch: vi.fn(),
        setSymbolMeta: vi.fn(),
        isActiveVenue: vi.fn(() => true),
        ...overrides,
    };
    return sink;
}

/** A response object the test can resolve later, for ordering a race. */
function deferredResponse(body: unknown) {
    let resolve!: (value: Response) => void;
    const response = new Promise<Response>((r) => {
        resolve = r;
    });
    return {
        respond: () =>
            resolve({
                ok: true,
                json: () => Promise.resolve(body),
            } as Response),
        response,
    };
}

describe("createPairMetaLoader", () => {
    beforeEach(() => appFetch.mockReset());

    it("loads the Bitunix pair row and publishes it under the normalised key", async () => {
        appFetch.mockImplementation(() => jsonResponse(BITUNIX_ROW));
        const sink = makeSink();

        await createPairMetaLoader(sink).fetchTradingPairInfo("btcusdt", "bitunix");

        expect(appFetch.mock.calls[0]?.[0]).toContain("/api/trading-pairs");
        expect(sink.setSymbolMeta).toHaveBeenCalledWith(
            "BTCUSDT",
            expect.objectContaining({ venue: "bitunix", basePrecision: 8, maxLeverage: 100 }),
        );
        expect(sink.noteMetaFetch).toHaveBeenCalledWith("BTCUSDT", true, "bitunix");
    });

    it("maps Bitget V2 'normal' onto the Bitunix vocabulary", async () => {
        appFetch.mockImplementation(() => jsonResponse(BITGET_ROWS));
        const sink = makeSink();

        await createPairMetaLoader(sink).fetchTradingPairInfo("BTCUSDT_UMCBL", "bitget");

        expect(appFetch.mock.calls[0]?.[0]).toContain("/api/bitget/contracts");
        expect(sink.setSymbolMeta).toHaveBeenCalledWith(
            "BTCUSDT",
            expect.objectContaining({
                venue: "bitget",
                symbolStatus: "OPEN",
                quotePrecision: 1,
                maxLeverage: 75,
            }),
        );
    });

    // BUG-0961 — one cache key, two venues: the venue switch must reach the
    // venue and overwrite the previous precision. Whether the read is due is
    // the store's decision (see market.test.ts); this pins that the loader
    // carries the venue through to the entry it writes.
    it("loads the same contract again for the other venue and writes its precision", async () => {
        const sink = makeSink();
        const loader = createPairMetaLoader(sink);

        appFetch.mockImplementation(() => jsonResponse(BITUNIX_ROW));
        await loader.fetchTradingPairInfo("BTCUSDT", "bitunix");
        appFetch.mockImplementation(() => jsonResponse(BITGET_ROWS));
        await loader.fetchTradingPairInfo("BTCUSDT", "bitget");

        expect(appFetch).toHaveBeenCalledTimes(2);
        expect(appFetch.mock.calls[1]?.[0]).toContain("/api/bitget/contracts");
        expect(sink.setSymbolMeta).toHaveBeenLastCalledWith(
            "BTCUSDT",
            expect.objectContaining({ venue: "bitget", quotePrecision: 1 }),
        );
    });

    // The one piece of mutable state this module owns: concurrent callers for
    // the same symbol share a request instead of each hitting the venue.
    it("coalesces concurrent loads of the same symbol into one request", async () => {
        appFetch.mockImplementation(() => jsonResponse(BITUNIX_ROW));
        const sink = makeSink();
        const loader = createPairMetaLoader(sink);

        await Promise.all([
            loader.fetchTradingPairInfo("BTCUSDT", "bitunix"),
            loader.fetchTradingPairInfo("BTCUSDT", "bitunix"),
            loader.fetchTradingPairInfo("BTCUSDT", "bitunix"),
        ]);

        expect(appFetch).toHaveBeenCalledTimes(1);
        expect(sink.setSymbolMeta).toHaveBeenCalledTimes(1);
    });

    it("keeps symbols independent of each other", async () => {
        appFetch.mockImplementation(() => jsonResponse(BITUNIX_ROW));
        const sink = makeSink();
        const loader = createPairMetaLoader(sink);

        await Promise.all([
            loader.fetchTradingPairInfo("BTCUSDT", "bitunix"),
            loader.fetchTradingPairInfo("ETHUSDT", "bitunix"),
        ]);

        expect(appFetch).toHaveBeenCalledTimes(2);
    });

    // The coalescing key is per venue (BUG-0961): sharing a flight across a
    // provider switch would let the old venue's answer stand in for the new
    // one's, and the store would not mark the new venue as read.
    it("does not merge an in-flight load for the other venue", async () => {
        const sink = makeSink();
        const loader = createPairMetaLoader(sink);
        appFetch.mockImplementation((url: string) =>
            String(url).includes("/api/bitget/")
                ? jsonResponse(BITGET_ROWS)
                : jsonResponse(BITUNIX_ROW),
        );

        await Promise.all([
            loader.fetchTradingPairInfo("BTCUSDT", "bitunix"),
            loader.fetchTradingPairInfo("BTCUSDT", "bitget"),
        ]);

        expect(appFetch).toHaveBeenCalledTimes(2);
        expect(sink.noteMetaFetch).toHaveBeenCalledWith("BTCUSDT", true, "bitget");
        expect(sink.setSymbolMeta).toHaveBeenCalledWith(
            "BTCUSDT",
            expect.objectContaining({ venue: "bitget", quotePrecision: 1 }),
        );
    });

    // BUG-0961 — a response the switch overtook answers a question nobody asks
    // any more. Writing it would replace the new venue's precision with the
    // old one's; nothing is recorded, so the next gate read is due.
    it("drops a response for a venue that is no longer active", async () => {
        const sink = makeSink();
        let active: "bitunix" | "bitget" = "bitunix";
        sink.isActiveVenue = vi.fn((venue: "bitunix" | "bitget") => venue === active);
        const pending = deferredResponse(BITUNIX_ROW);
        appFetch.mockImplementation(() => pending.response);

        const flight = createPairMetaLoader(sink).fetchTradingPairInfo("BTCUSDT", "bitunix");
        active = "bitget";
        pending.respond();
        await flight;

        expect(sink.setSymbolMeta).not.toHaveBeenCalled();
        expect(sink.noteMetaFetch).not.toHaveBeenCalled();
    });

    // The row is matched by contract, not by position: a proxy that answers
    // with another pair must not cache its precision under this key.
    it("ignores a Bitunix response that names another contract", async () => {
        appFetch.mockImplementation(() =>
            jsonResponse({
                ...BITUNIX_ROW,
                data: [{ ...BITUNIX_ROW.data[0], symbol: "ETHUSDT" }],
            }),
        );
        const sink = makeSink();

        await createPairMetaLoader(sink).fetchTradingPairInfo("BTCUSDT", "bitunix");

        expect(sink.setSymbolMeta).not.toHaveBeenCalled();
        expect(sink.noteMetaFetch).toHaveBeenCalledWith("BTCUSDT", false, "bitunix");
    });

    it("does not request a symbol the market store is still cooling down on", async () => {
        appFetch.mockImplementation(() => jsonResponse(BITUNIX_ROW));
        const sink = makeSink({ shouldFetchMeta: vi.fn(() => false) });

        await createPairMetaLoader(sink).fetchTradingPairInfo("BTCUSDT", "bitunix");

        expect(appFetch).not.toHaveBeenCalled();
        expect(sink.setSymbolMeta).not.toHaveBeenCalled();
    });

    // Every miss path records the attempt instead of writing a stub: a failed
    // fetch must retry after the cooldown, never read as "no precision".
    it("records a failed attempt and writes nothing when the venue says no", async () => {
        appFetch.mockImplementation(() => jsonResponse({}, false));
        const sink = makeSink();

        await createPairMetaLoader(sink).fetchTradingPairInfo("BTCUSDT", "bitunix");

        expect(sink.noteMetaFetch).toHaveBeenCalledWith("BTCUSDT", false, "bitunix");
        expect(sink.setSymbolMeta).not.toHaveBeenCalled();
    });

    it("records a failed attempt when the body does not validate", async () => {
        appFetch.mockImplementation(() => jsonResponse({ code: 0, data: "nope" }));
        const sink = makeSink();

        await createPairMetaLoader(sink).fetchTradingPairInfo("BTCUSDT", "bitunix");

        expect(sink.noteMetaFetch).toHaveBeenCalledWith("BTCUSDT", false, "bitunix");
        expect(sink.setSymbolMeta).not.toHaveBeenCalled();
    });

    // A transport that throws and one that answers "no" take different arms
    // of the same try, so both are worth pinning. The throw is raised by the
    // response's `ok` getter rather than by the mock itself: Vitest attributes
    // an error thrown inside a `vi.fn` implementation to the test even when
    // the code under test catches it.
    const throwingFetch = () =>
        Promise.resolve({
            get ok(): boolean {
                throw new Error("offline");
            },
            json: () => Promise.resolve({}),
        } as unknown as Response);

    it("records a failed attempt when the transport throws", async () => {
        appFetch.mockImplementation(throwingFetch);
        const sink = makeSink();

        await createPairMetaLoader(sink).fetchTradingPairInfo("BTCUSDT", "bitunix");

        expect(sink.noteMetaFetch).toHaveBeenCalledWith("BTCUSDT", false, "bitunix");
        expect(sink.setSymbolMeta).not.toHaveBeenCalled();
    });

    // A failed flight that stayed in the map would block every retry until
    // the process restarts.
    it("releases the in-flight entry after a failure so a later call retries", async () => {
        appFetch.mockImplementation(throwingFetch);
        const sink = makeSink();
        const loader = createPairMetaLoader(sink);

        await loader.fetchTradingPairInfo("BTCUSDT", "bitunix");
        appFetch.mockImplementation(() => jsonResponse(BITUNIX_ROW));
        await loader.fetchTradingPairInfo("BTCUSDT", "bitunix");

        expect(appFetch).toHaveBeenCalledTimes(2);
        expect(sink.setSymbolMeta).toHaveBeenCalledTimes(1);
    });
});
