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
 */

import { untrack } from "svelte";
import { Decimal } from "decimal.js";
import { settingsState } from "./settings.svelte";
import { keysForActiveAccount } from "./settings/accounts";
import { hasCompleteCredentials } from "./accountVerification.svelte";
import { accountState } from "./account.svelte";
import { tradeState } from "./trade.svelte";
import { paperState } from "./paperTrading.svelte";
import { accountEpoch } from "../services/accountEpoch.svelte";
import { accountReadOrder } from "../services/accountReadOrder";
import { registerBalanceBasis } from "../services/orderGate";
import { appFetch } from "../lib/appAuth";
import { exchangeSignedFetch } from "../utils/exchange/browserSigning";
import { buildAccountQueryParams } from "../utils/exchange/venueQueries";
import { unwrapApiEnvelope } from "../utils/utils";
import { logger } from "../services/logger";

/** Reconciliation interval (decision D3). */
export const BALANCE_POLL_MS = 5_000;
/** Two missed polls: the reading no longer backs a new order. */
export const BALANCE_MAX_AGE_MS = 10_000;
/** Settles the keystroke-per-rotation of a key being typed. */
const IDENTITY_DEBOUNCE_MS = 400;
/** A read older than this no longer blocks the next one. */
const IN_FLIGHT_TIMEOUT_MS = 8_000;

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
 * A venue that states `equity` (Bitget UTA) already includes PnL, and its
 * `available` is not a wallet component, so gains are subtracted from equity.
 */
export function sizingBasis(snapshot: AccountSnapshot): Decimal | null {
    try {
        const pnl = new Decimal(snapshot.totalUnrealizedPnL || "0");
        const basis = snapshot.equity
            ? new Decimal(snapshot.equity).minus(Decimal.max(0, pnl))
            : new Decimal(snapshot.available)
                  .plus(snapshot.margin || "0")
                  .plus(snapshot.frozen || "0")
                  .plus(Decimal.min(0, pnl));
        return basis.isFinite() ? Decimal.max(0, basis) : null;
    } catch {
        return null;
    }
}

class LiveBalanceSync {
    /** `off` means paper mode or no usable credentials. */
    status = $state<"off" | "loading" | "live" | "stale">("off");
    /** The number the trader typed, while it overrides the account. */
    manual = $state<string | null>(null);
    /** Why the last read failed, as the venue or the transport worded it. */
    lastError: unknown = null;

    private basis = $state<Decimal | null>(null);
    private readAt = 0;
    private epoch = -1;
    private written: string | null = null;
    private readSeq = 0;
    private appliedSeq = 0;
    private inFlightSince = 0;
    private wasPaper = false;

    /** The basis a live order may use right now, or null. */
    confirmedBasis(): Decimal | null {
        if (this.status === "off" || this.epoch !== accountEpoch.seq) return null;
        if (Date.now() - this.readAt > BALANCE_MAX_AGE_MS) return null; // audit: safe — epoch-ms age
        return this.basis;
    }

    private credentials() {
        const provider = settingsState.apiProvider || "bitunix";
        const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);
        if (paperState.enabled || !hasCompleteCredentials(keys, provider)) return null;
        return { provider, keys };
    }

    /** Reads the account now. Resolves false when nothing was confirmed. */
    async refresh(): Promise<boolean> {
        const creds = this.credentials();
        if (!creds) return false;
        const { provider, keys } = creds;
        const session = accountEpoch.current();
        const seq = ++this.readSeq;
        const ticket = accountReadOrder.begin();
        this.inFlightSince = Date.now(); // audit: safe — epoch-ms timestamp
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
            const { data, message } = unwrapApiEnvelope<AccountSnapshot>(await response.json());
            const basis = data ? sizingBasis(data) : null;
            // A response from another session, or older than one already
            // applied, describes nothing that is on screen now.
            if (!accountEpoch.isCurrent(session) || seq < this.appliedSeq) return false;
            if (!data || !basis) {
                this.lastError = message ? new Error(message) : null;
                this.markStale();
                return false;
            }
            this.appliedSeq = seq;
            if (accountReadOrder.mayApply(ticket)) {
                accountState.hydrateBalance(
                    {
                        available: String(data.available),
                        margin: String(data.margin),
                        frozen: String(data.frozen ?? "0"),
                    },
                    "live",
                );
                accountState.setPositionMode(data.positionMode ?? "");
            }
            this.basis = basis;
            this.epoch = session.seq;
            this.readAt = Date.now(); // audit: safe — epoch-ms timestamp
            this.status = "live";
            return true;
        } catch (error) {
            logger.debug("api", "liveBalanceSync: account read failed", error instanceof Error ? error : undefined);
            if (accountEpoch.isCurrent(session)) {
                this.lastError = error;
                this.markStale();
            }
            return false;
        } finally {
            if (seq === this.readSeq) this.inFlightSince = 0;
        }
    }

    /** An explicit read hands the field back to the account. */
    async refreshAndFollow(): Promise<boolean> {
        this.manual = null;
        return this.refresh();
    }

    private markStale(): void {
        if (this.status === "live") this.status = "stale";
    }

    private tick(): void {
        if (Date.now() - this.readAt > BALANCE_MAX_AGE_MS) this.markStale(); // audit: safe — epoch-ms age
        if (this.inFlightSince && Date.now() - this.inFlightSince < IN_FLIGHT_TIMEOUT_MS) return; // audit: safe — epoch-ms age
        void this.refresh();
    }

    /** The account on screen changed: forget everything about the old one. */
    private reset(hasCredentials: boolean): void {
        const leavingPaper = this.wasPaper && !paperState.enabled;
        this.wasPaper = paperState.enabled;
        const carried = this.written !== null && tradeState.accountSize === this.written;
        this.basis = null;
        this.readAt = 0;
        this.manual = null;
        this.written = null;
        this.inFlightSince = 0;
        this.status = hasCredentials ? "loading" : "off";
        // No number from another account or from the simulator survives.
        if (!paperState.enabled && (hasCredentials || leavingPaper || carried)) {
            tradeState.update((s) => ({ ...s, accountSize: "" }));
        }
    }

    start(): () => void {
        registerBalanceBasis(() => this.confirmedBasis());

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
                    void this.refresh();
                    // Positions and orders were cleared with the session too.
                    accountState.requestSync();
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
            registerBalanceBasis(null);
        };
    }
}

export const liveBalanceSync = new LiveBalanceSync();
