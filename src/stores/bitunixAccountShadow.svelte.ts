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
 * FEAT-0967 — Bitunix account sync, shadow mode: the lifecycle.
 *
 * Runs while Bitunix is the live venue with usable keys, independent of any
 * panel. Every 5 s it reconciles positions and resting orders against the
 * store (see `accountShadow.ts`), hears the balance owner's own
 * reconciliation, counts account switches and private-stream reconnects,
 * and watches the gate's verdicts. It refuses nothing and writes nothing to
 * the account store.
 *
 * The evidence is read in DevTools: `cachyAccountSyncShadow.report()` for the
 * promotion criteria, `.records()` for every divergence and would-refuse.
 */

import { untrack } from "svelte";
import { settingsState } from "./settings.svelte";
import { keysForActiveAccount } from "./settings/accounts";
import { hasCompleteCredentials } from "./accountVerification.svelte";
import { accountState } from "./account.svelte";
import { paperState } from "./paperTrading.svelte";
import { liveBalanceSync, registerBalanceReconcileObserver } from "./liveBalanceSync.svelte";
import { accountEpoch } from "../services/accountEpoch.svelte";
import { registerAccountSyncObserver } from "../services/orderGate";
import { appFetch } from "../lib/appAuth";
import { exchangeSignedFetch } from "../utils/exchange/browserSigning";
import {
    buildPendingOrdersQueryParams,
    buildPositionsQueryParams,
    PENDING_ORDERS_PAGE,
} from "../utils/exchange/venueQueries";
import { unwrapApiEnvelope } from "../utils/utils";
import type { NormalizedOrder, NormalizedPosition } from "../types/exchange";
import { logger } from "../services/logger";
import { AccountShadow, decimalShape, type Entry, type ListRead } from "../services/accountSync/accountShadow";
import { ShadowLog, type ShadowReport } from "../services/accountSync/shadowLog";

/** Decision D3. */
export const SHADOW_RECONCILE_MS = 5_000;
/** A read older than this no longer blocks the next one, and its answer is ignored. */
const IN_FLIGHT_TIMEOUT_MS = 8_000;
/** Settles the keystroke-per-rotation of a key being typed, as liveBalanceSync does. */
const IDENTITY_DEBOUNCE_MS = 400;
const VENUE = "bitunix";

function credentials() {
    if (settingsState.apiProvider !== VENUE || paperState.enabled) return null;
    const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, VENUE);
    return hasCompleteCredentials(keys, VENUE) ? keys : null;
}

function signedKeys() {
    const keys = credentials();
    if (!keys) return null;
    return { apiKey: keys.key, apiSecret: keys.secret, passphrase: keys.passphrase };
}

/*
 * The compared fields: what defines the exposure (side, size, entry,
 * leverage, margin mode) and what a resting order would do (side, type,
 * quantity, price, filled part, attached TP/SL). Not compared: mark and
 * liquidation price and unrealised PnL, which move without a push, and
 * `reduceOnly`, which the order channel never carries (BUG-0058-era store
 * gap) — comparing it would only measure that known gap.
 */
interface PositionFields {
    positionId?: string;
    side?: string;
    size?: unknown;
    entryPrice?: unknown;
    leverage?: unknown;
    marginMode?: string;
}

function positionEntry(p: PositionFields, index: number, symbol: string): Entry {
    // Same fallback id and defaults `hydratePositions` applies.
    const side = String(p.side || "long").toLowerCase();
    const id = p.positionId ?? `${symbol}-${p.side}-${index}`;
    return {
        id: String(id),
        shape: [
            side,
            decimalShape(p.size as string),
            decimalShape(p.entryPrice as string),
            decimalShape(p.leverage as string),
            String(p.marginMode || "cross").toLowerCase(),
        ].join("|"),
    };
}

interface OrderFields {
    orderId?: unknown;
    id?: unknown;
    side?: string;
    type?: string;
    amount?: unknown;
    price?: unknown;
    filled?: unknown;
    tpPrice?: unknown;
    slPrice?: unknown;
}

function orderEntry(o: OrderFields): Entry {
    return {
        id: String(o.orderId ?? o.id ?? ""),
        shape: [
            String(o.side || "buy").toLowerCase(),
            String(o.type || "limit").toLowerCase(),
            decimalShape(o.amount as string),
            decimalShape(o.price as string),
            decimalShape(o.filled as string),
            decimalShape(o.tpPrice as string),
            decimalShape(o.slPrice as string),
        ].join("|"),
    };
}

async function readPositions(): Promise<ListRead> {
    const keys = signedKeys();
    if (!keys) return { ok: false };
    const response = await exchangeSignedFetch({
        cachyPath: "/api/positions",
        keys,
        venue: VENUE,
        payload: { exchange: VENUE },
        queryParams: buildPositionsQueryParams(VENUE),
        headers: { "X-Provider": VENUE },
        fetchFn: appFetch,
    });
    if (!response.ok) return { ok: false };
    const { data } = unwrapApiEnvelope<{ positions: NormalizedPosition[] }>(await response.json());
    if (!data || !Array.isArray(data.positions)) return { ok: false };
    return {
        ok: true,
        complete: true,
        entries: data.positions.map((p, i) => positionEntry(p, i, p.symbol)),
    };
}

async function readOpenOrders(): Promise<ListRead> {
    const keys = signedKeys();
    if (!keys) return { ok: false };
    const response = await exchangeSignedFetch({
        cachyPath: "/api/orders",
        keys,
        venue: VENUE,
        action: "pending",
        payload: { exchange: VENUE, type: "pending" },
        queryParams: buildPendingOrdersQueryParams(VENUE),
        headers: { "X-Provider": VENUE },
        fetchFn: appFetch,
    });
    if (!response.ok) return { ok: false };
    const data = (await response.json()) as { error?: unknown; orders?: NormalizedOrder[] };
    // An absent list is a failed read, never an empty book.
    if (data.error || !Array.isArray(data.orders)) return { ok: false };
    return {
        ok: true,
        // One page only: a full page cannot prove there is no second one.
        complete: data.orders.length < PENDING_ORDERS_PAGE,
        entries: data.orders.map(orderEntry),
    };
}

/**
 * A failed or hung read is an inconclusive cycle; the reason goes to the
 * debug log only. The request itself is not aborted — its answer is ignored.
 */
function guarded(read: () => Promise<ListRead>, name: string): () => Promise<ListRead> {
    return async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<ListRead>((resolve) => {
            timer = setTimeout(() => resolve({ ok: false }), IN_FLIGHT_TIMEOUT_MS);
        });
        try {
            return await Promise.race([read(), timeout]);
        } catch (error) {
            logger.debug("api", `[AccountSyncShadow] ${name} read failed`, error instanceof Error ? error : undefined);
            return { ok: false };
        } finally {
            clearTimeout(timer);
        }
    };
}

function storageOrNull(): Storage | null {
    try {
        return typeof localStorage === "undefined" ? null : localStorage;
    } catch {
        return null;
    }
}

/**
 * The venue's private-stream gap feed (`onPrivateStreamGap` in the Bitunix
 * WS service), passed in by the app shell: stores do not import venue
 * modules (FEAT-0016).
 */
export type StreamGapSource = (
    listener: (phase: "teardown" | "aborted" | "resume") => void,
) => () => void;

interface ShadowConsole {
    report(): ShadowReport;
    records(): ReturnType<ShadowLog["records"]>;
    clear(): void;
}

class BitunixAccountShadow {
    private shadow: AccountShadow | null = null;
    private inFlightSince = 0;

    private async cycle(): Promise<void> {
        const shadow = this.shadow;
        if (!shadow || !credentials()) return;
        if (this.inFlightSince && Date.now() - this.inFlightSince < IN_FLIGHT_TIMEOUT_MS) return; // audit: safe — epoch-ms age
        const started = Date.now(); // audit: safe — epoch-ms timestamp
        this.inFlightSince = started;
        try {
            const results = await Promise.allSettled([shadow.reconcile("positions"), shadow.reconcile("openOrders")]);
            for (const result of results) {
                if (result.status === "rejected") {
                    logger.warn("general", "[AccountSyncShadow] reconciliation failed", result.reason instanceof Error ? result.reason : undefined);
                }
            }
        } finally {
            if (this.inFlightSince === started) this.inFlightSince = 0;
        }
    }

    start(onStreamGap: StreamGapSource): () => void {
        const log = new ShadowLog(storageOrNull());
        const shadow = new AccountShadow({
            epoch: accountEpoch,
            log,
            now: Date.now,
            readVenue: {
                positions: guarded(readPositions, "positions"),
                openOrders: guarded(readOpenOrders, "open orders"),
            },
            readStore: {
                positions: () => ({
                    revision: accountState.positionsLiveRevision,
                    entries: accountState.positions.map((p, i) => positionEntry(
                        {
                            positionId: p.positionId,
                            side: p.side,
                            size: p.size.toString(),
                            entryPrice: p.entryPrice.toString(),
                            leverage: p.leverage.toString(),
                            marginMode: p.marginMode,
                        },
                        i,
                        p.symbol,
                    )),
                }),
                openOrders: () => ({
                    revision: accountState.openOrdersLiveRevision,
                    entries: accountState.openOrders.map((o) => orderEntry({
                        orderId: o.orderId,
                        side: o.side,
                        type: o.type,
                        amount: o.amount.toString(),
                        price: o.price.toString(),
                        filled: o.filled.toString(),
                        tpPrice: o.tpPrice,
                        slPrice: o.slPrice,
                    })),
                }),
            },
            balanceStamp: () => liveBalanceSync.readStamp(),
        });
        this.shadow = shadow;

        registerAccountSyncObserver((intent, verdict) => {
            if (credentials()) shadow.observe(intent, verdict);
        });
        registerBalanceReconcileObserver((venue, outcome, detail) => {
            if (venue === VENUE && credentials()) shadow.noteBalance(outcome, detail);
        });
        // Phases go to the log unfiltered, so a teardown and its resume are
        // never split by a credentials check; a switch drops a pending one.
        const stopGaps = onStreamGap((phase) => {
            if (phase !== "aborted") log.noteStreamGap(phase);
        });

        const consoleApi: ShadowConsole = {
            report: () => log.report(),
            records: () => log.records(),
            clear: () => log.clear(),
        };
        const host = globalThis as { cachyAccountSyncShadow?: ShadowConsole };
        host.cachyAccountSyncShadow = consoleApi;

        const flush = () => log.flush();
        if (typeof window !== "undefined") window.addEventListener("pagehide", flush);

        let identity: string | null = null;
        let wasRunning = false;
        const stop = $effect.root(() => {
            $effect(() => {
                const seq = accountEpoch.seq;
                const keys = credentials();
                const next = `${seq}|${settingsState.activeAccountId}|${keys?.key ?? ""}|${keys?.secret ?? ""}`;
                const running = keys !== null;

                untrack(() => {
                    // Reassigning settings without changing them is no switch.
                    if (next === identity) return;
                    const previous = identity;
                    identity = next;
                    // Counted while this owner runs against a live account.
                    if (previous !== null && previous.split("|")[0] !== String(seq) && (wasRunning || running)) {
                        log.noteSwitch();
                    }
                    wasRunning = running;
                    shadow.resetForEpoch();
                    this.inFlightSince = 0;
                });
                if (!running) return;

                let poll: ReturnType<typeof setInterval> | undefined;
                const settle = setTimeout(() => {
                    void this.cycle();
                    poll = setInterval(() => void this.cycle(), SHADOW_RECONCILE_MS);
                }, IDENTITY_DEBOUNCE_MS);
                // Background tabs throttle timers; returning reads at once.
                const onReturn = () => {
                    if (document.visibilityState !== "hidden") void this.cycle();
                };
                document.addEventListener("visibilitychange", onReturn);
                return () => {
                    clearTimeout(settle);
                    clearInterval(poll);
                    document.removeEventListener("visibilitychange", onReturn);
                };
            });
        });

        return () => {
            stop();
            stopGaps();
            registerAccountSyncObserver(null);
            registerBalanceReconcileObserver(null);
            if (typeof window !== "undefined") window.removeEventListener("pagehide", flush);
            log.flush();
            if (host.cachyAccountSyncShadow === consoleApi) delete host.cachyAccountSyncShadow;
            this.shadow = null;
        };
    }
}

export const bitunixAccountShadow = new BitunixAccountShadow();
