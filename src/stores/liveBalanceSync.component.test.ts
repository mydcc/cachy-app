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
import { accountReadOrder } from "../services/accountReadOrder";
import { accountState } from "./account.svelte";
import { settingsState } from "./settings.svelte";
import { tradeState } from "./trade.svelte";
import { paperState } from "./paperTrading.svelte";
import { orderGate, type OrderIntent } from "../services/orderGate";
import { accountVerification, credentialFingerprint, subjectFor } from "./accountVerification.svelte";

function answer(available: string, pnl = "0") {
    return {
        json: async () => ({
            success: true,
            data: { available, margin: "0", frozen: "0", totalUnrealizedPnL: pnl, positionMode: "ONE_WAY" },
        }),
    };
}

/** How `/api/account` hands on a venue's refusal. */
function refusal(venueCode: string, message = "Token invalid") {
    return {
        json: async () => ({
            success: false,
            error: { code: "UPSTREAM_REJECTED", message, details: { venueCode, venueMessage: message } },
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

/** The refusal of the exposure checks, which is where a rejected key is named. */
function exposureRefusal(intent: OrderIntent) {
    const gate = orderGate as unknown as {
        checkExposure(i: OrderIntent, c: string[]): { messageKey: string } | null;
    };
    return gate.checkExposure(intent, [])?.messageKey ?? null;
}

/** The next read answers only when the returned function is called. */
function hold(response: unknown): () => void {
    let release = () => {};
    signedFetch.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return response;
    });
    return () => release();
}

let stop: () => void;
/** What the private stream calls when the venue rejects its login. */
let rejectLogin: (apiKey: string) => void;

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
    accountVerification.resetForTest();
    stop = liveBalanceSync.start((listener) => {
        rejectLogin = listener;
        return () => {
            rejectLogin = () => {};
        };
    });
    flushSync();
});

afterEach(() => {
    stop();
    accountState.registerSyncCallback(null);
    vi.restoreAllMocks();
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

describe("liveBalanceSync — BUG-1020 a rejected API key", () => {
    async function loaded() {
        saveKeys();
        await settle();
        expect(liveBalanceSync.problem).toBeNull();
        expect(exposureRefusal(open(100))).toBeNull();
    }

    it.each(["403", "10003", "10004", "10007"])("names Bitunix code %s at once and refuses an open", async (code) => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal(code));
        await settle(BALANCE_POLL_MS);

        expect(liveBalanceSync.problem).toBe("rejected");
        expect(liveBalanceSync.confirmedBasis()).toBeNull();
        expect(exposureRefusal(open(100))).toBe("orderGate.apiKeyRejected");
        expect(accountVerification.statusFor(subjectFor("bitunix"))).toBe("rejected");
    });

    it.each(["10001", "10005", "10006", "10011"])("does not blame the key for code %s", async (code) => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal(code, "busy"));
        await settle(BALANCE_POLL_MS);
        expect(liveBalanceSync.problem).toBeNull();

        await settle(BALANCE_POLL_MS * 2);
        expect(liveBalanceSync.problem).toBe("unconfirmed");
        expect(exposureRefusal(open(100))).toBe("orderGate.liveBalanceUnconfirmed");
        expect(accountVerification.statusFor(subjectFor("bitunix"))).not.toBe("rejected");
    });

    it("says the account is unconfirmed when reads never end", async () => {
        await loaded();
        signedFetch.mockImplementation(() => new Promise(() => {}));
        await settle(BALANCE_POLL_MS * 4);
        expect(liveBalanceSync.problem).toBe("unconfirmed");
    });

    it("keeps naming the key while the venue is unreachable afterwards", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        signedFetch.mockImplementation(async () => {
            throw new Error("offline");
        });
        await settle(BALANCE_POLL_MS * 3);
        expect(liveBalanceSync.problem).toBe("rejected");
    });

    it("clears once the venue accepts the same key again, and reads the rest", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10004"));
        await settle(BALANCE_POLL_MS);
        const sync = vi.fn();
        accountState.registerSyncCallback(sync);
        signedFetch.mockImplementation(async () => answer("149.47"));
        await settle(BALANCE_POLL_MS);

        expect(liveBalanceSync.problem).toBeNull();
        expect(exposureRefusal(open(100))).toBeNull();
        expect(accountVerification.statusFor(subjectFor("bitunix"))).toBe("verified");
        await settle(BALANCE_POLL_MS);
        expect(sync.mock.calls).toEqual([["all"]]);
    });

    it("does not blame a new key, but trusts it only after a read", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);

        signedFetch.mockImplementation(async () => answer("149.47"));
        saveKeys("k2", "s2");
        flushSync();
        expect(liveBalanceSync.problem).toBe("unconfirmed");
        expect(exposureRefusal(open(100))).toBe("orderGate.liveBalanceUnconfirmed");

        await settle();
        expect(liveBalanceSync.problem).toBeNull();
        expect(exposureRefusal(open(100))).toBeNull();
    });

    it("keeps the doubt while the new key is still being typed", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        saveKeys("k2", "");
        await settle();
        expect(liveBalanceSync.problem).toBe("unconfirmed");
    });

    it.each([
        ["accepted", () => answer("149.47")],
        ["rejected", () => refusal("10003")],
    ])("ignores an old key's late answer: %s", async (_name, response) => {
        await loaded();
        const release = hold(response());
        await settle(BALANCE_POLL_MS);
        signedFetch.mockImplementation(() => new Promise(() => {}));
        saveKeys("k2", "s2");
        await settle(0);
        release();
        await settle(0);
        expect(liveBalanceSync.problem).toBeNull();
        expect(liveBalanceSync.confirmedBasis()).toBeNull();
        expect(liveBalanceSync.status).toBe("loading");
    });

    it("ignores an old key's late failure", async () => {
        await loaded();
        const release = hold({ json: async () => Promise.reject(new Error("offline")) });
        await settle(BALANCE_POLL_MS);
        signedFetch.mockImplementation(() => new Promise(() => {}));
        saveKeys("k2", "s2");
        await settle(0);
        release();
        await settle(0);
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("does not let a refusal overrule a newer account read", async () => {
        await loaded();
        const release = hold(refusal("10003"));
        await settle(BALANCE_POLL_MS);
        // The side panel reads the account too.
        expect(accountReadOrder.mayApply(accountReadOrder.begin())).toBe(true);
        release();
        await settle(0);
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("does not let an older refusal overrule its own newer read that was outranked", async () => {
        await loaded();
        const release = hold(refusal("10003"));
        await settle(BALANCE_POLL_MS);
        const releaseNewer = hold(answer("149.47"));
        void liveBalanceSync.refresh();
        const panel = accountReadOrder.begin();
        expect(accountReadOrder.mayApply(panel)).toBe(true);
        releaseNewer();
        await settle(0);
        release();
        await settle(0);
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("does not replace a newer verdict of the settings check", async () => {
        await loaded();
        const release = hold(refusal("10003"));
        await settle(BALANCE_POLL_MS);
        const subject = subjectFor("bitunix")!;
        const fingerprint = credentialFingerprint(subject.keys);
        const newer = accountVerification.readIssued(subject, fingerprint);
        accountVerification.recordSuccess(subject, { fingerprint, seq: newer.seq });
        newer.release();
        release();
        await settle(0);
        expect(liveBalanceSync.problem).toBe("rejected");
        expect(accountVerification.statusFor(subject)).toBe("verified");
    });

    it("does not lift the block when the settings check was refused later than the read", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        const release = hold(answer("149.47"));
        await settle(BALANCE_POLL_MS);
        const subject = subjectFor("bitunix")!;
        const fingerprint = credentialFingerprint(subject.keys);
        const newer = accountVerification.readIssued(subject, fingerprint);
        accountVerification.recordFailure(subject, "rejected", { fingerprint, seq: newer.seq });
        newer.release();
        release();
        await settle(0);
        expect(liveBalanceSync.problem).toBe("rejected");
        expect(exposureRefusal(open(100))).toBe("orderGate.apiKeyRejected");
        expect(accountVerification.statusFor(subject)).toBe("rejected");

        signedFetch.mockImplementation(async () => answer("149.47"));
        await settle(BALANCE_POLL_MS);
        expect(liveBalanceSync.problem).toBeNull();
        expect(accountVerification.statusFor(subject)).toBe("verified");
    });

    it("carries no problem into paper mode", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        paperState.setEnabled(true);
        flushSync();
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("carries no problem to another account", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        const first = settingsState.accounts.find((a) => a.exchange === "bitunix")!;
        settingsState.accounts = [
            ...settingsState.accounts,
            { ...first, id: "second", name: "second", keys: { key: "k3", secret: "s3" } },
        ];
        settingsState.activeAccountId = "second";
        flushSync();
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("does not carry a rejected login to another account", async () => {
        await loaded();
        signedFetch.mockImplementation(() => new Promise(() => {}));
        rejectLogin("k");
        const first = settingsState.accounts.find((a) => a.exchange === "bitunix")!;
        settingsState.accounts = [
            ...settingsState.accounts,
            { ...first, id: "second", name: "second", keys: { key: "k3", secret: "s3" } },
        ];
        settingsState.activeAccountId = "second";
        signedFetch.mockImplementation(async () => answer("149.47"));
        await settle();
        signedFetch.mockImplementation(async () => refusal("10001", "Network Error"));
        await settle(BALANCE_POLL_MS);
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("ignores a Bitunix login while another venue is active", async () => {
        await loaded();
        const account = settingsState.accounts.find((a) => a.exchange === "bitunix")!;
        settingsState.accounts = [
            ...settingsState.accounts,
            {
                ...account,
                id: "second",
                name: "second",
                exchange: "bitget",
                keys: { key: "k", secret: "s", passphrase: "p" },
            },
        ];
        settingsState.apiProvider = "bitget";
        settingsState.activeAccountId = "second";
        flushSync();
        rejectLogin("k");
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("reports the verdict once, not with every poll", async () => {
        await loaded();
        const recorded = vi.spyOn(accountVerification, "recordFailure");
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS * 4);
        expect(recorded).toHaveBeenCalledTimes(1);
        expect(recorded.mock.calls[0][2].errorCode).toBe("10003");
    });

    it("leaves no block behind once it is stopped", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        stop();
        expect(exposureRefusal(open(100))).toBeNull();
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("raises the same problem for a rejected private login", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        rejectLogin("k");
        expect(liveBalanceSync.problem).toBe("rejected");
        expect(exposureRefusal(open(100))).toBe("orderGate.apiKeyRejected");
        await settle(0);
        expect(liveBalanceSync.problem).toBe("rejected");
    });

    it("asks at once after a rejected login; only a read sent later can clear it", async () => {
        await loaded();
        let release = () => {};
        signedFetch.mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => (release = resolve));
            return answer("149.47");
        });
        await settle(BALANCE_POLL_MS);
        signedFetch.mockImplementation(() => new Promise(() => {}));
        const before = signedFetch.mock.calls.length;
        rejectLogin("k");
        expect(signedFetch.mock.calls.length).toBe(before + 1);
        release();
        await settle(0);
        expect(liveBalanceSync.problem).toBe("rejected");

        signedFetch.mockImplementation(async () => answer("149.47"));
        await settle(BALANCE_POLL_MS * 3);
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("stops blaming the key for a rejected login when the venue then answers something else", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10001", "Network Error"));
        const recorded = vi.spyOn(accountVerification, "recordFailure");
        rejectLogin("k");
        await settle(0);
        expect(liveBalanceSync.problem).toBe("unconfirmed");
        expect(recorded.mock.calls.map(([, failure]) => failure)).toEqual(["rejected", "unreachable"]);
        expect(exposureRefusal(open(100))).toBe("orderGate.liveBalanceUnconfirmed");

        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        expect(liveBalanceSync.problem).toBe("rejected");
    });

    it("keeps blaming the key when the answer was asked for before the login or names no venue code", async () => {
        await loaded();
        const release = hold(refusal("10001", "Network Error"));
        await settle(BALANCE_POLL_MS);
        signedFetch.mockImplementation(async () => ({
            json: async () => ({ success: false, error: { code: "INTERNAL_ERROR", message: "proxy" } }),
        }));
        rejectLogin("k");
        release();
        await settle(BALANCE_POLL_MS * 2);
        expect(liveBalanceSync.problem).toBe("rejected");
    });

    it("forgets a rejected login once the account was read", async () => {
        await loaded();
        rejectLogin("k");
        await settle(0);
        expect(liveBalanceSync.problem).toBeNull();
        signedFetch.mockImplementation(async () => refusal("10001", "Network Error"));
        await settle(BALANCE_POLL_MS);
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("keeps blaming the key when a login is rejected after an account read was", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        signedFetch.mockImplementation(async () => refusal("10005", "busy"));
        rejectLogin("k");
        await settle(BALANCE_POLL_MS);
        expect(liveBalanceSync.problem).toBe("rejected");
    });

    it("keeps blaming the key for a rejected login while the venue is unreachable", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => {
            throw new Error("offline");
        });
        rejectLogin("k");
        await settle(BALANCE_POLL_MS * 3);
        expect(liveBalanceSync.problem).toBe("rejected");
    });

    it("keeps blaming the key once an account read was refused too", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        rejectLogin("k");
        await settle(0);
        signedFetch.mockImplementation(async () => refusal("10005", "busy"));
        await settle(BALANCE_POLL_MS * 2);
        expect(liveBalanceSync.problem).toBe("rejected");
    });

    it("ignores a rejected login of a key that is no longer in use", async () => {
        await loaded();
        rejectLogin("an-old-key");
        expect(liveBalanceSync.problem).toBeNull();
    });

    it("blocks neither closes, cancels nor bots", async () => {
        await loaded();
        signedFetch.mockImplementation(async () => refusal("10003"));
        await settle(BALANCE_POLL_MS);
        for (const kind of ["reduce", "cancel", "bulk"] as const) {
            expect(exposureRefusal({ ...open(100), kind } as OrderIntent)).toBeNull();
        }
        expect(exposureRefusal({ ...open(100), origin: "bot" } as OrderIntent)).toBeNull();
        // A grid without a measured margin is refused for that, not for the key.
        expect(exposureRefusal({ ...open(100), kind: "grid" } as OrderIntent)).toBe("orderGate.availableMarginUnmeasured");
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
