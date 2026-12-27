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
 * BUG-0947 — the one owner of the live account balance.
 *
 * It reads `/api/account` on every account, venue and mode change and then
 * every few seconds, fills Market Activity and the Account Balance field from
 * that one snapshot, and tells the order gate what a live open may size
 * against. No component lifecycle is involved, so a hidden panel cannot leave
 * the number stale.
 *
 * Being the one regular account read, it is also what notices that the venue
 * rejects the key or no longer answers (`problem`, BUG-1020).
 */

import { untrack } from "svelte";
import { Decimal } from "decimal.js";
import { settingsState } from "./settings.svelte";
import { keysForActiveAccount, type ExchangeProvider } from "./settings/accounts";
import {
    accountVerification,
    credentialFingerprint,
    hasCompleteCredentials,
    subjectFor,
    type AccountVerificationFailure,
} from "./accountVerification.svelte";
import { accountState } from "./account.svelte";
import { tradeState } from "./trade.svelte";
import { paperState } from "./paperTrading.svelte";
import { accountEpoch, type AccountSession } from "../services/accountEpoch.svelte";
import { accountReadOrder } from "../services/accountReadOrder";
import { registerApiKeyRejected, registerBalanceBasis } from "../services/orderGate";
import { appFetch } from "../lib/appAuth";
import { exchangeSignedFetch } from "../utils/exchange/browserSigning";
import { refusesApiKey, venueCodeOf } from "../utils/exchange/apiKeyRefusal";
import { buildAccountQueryParams } from "../utils/exchange/venueQueries";
import { unwrapApiEnvelope } from "../utils/utils";
import { logger } from "../services/logger";
import { presetBudget } from "../services/presetBudget";

/** Reconciliation interval (decision D3). */
export const BALANCE_POLL_MS = 5_000;
/** Two missed polls: the reading no longer backs a new order. */
export const BALANCE_MAX_AGE_MS = 10_000;
/** Settles the keystroke-per-rotation of a key being typed. */
const IDENTITY_DEBOUNCE_MS = 400;
/** A read older than this no longer blocks the next one. */
const IN_FLIGHT_TIMEOUT_MS = 8_000;
/** The trader's own budget, so a reload does not replace it with the wallet. */
const MANUAL_KEY = "cachy_balance_manual";

function storedManual(): string | null {
    try {
        return localStorage.getItem(MANUAL_KEY);
    } catch {
        return null;
    }
}

function storeManual(value: string | null): void {
    try {
        if (value === null) localStorage.removeItem(MANUAL_KEY);
        else localStorage.setItem(MANUAL_KEY, value);
    } catch (error) {
        logger.debug("api", "liveBalanceSync: could not store the typed balance", error instanceof Error ? error : undefined);
    }
}

export interface AccountSnapshot {
    available: string;
    margin: string;
    frozen?: string;
    totalUnrealizedPnL?: string;
    equity?: string;
    positionMode?: string;
}

/**
 * What a new position may be sized against (decision D2): the wallet, reduced
 * by unrealised losses and never raised by unrealised gains.
 *
 * Bitget UTA states `equity`, which already includes PnL, and its `available`
 * is not a wallet component, so gains are subtracted from equity. A Bitget
 * answer without it is unreadable rather than summed the Bitunix way.
 */
export function sizingBasis(snapshot: AccountSnapshot, venue: string): Decimal | null {
    try {
        const pnl = new Decimal(snapshot.totalUnrealizedPnL || "0");
        if (venue === "bitget" && !snapshot.equity) return null;
        const basis = venue === "bitget"
            ? new Decimal(snapshot.equity!).minus(Decimal.max(0, pnl))
            : new Decimal(snapshot.available)
                  .plus(snapshot.margin || "0")
                  .plus(snapshot.frozen || "0")
                  .plus(Decimal.min(0, pnl));
        return basis.isFinite() ? Decimal.max(0, basis) : null;
    } catch {
        return null;
    }
}

export type BalanceReconcileOutcome = "agree" | "diverge" | "inconclusive";

/**
 * FEAT-0967 — what a balance read found against the balance the store held
 * (pushed or read before). Observation only: the read is applied as before.
 */
export type BalanceReconcileObserver = (
    venue: string,
    outcome: BalanceReconcileOutcome,
    detail: string,
) => void;

let balanceReconcileObserver: BalanceReconcileObserver | null = null;

export function registerBalanceReconcileObserver(fn: BalanceReconcileObserver | null): void {
    balanceReconcileObserver = fn;
}

type HeldBalance = { available: Decimal; total: Decimal } | undefined;

/**
 * What the store held before a read is applied; never throws. A live balance
 * that lost its measurement (the private stream dropped) is still what the
 * trader saw, and a change missed during that gap is exactly what a first
 * read after it has to be able to show. A paper snapshot is never compared.
 */
function heldBalance(): HeldBalance {
    try {
        const live = accountState.readUsdtBalance("live");
        if (live) return live;
        if (accountState.snapshotMode !== undefined) return undefined;
        const asset = accountState.assets.find((a) => a.currency === "USDT");
        return asset ? { available: asset.available, total: asset.total } : undefined;
    } catch {
        return undefined;
    }
}

/** A first read has nothing to agree with. Never throws. */
function compareBalance(held: HeldBalance, data: AccountSnapshot): { outcome: BalanceReconcileOutcome; detail: string } {
    if (!held) return { outcome: "inconclusive", detail: "" };
    try {
        const available = new Decimal(data.available);
        const total = available.plus(data.margin || "0").plus(data.frozen || "0");
        const sameAvailable = held.available.eq(available);
        const sameTotal = held.total.eq(total);
        return sameAvailable && sameTotal
            ? { outcome: "agree", detail: "" }
            : {
                  outcome: "diverge",
                  detail: `available ${sameAvailable ? "same" : "differs"}, total ${sameTotal ? "same" : "differs"}`,
              };
    } catch {
        return { outcome: "inconclusive", detail: "unreadable" };
    }
}

/**
 * Runs after the read is applied and its status set, so nothing an observer
 * does can change what the balance owner applied or confirms.
 */
function notifyBalanceReconcile(venue: string, outcome: BalanceReconcileOutcome, detail: string): void {
    try {
        balanceReconcileObserver?.(venue, outcome, detail);
    } catch (error) {
        try {
            logger.warn("api", "liveBalanceSync: balance reconcile observer failed", error instanceof Error ? error : undefined);
        } catch {
            // The logger itself failed; the balance read stands regardless.
        }
    }
}

/**
 * BUG-1020 — why the figures on screen are not backed by the account.
 * `rejected`: the venue refuses the key. `unconfirmed`: a read failed and none
 * succeeded within `BALANCE_MAX_AGE_MS` (or at all with this key), or the key
 * was replaced after a problem and the new one has not been read with yet.
 */
export type AccountProblem = "rejected" | "unconfirmed";

/** Subscribes to rejected private logins; the listener gets the key used. */
export type LoginRejectedFeed = (listener: (apiKey: string) => void) => () => void;

class LiveBalanceSync {
    /** `off` means paper mode or no usable credentials. */
    status = $state<"off" | "loading" | "live" | "stale">("off");
    problem = $state<AccountProblem | null>(null);
    /** The number the trader typed, while it overrides the account. */
    manual = $state<string | null>(null);
    /** Why the last read failed, as the venue or the transport worded it. */
    lastError: unknown = null;

    private basis = $state<Decimal | null>(null);
    private readAt = 0;
    /**
     * FEAT-0967: the last read that confirmed the balance — applied, not
     * overtaken by a push — stamped when it was issued. Separate from
     * `readAt`, which keeps gating `confirmedBasis` exactly as before.
     */
    private confirmedStamp: { at: number; epoch: number } | null = null;
    private epoch = -1;
    private written: string | null = null;
    private readSeq = 0;
    private appliedSeq = 0;
    /** The last read sent before the key was rejected; none up to it can clear that. */
    private rejectedSeq = 0;
    /** Only the private login refused the key so far, no account read. */
    private rejectedByLoginOnly = false;
    private inFlightSince = 0;
    private wasPaper = false;
    private identity: string | null = null;
    private hadCredentials = false;

    /**
     * When the basis was last read and under which epoch (FEAT-0967), or null
     * before the first read of this session. Age is the reader's question.
     */
    readStamp(): { at: number; epoch: number } | null {
        if (this.status === "off") return null;
        return this.confirmedStamp;
    }

    /** The basis a live order may use right now, or null. */
    confirmedBasis(): Decimal | null {
        if (this.status === "off" || this.problem === "rejected" || this.epoch !== accountEpoch.seq) return null;
        if (Date.now() - this.readAt > BALANCE_MAX_AGE_MS) return null; // audit: safe — epoch-ms age
        return this.basis;
    }

    private credentials() {
        const provider = settingsState.apiProvider || "bitunix";
        const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);
        if (paperState.enabled || !hasCompleteCredentials(keys, provider)) return null;
        return { provider, keys };
    }

    /** A value the trader chose (typed or from a preset) overrides the account. */
    adopt(value: string): void {
        this.manual = value;
        storeManual(value);
    }

    /** Whether an answer still belongs to the session and the key in use. */
    private isCurrent(session: AccountSession, fingerprint: string): boolean {
        const creds = this.credentials();
        return creds !== null && accountEpoch.isCurrent(session) && credentialFingerprint(creds.keys) === fingerprint;
    }

    /**
     * Reads the account now. Resolves false when the read failed, and null when
     * the account changed underneath it.
     */
    async refresh(): Promise<boolean | null> {
        const creds = this.credentials();
        if (!creds) return false;
        const { provider, keys } = creds;
        const fingerprint = credentialFingerprint(keys);
        const session = accountEpoch.current();
        const seq = ++this.readSeq;
        const ticket = accountReadOrder.begin();
        const verdictSeq = accountVerification.issueSeq();
        const wsAt = accountState.balanceWsAt;
        const issuedAt = Date.now(); // audit: safe — epoch-ms timestamp
        this.inFlightSince = issuedAt;
        try {
            const response = await exchangeSignedFetch({
                cachyPath: "/api/account",
                keys: { apiKey: keys.key, apiSecret: keys.secret, passphrase: keys.passphrase },
                venue: provider,
                payload: { exchange: provider },
                queryParams: buildAccountQueryParams(provider),
                headers: { "X-Provider": provider },
                fetchFn: appFetch,
            });
            const json = await response.json();
            const { data, message } = unwrapApiEnvelope<AccountSnapshot>(json);
            const basis = data ? sizingBasis(data, provider) : null;
            // A response for another session or key, or older than one already
            // applied, describes nothing that is on screen now.
            if (!this.isCurrent(session, fingerprint) || seq < this.appliedSeq) return null;
            if (!data || !basis) {
                this.lastError = message ? new Error(message) : null;
                const venueCode = venueCodeOf(json);
                if (refusesApiKey(provider, venueCode)) {
                    // A newer read by the side panel is the better answer.
                    if (!accountReadOrder.mayApply(ticket)) return null;
                    this.reject(provider, fingerprint, seq, verdictSeq, venueCode);
                    return false;
                }
                // The venue answers this key with something else, so the login
                // may have failed for another reason, such as the clock.
                if (this.rejectedByLoginOnly && venueCode !== undefined && seq > this.rejectedSeq) {
                    this.rejectedByLoginOnly = false;
                    this.problem = "unconfirmed";
                    this.basis = null;
                    this.recordFailure("unreachable", provider, fingerprint, verdictSeq, venueCode);
                }
                this.readFailed();
                return false;
            }
            // A newer read already landed; it is the better answer.
            if (!accountReadOrder.mayApply(ticket)) return this.confirmedBasis() ? true : null;
            this.appliedSeq = seq;
            // A wallet push that arrived while this was in flight is newer.
            const applied = accountState.balanceWsAt === wsAt;
            const held = applied ? heldBalance() : undefined;
            if (applied) {
                accountState.hydrateBalance(
                    {
                        available: String(data.available),
                        margin: String(data.margin),
                        frozen: String(data.frozen ?? "0"),
                    },
                    "live",
                );
            }
            // Bitget states no mode here; writing nothing would erase the one
            // its positions supplied, and closes are built from it.
            if (data.positionMode) accountState.setPositionMode(data.positionMode);
            this.basis = basis;
            this.epoch = session.seq;
            this.readAt = Date.now(); // audit: safe — epoch-ms timestamp
            this.lastError = null;
            this.status = "live";
            if (this.problem !== null && seq > this.rejectedSeq) this.recovered(provider, fingerprint, verdictSeq);
            // Push and REST were never compared when a push overtook the
            // read: the previous confirmation stands and ages, none is added.
            if (applied) this.confirmedStamp = { at: issuedAt, epoch: session.seq };
            const { outcome, detail } = applied
                ? compareBalance(held, data)
                : { outcome: "inconclusive" as const, detail: "push during read" };
            notifyBalanceReconcile(provider, outcome, detail);
            return true;
        } catch (error) {
            logger.debug("api", "liveBalanceSync: account read failed", error instanceof Error ? error : undefined);
            if (this.isCurrent(session, fingerprint)) {
                this.lastError = error;
                this.readFailed();
                return false;
            }
            return null;
        } finally {
            if (seq === this.readSeq) this.inFlightSince = 0;
        }
    }

    /** An explicit read hands the field back to the account. */
    async refreshAndFollow(): Promise<boolean | null> {
        this.manual = null;
        this.written = tradeState.accountSize;
        storeManual(null);
        return this.refresh();
    }

    private markStale(): void {
        if (this.status === "live") this.status = "stale";
    }

    private readFailed(): void {
        this.markStale();
        if (this.problem === null && Date.now() - this.readAt > BALANCE_MAX_AGE_MS) this.problem = "unconfirmed"; // audit: safe — epoch-ms age
    }

    /** The venue refuses the key. `seq` is the last read that cannot disprove it. */
    private reject(
        provider: ExchangeProvider,
        fingerprint: string,
        seq: number,
        verdictSeq: number,
        errorCode?: string,
    ): void {
        this.markStale();
        this.rejectedSeq = seq;
        const known = this.problem === "rejected";
        this.rejectedByLoginOnly = errorCode === undefined && (!known || this.rejectedByLoginOnly);
        // Recorded on a change only, so the settings card does not flicker.
        if (known) return;
        this.problem = "rejected";
        this.recordFailure("rejected", provider, fingerprint, verdictSeq, errorCode);
    }

    /** Tells the settings card, unless a newer read has already settled there. */
    private recordFailure(
        failure: AccountVerificationFailure,
        provider: ExchangeProvider,
        fingerprint: string,
        seq: number,
        errorCode?: string,
    ): void {
        const subject = subjectFor(provider);
        if (!subject || accountVerification.isSuperseded(subject, seq)) return;
        accountVerification.recordFailure(subject, failure, { fingerprint, seq, errorCode });
    }

    /** The account answers again: positions and orders may have moved meanwhile. */
    private recovered(provider: ExchangeProvider, fingerprint: string, verdictSeq: number): void {
        const subject = subjectFor(provider);
        // The settings check asked later and may have been refused: the next
        // poll decides.
        if (!subject || accountVerification.isSuperseded(subject, verdictSeq)) return;
        this.problem = null;
        this.rejectedByLoginOnly = false;
        accountVerification.recordSuccess(subject, { fingerprint, seq: verdictSeq });
        accountState.requestSync("all");
    }

    /** The private stream's login was rejected. A read asks the venue again at once. */
    private loginRejected(apiKey: string): void {
        const creds = this.credentials();
        if (!creds || creds.provider !== "bitunix" || creds.keys.key !== apiKey) return;
        this.reject(creds.provider, credentialFingerprint(creds.keys), this.readSeq, accountVerification.issueSeq());
        void this.refresh();
    }

    private tick(): void {
        if (Date.now() - this.readAt > BALANCE_MAX_AGE_MS) this.markStale(); // audit: safe — epoch-ms age
        if (this.inFlightSince) {
            if (Date.now() - this.inFlightSince < IN_FLIGHT_TIMEOUT_MS) return; // audit: safe — epoch-ms age
            this.readFailed();
        }
        void this.refresh();
    }

    /**
     * The session rotated or the credentials changed. A different account, venue
     * or mode drops every number from the old one; an edited key on the same
     * account only withdraws the confirmation.
     */
    private reset(hasCredentials: boolean): void {
        const identity = `${settingsState.apiProvider}|${settingsState.activeAccountId}|${paperState.enabled}`;
        const switched = this.identity !== null && identity !== this.identity;
        const gained = hasCredentials && !this.hadCredentials;
        const lost = !hasCredentials && this.hadCredentials;
        const leavingPaper = this.wasPaper && !paperState.enabled;
        const carried = this.written !== null && tradeState.accountSize === this.written;
        this.identity = identity;
        this.hadCredentials = hasCredentials;
        this.wasPaper = paperState.enabled;

        this.basis = null;
        this.readAt = 0;
        // A confirmation of an earlier epoch stays for the sync condition to
        // age and name (`previousEpoch`); one that would still look current
        // is withdrawn.
        if (this.confirmedStamp && this.confirmedStamp.epoch === accountEpoch.seq) this.confirmedStamp = null;
        this.inFlightSince = 0;
        this.status = hasCredentials ? "loading" : "off";
        // The doubt stays until a read with the new key succeeds, also while
        // that key is still being typed.
        this.problem = this.problem !== null && !switched ? "unconfirmed" : null;
        this.rejectedByLoginOnly = false;
        if (!switched && !gained && !(lost && carried)) return;

        const stored = storedManual();
        const restored = !switched && hasCredentials && stored !== null && stored === tradeState.accountSize;
        this.manual = restored ? stored : null;
        this.written = null;
        if (switched) storeManual(null);
        // No number from another account or from the simulator survives.
        if (!restored && !paperState.enabled && (hasCredentials || leavingPaper || carried)) {
            tradeState.update((s) => ({ ...s, accountSize: "" }));
        }
    }

    start(onLoginRejected?: LoginRejectedFeed): () => void {
        registerBalanceBasis(() => this.confirmedBasis());
        registerApiKeyRejected(() => this.problem === "rejected");
        const stopLoginFeed = onLoginRejected?.((apiKey) => this.loginRejected(apiKey));
        presetBudget.adopt = (value) => this.adopt(value);

        const stop = $effect.root(() => {
            $effect(() => {
                void accountEpoch.seq;
                const creds = this.credentials();
                // Read every field a signature depends on, so an edit re-runs this.
                void creds?.keys.key;
                void creds?.keys.secret;
                void creds?.keys.passphrase;
                void settingsState.activeAccountId;
                void paperState.enabled;

                untrack(() => this.reset(creds !== null));
                if (!creds) return;

                let poll: ReturnType<typeof setInterval> | undefined;
                const settle = setTimeout(() => {
                    // Positions and orders were cleared with the session too.
                    // Asked first, so this read holds the newer ticket.
                    accountState.requestSync("all");
                    void this.refresh();
                    poll = setInterval(() => this.tick(), BALANCE_POLL_MS);
                }, IDENTITY_DEBOUNCE_MS);

                // Background tabs throttle timers; returning reads at once.
                const onReturn = () => {
                    if (document.visibilityState !== "hidden") this.tick();
                };
                document.addEventListener("visibilitychange", onReturn);

                return () => {
                    clearTimeout(settle);
                    clearInterval(poll);
                    document.removeEventListener("visibilitychange", onReturn);
                };
            });

            // The field follows the account until the trader types a value.
            $effect(() => {
                const basis = this.basis;
                if (basis === null || paperState.enabled) return;
                const next = basis.toString();
                if (this.manual !== null && tradeState.accountSize === this.manual) return;
                if (tradeState.accountSize === next) return;
                untrack(() => {
                    this.manual = null;
                    this.written = next;
                    tradeState.update((s) => ({ ...s, accountSize: next }));
                });
            });
        });

        return () => {
            stop();
            stopLoginFeed?.();
            registerBalanceBasis(null);
            registerApiKeyRejected(null);
            this.problem = null;
            presetBudget.adopt = null;
        };
    }
}

export const liveBalanceSync = new LiveBalanceSync();
