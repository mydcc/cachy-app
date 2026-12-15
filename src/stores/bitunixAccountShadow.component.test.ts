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
import { orderGate, type OrderIntent } from "../services/orderGate";
import type { ShadowReport } from "../services/accountSync/shadowLog";

const VENUE_POSITION = {
    positionId: "p1",
    symbol: "BTCUSDT",
    side: "LONG",
    size: "0.5",
    marginMode: "cross",
};

let venuePositions: unknown[] = [];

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

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    venuePositions = [];
    signedFetch.mockReset();
    signedFetch.mockImplementation(async ({ cachyPath }: { cachyPath: string }) =>
        cachyPath === "/api/positions"
            ? respond({ success: true, data: { positions: venuePositions } })
            : respond({ orders: [] }),
    );
    settingsState.apiProvider = "bitunix";
    paperState.setEnabled(false);
    accountState.reset();
    saveKeys();
    stop = bitunixAccountShadow.start();
    flushSync();
});

afterEach(() => {
    stop();
    vi.useRealTimers();
});

describe("bitunixAccountShadow", () => {
    it("reconciles positions and resting orders every 5 s", async () => {
        await settle(SHADOW_RECONCILE_MS);
        const paths = signedFetch.mock.calls.map(([arg]) => (arg as { cachyPath: string }).cachyPath);
        expect(paths).toEqual(expect.arrayContaining(["/api/positions", "/api/orders"]));
        expect(shadowConsole()!.report().cycles.positions.agree).toBe(1);
    });

    it("records a venue position the store lacks without writing it to the store", async () => {
        venuePositions = [VENUE_POSITION];
        await settle(SHADOW_RECONCILE_MS);

        expect(shadowConsole()!.report().cycles.positions.diverge).toBe(1);
        expect(accountState.positions).toEqual([]);
        expect(accountState.snapshotMode).toBeUndefined();
    });

    it("records a would-refuse for an open and lets the gate's verdict stand", async () => {
        const intent = {
            kind: "open",
            endpoint: "/api/orders",
            payload: {},
            displayed: { provider: "bitunix", accountFingerprint: "fp", paperMode: false },
        } as unknown as OrderIntent;
        const expected = orderGate.verify(intent);

        try {
            orderGate.verifyOrThrow(intent);
        } catch {
            // This bare intent may fail the gate's own checks; that verdict is
            // the gate's, and the record below must say so.
        }

        const records = shadowConsole()!.records().wouldRefuse as Array<{ gateRefused: boolean; failures: unknown[] }>;
        expect(records).toHaveLength(1);
        expect(records[0]!.gateRefused).toBe(!expected.approved);
        expect(records[0]!.failures).toContainEqual({ input: "balance", state: "absent" });
    });

    it("counts an account switch", async () => {
        accountEpoch.rotate("account-switch");
        flushSync();
        expect(shadowConsole()!.report().switches).toBe(1);
    });

    it("reads nothing in paper mode", async () => {
        paperState.setEnabled(true);
        accountEpoch.rotate("mode-switch");
        flushSync();
        signedFetch.mockClear();
        await settle(SHADOW_RECONCILE_MS * 2);
        expect(signedFetch).not.toHaveBeenCalled();
    });

    it("withdraws its console handle when stopped", () => {
        stop();
        expect(shadowConsole()).toBeUndefined();
        stop = () => {};
    });
});
