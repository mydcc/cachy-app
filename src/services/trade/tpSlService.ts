/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * Take-profit / stop-loss reads and writes — extracted from tradeService.ts
 * (FEAT-0342).
 *
 * TP/SL is the one domain with its own wire vocabulary (per-leg `tp*`/`sl*`
 * fields rather than `planType` + `triggerPrice`) and the only one whose
 * `kind` is "modify" even when it opens a plan: setting a stop reduces
 * exposure and must keep working while the kill switch is engaged. Keeping it
 * in its own module is what lets that stay legible.
 *
 * Everything it needs from the owner arrives as a port — the gate for writes,
 * the signed transport for reads, and the handful of store reads a service may
 * not perform itself (eslint.architecture.boundaries.js).
 */

import { Decimal } from "decimal.js";
import { logger } from "../logger";
import { omsService } from "../omsService";
import {
    normalizeTpSlRows,
    isRateLimitAnswer,
    TpSlPartialReadError,
    type VenueOrderId,
} from "../tpslNormalize";
import { formatApiNum } from "../../utils/utils";
import { buildTpslReadQueryParams } from "../../utils/exchange/venueQueries";
import type { GatePass, OrderOrigin } from "../orderGate";
import { BitunixApiError } from "./tradeErrors";
import {
    needsPositionSize,
    positionIdOfOrder,
    resolveRestingTpSlPlan,
    restingLevels,
    TPSL_MODIFY_REFUSALS,
    TpSlModifyRefusedError,
    type RestingLevel,
    type RestingTpSlLeg,
} from "./tpSlRestingPlan";
import {
    judgeStop,
    namesStop,
    readPositionStopPlan,
    type PositionStopPlan,
    type StopVerdict,
} from "./positionStopPlan";
import { readTpSlHistory } from "./tpSlHistoryRead";
import type { TpSlOrder } from "./tradeParams";
import type { PartialIntent } from "./payloadCodec";
import type { SessionPin } from "./dispatchSession";

/** Rows per page of the resting-plan read; the venue's documented maximum. */
const READ_PAGE = 100;
/** Pages read before a symbol with more plans is refused rather than guessed. */
const READ_MAX_PAGES = 5;
/** How long a modify waits for the venue's answer to the plan read. */
const READ_DEADLINE_MS = 10_000;

/**
 * The same for the first stop of a position just opened: it goes out unread
 * after that, because no stop is worse than a lost take-profit (ADR-0031).
 */
const FIRST_STOP_READ_DEADLINE_MS = 3_000;

/** The venue the UI is configured for; decides the envelope below. */
export type TpSlVenue = "bitunix" | "bitget";

/** The position a TP/SL request protects. */
export interface TpSlPositionContext {
    side: "long" | "short";
    entryPrice: Decimal;
    /** BUG-0881: see `DisplayedState.referencePrice`. */
    referencePrice?: Decimal | null;
}

export interface ModifyTpSlParams {
    orderId: VenueOrderId;
    symbol: string;
    planType: "PROFIT" | "LOSS";
    triggerPrice: string;
    qty?: string;
    stopType?: "LAST_PRICE" | "MARK_PRICE";
    context?: TpSlPositionContext;
    tickSize?: Decimal;
    /**
     * When the user confirmed, as `Date.now()` — BUG-0663.
     *
     * A chart drag is a modify the trader may not be looking at, so it obeys
     * the `modify-order` policy. The wire action `/api/tpsl` carries is
     * `"modify"`, which is not a catalogue member, so the gate would read the
     * wire action and find nothing to ask about; `confirmAs` below names the
     * policy action instead — but only on a request that confirmed. An
     * unconfirmed request names nothing and travels exactly as before, which
     * is what keeps the edit modal (same function, no dialog yet) working
     * under the toggle until it learns to ask.
     */
    confirmedAt?: number;
}

export interface PlacePositionTpSlParams {
    /** The bot protecting its own position, for the audit (BUG-0882). */
    auditBotId?: string;
    symbol: string;
    positionId: string;
    takeProfit?: { price: Decimal; stopType?: "LAST_PRICE" | "MARK_PRICE" };
    stopLoss?: { price: Decimal; stopType?: "LAST_PRICE" | "MARK_PRICE" };
    context?: TpSlPositionContext;
    tickSize?: Decimal;
}

/**
 * Adding a leg to the one position-wide plan a position may carry — BUG-0687.
 *
 * Same documented request shape as `PlacePositionTpSlParams`, because the
 * venue's `position/modify_order` takes the same fields as
 * `position/place_order` (`06_tp_sl.md`). It is a separate type anyway: the
 * two mean different things at the caller, and a signature that made them
 * interchangeable would let a future edit route an add through the endpoint
 * that replaces the plan.
 */
export interface ModifyPositionTpSlParams {
    /** The bot protecting its own position, for the audit (BUG-0882). */
    auditBotId?: string;
    symbol: string;
    positionId: string;
    takeProfit?: { price: Decimal; stopType?: "LAST_PRICE" | "MARK_PRICE" };
    stopLoss?: { price: Decimal; stopType?: "LAST_PRICE" | "MARK_PRICE" };
    context?: TpSlPositionContext;
    tickSize?: Decimal;
}

/** BUG-1040 — what the trader's form sends for the whole position. */
export interface SavePositionTpSlParams extends ModifyPositionTpSlParams {
    /**
     * The levels of the position plan the form was filled from. The plan that
     * rests when the request goes out must be this one: a level the trader
     * was not shown must not be dropped or put back.
     */
    shown: { takeProfit?: Decimal; stopLoss?: Decimal };
}

export interface SavedPositionTpSl {
    /** Levels that rested before a new plan was placed and rest no more. */
    lost: { leg: "takeProfit" | "stopLoss"; price: Decimal }[];
    /** Other levels rested, and whether they still do could not be read. */
    unchecked?: true;
}

/** BUG-1039 — the stop a bot wants on its position, and what it knows of it. */
export interface HoldPositionStopParams {
    symbol: string;
    positionId: string;
    side: "long" | "short";
    /** The widest the stop may be, as the venue would hold it. */
    price: Decimal;
    entryPrice: Decimal;
    /** A take-profit to set along with the stop, only where none rests. */
    takeProfit?: Decimal;
    /** The mark price, asked for when the stop is judged. */
    mark: () => Decimal | null;
    /** The price the bot last sent for this position. */
    own?: Decimal;
    /** The position was just opened and never had a stop. */
    first?: boolean;
    /** The position was read again and is still there: replace a passed stop. */
    restorePassed?: boolean;
    auditBotId?: string;
}

export type HeldPositionStop =
    /** The venue's stop was left alone. */
    | { kind: "kept"; price: Decimal; verdict: Exclude<StopVerdict, "passed" | "insufficient"> }
    /** The mark price is beyond the venue's stop: nothing sent, the position may be closing. */
    | { kind: "passed" }
    /** The plan could not be read or told apart: nothing sent. */
    | { kind: "unread" }
    | {
          kind: "sent";
          /** The stop it replaced; absent when there was none. */
          previous?: Decimal;
          /** Sent without reading first, and no take-profit rests now: one may have been lost. */
          takeProfitMayBeLost?: true;
      };

export interface PlaceTpSlParams {
    symbol: string;
    positionId: string;
    takeProfit?: {
        price: Decimal;
        qty: Decimal;
        stopType?: "LAST_PRICE" | "MARK_PRICE";
        orderType?: "LIMIT" | "MARKET";
        orderPrice?: Decimal;
    };
    stopLoss?: {
        price: Decimal;
        qty: Decimal;
        stopType?: "LAST_PRICE" | "MARK_PRICE";
        orderType?: "LIMIT" | "MARKET";
        orderPrice?: Decimal;
    };
    context?: TpSlPositionContext;
    tickSize?: Decimal;
}

export interface TpSlPorts {
    /** The order gate. Every write goes through it — there is no other path. */
    gatedRequest: <T>(intent: PartialIntent) => Promise<T>;
    /** The signed transport, for reads. Paper mode answers from the simulator. */
    signedRequest: <T>(
        endpoint: string,
        payload: Record<string, unknown>,
        pass?: GatePass,
        queryParams?: Record<string, string>,
        origin?: OrderOrigin,
        /** Run on the live path only, right before the request. */
        beforeSend?: () => Promise<void>,
    ) => Promise<T>;
    activeVenue(): TpSlVenue;
    /** Whether the active account carries both key and secret for that venue. */
    hasActiveKeys(): boolean;
    isPaperMode(): boolean;
    activeSymbol(): string | undefined;
    /** The size of an open position as the venue lists it now; undefined when it lists none. */
    readPositionSize(positionId: string): Promise<Decimal | undefined>;
    /**
     * Pins the account, venue and mode a modify starts under (BUG-1003). The
     * resting plan is read behind an await; the request built from it must
     * not be sent under another account.
     */
    pinSession(): SessionPin;
}

export interface TpSlService {
    fetchTpSlOrders(view?: "pending" | "history", options?: { background?: boolean }): Promise<TpSlOrder[]>;
    cancelTpSlOrder(order: TpSlOrder): Promise<unknown>;
    modifyTpSlOrder(params: ModifyTpSlParams): Promise<unknown>;
    savePositionTpSl(params: SavePositionTpSlParams): Promise<SavedPositionTpSl>;
    holdPositionStop(params: HoldPositionStopParams): Promise<HeldPositionStop>;
    placeTpSlOrder(params: PlaceTpSlParams): Promise<unknown>;
}

/**
 * Bitunix's "symbol not found" is exactly code 2, spelled into the route's
 * error text as `Bitunix API error code: 2 - …`. Anchored to that spelling:
 * `code: 20001` is a different answer, and an unrelated message merely
 * containing `code: 2` (a proxy quoting another service) is a failed read,
 * not a missing symbol — reading either as "no plan" is the failure
 * BUG-0941 is about.
 */
function isSymbolNotFound(message: string): boolean {
    return /Bitunix API error code: 2(?![\d.])/.test(message);
}

/** All reads of the pending list share this spacing: at most 9 requests in any second (BUG-1060). */
export const PENDING_READ_SPACING_MS = 112;

export function createTpSlService(ports: TpSlPorts): TpSlService {
    let lastPendingRequestAt = 0;
    let sendingPending = false;
    const waitingReads: (() => void)[] = [];
    const waitingBackground: (() => void)[] = [];

    /**
     * Waits for this request's turn, so no list is read in one burst. The
     * timer's reads go last: a read somebody waits on, such as the check that
     * a stop is in place, never queues behind them.
     */
    function pendingSlot(background: boolean): Promise<void> {
        return new Promise((resolve) => {
            (background ? waitingBackground : waitingReads).push(resolve);
            void sendInTurn();
        });
    }

    async function sendInTurn(): Promise<void> {
        if (sendingPending) return;
        sendingPending = true;
        while (waitingReads.length > 0 || waitingBackground.length > 0) {
            const wait = lastPendingRequestAt + PENDING_READ_SPACING_MS - Date.now();
            // A clock set back must not park the reads.
            if (wait > 0 && wait <= PENDING_READ_SPACING_MS) await new Promise((r) => setTimeout(r, wait));
            lastPendingRequestAt = Date.now();
            (waitingReads.shift() ?? waitingBackground.shift())?.();
        }
        sendingPending = false;
    }

    async function fetchTpSlOrders(
        view: "pending" | "history" = "pending",
        options: { background?: boolean } = {},
    ): Promise<TpSlOrder[]> {
        const provider = ports.activeVenue();
        const hasKeys = ports.hasActiveKeys();
        /*
         * Credentials are what a *venue* needs, and this read goes through
         * `signedRequest`, which answers from the simulator in paper mode
         * without touching the network (FEAT-0327).
         *
         * Not a mode branch: the request built below is identical either way.
         * This only stops the guard from refusing, before the seam is even
         * reached, a read that needs no credentials — which is what told
         * `orderPlacementService` that every simulated entry's stop was
         * missing, and reported a protected position as unprotected.
         */
        if (!ports.isPaperMode() && !hasKeys) {
            throw new Error("dashboard.alerts.noApiKeys");
        }

        if (provider === "bitunix") {
            const symbolsToFetch = new Set<string>();
            // Add current active symbol
            const active = ports.activeSymbol();
            if (active) symbolsToFetch.add(active);
            // Add all symbols with open positions
            const positions = omsService.getPositions();
            positions.forEach((p) => symbolsToFetch.add(p.symbol));
            // BUG-1017: the ended plans of a position just closed are wanted too.
            if (view === "history") {
                omsService.getSessionPositionSymbols().forEach((s) => symbolsToFetch.add(s));
            }

            const fetchList = symbolsToFetch.size > 0 ? Array.from(symbolsToFetch) : [undefined];
            const results: TpSlOrder[] = [];
            const failedSymbols: string[] = [];
            let unnamedFailure: Error | null = null;
            let rateLimited = false;
            // BUG-0941: a swallowed failure read as "no plans" downstream.
            const recordFailure = (sym: string | undefined, cause: string) => {
                if (isRateLimitAnswer(cause)) rateLimited = true;
                if (sym) failedSymbols.push(sym);
                else unnamedFailure = new Error(cause);
            };

            // Several reads, spread out over time: none may come from another account.
            const assertSameSession = ports.pinSession();

            // Rate limit handling: Batch requests (max 5 concurrent)
            const BATCH_SIZE = 5;
            for (let i = 0; i < fetchList.length; i += BATCH_SIZE) {
                const batch = fetchList.slice(i, i + BATCH_SIZE);
                await Promise.all(
                    batch.map(async (sym) => {
                        try {
                            const params: Record<string, unknown> = {};
                            if (sym) params.symbol = sym;

                            const read = (query: Record<string, unknown>, beforeSend?: () => Promise<void>) =>
                                ports
                                    .signedRequest<Record<string, unknown>>(
                                        "/api/tpsl",
                                        { exchange: "bitunix", action: view, params: query },
                                        undefined,
                                        buildTpslReadQueryParams(query),
                                        undefined,
                                        beforeSend,
                                    )
                                    .catch((e): Record<string, unknown> => {
                                        // Preserve rawMessage for classification if available
                                        const errMsg =
                                            e instanceof BitunixApiError && e.rawMessage
                                                ? e.rawMessage
                                                : e instanceof Error
                                                  ? e.message
                                                  : String(e);
                                        return { error: errMsg };
                                    }); // Hardened

                            const history = view === "history" ? await readTpSlHistory(sym, read) : undefined;
                            const data: Record<string, unknown> = history
                                ? { error: history.error, rows: history.rows }
                                : await read(params, async () => {
                                      await pendingSlot(options.background === true);
                                      // A queued request must not go out under another account.
                                      assertSameSession();
                                  });

                            if (data.error) {
                                if (!isSymbolNotFound(String(data.error))) {
                                    // Symbol not found. Forced: the cause has
                                    // to be visible in a release build, not
                                    // only with market logging switched on —
                                    // "my stop line vanished" is undiagnosable
                                    // without it (BUG-0941 Fix).
                                    logger.warn(
                                        "market",
                                        `TP/SL fetch warning for ${sym}: ${data.error}`,
                                        undefined,
                                        true,
                                    );
                                    recordFailure(sym, String(data.error));
                                }
                                return;
                            }
                            // BUG-0292: a Bitunix row carries both legs and
                            // names neither, so it has to be split into the
                            // one-plan-per-leg shape the store groups by.
                            // Pushing the raw rows through is what made
                            // `plansFor()` answer "no stop" for every
                            // position that had one.
                            const res = (Array.isArray(data) ? data : data.rows || []) as unknown[];
                            results.push(...normalizeTpSlRows(res));
                            if (history && !history.complete) failedSymbols.push(sym ?? "");
                        } catch (e: unknown) {
                            // Forced for the same reason as the venue-error
                            // branch above: release-visible cause (BUG-0941).
                            logger.warn("market", `TP/SL network error for ${sym}`, e, true);
                            recordFailure(sym, e instanceof Error ? e.message : String(e));
                        }
                    }),
                );
            }

            assertSameSession();

            // Deduplicate
            const uniqueOrders = new Map<string, TpSlOrder>();
            results.forEach((o) => {
                // `orderId` first, deliberately (BUG-0292): after the split it
                // is the *leg* id, and the two legs of one row share the row's
                // `id`. Keying on `id` would collapse a take-profit and its
                // stop into one entry and drop whichever arrived first.
                const id = o.orderId || o.id || o.planId;
                if (id) uniqueOrders.set(String(id), o);
            });
            const final = Array.from(uniqueOrders.values());
            // Sort by time (newest first)
            final.sort(
                (a: TpSlOrder, b: TpSlOrder) =>
                    (b.ctime || b.createTime || 0) - (a.ctime || a.createTime || 0),
            );
            if (unnamedFailure) throw unnamedFailure;
            if (failedSymbols.length > 0) {
                throw new TpSlPartialReadError(final, failedSymbols, rateLimited);
            }
            return final;
        }

        // Generic provider — live-Bitget never arrives here: its adapter
        // gates this read on SUPPORTS.tpSl (false) and resolves empty, so
        // no Bitunix-only envelope is ever signed with Bitget keys outside
        // paper mode, where the seam answers simulated.
        const data = await ports.signedRequest<Record<string, unknown>>(
            "/api/tpsl",
            { action: view },
            undefined,
            buildTpslReadQueryParams({}),
        );
        const list = (Array.isArray(data) ? data : data.orderList || data.rows || []) as TpSlOrder[];
        list.sort(
            (a: TpSlOrder, b: TpSlOrder) =>
                (b.ctime || b.createTime || 0) - (a.ctime || a.createTime || 0),
        );
        return list;
    }

    async function cancelTpSlOrder(order: TpSlOrder) {
        // `/api/tpsl` nests the order fields under `params`; the gate reads
        // symbol/orderId off the top level, so they are mirrored there. The
        // route ignores the extra keys.
        //
        // `sourceOrderId` first (BUG-0292): `orderId` on a normalised plan is
        // the leg id this app invented ("123-tp"), which the venue has never
        // heard of. The row id it was split from is the one that cancels
        // something. Falls back to `orderId` for plans that were never split —
        // the generic non-Bitunix path produces those.
        const orderId = order.sourceOrderId || order.orderId || order.id;
        return ports.gatedRequest({
            kind: "cancel",
            endpoint: "/api/tpsl",
            payload: {
                exchange: "bitunix",
                action: "cancel",
                symbol: order.symbol,
                orderId,
                params: {
                    orderId,
                    symbol: order.symbol,
                    planType: order.planType,
                },
            },
            displayed: { symbol: order.symbol, orderId },
        });
    }

    /**
     * The venue's resting TP/SL rows for one symbol, read now (BUG-1003).
     * `deadlineMs` is for all pages together; `rows` keeps what was read
     * before a later page failed.
     */
    async function readRestingRows(
        symbol: string,
        deadlineMs = READ_DEADLINE_MS,
        rows: unknown[] = [],
    ): Promise<unknown[]> {
        const endsAt = Date.now() + deadlineMs;
        for (let page = 0; page < READ_MAX_PAGES; page++) {
            // The venue lists ten rows unless asked for its maximum.
            const params = {
                symbol,
                limit: String(READ_PAGE),
                ...(page > 0 ? { skip: String(page * READ_PAGE) } : {}),
            };
            const data = await withDeadline(
                ports.signedRequest<Record<string, unknown>>(
                    "/api/tpsl",
                    { exchange: "bitunix", action: "pending", params },
                    undefined,
                    buildTpslReadQueryParams(params),
                ),
                Math.max(0, endsAt - Date.now()),
            );
            const chunk = Array.isArray(data) ? data : data?.rows;
            // An answer without a list is not "no plan": written over, it could
            // cost a leg nobody saw (BUG-1039).
            if (!Array.isArray(chunk)) throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.READ_FAILED);
            rows.push(...chunk);
            if (chunk.length < READ_PAGE) return rows;
        }
        // A row past the last page may exist, and so may a second position-wide
        // plan beside the one being modified. Not knowing is a refusal.
        throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.READ_FAILED);
    }

    /** The position's size, read only when a row cannot be told apart without it (BUG-1040). */
    async function readSizeIfNeeded(
        rows: readonly unknown[],
        positionId: string,
        deadlineMs = READ_DEADLINE_MS,
    ): Promise<Decimal | undefined> {
        if (!needsPositionSize(rows, positionId)) return undefined;
        try {
            return await withDeadline(ports.readPositionSize(positionId), deadlineMs);
        } catch (e) {
            logger.warn("market", `Size of position ${positionId} could not be read`, e, true);
            throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.READ_FAILED);
        }
    }

    /**
     * A read that never answers must not hold the queue of its symbol: every
     * later modify would wait behind it and the stop could not be moved.
     */
    function withDeadline<T>(read: Promise<T>, deadlineMs: number): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const expired = new Promise<never>((_, reject) => {
            timer = setTimeout(
                () => reject(new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.READ_FAILED)),
                deadlineMs,
            );
        });
        return Promise.race([read, expired]).finally(() => clearTimeout(timer));
    }

    /**
     * Modifies one leg of an existing TP/SL order (BUG-0293, BUG-1003).
     *
     * The plan is read from the venue first, because the request cannot be
     * built without it:
     *
     * - A partial plan goes to `tpsl/modify_order`, which wants a quantity.
     *   The chart drag knows none, so the resting one is sent.
     * - A position-wide plan takes no quantity and goes to
     *   `tpsl/position/modify_order`, addressed by position.
     *
     * Either way the leg that was not edited travels at its resting value. The
     * venue does not document what it does to a leg a modify leaves out, and
     * on the create endpoint leaving one out cancels it (BUG-0687). Naming it
     * unchanged is correct under both readings; omitting it could cost the
     * trader a stop.
     *
     * The edited leg changes its trigger price and nothing else: trigger type,
     * order type and quantity are the resting ones unless the caller names
     * them. A stop never changes how it executes because it was moved.
     *
     * Nothing is sent, and the resting plan stays, when:
     *
     * - the read fails or the plan cannot be told apart from another,
     * - the edited leg rests as a limit order, whose limit price would stay
     *   behind the trigger and could leave the stop unfilled, or
     * - a partial plan would send a leg without a quantity.
     *
     * Two modifies of one symbol run one after the other: the second reads
     * the plan only after the first has landed, so it cannot put back the leg
     * the first moved.
     */
    function modifyTpSlOrder(params: ModifyTpSlParams) {
        // Pinned when asked, not when the queue gets to it: a switch while this
        // modify waits behind another must refuse it, not move it to the new
        // account.
        const assertSameSession = ports.pinSession();
        return serialized(params.symbol, () => modifyRestingTpSlOrder(params, assertSameSession));
    }

    /**
     * The quantity the trader typed, if any. Zero reads as "none typed", since
     * a modal prefills it from a row that names no amount, and is never sent.
     * Anything else that is not a finite number above zero refuses: a request
     * must not go out with a quantity the venue could read as something else.
     */
    function readTypedQty(raw: string | undefined): Decimal | undefined {
        if (raw === undefined) return undefined;
        let value: Decimal;
        try {
            value = new Decimal(raw);
        } catch {
            throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.QTY_INVALID);
        }
        if (!value.isFinite() || value.isNegative()) {
            throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.QTY_INVALID);
        }
        return value.isZero() ? undefined : value;
    }

    const modifyQueue = new Map<string, Promise<unknown>>();
    function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
        const run = (modifyQueue.get(key) ?? Promise.resolve()).then(task, task);
        const tail = run.then(
            () => undefined,
            () => undefined,
        );
        modifyQueue.set(key, tail);
        void tail.then(() => {
            if (modifyQueue.get(key) === tail) modifyQueue.delete(key);
        });
        return run;
    }

    async function modifyRestingTpSlOrder(
        params: ModifyTpSlParams,
        assertSameSession: SessionPin,
    ) {
        // After the wait in the queue, before the read goes out.
        assertSameSession();
        const isProfit = params.planType === "PROFIT";
        const rows = await readRestingRows(params.symbol);
        const resting = resolveRestingTpSlPlan(
            rows,
            params.orderId,
            isProfit ? "takeProfit" : "stopLoss",
            await readSizeIfNeeded(rows, positionIdOfOrder(rows, params.orderId)),
        );
        const positionWide = resting.scope === "position";
        const typedQty = readTypedQty(params.qty);

        const restingEdited = isProfit ? resting.takeProfit : resting.stopLoss;
        if (!restingEdited) {
            throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.PLAN_GONE);
        }
        // The form prefills the quantity the venue names; only another one asks
        // for something this plan cannot do (BUG-1040).
        if (positionWide && typedQty !== undefined && !restingEdited.qty?.eq(typedQty)) {
            throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.QTY_ON_POSITION_PLAN);
        }
        // A position plan is rewritten with both legs at market: neither may
        // be a limit order (BUG-1040).
        const rewritten = positionWide ? [resting.takeProfit, resting.stopLoss] : [restingEdited];
        if (rewritten.some((leg) => leg?.orderType === "LIMIT")) {
            throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.LIMIT_LEG);
        }
        const editedQty = typedQty ?? restingEdited.qty;
        const stopType = params.stopType ?? restingEdited.stopType;
        const edited: RestingTpSlLeg = {
            price: new Decimal(params.triggerPrice),
            ...(stopType !== undefined ? { stopType } : {}),
            ...(restingEdited.orderType !== undefined
                ? { orderType: restingEdited.orderType }
                : {}),
            ...(editedQty !== undefined ? { qty: editedQty } : {}),
        };
        const takeProfit = isProfit ? edited : resting.takeProfit;
        const stopLoss = isProfit ? resting.stopLoss : edited;
        if (
            !positionWide &&
            [takeProfit, stopLoss].some((leg) => leg && !leg.qty?.gt(0))
        ) {
            throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.QTY_MISSING);
        }

        const wire: Record<string, unknown> = positionWide
            ? { symbol: params.symbol, positionId: resting.positionId }
            : { orderId: params.orderId };
        // BUG-0777: every figure goes through the serializer. The callers can
        // hand over `1e-7`, which the venue rejects (see `placeOrder.ts`).
        const writeLeg = (prefix: "tp" | "sl", leg: RestingTpSlLeg | undefined) => {
            if (!leg) return;
            wire[`${prefix}Price`] = formatApiNum(leg.price);
            if (leg.stopType) wire[`${prefix}StopType`] = leg.stopType;
            // The position endpoint documents none of the fields below.
            if (positionWide) return;
            if (leg.orderType) wire[`${prefix}OrderType`] = leg.orderType;
            if (leg.orderPrice) wire[`${prefix}OrderPrice`] = formatApiNum(leg.orderPrice);
            if (leg.qty) wire[`${prefix}Qty`] = formatApiNum(leg.qty);
        };
        writeLeg("tp", takeProfit);
        writeLeg("sl", stopLoss);

        // BUG-1003: no await follows before the gate reads the account, so a
        // switch during the read above is refused here.
        assertSameSession();

        return ports.gatedRequest({
            kind: "modify",
            endpoint: "/api/tpsl",
            payload: {
                exchange: "bitunix",
                action: positionWide ? "modify-position" : "modify",
                symbol: params.symbol,
                ...(positionWide ? {} : { orderId: params.orderId }),
                params: wire,
            },
            // BUG-0663: the policy action is `modify-order`; the wire action
            // `modify` is not a catalogue member and would ask about nothing.
            // Attached only when the caller actually confirmed. Both
            // confirming callers — the chart drag (BUG-0663) and the edit
            // modal (BUG-0666) — stamp `confirmedAt` via their dialogs; any
            // other caller travels exactly as unconfirmed as before, so the
            // gate refuses nothing it did not refuse already.
            ...(params.confirmedAt !== undefined
                ? { confirmAs: "modify-order", confirmedAt: params.confirmedAt }
                : {}),
            displayed: {
                symbol: params.symbol,
                ...(positionWide
                    ? { positionId: resting.positionId }
                    : { orderId: params.orderId }),
                positionSide: params.context?.side.toUpperCase(),
                entryPrice: params.context?.entryPrice,
                referencePrice: params.context?.referencePrice,
                tickSize: params.tickSize,
                // Both legs, each in the slot the gate compares it against —
                // including the one carried over, so nothing on the wire goes
                // unchecked (BUG-0505).
                takeProfits: takeProfit ? [takeProfit.price] : undefined,
                stopLossPrice: stopLoss?.price,
                takeProfitQty: positionWide ? undefined : takeProfit?.qty,
                stopLossQty: positionWide ? undefined : stopLoss?.qty,
            },
            priceFields: {
                stopLoss: "params.slPrice",
                takeProfit: "params.tpPrice",
            },
            qtyFields: {
                takeProfit: "params.tpQty",
                takeProfitOrderType: "params.tpOrderType",
                stopLoss: "params.slQty",
                stopLossOrderType: "params.slOrderType",
            },
        });
    }

    /**
     * Creates the one position-wide TP/SL plan a position may carry
     * (FEAT-0070).
     *
     * Distinct from `placeTpSlOrder` below in what it protects: this plan
     * tracks the position's size, so a position that grows or shrinks stays
     * covered, and it closes at market. Bitunix allows exactly one per
     * position — a second create is refused there, which is why the caller
     * offers edit instead when one already exists.
     *
     * `kind: "modify"` rather than `"open"`: setting a stop reduces exposure
     * and must keep working while the kill switch is engaged, which is what
     * its own refusal message promises ("adjusting stops still work").
     */
    async function placePositionTpSl(params: PlacePositionTpSlParams) {
        if (!params.takeProfit && !params.stopLoss) {
            throw new Error("apiErrors.tpslNoLeg");
        }

        const wire: Record<string, unknown> = {
            symbol: params.symbol,
            positionId: params.positionId,
        };
        if (params.takeProfit) {
            wire.tpPrice = formatApiNum(params.takeProfit.price);
            wire.tpStopType = params.takeProfit.stopType ?? "MARK_PRICE";
        }
        if (params.stopLoss) {
            wire.slPrice = formatApiNum(params.stopLoss.price);
            wire.slStopType = params.stopLoss.stopType ?? "MARK_PRICE";
        }

        return ports.gatedRequest({
            kind: "modify",
            endpoint: "/api/tpsl",
            payload: {
                exchange: "bitunix",
                action: "place-position",
                symbol: params.symbol,
                params: wire,
            },
            displayed: {
                symbol: params.symbol,
                positionId: params.positionId,
                positionSide: params.context?.side.toUpperCase(),
                entryPrice: params.context?.entryPrice,
                referencePrice: params.context?.referencePrice,
                tickSize: params.tickSize,
                takeProfits: params.takeProfit ? [params.takeProfit.price] : undefined,
                stopLossPrice: params.stopLoss?.price,
            },
            priceFields: {
                takeProfit: "params.tpPrice",
                stopLoss: "params.slPrice",
            },
            auditBotId: params.auditBotId,
        });
    }

    /**
     * Adds a leg to the one position-wide plan a position already carries —
     * BUG-0687.
     *
     * The create endpoint is replace-only on the venue side: a second
     * `position/place_order` with only the missing leg cancels the leg that is
     * already there, which is how a trader who added a stop to a position with
     * a target lost the target (and vice versa). The caller therefore passes
     * *both* legs — the existing one carried over from the plan on screen and
     * the one being added — and this sends them through the modify endpoint,
     * which changes the plan in place instead of re-creating it.
     *
     * `kind: "modify"` for the same reason as `placePositionTpSl`: adjusting
     * protection reduces exposure and must keep working while the kill switch
     * is engaged.
     */
    async function modifyPositionTpSl(params: ModifyPositionTpSlParams) {
        if (!params.takeProfit && !params.stopLoss) {
            throw new Error("apiErrors.tpslNoLeg");
        }

        const wire: Record<string, unknown> = {
            symbol: params.symbol,
            positionId: params.positionId,
        };
        if (params.takeProfit) {
            wire.tpPrice = formatApiNum(params.takeProfit.price);
            wire.tpStopType = params.takeProfit.stopType ?? "MARK_PRICE";
        }
        if (params.stopLoss) {
            wire.slPrice = formatApiNum(params.stopLoss.price);
            wire.slStopType = params.stopLoss.stopType ?? "MARK_PRICE";
        }

        return ports.gatedRequest({
            kind: "modify",
            endpoint: "/api/tpsl",
            payload: {
                exchange: "bitunix",
                action: "modify-position",
                symbol: params.symbol,
                params: wire,
            },
            displayed: {
                symbol: params.symbol,
                positionId: params.positionId,
                positionSide: params.context?.side.toUpperCase(),
                entryPrice: params.context?.entryPrice,
                referencePrice: params.context?.referencePrice,
                tickSize: params.tickSize,
                takeProfits: params.takeProfit ? [params.takeProfit.price] : undefined,
                stopLossPrice: params.stopLoss?.price,
            },
            priceFields: {
                takeProfit: "params.tpPrice",
                stopLoss: "params.slPrice",
            },
            auditBotId: params.auditBotId,
        });
    }

    /**
     * BUG-1040 — what the trader's form for the whole position sends.
     *
     * Placing a position plan replaces the one that rests, stop included. So
     * the plan is read in the symbol's queue right before the write: it must
     * hold exactly the levels the form showed, and is then changed in place
     * with both. A new plan goes out only when none rests. Nothing is sent
     * when the plan cannot be read or told apart, also not for a stop: the
     * exception of ADR-0031 is a position a bot has just opened.
     *
     * A change made at the venue between the read and the write cannot be
     * excluded, nor that a level read as partial belonged to the plan. After a
     * new plan the levels that rested are therefore looked for once more.
     */
    async function savePositionTpSl(params: SavePositionTpSlParams): Promise<SavedPositionTpSl> {
        const { shown, ...write } = params;
        if (!write.takeProfit && !write.stopLoss) throw new Error("apiErrors.tpslNoLeg");
        const { symbol, positionId } = write;
        const assertSameSession = ports.pinSession();
        return serialized(symbol, async (): Promise<SavedPositionTpSl> => {
            assertSameSession();
            const rows = await readRestingRows(symbol);
            const plan = readPositionStopPlan(rows, positionId, await readSizeIfNeeded(rows, positionId));
            const matches = (leg: "takeProfit" | "stopLoss", resting: Decimal | undefined) =>
                resting === undefined
                    ? shown[leg] === undefined
                    : shown[leg]?.eq(resting) === true && write[leg] !== undefined;
            if (!matches("takeProfit", plan.takeProfit?.price) || !matches("stopLoss", plan.stop?.price)) {
                throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.PLAN_CHANGED);
            }
            // No await follows before the gate reads the account.
            assertSameSession();
            if (plan.takeProfit || plan.stop) {
                await modifyPositionTpSl(write);
                return { lost: [] };
            }
            await placePositionTpSl(write);
            const before = restingLevels(rows, positionId).filter(({ leg }) => write[leg] === undefined);
            return before.length === 0 ? { lost: [] } : findLost(symbol, positionId, before, assertSameSession);
        });
    }

    /** Which of the levels that rested before a write no longer do. */
    async function findLost(
        symbol: string,
        positionId: string,
        before: RestingLevel[],
        assertSameSession: SessionPin,
    ): Promise<SavedPositionTpSl> {
        try {
            assertSameSession();
            const after = restingLevels(await readRestingRows(symbol), positionId);
            assertSameSession();
            const rests = (level: RestingLevel) =>
                after.some(({ id, leg, price }) => leg === level.leg && (id === level.id || price.eq(level.price)));
            return { lost: before.filter((level) => !rests(level)).map(({ leg, price }) => ({ leg, price })) };
        } catch (e) {
            logger.warn("market", `TP/SL of position ${positionId} could not be read after a new plan`, e, true);
            return { lost: [], unchecked: true };
        }
    }

    /**
     * BUG-1039 — puts a bot's stop on its position unless the venue already
     * holds one that protects at least as well (ADR-0031 decision 5).
     *
     * The plan is read right before the write and in the symbol's queue, so a
     * stop tightened since the last check is not widened and a deleted
     * take-profit does not come back. An existing plan is changed in place with
     * both legs; only a position without one gets a new plan.
     */
    function holdPositionStop(params: HoldPositionStopParams): Promise<HeldPositionStop> {
        const assertSameSession = ports.pinSession();
        return serialized(params.symbol, async (): Promise<HeldPositionStop> => {
            assertSameSession();
            const { symbol, positionId, side, price, own, first } = params;
            const rows: unknown[] = [];
            let plan: PositionStopPlan | undefined;
            const deadlineMs = first ? FIRST_STOP_READ_DEADLINE_MS : undefined;
            // Plans that were read and then refused are not "unread".
            let readComplete = false;
            try {
                await readRestingRows(symbol, deadlineMs, rows);
                readComplete = true;
                plan = readPositionStopPlan(
                    rows,
                    positionId,
                    await readSizeIfNeeded(rows, positionId, deadlineMs),
                );
            } catch (e) {
                logger.warn("market", `TP/SL plan of position ${positionId} could not be read`, e, true);
                // A plan that names a stop protects somehow, also one seen before
                // the read broke off; only a position without any gets one unread.
                if (!first || readComplete || namesStop(rows, positionId)) return { kind: "unread" };
            }
            const mark = params.mark();
            if (plan !== undefined) {
                const verdict = judgeStop(plan, { side, want: price, own, mark });
                if (verdict === "passed") {
                    if (!params.restorePassed) return { kind: "passed" };
                } else if (verdict !== "insufficient") {
                    const kept = { kind: "kept" as const, price: plan.stop?.price ?? price, verdict };
                    const target = plan.takeProfit === undefined ? params.takeProfit : undefined;
                    if (!target) return kept;
                    if (plan.stop) {
                        // Only the missing target is new: the resting stop goes
                        // along as it rests, never widened to the wanted price.
                        assertSameSession();
                        await modifyPositionTpSl({
                            symbol,
                            positionId,
                            context: { side, entryPrice: params.entryPrice, referencePrice: mark ?? params.entryPrice },
                            stopLoss: { price: plan.stop.price, stopType: plan.stop.stopType },
                            takeProfit: { price: target, stopType: "MARK_PRICE" },
                            auditBotId: params.auditBotId,
                        });
                        return kept;
                    }
                }
            }
            // No await follows before the gate reads the account.
            assertSameSession();
            const write = {
                symbol,
                positionId,
                context: { side, entryPrice: params.entryPrice },
                stopLoss: { price, stopType: "MARK_PRICE" as const },
                ...(params.takeProfit
                    ? { takeProfit: { price: params.takeProfit, stopType: "MARK_PRICE" as const } }
                    : {}),
                auditBotId: params.auditBotId,
            };
            if (plan?.stop !== undefined || plan?.takeProfit !== undefined) {
                const { takeProfit } = plan;
                await modifyPositionTpSl({
                    ...write,
                    // A plan that rests is judged against the market (BUG-0881);
                    // without a mark price the entry stands in, so a missing
                    // feed does not keep the stop from being restored.
                    context: { ...write.context, referencePrice: mark ?? params.entryPrice },
                    ...(takeProfit
                        ? { takeProfit: { price: takeProfit.price, stopType: takeProfit.stopType } }
                        : {}),
                });
                return { kind: "sent", ...(plan.stop ? { previous: plan.stop.price } : {}) };
            }
            await placePositionTpSl(write);
            if (plan !== undefined) return { kind: "sent" };
            // Sent unread: a new plan replaces the old one, take-profit included.
            // The caller looks for it: a read here would hold up the next stop.
            return { kind: "sent", takeProfitMayBeLost: true };
        });
    }

    /**
     * Creates a partial TP/SL plan with an explicit quantity (FEAT-0070).
     *
     * Unlike the position-wide plan, several of these can coexist, and each
     * covers a fixed quantity rather than tracking the position. That is what
     * a scale-out ladder is made of.
     *
     * The quantity is the caller's, unrounded here: `closePosition` rounds
     * because it derives a quantity from a percentage, while this one is
     * handed a quantity the caller already decided. Rounding it again would
     * move a number the trader typed.
     */
    async function placeTpSlOrder(params: PlaceTpSlParams) {
        if (!params.takeProfit && !params.stopLoss) {
            throw new Error("apiErrors.tpslNoLeg");
        }

        const wire: Record<string, unknown> = {
            symbol: params.symbol,
            positionId: params.positionId,
        };
        if (params.takeProfit) {
            wire.tpPrice = formatApiNum(params.takeProfit.price);
            wire.tpQty = formatApiNum(params.takeProfit.qty);
            wire.tpStopType = params.takeProfit.stopType ?? "MARK_PRICE";
            wire.tpOrderType = params.takeProfit.orderType ?? "MARKET";
            if (params.takeProfit.orderPrice !== undefined) {
                wire.tpOrderPrice = formatApiNum(params.takeProfit.orderPrice);
            }
        }
        if (params.stopLoss) {
            wire.slPrice = formatApiNum(params.stopLoss.price);
            wire.slQty = formatApiNum(params.stopLoss.qty);
            wire.slStopType = params.stopLoss.stopType ?? "MARK_PRICE";
            wire.slOrderType = params.stopLoss.orderType ?? "MARKET";
            if (params.stopLoss.orderPrice !== undefined) {
                wire.slOrderPrice = formatApiNum(params.stopLoss.orderPrice);
            }
        }

        return ports.gatedRequest({
            kind: "modify",
            endpoint: "/api/tpsl",
            payload: {
                exchange: "bitunix",
                action: "place",
                symbol: params.symbol,
                params: wire,
            },
            displayed: {
                symbol: params.symbol,
                positionId: params.positionId,
                positionSide: params.context?.side.toUpperCase(),
                entryPrice: params.context?.entryPrice,
                referencePrice: params.context?.referencePrice,
                tickSize: params.tickSize,
                takeProfits: params.takeProfit ? [params.takeProfit.price] : undefined,
                stopLossPrice: params.stopLoss?.price,
                // Fixed-quantity legs, compared back against the wire the
                // same way prices are (BUG-0505).
                takeProfitQty: params.takeProfit?.qty,
                stopLossQty: params.stopLoss?.qty,
            },
            priceFields: {
                takeProfit: "params.tpPrice",
                stopLoss: "params.slPrice",
            },
            qtyFields: {
                takeProfit: "params.tpQty",
                takeProfitOrderType: "params.tpOrderType",
                stopLoss: "params.slQty",
                stopLossOrderType: "params.slOrderType",
            },
        });
    }

    return {
        fetchTpSlOrders,
        cancelTpSlOrder,
        modifyTpSlOrder,
        savePositionTpSl,
        holdPositionStop,
        placeTpSlOrder,
    };
}
