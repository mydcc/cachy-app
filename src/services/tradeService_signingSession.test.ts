/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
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
 * BUG-0551 — a write that crosses the signing boundary under a stale context.
 *
 * The transport resolves the provider, the account and the paper/live branch
 * synchronously, then `exchangeSignedFetch` awaits the WebCrypto digests
 * before it dispatches. A trader who switched account, venue or mode inside
 * that window used to get the write anyway — the live-to-paper case being the
 * one that costs money: a simulated order on screen, a live dispatch on the
 * wire.
 *
 * The harness holds the *signature* open rather than the fetch, because that
 * is the gap under test: `appFetch` is the network, and a request parked there
 * has already passed every check. `crypto.subtle.digest` is the first await
 * inside the real signer, so deferring it parks the request exactly between
 * the context read and the dispatch, with no module mocked away.
 *
 * `appFetch` itself is real here. The BUG-0551 guard rides its per-attempt
 * hook, so mocking it away would mock away the thing under test — and "no
 * network request" would become unfalsifiable, since the mock's own body would
 * be the boundary. The network assertion therefore sits on
 * `globalThis.fetch`, one layer down, where a byte leaving the device is a
 * `fetch` call and nothing else.
 *
 * The three accounts exist so a switch has somewhere to switch *to*: two on
 * Bitunix (a bare id change) and one on Bitget (a venue change, which also
 * changes which key signs).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const settings = vi.hoisted(() => ({
    apiProvider: "bitunix" as "bitunix" | "bitget",
    accounts: [
        {
            id: "bx-one",
            name: "Bitunix one",
            exchange: "bitunix" as const,
            keys: { key: "bx-one-key", secret: "bx-one-secret" },
        },
        {
            id: "bx-two",
            name: "Bitunix two",
            exchange: "bitunix" as const,
            keys: { key: "bx-two-key", secret: "bx-two-secret" },
        },
        {
            id: "bg-one",
            name: "Bitget one",
            exchange: "bitget" as const,
            keys: { key: "bg-one-key", secret: "bg-one-secret", passphrase: "bg-one-pass" },
        },
    ],
    activeAccountId: "bx-one",
    journalPaperTrades: true,
    // The real `appFetch` waits for these before its first attempt. A token is
    // present so it never takes the token-issuing branch — that one is pinned
    // in `appAuth.test.ts`.
    appAccessToken: "test-app-token",
    secretsReady: Promise.resolve(),
}));
vi.mock("../stores/settings.svelte", () => ({ settingsState: settings }));

vi.mock("./toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

// `../lib/appAuth` is deliberately NOT mocked: the guard rides `appFetch`'s
// per-attempt hook, so a mocked `appFetch` would mock away the thing under
// test. The network boundary asserted on is `globalThis.fetch` instead.
import { tradeService } from "./tradeService";
import { omsService } from "./omsService";
import { createLiveGridAdmission } from "./alertEngine/liveGrid";
import type { GridDocument } from "../lib/rules/types";
import type { OMSPosition } from "./omsTypes";
import { setAppAuthSettingsProvider } from "../lib/appAuthSettings";
import { accountEpoch } from "./accountEpoch.svelte";
import { paperTradingService } from "./paperTradingService";
import { paperState } from "../stores/paperTrading.svelte";
import { accountState } from "../stores/account.svelte";
import { tradeState } from "../stores/trade.svelte";
import { marketState } from "../stores/market.svelte";
import {
    registerKillSwitch,
    registerRiskLimitCheck,
    registerAuditRecorder,
    registerLiveGridAdmission,
    BOT_PAPER_ONLY_MESSAGE_KEY,
    type OrderAttempt,
} from "./orderGate";

/**
 * A well-formed manual entry, the same shape `tradeService.paperProvenance`
 * uses: 1000 USDT, 1 % risk, 500 stop distance → 0.02 BTC, so the gate's
 * re-derivation agrees and the request reaches the transport.
 */
function entryParams(origin: "manual" | "bot" = "manual") {
    return {
        symbol: "BTCUSDT",
        side: "BUY" as const,
        origin,
        orderType: "MARKET" as const,
        qty: new Decimal("0.02"),
        stopLoss: { price: new Decimal(49500) },
        displayed: {
            accountSize: new Decimal(1000),
            riskPercentage: new Decimal(1),
            entryPrice: new Decimal(50000),
            stopLossPrice: new Decimal(49500),
        },
    };
}

/** Held at the first digest until `releaseSigning()` — the signing boundary. */
let signingHeld = false;
let reachedSigning: () => void = () => {};
let releaseHeld: () => void = () => {};

/**
 * The one byte-level boundary: a `fetch` here is a request that left the
 * device, with nothing between it and the wire.
 */
const networkFetch = vi.fn(
    async (..._args: [input: RequestInfo | URL, init?: RequestInit]): Promise<Response> =>
        new Response(JSON.stringify({ code: "0", data: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
        }),
);

function holdSigning(): Promise<void> {
    signingHeld = true;
    return new Promise<void>((resolve) => {
        reachedSigning = resolve;
    });
}

function releaseSigning(): void {
    signingHeld = false;
    releaseHeld();
}

/**
 * Waits for the signer, failing loudly instead of hanging.
 *
 * The held digest is the only thing that resolves `reached`, so a request
 * refused before signing — a bypass, a key-shape error — would leave the test
 * to time out on a bare "Test timed out", naming neither. This message says
 * which half of the harness is wrong.
 */
async function waitForSigning(reached: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const never = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new Error("the request never reached the signer")),
            2000,
        );
    });
    try {
        await Promise.race([reached, never]);
    } finally {
        clearTimeout(timer);
    }
}

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    settings.apiProvider = "bitunix";
    settings.activeAccountId = "bx-one";
    settings.appAccessToken = "test-app-token";
    setAppAuthSettingsProvider(() => settings);

    const realDigest = crypto.subtle.digest.bind(crypto.subtle);
    const gate = new Promise<void>((resolve) => {
        releaseHeld = resolve;
    });
    vi.spyOn(crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
        if (signingHeld) {
            signingHeld = false;
            reachedSigning();
            await gate;
        }
        return realDigest(algorithm, data);
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(networkFetch);
    networkFetch.mockClear();
    // A test that stubs a specific response replaces the implementation, and
    // `mockClear` leaves that in place for the next test. Reset to the default
    // every time so no test inherits another's network.
    networkFetch.mockImplementation(async () => new Response("{}", { status: 200 }));

    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    registerAuditRecorder(null);
    marketState.setSymbolMeta("BTCUSDT", {
        symbol: "BTCUSDT",
        venue: "bitunix",
        basePrecision: 4,
        quotePrecision: 2,
        minTradeVolume: null,
        maxLimitOrderVolume: null,
        maxMarketOrderVolume: null,
        minLeverage: 1,
        maxLeverage: 125,
        defaultLeverage: 10,
        priceProtectScope: null,
        symbolStatus: "OPEN",
        isApiSupported: true,
    });
    paperState.reloadFromStorage();
    paperState.resetBook();
    paperTradingService.setEnabled(false);
    accountState.reset();
    // A live open needs a known position mode (BUG-1041).
    accountState.setPositionMode("HEDGE");
    tradeState.clearRemoteAccountState();
});

afterEach(() => {
    releaseSigning();
    paperTradingService.setEnabled(false);
    setAppAuthSettingsProvider(null);
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    registerAuditRecorder(null);
    vi.restoreAllMocks();
});

/**
 * Places an order, switches context while it is signing, then lets it go.
 *
 * The switch runs *after* the digest is reached, which is the only ordering
 * that reproduces the race: before it, the context read has not happened yet.
 */
async function placeAcrossSwitch(switchContext: () => void) {
    const reached = holdSigning();
    const placed = tradeService.placeOrder(entryParams()).then(
        (result) => ({ sent: true as const, result }),
        (error: unknown) => ({ sent: false as const, error }),
    );
    await waitForSigning(reached);
    switchContext();
    releaseSigning();
    return placed;
}

function refusalOf(outcome: Awaited<ReturnType<typeof placeAcrossSwitch>>) {
    if (outcome.sent) throw new Error("expected a refusal, the order was sent");
    return (outcome.error as { refusal?: { field: string; messageKey: string } }).refusal;
}

/**
 * Stubs the network so the first signed attempt comes back as a client-token
 * 401: the one response `appFetch` answers with a fresh token and a second
 * attempt.
 *
 * `onFirstAttempt` runs as that first attempt is answered, so the switch lands
 * in the window *between* the two attempts — the token refresh, not the
 * signing. Returns the number of signed attempts that reached the wire, which
 * is 2 when the retry was not stopped.
 */
function staleTokenThenRetry(onFirstAttempt: () => void) {
    let signedAttempts = 0;
    networkFetch.mockImplementation(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/auth/token") {
            return new Response(JSON.stringify({ token: "refreshed-token" }), {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        }
        signedAttempts += 1;
        if (signedAttempts === 1) {
            onFirstAttempt();
            return new Response(
                JSON.stringify({ error: "Unauthorized: Invalid or missing client access token" }),
                { status: 401, headers: { "content-type": "application/json" } },
            );
        }
        return new Response(JSON.stringify({ code: "0", data: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    });
    return () => signedAttempts;
}

/** Network calls that carried an order, as opposed to a read. */
function orderCalls() {
    return networkFetch.mock.calls.filter(([input]) => String(input).includes("/api/orders"));
}

describe("BUG-1007 — a close prepared across an account switch is refused", () => {
    const held = (lastUpdated: number): OMSPosition =>
        ({
            symbol: "BTCUSDT",
            side: "long",
            amount: new Decimal("0.5"),
            entryPrice: new Decimal(50000),
            unrealizedPnl: new Decimal(0),
            leverage: new Decimal(10),
            marginMode: "isolated",
            positionId: "pos-one",
            positionMode: "hedge",
            lastUpdated,
        }) as OMSPosition;

    /** The switch lands while the first account's position read is in flight. */
    function switchDuringPositionRead(switchContext: () => void) {
        omsService.updatePosition(held(Date.now() - 60_000));
        networkFetch.mockImplementation(async (input: RequestInfo | URL) => {
            if (String(input).includes("/api/sync/positions-pending")) {
                switchContext();
                omsService.updatePosition(held(Date.now()));
            }
            return new Response(JSON.stringify({ code: "0", data: [] }), { status: 200 });
        });
    }

    const toSecondAccount = () => {
        settings.activeAccountId = "bx-two";
        accountEpoch.rotate("account-switch");
    };

    afterEach(() => {
        omsService.reset();
        registerLiveGridAdmission(null);
    });

    it("sends the dialog close nowhere", async () => {
        switchDuringPositionRead(toSecondAccount);

        await expect(
            tradeService.closePosition({
                symbol: "BTCUSDT",
                positionSide: "long",
                forceFullClose: true,
            }),
        ).rejects.toMatchObject({
            refusal: { field: "account", messageKey: "orderGate.sessionChanged" },
        });
        expect(orderCalls()).toHaveLength(0);
    });

    it("sends the flash close nowhere", async () => {
        switchDuringPositionRead(toSecondAccount);

        const result = await tradeService.flashClosePosition("BTCUSDT", "long", Date.now());

        expect(result.success).toBe(false);
        expect(orderCalls()).toHaveLength(0);
    });

    it("still sends the dialog close when nothing switched", async () => {
        switchDuringPositionRead(() => {});

        await tradeService.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            forceFullClose: true,
        });

        expect(orderCalls()).toHaveLength(1);
    });

    describe("grid close leg — already refused by the live grid admission", () => {
        const closeLeg = () =>
            tradeService.placeGridOrder({
                symbol: "BTCUSDT",
                gridSide: "long",
                leg: "close",
                price: new Decimal(51000),
                qty: new Decimal("0.5"),
                clientId: "grid:live-1:s0:close",
                attribution: { botId: "live-1", ruleId: "live-1", strategyHash: "ab".repeat(32) },
                positionId: "pos-one",
                positionAmount: new Decimal("0.5"),
            });

        beforeEach(() => {
            omsService.updatePosition(held(Date.now()));
            // The real admission, for a running grid bound to the first account.
            registerLiveGridAdmission(
                createLiveGridAdmission({
                    grid: () =>
                        ({ id: "live-1", kind: "grid", consequence_level: "send" }) as GridDocument,
                    record: () => ({ status: "active", liveAccountId: "bx-one" }),
                    limits: () => {
                        throw new Error("a close does not read the limits");
                    },
                    otherLiveBudgets: () => null,
                    executingAccount: () => ({
                        id: settings.activeAccountId,
                        venue: settings.apiProvider,
                    }),
                }),
            );
        });

        it("refuses the leg once another account executes", async () => {
            toSecondAccount();

            await expect(closeLeg()).rejects.toMatchObject({
                refusal: { messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
            });
            expect(orderCalls()).toHaveLength(0);
        });

        it("refuses the leg when the switch lands while it is being signed", async () => {
            const reached = holdSigning();
            const placed = closeLeg().catch((error: unknown) => error);
            await waitForSigning(reached);
            toSecondAccount();
            releaseSigning();

            expect(await placed).toMatchObject({
                refusal: { messageKey: "orderGate.sessionChanged" },
            });
            expect(orderCalls()).toHaveLength(0);
        });

        it("sends the leg on the grid's own account", async () => {
            await closeLeg();

            expect(orderCalls()).toHaveLength(1);
        });
    });
});

describe("BUG-0551 — a write signed under a switched context is refused", () => {
    it("refuses the retried attempt when the context moved during the token refresh", async () => {
        // The ratchet for the review finding. `appFetch` answers a client-token
        // 401 with a fresh token and a second attempt — and that second attempt
        // is the one that would reach the venue. A guard that runs once, before
        // the call, is already stale here; only a per-attempt check stops it.
        //
        // Verified by mutation: moving the check back into the wrapper body
        // makes this fail with two signed attempts instead of one.
        const signedAttempts = staleTokenThenRetry(() =>
            paperTradingService.setEnabled(true),
        );

        const outcome = await tradeService.placeOrder(entryParams()).then(
            (result) => ({ sent: true as const, result }),
            (error: unknown) => ({ sent: false as const, error }),
        );

        expect(signedAttempts()).toBe(1);
        expect(refusalOf(outcome)).toMatchObject({
            field: "mode",
            messageKey: "orderGate.sessionChanged",
        });
    });

    it("sends nothing when paper trading is switched on mid-signing", async () => {        const outcome = await placeAcrossSwitch(() => paperTradingService.setEnabled(true));

        expect(networkFetch).not.toHaveBeenCalled();
        expect(refusalOf(outcome)).toMatchObject({
            field: "mode",
            messageKey: "orderGate.sessionChanged",
        });
    });

    it("sends nothing to the previous account when the account is switched mid-signing", async () => {
        // The switch a `settingsState` write performs: the id changes, and
        // nothing rotates the session on that path.
        const outcome = await placeAcrossSwitch(() => {
            settings.activeAccountId = "bx-two";
        });

        expect(networkFetch).not.toHaveBeenCalled();
        expect(refusalOf(outcome)).toMatchObject({
            field: "account",
            messageKey: "orderGate.sessionChanged",
        });
    });

    it("sends nothing when the key is swapped mid-signing (BUG-0570)", async () => {
        // Same account id, same session: the fingerprint is the only signal
        // that moves. "key-a" and "key-b" share their first two characters
        // and their length, so the old slice form fingerprinted both as
        // "ke…5" and the swap went unseen.
        const originalKey = settings.accounts[0].keys.key;
        settings.accounts[0].keys.key = "key-a";
        try {
            const outcome = await placeAcrossSwitch(() => {
                settings.accounts[0].keys.key = "key-b";
            });

            expect(networkFetch).not.toHaveBeenCalled();
            expect(refusalOf(outcome)).toMatchObject({
                field: "account",
                messageKey: "orderGate.sessionChanged",
            });
        } finally {
            settings.accounts[0].keys.key = originalKey;
        }
    });

    it("sends nothing to the previous exchange when the venue is switched mid-signing", async () => {
        const outcome = await placeAcrossSwitch(() => {
            settings.apiProvider = "bitget";
            settings.activeAccountId = "bg-one";
            accountEpoch.rotate("venue-switch");
        });

        expect(networkFetch).not.toHaveBeenCalled();
        expect(refusalOf(outcome)).toMatchObject({
            field: "exchange",
            messageKey: "orderGate.sessionChanged",
        });
    });

    it("refuses a session that rotated and came back, naming the rotation", async () => {
        // Every field reads the same again, so only the session token can see
        // this one. It is the case the field comparison alone would miss.
        const outcome = await placeAcrossSwitch(() => {
            settings.activeAccountId = "bx-two";
            accountEpoch.rotate("account-switch");
            settings.activeAccountId = "bx-one";
        });

        expect(networkFetch).not.toHaveBeenCalled();
        expect(refusalOf(outcome)).toMatchObject({
            field: "session",
            messageKey: "orderGate.sessionRotated",
        });
    });

    it("still dispatches an order whose context never moved", async () => {
        const reached = holdSigning();
        const placed = tradeService.placeOrder(entryParams());
        await waitForSigning(reached);
        releaseSigning();
        await placed;

        expect(networkFetch).toHaveBeenCalledTimes(1);
    });

    it("leaves a read-only request on its exact behaviour", async () => {
        // No `type`/`action` means no write, so the guard stays out of it:
        // a stale read is dropped at the store (BUG-0412, BUG-0419), not here.
        const reached = holdSigning();
        const read = tradeService.fetchPositionMode().catch(() => undefined);
        await waitForSigning(reached);
        settings.activeAccountId = "bx-two";
        accountEpoch.rotate("account-switch");
        releaseSigning();
        await read;

        expect(networkFetch).toHaveBeenCalledTimes(1);
    });

    it("records the mode switch in the audit trail, not just the refusal", async () => {
        // Nothing was sent, so no console line would ever mention this. The
        // audit entry is the only place the attempt stays visible.
        const attempts: OrderAttempt[] = [];
        registerAuditRecorder((attempt) => attempts.push(attempt));

        await placeAcrossSwitch(() => paperTradingService.setEnabled(true));

        expect(attempts).toHaveLength(1);
        expect(attempts[0]).toMatchObject({
            outcome: "refused",
            action: "place-order",
            refusal: {
                field: "mode",
                messageKey: "orderGate.sessionChanged",
                values: { expected: "live", actual: "paper" },
            },
        });
    });

    it("sends no account-settings write when paper is switched on mid-signing", async () => {
        // `/api/account-settings` has its own transport lane — the one write
        // path that does not go through `signedRequest` — and it had the same
        // gap. Switching position mode on the live account while the UI shows
        // paper is the same deception as an order.
        const reached = holdSigning();
        const changed = tradeService.changePositionMode("ONE_WAY").then(
            () => ({ sent: true as const }),
            (error: unknown) => ({ sent: false as const, error }),
        );
        await waitForSigning(reached);
        paperTradingService.setEnabled(true);
        releaseSigning();
        const outcome = await changed;

        expect(networkFetch).not.toHaveBeenCalled();
        // The message key, not just the field: `assertGatePass`'s own paperMode
        // check would also report `field: "mode"`, so only the key says this
        // refusal came from the guard rather than from the gate.
        expect(
            (outcome as { error?: { refusal?: { field: string; messageKey: string } } }).error
                ?.refusal,
        ).toMatchObject({
            field: "mode",
            messageKey: "orderGate.sessionChanged",
        });
    });

    it("keeps the bot paper-only refusal ahead of this one", async () => {
        // BUG-0494's refusal is raised before the transport context is even
        // read, so a bot order with paper off still names its own cause.
        await expect(
            tradeService.placeOrder(entryParams("bot")),
        ).rejects.toMatchObject({ refusal: { messageKey: BOT_PAPER_ONLY_MESSAGE_KEY } });

        expect(networkFetch).not.toHaveBeenCalled();
    });
});
