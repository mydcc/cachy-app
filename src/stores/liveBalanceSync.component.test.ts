// @vitest-environment happy-dom
/*
 * BUG-0947 — the live balance follows the account, and the order gate refuses
 * to size against anything else.
 *
 * Named `.component.test.ts` for the browser build of Svelte: the service's
 * effects do not run under the server entry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { flushSync } from "svelte";
import { Decimal } from "decimal.js";

const signedFetch = vi.hoisted(() => vi.fn());
vi.mock("../utils/exchange/browserSigning", () => ({ exchangeSignedFetch: signedFetch }));
vi.mock("../services/logger", () => ({ logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { liveBalanceSync, sizingBasis, BALANCE_POLL_MS, registerBalanceReconcileObserver } from "./liveBalanceSync.svelte";
import { accountEpoch } from "../services/accountEpoch.svelte";
import { accountState } from "./account.svelte";
import { settingsState } from "./settings.svelte";
import { tradeState } from "./trade.svelte";
import { paperState } from "./paperTrading.svelte";
import { orderGate, type OrderIntent } from "../services/orderGate";

function answer(available: string, pnl = "0") {
    return {
        json: async () => ({
            success: true,
            data: { available, margin: "0", frozen: "0", totalUnrealizedPnL: pnl, positionMode: "ONE_WAY" },
        }),
    };
}

function saveKeys(key = "k", secret = "s") {
    const account = settingsState.accounts.find((a) => a.exchange === "bitunix")!;
    account.keys.key = key;
    account.keys.secret = secret;
    settingsState.activeAccountId = account.id;
}

async function settle(ms = 500) {
    flushSync();
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
}

function open(accountSize: number): OrderIntent {
    return {
        kind: "open",
        endpoint: "/api/orders",
        payload: {},
        displayed: { accountSize: new Decimal(accountSize), paperMode: false },
    } as unknown as OrderIntent;
}

/** The refusal of the balance check alone, independent of the earlier checks. */
function balanceRefusal(intent: OrderIntent) {
    const gate = orderGate as unknown as {
        checkBalanceBasis(i: OrderIntent, c: string[]): { messageKey: string } | null;
    };
    return gate.checkBalanceBasis(intent, [])?.messageKey ?? null;
}

let stop: () => void;

beforeEach(() => {
    vi.useFakeTimers();
    signedFetch.mockReset();
    signedFetch.mockImplementation(async () => answer("149.47"));
    settingsState.apiProvider = "bitunix";
    settingsState.accounts = settingsState.accounts.filter((a) => a.id !== "second");
    saveKeys("", "");
    paperState.setEnabled(false);
    tradeState.update((s) => ({ ...s, accountSize: "1000" }));
    localStorage.clear();
    stop = liveBalanceSync.start();
    flushSync();
});

afterEach(() => {
    stop();
    accountState.registerSyncCallback(null);
    vi.useRealTimers();
});

describe("sizingBasis", () => {
    it("counts unrealised losses and ignores unrealised gains", () => {
        const wallet = { available: "80", margin: "15", frozen: "5" };
        expect(sizingBasis({ ...wallet, totalUnrealizedPnL: "-10" }, "bitunix")!.toString()).toBe("90");
        expect(sizingBasis({ ...wallet, totalUnrealizedPnL: "10" }, "bitunix")!.toString()).toBe("100");
    });

    it("takes the gain out of a venue-stated equity", () => {
        const bitget = { available: "110", margin: "1", equity: "110", totalUnrealizedPnL: "10" };
        expect(sizingBasis(bitget, "bitget")!.toString()).toBe("100");
    });

    it("never sums a Bitget answer that lacks equity", () => {
        expect(sizingBasis({ available: "110", margin: "1" }, "bitget")).toBeNull();
    });

    it("answers null for an unreadable snapshot", () => {
        expect(sizingBasis({ available: "abc", margin: "0" }, "bitunix")).toBeNull();
    });
});

describe("liveBalanceSync", () => {
    it("leaves a planning value alone while there are no keys", async () => {
        await settle();
        expect(tradeState.accountSize).toBe("1000");
        expect(signedFetch).not.toHaveBeenCalled();
    });

    it("fills the field and the panel once keys are saved", async () => {
        saveKeys();
        await settle();
        expect(tradeState.accountSize).toBe("149.47");
        expect(accountState.readUsdtBalance("live")?.available.toString()).toBe("149.47");
        expect(liveBalanceSync.status).toBe("live");
    });

    it("drops the simulated value on paper to live and reads again", async () => {
        saveKeys();
        await settle();

        paperState.setEnabled(true);
        accountEpoch.rotate("mode-switch");
        flushSync();
        tradeState.update((s) => ({ ...s, accountSize: "10000" }));
        flushSync();

        paperState.setEnabled(false);
        accountState.reset();
        accountEpoch.rotate("mode-switch");
        flushSync();
        expect(tradeState.accountSize).toBe("");

        await settle();
        expect(tradeState.accountSize).toBe("149.47");
        expect(accountState.readUsdtBalance("live")?.available.toString()).toBe("149.47");
    });

    it("never shows the previous account's number after a switch", async () => {
        saveKeys();
        await settle();

        signedFetch.mockImplementation(async () => answer("7"));
        settingsState.accounts = [
            ...settingsState.accounts,
            { id: "second", name: "Second", exchange: "bitunix", keys: { key: "k2", secret: "s2" } },
        ];
        settingsState.activeAccountId = "second";
        accountEpoch.rotate("account-switch");
        flushSync();
        expect(tradeState.accountSize).toBe("");

        await settle();
        expect(tradeState.accountSize).toBe("7");
    });

    it("has the open orders read again with the account (BUG-1035)", async () => {
        const sync = vi.fn();
        accountState.registerSyncCallback(sync);
        saveKeys();
        await settle();
        expect(sync.mock.calls).toEqual([["all"]]);

        settingsState.accounts = [
            ...settingsState.accounts,
            { id: "second", name: "Second", exchange: "bitunix", keys: { key: "k2", secret: "s2" } },
        ];
        settingsState.activeAccountId = "second";
        accountEpoch.rotate("account-switch");
        await settle();
        expect(sync.mock.calls).toEqual([["all"], ["all"]]);
    });

    it("follows a changed balance on the next poll", async () => {
        saveKeys();
        await settle();
        signedFetch.mockImplementation(async () => answer("150"));
        await settle(BALANCE_POLL_MS);
        expect(tradeState.accountSize).toBe("150");
    });

    it("keeps a typed value across polls and hands the field back on request", async () => {
        saveKeys();
        await settle();
        liveBalanceSync.adopt("50");
        tradeState.update((s) => ({ ...s, accountSize: "50" }));
        await settle(BALANCE_POLL_MS);
        expect(tradeState.accountSize).toBe("50");

        await liveBalanceSync.refreshAndFollow();
        flushSync();
        expect(tradeState.accountSize).toBe("149.47");
    });

    it("keeps a typed budget across a reload", async () => {
        saveKeys();
        await settle();
        liveBalanceSync.adopt("50");
        tradeState.update((s) => ({ ...s, accountSize: "50" }));
        stop();
        stop = liveBalanceSync.start();
        await settle();
        expect(tradeState.accountSize).toBe("50");
    });

    it("does not blank the field while a key is being edited", async () => {
        saveKeys();
        await settle();
        saveKeys("k2", "s");
        flushSync();
        expect(tradeState.accountSize).toBe("149.47");
        expect(balanceRefusal(open(100))).toBe("orderGate.liveBalanceUnconfirmed");
    });

    it("keeps a wallet push that overtook the poll", async () => {
        saveKeys();
        await settle();
        signedFetch.mockImplementation(async () => {
            accountState.updateBalanceFromWs({ coin: "USDT", available: "120", margin: "0", frozen: "0" });
            return answer("149.47");
        });
        await settle(BALANCE_POLL_MS);
        expect(accountState.readUsdtBalance("live")?.available.toString()).toBe("120");
    });

    it("refuses an open until the balance is confirmed, and above it", async () => {
        signedFetch.mockImplementation(async () => {
            throw new Error("offline");
        });
        saveKeys();
        await settle();
        expect(balanceRefusal(open(100))).toBe("orderGate.liveBalanceUnconfirmed");

        signedFetch.mockImplementation(async () => answer("149.47"));
        await settle(BALANCE_POLL_MS);
        expect(balanceRefusal(open(100))).toBeNull();
        expect(balanceRefusal(open(10000))).toBe("orderGate.accountSizeAboveBalance");
    });

    it("stops backing orders once the reads stop succeeding", async () => {
        saveKeys();
        await settle();
        signedFetch.mockImplementation(async () => {
            throw new Error("offline");
        });
        await settle(BALANCE_POLL_MS * 3);
        expect(liveBalanceSync.status).toBe("stale");
        expect(balanceRefusal(open(100))).toBe("orderGate.liveBalanceUnconfirmed");
    });

    it("leaves bot orders to their own balance measurement", () => {
        expect(balanceRefusal({ ...open(10000), origin: "bot" } as OrderIntent)).toBeNull();
    });

    it("never stands in the way of reducing risk", async () => {
        saveKeys();
        signedFetch.mockImplementation(async () => {
            throw new Error("offline");
        });
        await settle();
        expect(balanceRefusal({ ...open(100), kind: "reduce" } as OrderIntent)).toBeNull();
    });
});

describe("liveBalanceSync — FEAT-0967 shadow reconciliation", () => {
    afterEach(() => registerBalanceReconcileObserver(null));

    it("reports agreement, then a divergence, and still applies every read", async () => {
        const seen: string[] = [];
        registerBalanceReconcileObserver((venue, outcome) => seen.push(`${venue}:${outcome}`));
        accountState.reset();
        saveKeys();
        await settle();
        await settle(BALANCE_POLL_MS);
        signedFetch.mockImplementation(async () => answer("150"));
        await settle(BALANCE_POLL_MS);

        expect(seen).toEqual(["bitunix:inconclusive", "bitunix:agree", "bitunix:diverge"]);
        expect(accountState.readUsdtBalance("live")?.available.toString()).toBe("150");
        expect(liveBalanceSync.readStamp()?.epoch).toBe(accountEpoch.seq);
    });

    it("a throwing observer leaves the balance confirmed", async () => {
        registerBalanceReconcileObserver(() => {
            throw new Error("observer bug");
        });
        saveKeys();
        await settle();
        expect(liveBalanceSync.status).toBe("live");
        expect(tradeState.accountSize).toBe("149.47");
    });

    it("has no read stamp before the first read, with or without keys", async () => {
        expect(liveBalanceSync.readStamp()).toBeNull();
        signedFetch.mockImplementation(() => new Promise(() => {}));
        saveKeys();
        await settle();
        expect(liveBalanceSync.status).toBe("loading");
        expect(liveBalanceSync.readStamp()).toBeNull();
    });

    it("compares the first read after a stream gap with what the trader saw", async () => {
        const seen: string[] = [];
        registerBalanceReconcileObserver((_venue, outcome) => seen.push(outcome));
        accountState.reset();
        saveKeys();
        await settle();
        accountState.updateBalanceFromWs({ coin: "USDT", available: "149.47", margin: "0", frozen: "0" });
        // The private stream drops: the value stays, its measurement goes.
        accountState.markBalanceUnmeasured();
        expect(accountState.readUsdtBalance("live")).toBeUndefined();
        seen.length = 0;

        signedFetch.mockImplementation(async () => answer("120"));
        await settle(BALANCE_POLL_MS);

        expect(seen).toEqual(["diverge"]);
    });

    it("never compares a read with a paper balance", async () => {
        const seen: string[] = [];
        registerBalanceReconcileObserver((_venue, outcome) => seen.push(outcome));
        accountState.reset();
        saveKeys();
        await settle();
        accountState.hydrateBalance({ available: "10000", margin: "0", frozen: "0" }, "paper");
        seen.length = 0;

        await settle(BALANCE_POLL_MS);

        expect(seen).not.toContain("diverge");
    });

    it("keeps an earlier epoch's confirmation, so the sync condition can age and name it", async () => {
        accountState.reset();
        saveKeys();
        await settle();
        const confirmed = liveBalanceSync.readStamp();
        expect(confirmed).not.toBeNull();

        signedFetch.mockImplementation(() => new Promise(() => {}));
        accountEpoch.rotate("account-switch");
        await settle();

        expect(liveBalanceSync.readStamp()).toEqual(confirmed);
        expect(confirmed!.epoch).not.toBe(accountEpoch.seq);
    });

    it("a push that overtakes the read adds no confirmation", async () => {
        const seen: string[] = [];
        registerBalanceReconcileObserver((_venue, outcome) => seen.push(outcome));
        accountState.reset();
        saveKeys();
        await settle();
        const confirmed = liveBalanceSync.readStamp();
        expect(confirmed).not.toBeNull();

        signedFetch.mockImplementation(async () => {
            accountState.updateBalanceFromWs({ coin: "USDT", available: "151", margin: "0", frozen: "0" });
            return answer("150");
        });
        await settle(BALANCE_POLL_MS);

        expect(seen.at(-1)).toBe("inconclusive");
        expect(liveBalanceSync.readStamp()).toEqual(confirmed);
        // What the balance owner applies is unchanged: the newer push stays.
        expect(accountState.readUsdtBalance("live")?.available.toString()).toBe("151");
    });
});
