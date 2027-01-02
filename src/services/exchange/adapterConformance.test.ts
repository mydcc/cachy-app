import { migrateAccounts } from "../../stores/settings/accounts";
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from "vitest";
import { logger } from "../logger";
import { exchangeAdapters } from "./registry";
import { adapterTestHarnesses } from "./adapterConformance.harness";
import { capabilitiesOf } from "../exchangeCapabilities";
import { accountState } from "../../stores/account.svelte";
import { settingsState } from "../../stores/settings.svelte";
import { marketState } from "../../stores/market.svelte";
import { toastService } from "../toastService.svelte";
import { paperState } from "../../stores/paperTrading.svelte";
import { MAX_WS_FRAME_BYTES } from "../wsFrameGuard";
import fs from "fs";
import path from "path";

let wsInstances: MockWebSocket[] = [];

class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    url: string;
    readyState = MockWebSocket.OPEN;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;

    constructor(url: string) {
        this.url = url;
        wsInstances.push(this);
    }
    send = vi.fn();
    close = vi.fn(() => {
        this.readyState = MockWebSocket.CLOSED;
        if (this.onclose) this.onclose();
    });
}

/**
 * The entry price each venue's position push names. Bitunix documents none
 * (docs/bitunix-api/08_websocket.md): unknown until a read states it (BUG-1037).
 */
const PUSHED_ENTRY_PRICE: Record<string, string> = { bitunix: "0", bitget: "50000" };

describe("FEAT-0018: Exchange Adapter Conformance Suite", () => {
    beforeEach(() => {
        wsInstances = [];
        vi.stubGlobal('WebSocket', MockWebSocket);
        vi.useFakeTimers();

        accountState.reset();

        settingsState.entitlement = {
            capabilities: { marketData: true }
        } as unknown as typeof settingsState.entitlement;
        settingsState.accounts = migrateAccounts({ apiKeys: {
            bitunix: { key: "k", secret: "s" },
            bitget: { key: "k", secret: "s", passphrase: "p" }
        } }).accounts;
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    const injectWsMessageString = (payload: string) => {
        wsInstances.forEach(ws => {
            if (ws.onmessage) {
                ws.onmessage({ data: payload });
            }
        });
    };

    const loadFixture = (adapterId: string, fixtureName: string): string => {
        const fixturePath = path.join(__dirname, '__fixtures__', adapterId, `${fixtureName}.json`);
        return fs.readFileSync(fixturePath, 'utf8');
    };

    exchangeAdapters.forEach((adapter) => {
        describe(`Adapter: ${adapter.id}`, () => {
            beforeEach(async () => {
                settingsState.apiProvider = adapter.id;

                // Drive the transport exclusively through the harness — no
                // adapter-specific branching, so a new adapter only adds a
                // harness entry plus fixtures (FEAT-0018 AC).
                const harness = adapterTestHarnesses[adapter.id];
                harness.connect(true);

                await vi.advanceTimersByTimeAsync(100);

                // Trigger onopen for all sockets
                wsInstances.forEach(ws => {
                    if (ws.onopen) ws.onopen();
                });

                // Feed the login-success frame the adapter expects (no-op for
                // adapters that log in autonomously).
                harness.simulateLogin(injectWsMessageString);
            });

            it("should preserve 19-digit order IDs unrounded", async () => {
                const LARGE_ID = "1234567890123456789";
                
                const payload = loadFixture(adapter.id, 'order');
                injectWsMessageString(payload);

                expect(accountState.openOrders).toHaveLength(1);
                // Assert that the parsed order ID matches the exact string without JS number truncation
                expect(accountState.openOrders[0].orderId).toBe(LARGE_ID);
                
                // Assert other mapped fields based on the fixture contents
                expect(accountState.openOrders[0].side).toBe("buy");
                expect(accountState.openOrders[0].type).toBe("limit");
                expect(accountState.openOrders[0].status.toLowerCase()).toBe("new");
                expect(accountState.openOrders[0].amount.toString()).toMatch(/^(1|0\.012)$/);
                expect(accountState.openOrders[0].filled.toString()).toBe("0");
            });

            it("should normalise positions correctly and protect against missing qty (BUG-0001)", async () => {
                const positionPayload = loadFixture(adapter.id, 'position');
                injectWsMessageString(positionPayload);

                expect(accountState.positions).toHaveLength(1);
                expect(accountState.positions[0].size.toString()).toBe("1.5");

                const positionUpdatePayload = loadFixture(adapter.id, 'position_update');
                injectWsMessageString(positionUpdatePayload);

                // BUG-0001 Protection: The missing quantity field in the update should NOT clear the position size to 0
                expect(accountState.positions).toHaveLength(1);
                expect(accountState.positions[0].size.toString()).toBe("1.5");
                expect(accountState.positions[0].unrealizedPnl.toString()).toBe("150");
                
                // Assert full normalization
                expect(accountState.positions[0].side).toBe("long");
                expect(accountState.positions[0].leverage.toString()).toBe("10");
                expect(accountState.positions[0].marginMode).toMatch(/^(cross|crossed)$/);
                expect(accountState.positions[0].entryPrice.toString()).toBe(PUSHED_ENTRY_PRICE[adapter.id]);
            });

            it("should preserve precision for small prices", async () => {
                const payload = loadFixture(adapter.id, 'order_small_price');
                injectWsMessageString(payload);

                expect(accountState.openOrders).toHaveLength(1);
                expect(accountState.openOrders[0].price.toFixed()).toBe("0.00000000123456789");
            });

            it("should deduplicate WebSocket updates", async () => {
                const payload = loadFixture(adapter.id, 'order');
                injectWsMessageString(payload);
                injectWsMessageString(payload); // Duplicate message

                expect(accountState.openOrders).toHaveLength(1);
            });

            it("should resubscribe to channels on reconnect", async () => {
                const harness = adapterTestHarnesses[adapter.id];

                // Hold a public subscription so there is something to replay.
                //
                // BUG-0598: this assertion used to be `expect(newSocket.send)
                // .toHaveBeenCalled()`, which on the Bitget adapter was satisfied
                // by the login request that `onopen` sent before any replay could
                // happen. The reconnect path was never actually exercised. Now
                // the assertion names the frame it means: a subscribe for the
                // channel that is being held.
                adapter.marketData.subscribe("BTCUSDT", "ticker");
                expect(harness.getSubscriptionCount()).toBeGreaterThan(0);

                const initialSocket = harness.getPublicSocket()!;
                const socketsBefore = wsInstances.length;

                // Trigger a socket close
                initialSocket.close();

                // Fast-forward past the reconnect backoff (harness-owned constant)
                await vi.advanceTimersByTimeAsync(harness.reconnectBackoffMs);

                // Whatever the adapter opened on reconnect, the held channel has
                // to be re-requested on it. Scanned across the new sockets rather
                // than one named socket, because the two adapters put public
                // channels on different ones and the suite must not branch.
                // The replay is driven from `onopen`, so that has to fire first.
                wsInstances.slice(socketsBefore).forEach((ws) => {
                    if (ws.onopen) ws.onopen();
                });

                // Let any rate-limited send queue drain before looking at the wire.
                // The two adapters use different subscribe vocabularies on purpose
                // (`channelVocabulary.test.ts` owns that), so the assertion names
                // the held symbol rather than a field name.
                await vi.advanceTimersByTimeAsync(1000);

                const replayed = wsInstances
                    .slice(socketsBefore)
                    .flatMap((ws) => ws.send.mock.calls)
                    .map((call) => {
                        try { return JSON.parse(String(call[0])); } catch { return null; }
                    })
                    .filter((frame) => frame !== null && (frame as { op?: string }).op === "subscribe");

                expect(replayed.length).toBeGreaterThan(0);
                expect(
                    replayed.some((frame) => JSON.stringify(frame).includes("BTCUSDT")),
                ).toBe(true);
            });

            it("should clear held subscriptions when connection is destroyed", () => {
                const harness = adapterTestHarnesses[adapter.id];
                adapter.marketData.subscribe("BTCUSDT", "ticker");
                expect(harness.getSubscriptionCount()).toBeGreaterThan(0);

                adapter.connection.destroy();

                expect(harness.getSubscriptionCount()).toBe(0);
            });

            // ADR-0040: what the socket delivers is the only evidence of a
            // connection, on every venue.
            describe("stream liveness", () => {
                const harness = () => adapterTestHarnesses[adapter.id];
                const publicSocket = () =>
                    harness().getPublicSocket() as unknown as MockWebSocket;
                const deliver = () =>
                    publicSocket().onmessage?.({ data: loadFixture(adapter.id, "order") });

                it("says connected only while the market socket delivers", async () => {
                    deliver();
                    expect(marketState.connectionStatus).toBe("connected");

                    await vi.advanceTimersByTimeAsync(2000);
                    expect(marketState.connectionStatus).toBe("reconnecting");

                    await vi.advanceTimersByTimeAsync(4000);
                    expect(marketState.connectionStatus).toBe("disconnected");
                });

                it("replaces a silent market socket by itself", async () => {
                    deliver();
                    const first = publicSocket();

                    await vi.advanceTimersByTimeAsync(3500);

                    expect(first.close).toHaveBeenCalled();
                    expect(publicSocket()).toBeTruthy();
                    expect(publicSocket()).not.toBe(first);
                });

                it("does not take a dropped oversized frame for data", async () => {
                    deliver();
                    await vi.advanceTimersByTimeAsync(1000);
                    publicSocket().onmessage?.({ data: "x".repeat(MAX_WS_FRAME_BYTES + 1) });
                    await vi.advanceTimersByTimeAsync(1000);

                    expect(marketState.connectionStatus).toBe("reconnecting");
                });

                const privateSocket = () => {
                    const socket = harness().openPrivateStream() as unknown as MockWebSocket;
                    socket.onopen?.();
                    return socket;
                };

                it("reports and replaces a silent private socket", async () => {
                    const socket = privateSocket();
                    socket.onmessage?.({ data: harness().acceptedLoginFrame });
                    socket.onmessage?.({ data: "pong" });
                    expect(marketState.accountStreamStatus).toBe("connected");

                    await vi.advanceTimersByTimeAsync(3500);
                    expect(marketState.accountStreamStatus).toBe("reconnecting");

                    await vi.advanceTimersByTimeAsync(1000);
                    expect(socket.close).toHaveBeenCalled();
                });

                it("does not call a private socket connected before the login", async () => {
                    adapter.connection.destroy();
                    harness().connect(true);
                    const socket = privateSocket();
                    socket.onmessage?.({ data: "pong" });
                    expect(marketState.accountStreamStatus).not.toBe("connected");

                    await vi.advanceTimersByTimeAsync(6500);
                    expect(socket.close).toHaveBeenCalled();
                });

                /** The next market socket, as soon as the supervisor opens one. */
                const nextSocket = async (previous?: MockWebSocket) => {
                    for (let t = 0; t < 60_000; t += 250) {
                        const socket = publicSocket();
                        if (socket && socket !== previous) return socket;
                        await vi.advanceTimersByTimeAsync(250);
                    }
                    throw new Error("no new market socket within 60 s");
                };

                it("retries a failing venue every second, then every 5 s", async () => {
                    vi.spyOn(Math, "random").mockReturnValue(0.5);
                    const opens: number[] = [];
                    let socket: MockWebSocket | undefined;
                    for (let i = 0; i < 35; i++) {
                        socket = await nextSocket(socket);
                        opens.push(Date.now());
                        socket.onclose?.({ code: 1006, reason: "" });
                    }

                    expect(opens[20] - opens[19]).toBeLessThanOrEqual(1250);
                    expect(opens[34] - opens[33]).toBeGreaterThanOrEqual(5000);
                    expect(opens[34] - opens[33]).toBeLessThanOrEqual(5250);
                });

                it("pauses 30 s when the venue keeps dropping fresh connections", async () => {
                    vi.spyOn(Math, "random").mockReturnValue(0.5);
                    let socket: MockWebSocket | undefined;
                    for (let i = 0; i < 5; i++) {
                        socket = await nextSocket(socket);
                        socket.onopen?.();
                        deliver();
                        socket.onclose?.({ code: 1008, reason: "" });
                    }
                    const dropped = Date.now();
                    // A new subscription waits for the scheduled socket.
                    const sockets = wsInstances.length;
                    harness().subscribeNew();
                    expect(wsInstances).toHaveLength(sockets);
                    const next = await nextSocket(socket);

                    expect(Date.now() - dropped).toBeGreaterThanOrEqual(30_000);
                    next.onopen?.();
                    expect(
                        next.send.mock.calls.some(([frame]) => String(frame).includes("ETHUSDT")),
                    ).toBe(true);
                });

                it("says so once when the venue rejects the key, and stops trying", async () => {
                    const toast = vi.spyOn(toastService, "error");
                    const socket = privateSocket();
                    socket.onmessage?.({ data: harness().rejectedLoginFrame });
                    expect(marketState.accountStreamStatus).toBe("disconnected");

                    const sockets = wsInstances.length;
                    // Long enough for a supervisor still running to replace it.
                    await vi.advanceTimersByTimeAsync(8000);
                    wsInstances.slice(sockets).forEach((ws) => ws.onopen?.());
                    // Market data is kept alive; no private socket comes back.
                    expect(
                        wsInstances.slice(sockets).filter((ws) => ws.send.mock.calls.some(
                            ([frame]) => String(frame).includes("login"),
                        )),
                    ).toHaveLength(0);

                    privateSocket().onmessage?.({ data: harness().rejectedLoginFrame });
                    // The logger raises toasts of its own; this one stays 10 s.
                    expect(toast.mock.calls.filter(([, ms]) => ms === 10_000)).toHaveLength(1);
                    toast.mockRestore();
                });

                it("names the key it sent, not the one configured by now", async () => {
                    const toast = vi.spyOn(toastService, "error");
                    const useKey = (key: string) => {
                        settingsState.accounts = migrateAccounts({ apiKeys: {
                            bitunix: { key, secret: "s" },
                            bitget: { key, secret: "s", passphrase: "p" },
                        } }).accounts;
                    };
                    useKey(`${adapter.id}-sent`);
                    adapter.connection.destroy();
                    harness().connect(true);
                    const socket = privateSocket();
                    useKey(`${adapter.id}-later`);
                    socket.onmessage?.({ data: harness().rejectedLoginFrame });
                    privateSocket().onmessage?.({ data: harness().rejectedLoginFrame });

                    expect(toast.mock.calls.filter(([, ms]) => ms === 10_000)).toHaveLength(2);
                    toast.mockRestore();
                });

                it("reports a rejected key in paper mode too", async () => {
                    const toast = vi.spyOn(toastService, "error");
                    settingsState.accounts = migrateAccounts({ apiKeys: {
                        bitunix: { key: `${adapter.id}-paper`, secret: "s" },
                        bitget: { key: `${adapter.id}-paper`, secret: "s", passphrase: "p" },
                    } }).accounts;
                    adapter.connection.destroy();
                    paperState.setEnabled(true);
                    try {
                        harness().connect(true);
                        privateSocket().onmessage?.({ data: harness().rejectedLoginFrame });

                        expect(toast.mock.calls.filter(([, ms]) => ms === 10_000)).toHaveLength(1);
                    } finally {
                        paperState.setEnabled(false);
                        toast.mockRestore();
                    }
                });

                it("books account data only from the logged-in private socket", () => {
                    const order = loadFixture(adapter.id, "order");
                    const position = loadFixture(adapter.id, "position");
                    adapter.connection.destroy();
                    accountState.reset();
                    harness().connect(true);
                    const socket = privateSocket();
                    const market = publicSocket();
                    market.onopen?.();

                    for (const ws of [market, socket]) {
                        ws.onmessage?.({ data: order });
                        ws.onmessage?.({ data: position });
                    }
                    expect(accountState.openOrders).toHaveLength(0);
                    expect(accountState.positions).toHaveLength(0);

                    socket.onmessage?.({ data: harness().acceptedLoginFrame });
                    market.onmessage?.({ data: order });
                    market.onmessage?.({ data: position });
                    expect(accountState.openOrders).toHaveLength(0);
                    expect(accountState.positions).toHaveLength(0);

                    socket.onmessage?.({ data: order });
                    socket.onmessage?.({ data: position });
                    expect(accountState.openOrders).toHaveLength(1);
                    expect(accountState.positions).toHaveLength(1);
                });

                // A socket says nothing about what happened while it was
                // away, so every venue reads the account again.
                it("re-reads the whole account after every accepted private login", () => {
                    const sync = vi.fn();
                    accountState.registerSyncCallback(sync);
                    onTestFinished(() => accountState.registerSyncCallback(null));
                    const login = () => {
                        adapter.connection.destroy();
                        harness().connect(true);
                        const socket = privateSocket();
                        socket.onopen?.();
                        sync.mockClear();
                        socket.onmessage?.({ data: harness().acceptedLoginFrame });
                        socket.onmessage?.({ data: harness().acceptedLoginFrame });
                        return sync.mock.calls.slice();
                    };

                    expect(login()).toEqual([["all"]]);
                    expect(login()).toEqual([["all"]]);
                });

                it("warns about dropped account data again on the next connection", () => {
                    const warn = vi.spyOn(logger, "warn");
                    onTestFinished(() => warn.mockRestore());
                    const order = loadFixture(adapter.id, "order");
                    const drop = () => {
                        adapter.connection.destroy();
                        harness().connect(true);
                        const socket = privateSocket();
                        socket.onmessage?.({ data: order });
                        socket.onmessage?.({ data: order });
                    };

                    drop();
                    drop();

                    const dropped = warn.mock.calls.filter(([, text]) =>
                        String(text).includes("without a confirmed login"),
                    );
                    expect(dropped).toHaveLength(2);
                });

                it("ignores a login answer on the market socket", async () => {
                    deliver();
                    const socket = publicSocket();
                    // Left over from earlier cases: the store outlives them.
                    marketState.accountStreamStatus = null;
                    socket.onmessage?.({ data: harness().rejectedLoginFrame });

                    expect(socket.close).not.toHaveBeenCalled();
                    expect(marketState.accountStreamStatus).toBeNull();
                });

                it("watches the stream again after destroy and connect", async () => {
                    adapter.connection.destroy();
                    harness().connect(true);
                    await vi.advanceTimersByTimeAsync(100);
                    const socket = publicSocket();
                    socket.onopen?.();
                    deliver();
                    expect(marketState.connectionStatus).toBe("connected");

                    await vi.advanceTimersByTimeAsync(3500);

                    expect(publicSocket()).not.toBe(socket);
                });
            });

            // The venue services are singletons: a supervisor left running
            // would keep the timer of the previous test's fake clock.
            afterEach(() => {
                adapter.connection.destroy();
            });
        });
    });
});

/*
 * BUG-0503 — the standalone TP/SL answer is declared twice: `supports.tpSl`
 * on the adapter (the TP/SL verbs are refused on it) and `tpSlStandalone` in
 * the capability table (the gate and the placement retry read it). If the
 * two ever disagreed, the gate would defer to a follow-up request the
 * adapter refuses, or refuse an entry the venue could protect.
 *
 * Looped over the registry, not spelled out per venue: a third venue joins
 * `exchangeAdapters`, so it is pinned here the moment it exists rather than
 * the moment someone remembers this test.
 */
describe("BUG-0503: standalone TP/SL agreement on every adapter", () => {
    it.each(exchangeAdapters.map((adapter) => adapter.id))(
        "%s answers standalone TP/SL the same way twice",
        (id) => {
            const adapter = exchangeAdapters.find((candidate) => candidate.id === id);
            expect(adapter?.supports.tpSl).toBe(capabilitiesOf(id).tpSlStandalone);
        },
    );
});
