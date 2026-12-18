// @vitest-environment happy-dom
/*
 * FEAT-0967 — the Bitunix shadow owner reads and records; it writes nothing
 * the trader sees or the gate checks.
 *
 * Named `.component.test.ts` for the browser build of Svelte: the owner's
 * effects do not run under the server entry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { flushSync } from "svelte";

const signedFetch = vi.hoisted(() => vi.fn());
vi.mock("../utils/exchange/browserSigning", () => ({ exchangeSignedFetch: signedFetch }));
vi.mock("../services/logger", () => ({ logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { bitunixAccountShadow, SHADOW_RECONCILE_MS } from "./bitunixAccountShadow.svelte";
import { accountEpoch } from "../services/accountEpoch.svelte";
import { accountState } from "./account.svelte";
import { settingsState } from "./settings.svelte";
import { paperState } from "./paperTrading.svelte";
import { orderGate, OrderRefusedError, type OrderIntent } from "../services/orderGate";
import type { NormalizedOrder, NormalizedPosition } from "../types/exchange";
import type { ShadowReport } from "../services/accountSync/shadowLog";

const VENUE_POSITION = {
    positionId: "p1",
    symbol: "BTCUSDT",
    side: "LONG",
    size: "0.5",
    entryPrice: "50000",
    leverage: "10",
    liquidationPrice: "45000",
    marginMode: "CROSS",
};

const VENUE_ORDER = {
    id: "o1",
    orderId: "o1",
    symbol: "BTCUSDT",
    type: "LIMIT",
    side: "BUY",
    price: "49000",
    amount: "0.1",
    filled: "0",
    status: "NEW",
    time: 1,
    fee: "0",
    realizedPNL: "0",
    reduceOnly: true,
    slPrice: "48000",
};

let venuePositions: unknown[] = [];
let venueOrders: unknown[] = [];

function respond(body: unknown) {
    return { ok: true, json: async () => body };
}

function saveKeys(key = "k", secret = "s") {
    const account = settingsState.accounts.find((a) => a.exchange === "bitunix")!;
    account.keys.key = key;
    account.keys.secret = secret;
    settingsState.activeAccountId = account.id;
}

async function settle(ms: number) {
    flushSync();
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
}

function shadowConsole() {
    return (globalThis as { cachyAccountSyncShadow?: { report(): ShadowReport; records(): { wouldRefuse: unknown[] } } })
        .cachyAccountSyncShadow;
}

let stop: () => void;
let gapListener: ((phase: "teardown" | "aborted" | "resume") => void) | null = null;
const onGap = (fn: (phase: "teardown" | "aborted" | "resume") => void) => {
    gapListener = fn;
    return () => {
        gapListener = null;
    };
};

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    venuePositions = [];
    venueOrders = [];
    signedFetch.mockReset();
    signedFetch.mockImplementation(async ({ cachyPath }: { cachyPath: string }) =>
        cachyPath === "/api/positions"
            ? respond({ success: true, data: { positions: venuePositions } })
            : respond({ orders: venueOrders }),
    );
    settingsState.apiProvider = "bitunix";
    paperState.setEnabled(false);
    accountState.reset();
    saveKeys();
    stop = bitunixAccountShadow.start(onGap);
    flushSync();
});

afterEach(() => {
    stop();
    vi.useRealTimers();
});

describe("bitunixAccountShadow", () => {
    /** The first reconciliation runs once the identity has settled (400 ms). */
    const FIRST_CYCLE_MS = 500;

    it("reconciles positions and resting orders once the account settles", async () => {
        accountState.hydratePositions([], "live");
        accountState.hydrateOpenOrders([], "live");
        await settle(FIRST_CYCLE_MS);
        const paths = signedFetch.mock.calls.map(([arg]) => (arg as { cachyPath: string }).cachyPath);
        expect(paths).toEqual(expect.arrayContaining(["/api/positions", "/api/orders"]));
        expect(shadowConsole()!.report().cycles.positions).toEqual({ agree: 1, diverge: 0, inconclusive: 0 });
    });

    it("agrees with a store filled from the same venue answer", async () => {
        venuePositions = [VENUE_POSITION];
        venueOrders = [VENUE_ORDER];
        accountState.hydratePositions(venuePositions as NormalizedPosition[], "live");
        accountState.hydrateOpenOrders(venueOrders as NormalizedOrder[], "live");
        await settle(FIRST_CYCLE_MS);

        const { cycles } = shadowConsole()!.report();
        expect(cycles.positions).toEqual({ agree: 1, diverge: 0, inconclusive: 0 });
        expect(cycles.openOrders).toEqual({ agree: 1, diverge: 0, inconclusive: 0 });
    });

    it("agrees after a WS push spells the isolated margin mode as the venue does", async () => {
        const isolated = { ...VENUE_POSITION, positionId: "p2", marginMode: "isolated" };
        venuePositions = [isolated];
        accountState.hydratePositions(venuePositions as NormalizedPosition[], "live");
        accountState.updatePositionFromWs({
            positionId: "p2",
            symbol: "BTCUSDT",
            side: "LONG",
            qty: "0.5",
            averagePrice: "50000",
            leverage: "10",
            marginMode: "ISOLATION",
        });
        await settle(FIRST_CYCLE_MS);

        expect(shadowConsole()!.report().cycles.positions).toEqual({ agree: 1, diverge: 0, inconclusive: 0 });
    });

    it("records a pushed position whose entry the venue states differently, and writes nothing", async () => {
        venuePositions = [VENUE_POSITION];
        accountState.updatePositionFromWs({
            positionId: "p1",
            symbol: "BTCUSDT",
            side: "LONG",
            qty: "0.5",
            averagePrice: "50100",
            leverage: "10",
            marginMode: "CROSS",
        });
        const before = accountState.positions.map((p) => p.entryPrice.toString());
        await settle(FIRST_CYCLE_MS);

        expect(shadowConsole()!.report().cycles.positions).toEqual({ agree: 0, diverge: 1, inconclusive: 0 });
        expect(accountState.positions.map((p) => p.entryPrice.toString())).toEqual(before);
    });

    it("treats a store lane nothing has written as no claim, and writes nothing", async () => {
        venuePositions = [VENUE_POSITION];
        await settle(FIRST_CYCLE_MS);

        expect(shadowConsole()!.report().cycles.positions).toEqual({ agree: 0, diverge: 0, inconclusive: 1 });
        expect(accountState.positions).toEqual([]);
        expect(accountState.snapshotMode).toBeUndefined();
    });

    it("records what verifyOrThrow decided, as the gate decided it", () => {
        const intent = {
            kind: "open",
            endpoint: "/api/orders",
            payload: {},
            displayed: { provider: "bitunix", accountFingerprint: "fp", paperMode: false },
        } as unknown as OrderIntent;

        let thrown: unknown = null;
        try {
            orderGate.verifyOrThrow(intent);
        } catch (error) {
            thrown = error;
        }
        const records = shadowConsole()!.records().wouldRefuse as Array<{ gateRefused: boolean; failures: unknown[] }>;
        // `verify` alone does not reach the observer; this record is verifyOrThrow's.
        const expected = orderGate.verify(intent);

        expect(records).toHaveLength(1);
        expect(records[0]!.gateRefused).toBe(!expected.approved);
        expect(records[0]!.failures).toContainEqual({ input: "balance", state: "absent" });
        if (expected.approved) expect(thrown).toBeNull();
        else expect((thrown as OrderRefusedError).refusal).toEqual(expected.refusal);
    });

    it("counts a switch of mode, and not an edit of the keys", async () => {
        await settle(FIRST_CYCLE_MS);
        // A key edit rotates the epoch too, as appEffects does — it is no switch.
        saveKeys("k2", "s2");
        accountEpoch.rotate("account-switch");
        flushSync();
        expect(shadowConsole()!.report().switches).toBe(0);

        paperState.setEnabled(true);
        accountEpoch.rotate("mode-switch");
        flushSync();
        expect(shadowConsole()!.report().switches).toBe(1);
    });

    it("keeps its confirmations across a settings write that changes nothing", async () => {
        accountState.hydratePositions([], "live");
        accountState.hydrateOpenOrders([], "live");
        await settle(FIRST_CYCLE_MS);

        settingsState.accounts = [...settingsState.accounts];
        flushSync();
        try {
            orderGate.verifyOrThrow({
                kind: "open",
                endpoint: "/api/orders",
                payload: {},
                displayed: { provider: "bitunix", accountFingerprint: "fp", paperMode: false },
            } as unknown as OrderIntent);
        } catch {
            // Only the shadow record matters here.
        }

        const records = shadowConsole()!.records().wouldRefuse as Array<{ failures: Array<{ input: string }> }>;
        expect(shadowConsole()!.report().switches).toBe(0);
        expect(records[0]!.failures.map((f) => f.input)).toEqual(["balance"]);
    });

    it("reads nothing in paper mode", async () => {
        paperState.setEnabled(true);
        accountEpoch.rotate("mode-switch");
        flushSync();
        signedFetch.mockClear();
        await settle(SHADOW_RECONCILE_MS * 2);
        expect(signedFetch).not.toHaveBeenCalled();
    });

    it("counts a reconnect from the injected gap feed, and ignores an aborted connect", () => {
        gapListener!("aborted");
        gapListener!("resume");
        gapListener!("teardown");
        gapListener!("resume");
        expect(shadowConsole()!.report().reconnects).toBe(1);
    });

    it("does not restart its cadence on a settings write that changes nothing", async () => {
        await settle(FIRST_CYCLE_MS);
        const reads = () => signedFetch.mock.calls.length;
        expect(reads()).toBe(2);

        await settle(2_500);
        settingsState.accounts = [...settingsState.accounts];
        await settle(2_000); // 5 s after the first cycle has not come yet
        expect(reads()).toBe(2);

        await settle(1_000);
        expect(reads()).toBe(4);
    });

    it("aborts a read past its deadline and says why the cycle was inconclusive", async () => {
        let signal: AbortSignal | undefined;
        signedFetch.mockImplementation(({ signal: s }: { signal?: AbortSignal }) => {
            signal = s;
            return new Promise(() => {});
        });
        accountState.hydratePositions([], "live");
        await settle(FIRST_CYCLE_MS + 8_000);

        expect(signal?.aborted).toBe(true);
        expect(shadowConsole()!.report().inconclusiveReasons["positions:timeout"]).toBeGreaterThanOrEqual(1);
    });

    it("names the status of a failed read", async () => {
        signedFetch.mockImplementation(async () => ({ ok: false, status: 401, json: async () => ({}) }));
        accountState.hydratePositions([], "live");
        await settle(FIRST_CYCLE_MS);
        expect(shadowConsole()!.report().inconclusiveReasons["positions:http 401"]).toBe(1);
    });

    it("aborts what is still in flight when stopped, and records nothing afterwards", async () => {
        const signals: AbortSignal[] = [];
        signedFetch.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
            if (signal) signals.push(signal);
            return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
        });
        accountState.hydratePositions([], "live");
        await settle(FIRST_CYCLE_MS);
        const report = shadowConsole()!.report;
        const before = JSON.stringify(report().cycles);

        stop();
        stop = () => {};
        await settle(100);

        expect(signals.length).toBe(2);
        expect(signals.every((s) => s.aborted)).toBe(true);
        expect(report().inconclusiveReasons).toEqual({});
        expect(JSON.stringify(report().cycles)).toBe(before);
    });

    it("a panel read of the same book mid-read is no race, a changed book is", async () => {
        venuePositions = [VENUE_POSITION];
        accountState.hydratePositions(venuePositions as NormalizedPosition[], "live");
        signedFetch.mockImplementation(async ({ cachyPath }: { cachyPath: string }) => {
            if (cachyPath !== "/api/positions") return respond({ orders: [] });
            accountState.hydratePositions(venuePositions as NormalizedPosition[], "live"); // the panel's own poll
            return respond({ success: true, data: { positions: venuePositions } });
        });
        await settle(FIRST_CYCLE_MS);
        expect(shadowConsole()!.report().cycles.positions).toEqual({ agree: 1, diverge: 0, inconclusive: 0 });

        signedFetch.mockImplementation(async ({ cachyPath }: { cachyPath: string }) => {
            if (cachyPath !== "/api/positions") return respond({ orders: [] });
            accountState.hydratePositions([{ ...VENUE_POSITION, size: "0.9" }] as NormalizedPosition[], "live");
            return respond({ success: true, data: { positions: venuePositions } });
        });
        await settle(5_000);
        expect(shadowConsole()!.report().cycles.positions.inconclusive).toBe(1);
    });

    it("after a switch has settled, a would-refuse names the previous epoch and its age", async () => {
        accountState.hydratePositions([], "live");
        accountState.hydrateOpenOrders([], "live");
        await settle(FIRST_CYCLE_MS);

        paperState.setEnabled(true);
        paperState.setEnabled(false);
        accountEpoch.rotate("mode-switch");
        flushSync();
        try {
            orderGate.verifyOrThrow({
                kind: "open",
                endpoint: "/api/orders",
                payload: {},
                displayed: { provider: "bitunix", accountFingerprint: "fp", paperMode: false },
            } as unknown as OrderIntent);
        } catch {
            // Only the shadow record matters here.
        }

        const records = shadowConsole()!.records().wouldRefuse as Array<{ failures: Array<{ input: string; state: string; ageMs?: number }> }>;
        const positions = records.at(-1)!.failures.find((f) => f.input === "positions");
        expect(positions?.state).toBe("previousEpoch");
        expect(positions?.ageMs).toBeGreaterThanOrEqual(0);
    });

    it("withdraws its console handle and gap listener when stopped", () => {
        stop();
        expect(shadowConsole()).toBeUndefined();
        expect(gapListener).toBeNull();
        stop = () => {};
    });
});
