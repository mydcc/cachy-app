/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
 * Simulated exchange — FEAT-0012.
 *
 * Sits behind exactly one seam: `tradeService.signedRequest`. It receives the
 * payload the real transport would have signed and returns the shape the real
 * exchange would have returned, so everything above it — order construction,
 * sizing, the FEAT-0011 gate, FEAT-0013's limits, OMS tracking, the journal,
 * the UI — runs identically in both modes.
 *
 * Every price, quantity, fee and PnL figure here is `Decimal`. A simulator
 * that accumulates float error teaches the user a balance that is wrong in
 * exactly the way the real one would not be.
 *
 * The price feed is injected rather than imported so the simulator can be
 * driven from a test without a market connection; in the app it reads the
 * same live feed the charts do, because a simulation running on stale or
 * synthetic prices proves nothing about the live path.
 */

import { Decimal } from "decimal.js";
import { validateTpSlPrice, checkPositionTpSlPrice, normalizePositionSide } from "../lib/calculators/tpsl";
import { logger } from "./logger";
import {
    paperState,
    type PaperFill,
    type PaperOrder,
    type PaperPosition,
} from "../stores/paperTrading.svelte";
import type { BotAttribution } from "./orderGate";
import { isGridEntryRefused, isGridSlotReservedForOther } from "./alertEngine/gridBookBus";
import { parseGridOrderClientId } from "../lib/calculators/gridEditorPreview";
import type { TranslationKey } from "../locales/schema";
import type { DisplayableError, Translate } from "../utils/errorUtils";

/** A stop waits for the move against the position, a target for the move with it. */
function planTriggerDirection(side: "long" | "short", planType: "TP" | "SL"): "above" | "below" {
    return (side === "long") === (planType === "TP") ? "above" : "below";
}

export class PaperExchangeError extends Error implements DisplayableError {
    constructor(
        public code: string,
        message: string,
        public values?: Record<string, string>,
    ) {
        super(message);
        this.name = "PaperExchangeError";
    }

    /**
     * Paper refusals carrying interpolation values (e.g. TP/SL validator)
     * render through the i18n catalogue; errors without values fall back to
     * the legacy `rawMessage` / `message` path.
     */
    formatDisplayMessage(t: Translate): string | null {
        if (!this.values) return null;
        return t(this.message as TranslationKey, { values: this.values });
    }
}

/** Resolves the current price of a symbol, or null when the feed has none. */
export type PriceFeed = (symbol: string) => Decimal | null;

/** Resolves the leverage an entry on this symbol should be recorded at. */
export type LeverageFeed = (symbol: string) => Decimal | null;

/** Resolves the minimum price increment for a symbol, or null when unknown. */
export type TickSizeFeed = (symbol: string) => Decimal | null;

const BPS = new Decimal(10000);

/**
 * Floor for a simulated fill price (BUG-0552). Slippage is subtracted from
 * the reference on the SELL side, so a stale config at or above 100 %
 * would otherwise produce a zero or negative price — a value the live
 * path could never produce and downstream PnL maths cannot digest.
 * One satoshi: the smallest tick the crypto venues price in.
 */
const MIN_FILL_PRICE = new Decimal("0.00000001");

let priceFeed: PriceFeed = () => null;
let leverageFeed: LeverageFeed = () => null;
let tickSizeFeed: TickSizeFeed = () => null;
let bookListener: (() => void) | null = null;

/**
 * Points the simulator at a price source. Called once at startup with the
 * live market store; tests pass their own.
 */
export function setPaperPriceFeed(feed: PriceFeed): void {
    priceFeed = feed;
}

/**
 * Points the simulator at the leverage the trader is working at — FEAT-0327.
 *
 * Injected rather than read off the payload because the place-order payload
 * carries no leverage field (`tradeService.placeOrder`): leverage is account
 * state on the venue, set separately, so an order never states it. Defaulting
 * to 1x instead reported every simulated position as unlevered, which
 * understates both the margin it would have cost and the risk it carried.
 */
export function setPaperLeverageFeed(feed: LeverageFeed): void {
    leverageFeed = feed;
}

/**
 * Points the simulator at the symbol's tick size so position TP/SL checks
 * (`assertPositionTpSlLevels`) enforce the same precision boundary as the
 * live `tpSlService` / `orderGate.checkPositionTpSl` path.
 */
export function setPaperTickSizeFeed(feed: TickSizeFeed): void {
    tickSizeFeed = feed;
}

/**
 * Registers the one listener told that the book moved — FEAT-0327.
 *
 * A fill has to reach the account stores when it happens, not on the next
 * price tick: an order placed on a symbol whose feed is quiet would otherwise
 * sit invisible for as long as the market is quiet, which is exactly when a
 * trader looks hardest for it.
 *
 * The simulator stays free of store imports; the listener is what knows
 * about them.
 */
export function setPaperBookListener(listener: (() => void) | null): void {
    bookListener = listener;
}

function announceBookChange(): void {
    if (!bookListener) return;
    try {
        bookListener();
    } catch {
        // A consumer that throws must not unwind the fill that already
        // happened — the book is authoritative, the mirror is not.
    }
}

function requirePrice(symbol: string): Decimal {
    const price = priceFeed(symbol);
    if (price === null || !price.isFinite() || price.lte(0)) {
        // Refusing is right: filling at a made-up price would produce a
        // simulated result the live path could never have produced.
        throw new PaperExchangeError("PAPER_NO_PRICE", `No price for ${symbol}`);
    }
    return price;
}

/**
 * FEAT-0867 — the leverage a fill without a stated leverage is booked at: a
 * resting grid level, for one. The grid editor shows its liquidation estimate
 * at this leverage, so the estimate and the simulator agree.
 */
export function paperFillLeverage(symbol: string): Decimal {
    return paperFedLeverage(symbol) ?? new Decimal(1);
}

/**
 * FEAT-0876 — the leverage the trader works at, or `null` without a usable
 * feed. The grid editor prefills a grid's own leverage from it, and would
 * rather leave the field empty than write a 1x nobody chose.
 */
export function paperFedLeverage(symbol: string): Decimal | null {
    const fed = leverageFeed(symbol);
    return fed !== null && fed.isFinite() && fed.gt(0) ? fed : null;
}

function paperFedTickSize(symbol: string): Decimal | undefined {
    const fed = tickSizeFeed(symbol);
    return fed !== null && fed.isFinite() && fed.gt(0) ? fed : undefined;
}

/** FEAT-0869 — the positive leverage a payload states, or null. */
function statedLeverage(payload: Record<string, unknown>): Decimal | null {
    const stated = toDecimal(payload.leverage);
    return stated !== null && stated.isFinite() && stated.gt(0) ? stated : null;
}

function flip(side: "BUY" | "SELL"): "BUY" | "SELL" {
    return side === "BUY" ? "SELL" : "BUY";
}

/**
 * BUG-0864 — a limit order rests as a maker when it does not cross the price
 * at placement: a buy below it, a sell above it. Without a price the order is
 * charged as a taker, the side that costs the trader more.
 */
function restingLiquidity(
    symbol: string,
    execSide: "BUY" | "SELL",
    limit: Decimal,
): "maker" | "taker" {
    const price = priceFeed(symbol);
    if (price === null || !price.isFinite() || price.lte(0)) return "taker";
    const rests = execSide === "BUY" ? limit.lt(price) : limit.gt(price);
    return rests ? "maker" : "taker";
}

function toDecimal(value: unknown, fallback: Decimal | null = null): Decimal | null {
    if (value === null || value === undefined || value === "") return fallback;
    if (value instanceof Decimal || Decimal.isDecimal(value)) return value as Decimal;
    if (typeof value !== "string" && typeof value !== "number") return fallback;
    try {
        const d = new Decimal(value);
        return d.isFinite() && !d.isNaN() ? d : fallback;
    } catch {
        return fallback;
    }
}

/** Bitunix's success envelope, which the client already knows how to read. */
function ok(data: unknown): Record<string, unknown> {
    return { code: "0", msg: "Success", data };
}

/**
 * `/api/tpsl`'s shape, which is *not* the envelope — FEAT-0327.
 *
 * That route unwraps Bitunix's response and returns `res.data` flat
 * (`routes/api/tpsl/+server.ts`), and the simulator sits behind the route, not
 * behind the venue. Answering with `ok()` here — as this file did — put the
 * rows one level too deep, so `fetchTpSlOrders` read `data.rows` off an
 * envelope and found nothing. It failed silently, because an empty plan list
 * is a legitimate answer.
 */
function flat(data: Record<string, unknown>): Record<string, unknown> {
    return data;
}

/** Who placed an order, as the book records it (FEAT-0806). */
interface OrderProvenance {
    origin?: "bot" | "manual";
    attribution?: BotAttribution;
}

/**
 * FEAT-0806 — the single attribution guard, at the trust boundary: identity
 * is a fact of a bot order, so it exists only when the source says
 * `origin: "bot"` and all three fields are strings. Anything else reads as
 * manual-or-unknown, never as a mis-stamped bot — a manual order cannot
 * smuggle identity in late.
 *
 * FEAT-0819 reads a resting order back through the same guard when the feed
 * fills it, so a stored row is held to the rule a payload is.
 */
function readProvenance(source: {
    origin?: unknown;
    botId?: unknown;
    ruleId?: unknown;
    strategyHash?: unknown;
}): OrderProvenance {
    const origin =
        source.origin === "bot" || source.origin === "manual" ? source.origin : undefined;
    const attribution: BotAttribution | undefined =
        origin === "bot" &&
        typeof source.botId === "string" &&
        typeof source.ruleId === "string" &&
        typeof source.strategyHash === "string"
            ? {
                  botId: source.botId,
                  ruleId: source.ruleId,
                  strategyHash: source.strategyHash,
              }
            : undefined;
    return { origin, attribution };
}

/** The provenance in the flat shape the book's rows store it in. */
function provenanceFields(
    provenance: OrderProvenance,
): Pick<PaperOrder, "origin" | "botId" | "ruleId" | "strategyHash"> {
    return {
        ...(provenance.origin !== undefined ? { origin: provenance.origin } : {}),
        ...(provenance.attribution ?? {}),
    };
}

interface FillResult {
    price: Decimal;
    qty: Decimal;
    fee: Decimal;
    /** Realised PnL net of this fill's fee. Zero on an open. */
    realizedPnl: Decimal;
    /** The position this fill opened, added to or reduced. */
    positionId: string;
    /**
     * BUG-0865 — the part of a bot's share that a close by someone else
     * (a flash close, a manual close) took with it, priced against the bot's
     * own entry. Absent when the close was the bot's own or touched no share.
     */
    botShare?: { qty: Decimal; fee: Decimal; realizedPnl: Decimal };
}

class PaperExchange {
    /**
     * Handles one transport call. `endpoint` and `payload` are exactly what
     * would have gone to the network.
     */
    public async handle(
        endpoint: string,
        payload: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
        await this.injectFailure();

        const response =
            endpoint === "/api/tpsl" ? this.handleTpSl(payload) : this.handleOrders(payload);

        // After the book has moved and before the caller sees the response,
        // so the account stores are already consistent with the answer the
        // caller is about to act on. A request that threw never gets here —
        // nothing moved, so there is nothing to announce.
        announceBookChange();
        return response;
    }

    /**
     * Applies the configured failure mode before anything else. Rejection and
     * timeout are modelled as the transport failing, which is how the real
     * ones reach the caller.
     */
    private async injectFailure(): Promise<void> {
        const mode = paperState.config.failureMode;
        if (mode === "reject") {
            throw new PaperExchangeError("PAPER_REJECTED", "apiErrors.generic");
        }
        if (mode === "timeout") {
            throw new PaperExchangeError("PAPER_TIMEOUT", "apiErrors.timeout");
        }
        // "partial" is not a transport failure — it is handled at fill time.
    }

    private handleOrders(payload: Record<string, unknown>): Record<string, unknown> {
        const type = String(payload.type ?? "");
        switch (type) {
            case "place-order":
                return this.placeOrder(payload);
            case "flash-close-position":
                return this.flashClose(payload);
            case "close-all-positions":
                return this.closeAll(payload);
            case "cancel-order":
                return this.cancelOrder(payload);
            case "cancel-all":
                return this.cancelAll(payload);
            case "modify-order":
                return this.modifyOrder(payload);
            case "order-detail":
                return this.orderDetail(payload);
            case "pending":
                // Plans are not pending *orders*: the venue keeps them on
                // their own endpoint, and listing them here too would show
                // every stop twice, in two tabs, with two cancel buttons.
                return ok({
                    orders: paperState.orders
                        .filter((o) => o.planGroupId === undefined)
                        .map((o) => this.wireOrder(o)),
                });
            case "history":
                // FEAT-0327: the executed fills, newest first — the same
                // question the venue's history endpoint answers. Returning an
                // empty list here is what left a paper account with no record
                // of anything it had ever done.
                return ok({
                    orders: [...paperState.fills].reverse().map((f) => this.wireFill(f)),
                });
            default:
                throw new PaperExchangeError(
                    "PAPER_UNSUPPORTED",
                    `Paper mode does not implement ${type || "this request"}`,
                );
        }
    }

    /**
     * TP/SL plans — FEAT-0327.
     *
     * These were accepted and then never reported: a `pending` read answered
     * with an empty list, so `orderPlacementService.confirmProtection` looked
     * for the stop it had just attached, did not find it, and told the trader
     * every simulated entry was unprotected. The plans were there the whole
     * time; nothing would say so.
     *
     * The rows go out in the venue's shape — one row carrying both legs, no
     * `planType`, no `triggerPrice` — so `normalizeTpSlRows` splits them the
     * same way it splits Bitunix's (BUG-0292). Returning the already-split
     * shape would have been easier and would have left that splitter
     * unexercised in paper mode, which is the one place it is cheap to test.
     */
    private handleTpSl(payload: Record<string, unknown>): Record<string, unknown> {
        const action = String(payload.action ?? "");
        const params = (payload.params ?? {}) as Record<string, unknown>;

        switch (action) {
            case "pending":
                return flat({ rows: this.tpSlRows(params) });
            case "history":
                // No plan history is modelled: a cancelled plan leaves the
                // book. Reporting an empty list is the honest answer, not the
                // placeholder it used to be for every action here.
                return flat({ total: 0, orderList: [] });
            case "place":
            case "place-position":
                return this.placeTpSlPlan(params, action === "place-position");
            case "modify-position":
                return this.modifyTpSlPlan(payload, params, "positionId");
            case "cancel":
                return this.cancelTpSlPlan(payload, params);
            case "modify":
                return this.modifyTpSlPlan(payload, params);
            default:
                throw new PaperExchangeError(
                    "PAPER_UNSUPPORTED",
                    `Paper mode does not implement ${action || "this plan request"}`,
                );
        }
    }

    /** The book's plans, grouped back into the venue's one-row-per-plan shape. */
    private tpSlRows(params: Record<string, unknown>): Record<string, unknown>[] {
        const symbol = typeof params.symbol === "string" ? params.symbol : undefined;
        const rows = new Map<string, Record<string, unknown>>();

        for (const order of paperState.orders) {
            if (order.planGroupId === undefined || order.planType === undefined) continue;
            if (symbol !== undefined && order.symbol !== symbol) continue;

            const row = rows.get(order.planGroupId) ?? {
                id: order.planGroupId,
                orderId: order.planGroupId,
                symbol: order.symbol,
                positionId: order.positionId,
                status: "NEW",
                ctime: order.createdAt,
            };
            const prefix = order.planType === "TP" ? "tp" : "sl";
            row[`${prefix}Price`] = order.triggerPrice;
            row[`${prefix}StopType`] = order.stopType ?? "MARK_PRICE";
            row[`${prefix}OrderType`] = order.orderType;
            // A position-wide plan names no quantity, which is exactly how
            // the normaliser tells the two scopes apart.
            if (order.planScope !== "position") row[`${prefix}Qty`] = order.qty;
            rows.set(order.planGroupId, row);
        }

        return Array.from(rows.values());
    }

    /**
     * Creates a plan against an open position.
     *
     * `positionWide` closes whatever the position holds when it fires, so a
     * position that is added to stays covered; a partial plan covers the
     * quantity it names.
     */
    private assertTpSlLevels(
        payload: Record<string, unknown>,
        positionSide: "long" | "short",
        entryPrice: Decimal,
    ): void {
        // Fail closed on an unreadable side — see TpSlCreateModal. Paper
        // state is local, so a spelling outside long/short means corruption,
        // and a corrupted position gets no plan rather than a short-side one.
        const side = normalizePositionSide(positionSide);
        if (side === null) {
            throw new PaperExchangeError("PAPER_TPSL_INVALID", "orderGate.invalidTpSl", {
                field: "side",
                actual: String(positionSide),
                entryPrice: entryPrice.toString(),
                side: "—",
            });
        }
        for (const [prefix, kind, field] of [
            ["tp", "TP", "takeProfit"],
            ["sl", "SL", "stopLoss"],
        ] as const) {
            const raw = payload[`${prefix}Price`];
            if (raw === undefined) continue;
            const price = toDecimal(raw);
            if (
                price === null ||
                !validateTpSlPrice(kind, price, { entryPrice, side }).valid
            ) {
                throw new PaperExchangeError("PAPER_TPSL_INVALID", "orderGate.invalidTpSl", {
                    field,
                    actual: price?.toString() ?? String(raw),
                    entryPrice: entryPrice.toString(),
                    side,
                });
            }
        }
    }

    /**
     * Levels of an existing position, judged against the feed that fires them
     * (BUG-0881). `assertTpSlLevels` above stays the rule for entry orders.
     */
    private assertPositionTpSlLevels(
        params: Record<string, unknown>,
        position: Pick<PaperPosition, "symbol" | "side">,
    ): void {
        const side = normalizePositionSide(position.side);
        if (side === null) {
            throw new PaperExchangeError("PAPER_TPSL_INVALID", "orderGate.invalidTpSlLevel", {
                field: "side",
                actual: String(position.side),
            });
        }
        for (const [prefix, kind, field] of [
            ["tp", "TP", "takeProfit"],
            ["sl", "SL", "stopLoss"],
        ] as const) {
            const raw = params[`${prefix}Price`];
            if (raw === undefined) continue;
            const refusal = checkPositionTpSlPrice(
                kind,
                toDecimal(raw) ?? new Decimal(NaN),
                side,
                this.referencePrice(position.symbol),
                paperFedTickSize(position.symbol),
            );
            if (refusal) {
                throw new PaperExchangeError("PAPER_TPSL_INVALID", refusal.messageKey, { ...refusal.values, field });
            }
        }
    }

    /*
     * Reads a paper position's entry, refusing corrupt simulator state with
     * a typed paper error instead of letting `new Decimal` throw raw past
     * the caller.
     */
    private paperEntryPrice(position: { entryPrice: unknown }): Decimal {
        const entry = toDecimal(position.entryPrice);
        if (entry === null || !entry.isFinite()) {
            throw new PaperExchangeError("PAPER_TPSL_INVALID", "orderGate.invalidTpSl", {
                field: "entryPrice",
                actual: String(position.entryPrice),
                entryPrice: String(position.entryPrice),
                side: normalizePositionSide(
                    (position as { side?: unknown }).side as string | null | undefined,
                ) ?? "—",
            });
        }
        return entry;
    }

    /**
     * One plan row for a leg, in the shape both the create and the
     * add-a-leg paths need — BUG-0687 factored this out of `placeTpSlPlan`
     * so the two cannot drift.
     */
    private planLeg(
        positionWide: boolean,
        position: Pick<
            PaperPosition,
            "symbol" | "side" | "amount" | "positionId" | "origin" | "botId" | "ruleId" | "strategyHash"
        >,
        params: Record<string, unknown>,
        prefix: "tp" | "sl",
        planType: "TP" | "SL",
        groupId: string,
    ): PaperOrder | null {
        const trigger = toDecimal(params[`${prefix}Price`]);
        if (trigger === null || trigger.lte(0)) return null;
        const qty = positionWide
            ? new Decimal(String(position.amount))
            : (toDecimal(params[`${prefix}Qty`]) ?? new Decimal(String(position.amount)));

        return {
            orderId: paperState.takeId("paper-plan"),
            planGroupId: groupId,
            symbol: position.symbol,
            // The position's own side, which is what the close path reads.
            side: position.side === "long" ? "BUY" : "SELL",
            orderType: String(params[`${prefix}OrderType`] ?? "MARKET").toUpperCase(),
            qty: qty.toString(),
            triggerPrice: trigger.toString(),
            triggerDirection: planTriggerDirection(position.side, planType),
            planType,
            planScope: positionWide ? "position" : "partial",
            stopType: String(params[`${prefix}StopType`] ?? "MARK_PRICE"),
            reduceOnly: true,
            tradeSide: "CLOSE",
            positionId: position.positionId,
            createdAt: Date.now(),
            // FEAT-0819 — a plan belongs to whoever owns the position it
            // protects, whichever route created it: an added leg joins its
            // group under the same owner, and a bot's stop reaches it.
            ...provenanceFields(readProvenance(position)),
        };
    }

    private placeTpSlPlan(
        params: Record<string, unknown>,
        positionWide: boolean,
    ): Record<string, unknown> {
        const symbol = String(params.symbol ?? "");
        const positionId =
            typeof params.positionId === "string" ? params.positionId : undefined;
        const position = paperState.positions.find((p) =>
            positionId !== undefined ? p.positionId === positionId : p.symbol === symbol,
        );
        if (!position) {
            throw new PaperExchangeError(
                "PAPER_NO_POSITION",
                "tradeErrors.positionNotFound",
            );
        }

        const groupId = paperState.takeId("paper-tpsl");
        this.assertPositionTpSlLevels(params, position);
        const created: PaperOrder[] = [];

        for (const [prefix, planType] of [
            ["tp", "TP"],
            ["sl", "SL"],
        ] as const) {
            const leg = this.planLeg(
                positionWide,
                position,
                params,
                prefix,
                planType,
                groupId,
            );
            if (leg) created.push(leg);
        }

        if (created.length === 0) {
            throw new PaperExchangeError("PAPER_TPSL_NO_LEG", "apiErrors.tpslNoLeg");
        }

        // Bitunix allows one position-wide plan per position and refuses a
        // second; replacing is what the edit flow above this expects.
        const kept = positionWide
            ? paperState.orders.filter(
                  (o) =>
                      !(
                          o.positionId === position.positionId &&
                          o.planScope === "position"
                      ),
              )
            : [...paperState.orders];

        paperState.setOrders([...kept, ...created]);
        return flat({ orderId: groupId, id: groupId });
    }

    /** Removes one plan row, or one leg of it when the caller named a type. */
    private cancelTpSlPlan(
        payload: Record<string, unknown>,
        params: Record<string, unknown>,
    ): Record<string, unknown> {
        const groupId = String(params.orderId ?? payload.orderId ?? "");
        const planType =
            params.planType === "PROFIT" ? "TP" : params.planType === "LOSS" ? "SL" : undefined;

        const remaining = paperState.orders.filter(
            (o) =>
                o.planGroupId !== groupId ||
                (planType !== undefined && o.planType !== planType),
        );
        if (remaining.length === paperState.orders.length) {
            throw new PaperExchangeError("PAPER_NO_ORDER", "tradeErrors.orderNotFound");
        }
        paperState.setOrders(remaining);
        return flat({ orderId: groupId });
    }

    /**
     * Moves the trigger of one leg of an existing plan, and — when the caller
     * selects the plan by `positionId` rather than by `orderId` — adds a leg
     * the plan does not carry yet.
     *
     * The venue distinguishes the two: `modify_order` addresses the row by id
     * and only changes the legs it names, while `position/modify_order`
     * addresses the position and writes the plan's full leg set. A leg missing
     * from a position-addressed modify is therefore the BUG-0687 case — the
     * trader is adding it — and it has to be created, not skipped, or the
     * second leg of a bracket could never be set on a plan that already
     * carries the first.
     */
    private modifyTpSlPlan(
        payload: Record<string, unknown>,
        params: Record<string, unknown>,
        selector: "orderId" | "positionId" = "orderId",
    ): Record<string, unknown> {
        const orders = [...paperState.orders];
        let groupId: string;
        let position: (typeof paperState.positions)[number] | undefined;

        if (selector === "positionId") {
            const positionId = typeof params.positionId === "string" ? params.positionId : "";
            position = paperState.positions.find((p) => p.positionId === positionId);
            if (!position) {
                throw new PaperExchangeError(
                    "PAPER_NO_POSITION",
                    "tradeErrors.positionNotFound",
                );
            }
            groupId =
                orders.find(
                    (o) => o.positionId === positionId && o.planScope === "position",
                )?.planGroupId ?? paperState.takeId("paper-tpsl");
        } else {
            groupId = String(params.orderId ?? payload.orderId ?? "");
            position = paperState.positions.find((p) =>
                orders.some((o) => o.planGroupId === groupId && o.positionId === p.positionId),
            );
        }

        let touched = false;

        for (const [prefix, planType] of [
            ["tp", "TP"],
            ["sl", "SL"],
        ] as const) {
            const raw = params[`${prefix}Price`];
            if (raw === undefined) continue;
            const trigger = toDecimal(raw);
            if (trigger === null || trigger.lte(0)) {
                throw new PaperExchangeError("PAPER_TPSL_INVALID", "orderGate.invalidTpSl");
            }
            const index = orders.findIndex(
                (o) => o.planGroupId === groupId && o.planType === planType,
            );

            if (index === -1) {
                if (!position) continue;
                this.assertPositionTpSlLevels({ [`${prefix}Price`]: raw }, position);
                const leg = this.planLeg(
                    true,
                    position,
                    params,
                    prefix,
                    planType,
                    groupId,
                );
                if (leg) orders.push(leg);
                touched = true;
                continue;
            }

            const legPosition = paperState.positions.find(
                (p) => p.positionId === orders[index].positionId,
            );
            if (!legPosition) {
                throw new PaperExchangeError("PAPER_NO_POSITION", "tradeErrors.positionNotFound");
            }
            this.assertPositionTpSlLevels({ [`${prefix}Price`]: raw }, legPosition);
            const qty = toDecimal(params[`${prefix}Qty`]);
            orders[index] = {
                ...orders[index],
                triggerPrice: trigger.toString(),
                // From the leg, not the level: a stop above entry is still a stop.
                triggerDirection: planTriggerDirection(legPosition.side, planType),
                qty: qty !== null && qty.gt(0) ? qty.toString() : orders[index].qty,
                stopType: String(params[`${prefix}StopType`] ?? orders[index].stopType ?? "MARK_PRICE"),
            };
            touched = true;
        }

        if (!touched) {
            throw new PaperExchangeError("PAPER_NO_ORDER", "tradeErrors.orderNotFound");
        }
        paperState.setOrders(orders);
        return flat({ orderId: groupId });
    }

    // -- placing ------------------------------------------------------------

    private resolveClosePositionSide(
        payload: Record<string, unknown>,
        fallbackSide: "BUY" | "SELL",
    ): "BUY" | "SELL" {
        if (typeof payload.posSide === "string") {
            const upper = payload.posSide.toUpperCase();
            if (upper === "LONG") return "BUY";
            if (upper === "SHORT") return "SELL";
        }
        if (typeof payload.positionId === "string") {
            const pos = paperState.positions.find(
                (p) => p.positionId === payload.positionId,
            );
            if (pos) return pos.side === "long" ? "BUY" : "SELL";
        }
        // A Bitunix one-way close runs against the position it reduces
        // (BUG-1001); every other close names the position's own side.
        if (payload.positionMode === "ONE_WAY") return fallbackSide === "BUY" ? "SELL" : "BUY";
        return fallbackSide;
    }

    private placeOrder(payload: Record<string, unknown>): Record<string, unknown> {
        const symbol = String(payload.symbol ?? "");
        const rawSide = String(payload.side ?? "").toUpperCase() as "BUY" | "SELL";
        const closes = payload.tradeSide === "CLOSE" || payload.reduceOnly === true;
        const side = closes
            ? this.resolveClosePositionSide(payload, rawSide)
            : rawSide;
        const orderType = String(payload.orderType ?? "MARKET").toUpperCase();
        const requested = toDecimal(payload.qty);

        if (!symbol) throw new PaperExchangeError("PAPER_BAD_SYMBOL", "Missing symbol");
        if (requested === null || requested.lte(0)) {
            throw new PaperExchangeError("PAPER_BAD_QTY", "apiErrors.invalidAmount");
        }
        if (
            orderType !== "MARKET" &&
            (payload.tpPrice !== undefined || payload.slPrice !== undefined)
        ) {
            const entry = toDecimal(payload.price);
            if (entry === null) {
                throw new PaperExchangeError("PAPER_TPSL_INVALID", "orderGate.invalidTpSl");
            }
            this.assertTpSlLevels(
                payload,
                side === "BUY" ? "long" : "short",
                entry,
            );
        }

        const orderId = paperState.takeId("paper-order");
        const clientOrderId =
            typeof payload.clientOrderId === "string"
                ? payload.clientOrderId
                : typeof payload.clientId === "string"
                  ? payload.clientId
                  : undefined;

        // FEAT-0806 / FEAT-0819 — provenance and `(symbol, side)` grid reservation
        // apply identically to MARKET orders and newly placed resting limits.
        const { origin, attribution } = readProvenance(payload);
        if (!closes) {
            const posSide: "long" | "short" = side === "BUY" ? "long" : "short";
            if (
                isGridSlotReservedForOther(
                    symbol,
                    posSide,
                    attribution?.botId,
                    typeof payload.positionId === "string" ? payload.positionId : undefined,
                )
            ) {
                const target =
                    typeof payload.positionId === "string"
                        ? paperState.positions.find((p) => p.positionId === payload.positionId)
                        : undefined;
                throw new PaperExchangeError(
                    "PAPER_GRID_SLOT_RESERVED",
                    target?.origin === "bot"
                        ? "botsList.grid.refusal.manualAddBlocked"
                        : "settings.automation.orderRefusedPositionOpen",
                );
            }
            // BUG-0862 — a grid's opening order only while its grid still
            // holds the slot alone; a book reset may have run since it was sent.
            const gridOrder = parseGridOrderClientId(clientOrderId);
            if (
                origin === "bot" &&
                gridOrder !== null &&
                gridOrder.leg === "open" &&
                isGridEntryRefused(gridOrder.gridId, symbol, posSide)
            ) {
                throw new PaperExchangeError(
                    "PAPER_GRID_PLACEMENT_STALE",
                    "botsList.grid.refusal.stalePlacement",
                );
            }
        }

        // A limit or trigger order rests until the feed crosses it. Filling it
        // immediately would make every strategy that uses limits look better
        // than it is.
        if (orderType !== "MARKET") {
            const limitPrice = toDecimal(payload.price);
            const triggerPrice =
                toDecimal(payload.triggerPrice) ?? toDecimal(payload.stopPrice);
            const placementLeverage = !(closes || payload.reduceOnly === true)
                ? (statedLeverage(payload) ?? paperFedLeverage(symbol))
                : null;
            const resting: PaperOrder = {
                orderId,
                clientOrderId,
                symbol,
                side,
                orderType,
                qty: requested.toString(),
                price: limitPrice?.toString(),
                triggerPrice: triggerPrice?.toString(),
                reduceOnly: closes || payload.reduceOnly === true,
                tradeSide: payload.tradeSide === "CLOSE" ? "CLOSE" : "OPEN",
                positionId:
                    typeof payload.positionId === "string" ? payload.positionId : undefined,
                createdAt: Date.now(),
                // FEAT-0869 — an opening order fills later at the leverage it
                // was placed with, not at whatever the account says by then.
                ...(placementLeverage !== null
                    ? { leverage: placementLeverage.toString() }
                    : {}),
                // BUG-0839 — carry attached TP/SL levels on opening entries
                // until the feed fills them, matching the MARKET branch.
                ...(!closes
                    ? {
                          tpPrice: toDecimal(payload.tpPrice)?.toString(),
                          tpStopType:
                              typeof payload.tpStopType === "string"
                                  ? payload.tpStopType
                                  : undefined,
                          tpOrderType:
                              typeof payload.tpOrderType === "string"
                                  ? payload.tpOrderType
                                  : undefined,
                          slPrice: toDecimal(payload.slPrice)?.toString(),
                          slStopType:
                              typeof payload.slStopType === "string"
                                  ? payload.slStopType
                                  : undefined,
                          slOrderType:
                              typeof payload.slOrderType === "string"
                                  ? payload.slOrderType
                                  : undefined,
                      }
                    : {}),
                // BUG-0864 — decided once, against the price at placement.
                ...(orderType === "LIMIT" && limitPrice !== null && triggerPrice === null
                    ? { liquidity: restingLiquidity(symbol, closes ? flip(side) : side, limitPrice) }
                    : {}),
                // FEAT-0819 — the owner rests with the order, so the fill the
                // feed delivers later is attributed like a market fill, and a
                // bot's stop can cancel what it placed.
                ...provenanceFields({ origin, attribution }),
            };
            paperState.setOrders([...paperState.orders, resting]);
            return ok({ orderId, clientOrderId });
        }

        const price = requirePrice(symbol);
        const qty = this.fillQuantity(requested);
        // BUG-0552 review: TP/SL levels are validated before the zero-fill
        // shortcut below, so an order carrying invalid TP/SL is rejected even
        // when the market would have filled nothing. Only a fully valid order
        // reports a zero fill ("valid order, empty market").
        if (!closes && (payload.tpPrice !== undefined || payload.slPrice !== undefined)) {
            this.assertTpSlLevels(payload, side === "BUY" ? "long" : "short", price);
        }
        // BUG-0552: a zero fill (partialFillRatio 0) opens no position,
        // charges no fee and records no fill — recordFill already skips
        // qty <= 0, and applyOpen below would otherwise book a zero-size
        // position. Report it as a partial fill of zero, not as a rejection:
        // the order was valid, the market simply filled nothing.
        if (qty.lte(0)) {
            return ok({
                orderId,
                clientOrderId,
                price: this.fillPrice(price, side).toString(),
                qty: "0",
                fee: "0",
                requestedQty: requested.toString(),
                partial: true,
            });
        }

        const fill = closes
            ? this.applyClose(symbol, side, qty, price, true, origin, attribution)
            : this.applyOpen(
                  symbol,
                  side,
                  qty,
                  price,
                  this.entryLeverage(symbol, payload),
                  origin,
                  attribution,
              );
        this.recordFill(fill, {
            orderId,
            ...(clientOrderId !== undefined ? { clientOrderId } : {}),
            symbol,
            side,
            orderType,
            tradeSide: closes ? "CLOSE" : "OPEN",
            // FEAT-0806 — only the opening fill carries the stamp; a
            // closing fill inherits by positionId.
            origin,
            attribution,
        });

        // FEAT-0069: TP/SL attached to the entry become resting orders on the
        // position the entry just created, which is what the exchange does
        // with them. Simulating the atomic form as two separate steps would
        // hide exactly the window this feature exists to close.
        if (!closes) {
            this.attachEntryPlans(symbol, side, fill.qty, payload, fill.positionId);
        }

        return ok({
            orderId,
            clientOrderId,
            price: fill.price.toString(),
            qty: fill.qty.toString(),
            fee: fill.fee.toString(),
            // A partial fill has to be visible to the caller, not silently
            // smaller than what was asked for.
            requestedQty: requested.toString(),
            partial: fill.qty.lt(requested),
        });
    }

    /**
     * The leverage to record an entry at.
     *
     * The payload is preferred when it carries one — a caller that states it
     * is stating a fact about this order — and the injected feed answers
     * otherwise, since Bitunix's place_order never carries the field.
     */
    private entryLeverage(symbol: string, payload: Record<string, unknown>): Decimal {
        const stated = statedLeverage(payload);
        if (stated !== null) return stated;
        return paperFillLeverage(symbol);
    }

    /** Writes one executed fill into the book's audit record (FEAT-0327). */
    private recordFill(
        fill: FillResult,
        context: {
            orderId: string;
            clientOrderId?: string;
            symbol: string;
            side: "BUY" | "SELL";
            orderType: string;
            tradeSide: "OPEN" | "CLOSE";
            /** FEAT-0806 — stamped on opening fills only. */
            origin?: "bot" | "manual";
            attribution?: BotAttribution;
            /** FEAT-0812 — set when an attached plan closed it, not a person. */
            exitBy?: "plan";
        },
    ): void {
        if (fill.qty.lte(0)) return;
        const record: PaperFill = {
            fillId: paperState.takeId("paper-fill"),
            orderId: context.orderId,
            ...(context.clientOrderId !== undefined
                ? { clientOrderId: context.clientOrderId }
                : {}),
            symbol: context.symbol,
            side: context.side,
            tradeSide: context.tradeSide,
            orderType: context.orderType,
            qty: fill.qty.toString(),
            price: fill.price.toString(),
            fee: fill.fee.toString(),
            realizedPnl: fill.realizedPnl.toString(),
            positionId: fill.positionId,
            createdAt: Date.now(),
            // FEAT-0812 — only a close can have been caused by a plan, and the
            // field stays absent otherwise so "no cause recorded" keeps meaning
            // "the trader asked for it".
            ...(context.tradeSide === "CLOSE" && context.exitBy !== undefined
                ? { exitBy: context.exitBy }
                : {}),
            // FEAT-0806 / FEAT-0820 — the opening fill anchors attribution;
            // a bot close carries it too so a bot-only close of a netted
            // position is distinguishable from a manual close of the remainder.
            ...(context.origin !== undefined
                ? { origin: context.origin, ...context.attribution }
                : {}),
            // BUG-0865 — what a close by someone else took from a bot's share.
            ...(fill.botShare !== undefined && context.origin !== "bot"
                ? {
                      botShareQty: fill.botShare.qty.toString(),
                      botShareFee: fill.botShare.fee.toString(),
                      botShareRealizedPnl: fill.botShare.realizedPnl.toString(),
                  }
                : {}),
        };
        paperState.addFill(record);
    }

    /**
     * Turns `tpPrice`/`slPrice` sent with an entry into resting reduce-only
     * orders against the position that entry opened.
     */
    private attachEntryPlans(
        symbol: string,
        side: "BUY" | "SELL",
        qty: Decimal,
        payload: Record<string, unknown>,
        positionId: string,
    ): PaperOrder[] {
        const attached: PaperOrder[] = [];
        // Closing side, in the shape the close path expects: the position's
        // own side, not the execution direction (see applyClose).
        const closeSide: "BUY" | "SELL" = side;
        const isLong = side === "BUY";
        // Both legs belong to one plan row, the way the venue returns them.
        const groupId = paperState.takeId("paper-tpsl");
        // FEAT-0819 — a plan belongs to whoever owns the position it
        // protects (see planLeg), not to whoever placed this entry: an
        // entry that adds to someone else's position adds no owner of its
        // own (FEAT-0806 netting).
        const owner = provenanceFields(
            readProvenance(paperState.positions.find((p) => p.positionId === positionId) ?? {}),
        );

        for (const [priceKey, typeKey, stopKey, planType] of [
            ["tpPrice", "tpOrderType", "tpStopType", "TP"],
            ["slPrice", "slOrderType", "slStopType", "SL"],
        ] as const) {
            const trigger = toDecimal(payload[priceKey]);
            if (trigger === null || trigger.lte(0)) continue;
            // Derived unconditionally from `(side, planType)` rather than
            // comparing against `fill.price`: a gap-fill past `slPrice` (or
            // tight `tpPrice` under slippage) would otherwise invert the
            // trigger direction and leave the position unprotected.
            const triggerDirection = planTriggerDirection(isLong ? "long" : "short", planType);
            attached.push({
                orderId: paperState.takeId("paper-plan"),
                planGroupId: groupId,
                symbol,
                side: closeSide,
                orderType: String(payload[typeKey] ?? "MARKET").toUpperCase(),
                stopType: String(payload[stopKey] ?? "MARK_PRICE"),
                // Bitunix's place_order attaches a *position-wide* plan: it
                // names no quantity and covers whatever the position holds.
                // Freezing it at the entry quantity would leave the part of a
                // later add uncovered, with a stop on screen saying otherwise.
                planScope: "position",
                qty: qty.toString(),
                triggerPrice: trigger.toString(),
                triggerDirection,
                planType,
                reduceOnly: true,
                tradeSide: "CLOSE",
                // FEAT-0327: without this the plan belongs to no position, so
                // the panel could not show it on the card it protects and the
                // journal could not read the stop the trade was taken with.
                positionId,
                createdAt: Date.now(),
                ...owner,
            });
        }

        if (attached.length > 0) {
            // Bitunix allows one position-wide plan per position; replacing
            // keeps scale-ins from creating duplicate plan groups.
            const kept = paperState.orders.filter(
                (o) => !(o.positionId === positionId && o.planScope === "position"),
            );
            paperState.setOrders([...kept, ...attached]);
        }
        return attached;
    }

    /** Slippage always works against the trader, on both sides of the book. */
    private fillPrice(reference: Decimal, side: "BUY" | "SELL"): Decimal {
        const slip = reference.times(paperState.numeric("slippageBps")).div(BPS);
        const raw = side === "BUY" ? reference.plus(slip) : reference.minus(slip);
        // BUG-0552: a stale slippage at or above 100 % drives the SELL side
        // to zero or below. Clamp so no caller ever sees a non-positive price.
        return raw.lte(0) ? MIN_FILL_PRICE : raw;
    }

    private fillQuantity(requested: Decimal): Decimal {
        if (paperState.config.failureMode !== "partial") return requested;
        // BUG-0552: clamp the ratio into [0, 1] so a stale pre-fix config
        // above one cannot overfill, and clamp the result so it never
        // exceeds what was requested. Ratio zero is a defined no-fill:
        // it returns zero rather than falling back to the full request.
        const raw = paperState.numeric("partialFillRatio");
        const ratio = Decimal.min(Decimal.max(raw, new Decimal(0)), new Decimal(1));
        return Decimal.min(requested.times(ratio), requested);
    }

    /** BUG-0864 — a resting maker fill pays the maker rate, everything else the taker rate. */
    private fee(notional: Decimal, liquidity: "maker" | "taker"): Decimal {
        const bps = liquidity === "maker" ? "makerFeeBps" : "takerFeeBps";
        return notional.times(paperState.numeric(bps)).div(BPS);
    }

    // -- position maths -----------------------------------------------------

    private applyOpen(
        symbol: string,
        side: "BUY" | "SELL",
        qty: Decimal,
        reference: Decimal,
        leverage: Decimal,
        /** FEAT-0806 — who opened this position; stamped only on a new one. */
        origin?: "bot" | "manual",
        attribution?: BotAttribution,
        applySlippage = true,
        liquidity: "maker" | "taker" = "taker",
    ): FillResult {
        const price = applySlippage ? this.fillPrice(reference, side) : reference;
        const notional = price.times(qty);
        const fee = this.fee(notional, liquidity);
        const positionSide: "long" | "short" = side === "BUY" ? "long" : "short";

        const positions = [...paperState.positions];
        const index = positions.findIndex(
            (p) => p.symbol === symbol && p.side === positionSide,
        );

        let positionId: string;
        const accountSize = paperState.balance.toString();
        const existing = index === -1 ? undefined : positions[index];
        if (existing === undefined) {
            positionId = paperState.takeId("paper-pos");
            positions.push({
                positionId,
                symbol,
                side: positionSide,
                amount: qty.toString(),
                entryPrice: price.toString(),
                leverage: leverage.gt(0) ? leverage.toString() : "1",
                marginMode: "cross",
                realizedPnl: "0",
                openedAt: Date.now(),
                // Before the entry fee comes off below: the journal has to
                // report the account the trade was sized against, not the
                // account one fee later.
                accountSizeAtEntry: accountSize,
                // FEAT-0806 — attribution is an open-time fact: an add to an
                // existing position never re-attributes it.
                ...(origin !== undefined ? { origin } : {}),
                ...(attribution ?? {}),
                // FEAT-0820 — the bot-owned share starts at the opening fill.
                ...(origin === "bot"
                    ? { gridOwnedAmount: qty.toString(), gridEntryPrice: price.toString() }
                    : {}),
            });
            // Capture entry metadata independently so it survives fill eviction.
            paperState.setPositionMetadata(positionId, {
                positionId,
                symbol,
                entryPrice: price.toString(),
                entryFee: fee.toString(),
                accountSize,
                risk: "0", // Risk is unknown until TP/SL is set; filled in by journal
                createdAt: Date.now(),
                // FEAT-0806 — stamped beside the entry facts so attribution
                // survives fill eviction.
                ...(origin !== undefined ? { origin } : {}),
                ...(attribution ?? {}),
            });
        } else {
            // Weighted average entry, the way the exchange reports it after an
            // add — not a replacement, which would silently reset the trade's
            // basis and make every subsequent PnL figure wrong.
            positionId = existing.positionId;
            const oldQty = new Decimal(existing.amount);
            const oldEntry = new Decimal(existing.entryPrice);
            const newQty = oldQty.plus(qty);
            const newEntry = oldEntry.times(oldQty).plus(price.times(qty)).div(newQty);

            let gridOwnedAmount = existing.gridOwnedAmount;
            let gridEntryPrice = existing.gridEntryPrice;
            if (origin === "bot" && attribution !== undefined && existing.origin === "bot") {
                if (existing.botId !== attribution.botId) {
                    // The slot reservation should have refused this before the
                    // simulator. Fail closed rather than merge two bot owners.
                    throw new PaperExchangeError(
                        "PAPER_GRID_SLOT_RESERVED",
                        "settings.automation.orderRefusedPositionOpen",
                    );
                }
                const oldGridQty = gridOwnedAmount ? new Decimal(gridOwnedAmount) : oldQty;
                const oldGridEntry = gridEntryPrice ? new Decimal(gridEntryPrice) : oldEntry;
                const newGridQty = oldGridQty.plus(qty);
                gridOwnedAmount = newGridQty.toString();
                gridEntryPrice = oldGridEntry
                    .times(oldGridQty)
                    .plus(price.times(qty))
                    .div(newGridQty)
                    .toString();
            } else if (existing.origin === "bot" && gridOwnedAmount === undefined) {
                // Migrate a legacy bot position at the first manual add: before
                // this fill the whole position was the bot's, so freeze that share.
                gridOwnedAmount = existing.amount;
                gridEntryPrice = existing.entryPrice;
            }

            positions[index] = {
                ...existing,
                amount: newQty.toString(),
                entryPrice: newEntry.toString(),
                ...(gridOwnedAmount !== undefined ? { gridOwnedAmount } : {}),
                ...(gridEntryPrice !== undefined ? { gridEntryPrice } : {}),
            };
        }

        paperState.setPositions(positions);
        paperState.setBalance(paperState.balance.minus(fee));
        return { price, qty, fee, realizedPnl: new Decimal(0), positionId };
    }

    private applyClose(
        symbol: string,
        side: "BUY" | "SELL",
        qty: Decimal,
        reference: Decimal,
        applySlippage = true,
        origin?: "bot" | "manual",
        attribution?: BotAttribution,
        liquidity: "maker" | "taker" = "taker",
    ): FillResult {
        // Bitunix's close shape carries the *position's* side, not the
        // execution direction (see buildCloseOrderFields in tradeService), so
        // BUY closes a long here.
        const positionSide: "long" | "short" = side === "BUY" ? "long" : "short";
        const positions = [...paperState.positions];
        const index = positions.findIndex(
            (p) => p.symbol === symbol && p.side === positionSide,
        );
        if (index === -1) {
            throw new PaperExchangeError(
                "PAPER_NO_POSITION",
                "tradeErrors.positionNotFound",
            );
        }

        const position = positions[index];
        const held = new Decimal(position.amount);
        const entry = new Decimal(position.entryPrice);
        const gridOwned = position.gridOwnedAmount
            ? new Decimal(position.gridOwnedAmount)
            : position.origin === "bot"
                ? held
                : new Decimal(0);
        const gridEntry = position.gridEntryPrice
            ? new Decimal(position.gridEntryPrice)
            : entry;
        const matchesBot =
            origin === "bot" && attribution?.botId === position.botId && gridOwned.gt(0);
        if (origin === "bot" && attribution?.botId === position.botId && !matchesBot) {
            throw new PaperExchangeError(
                "PAPER_NO_BOT_SHARE",
                "botsList.grid.refusal.noOwnedPosition",
            );
        }

        // A bot close is capped at its own share. A manual close reduces the
        // netted position and the bot share proportionally.
        const closing = matchesBot ? Decimal.min(qty, gridOwned) : Decimal.min(qty, held);
        const entryForClose = matchesBot ? gridEntry : entry;
        const execSide: "BUY" | "SELL" = positionSide === "long" ? "SELL" : "BUY";
        // Closing a long sells into the book, so slippage points the other way.
        const price = applySlippage ? this.fillPrice(reference, execSide) : reference;

        const gross =
            positionSide === "long"
                ? price.minus(entryForClose).times(closing)
                : entryForClose.minus(price).times(closing);
        const fee = this.fee(price.times(closing), liquidity);
        const net = gross.minus(fee);

        const remaining = held.minus(closing);
        const remainingGrid = matchesBot
            ? gridOwned.minus(closing)
            : gridOwned.times(remaining).div(held);
        if (remaining.lte(0)) {
            positions.splice(index, 1);
            // A position that is gone cannot carry its own plans any more.
            // The exchange cancels them on a full close; leaving them resting
            // here would have them fire later against nothing, or worse,
            // against a new position that reused the symbol.
            paperState.setOrders(
                paperState.orders.filter((o) => o.positionId !== position.positionId),
            );
            // Entry metadata is no longer needed once the position closes fully.
            paperState.deletePositionMetadata(position.positionId);
        } else {
            // Remove the closed lot's cost basis from the netted position. For a
            // bot close this recovers the manual remainder's own entry; for a
            // manual close it leaves the combined entry unchanged.
            const remainingEntry = entry
                .times(held)
                .minus(entryForClose.times(closing))
                .div(remaining);
            const botShareGone = matchesBot && remainingGrid.lte(0);
            positions[index] = {
                ...position,
                amount: remaining.toString(),
                entryPrice: remainingEntry.toString(),
                realizedPnl: new Decimal(position.realizedPnl).plus(net).toString(),
                ...(botShareGone
                    ? {
                          origin: "manual" as const,
                          botId: undefined,
                          ruleId: undefined,
                          strategyHash: undefined,
                          gridOwnedAmount: undefined,
                          gridEntryPrice: undefined,
                      }
                    : remainingGrid.gt(0)
                        ? {
                              gridOwnedAmount: remainingGrid.toString(),
                              gridEntryPrice: gridEntry.toString(),
                          }
                        : {
                              gridOwnedAmount: undefined,
                              gridEntryPrice: undefined,
                          }),
            };
        }

        paperState.setPositions(positions);
        paperState.setBalance(paperState.balance.plus(net));
        const shareClosed = matchesBot ? new Decimal(0) : gridOwned.minus(remainingGrid);
        let botShare: FillResult["botShare"];
        if (shareClosed.gt(0)) {
            const shareFee = fee.times(shareClosed).div(closing);
            const shareGross =
                positionSide === "long"
                    ? price.minus(gridEntry).times(shareClosed)
                    : gridEntry.minus(price).times(shareClosed);
            botShare = {
                qty: shareClosed,
                fee: shareFee,
                realizedPnl: shareGross.minus(shareFee),
            };
        }
        return {
            price,
            qty: closing,
            fee,
            realizedPnl: net,
            positionId: position.positionId,
            ...(botShare !== undefined ? { botShare } : {}),
        };
    }

    // -- closing / cancelling ------------------------------------------------

    private flashClose(payload: Record<string, unknown>): Record<string, unknown> {
        const positionId = String(payload.positionId ?? "");
        const position = paperState.positions.find((p) => p.positionId === positionId);
        if (!position) {
            throw new PaperExchangeError(
                "PAPER_NO_POSITION",
                "tradeErrors.positionNotFound",
            );
        }
        const price = requirePrice(position.symbol);
        const side = position.side === "long" ? "BUY" : "SELL";
        const orderId = paperState.takeId("paper-order");
        const fill = this.applyClose(
            position.symbol,
            side,
            new Decimal(position.amount),
            price,
        );
        this.recordFill(fill, {
            orderId,
            symbol: position.symbol,
            side,
            orderType: "MARKET",
            tradeSide: "CLOSE",
        });
        return ok({ positionId, price: fill.price.toString(), qty: fill.qty.toString() });
    }

    private closeAll(payload: Record<string, unknown>): Record<string, unknown> {
        const symbol = typeof payload.symbol === "string" ? payload.symbol : undefined;
        const targets = paperState.positions.filter(
            (p) => symbol === undefined || p.symbol === symbol,
        );
        for (const position of targets) {
            const price = requirePrice(position.symbol);
            const side = position.side === "long" ? "BUY" : "SELL";
            const orderId = paperState.takeId("paper-order");
            const fill = this.applyClose(
                position.symbol,
                side,
                new Decimal(position.amount),
                price,
            );
            this.recordFill(fill, {
                orderId,
                symbol: position.symbol,
                side,
                orderType: "MARKET",
                tradeSide: "CLOSE",
            });
        }
        return ok({ closed: targets.length });
    }

    private cancelOrder(payload: Record<string, unknown>): Record<string, unknown> {
        const orderId = String(payload.orderId ?? "");
        const remaining = paperState.orders.filter((o) => o.orderId !== orderId);
        if (remaining.length === paperState.orders.length) {
            throw new PaperExchangeError("PAPER_NO_ORDER", "tradeErrors.orderNotFound");
        }
        paperState.setOrders(remaining);
        return ok({ orderId });
    }

    private cancelAll(payload: Record<string, unknown>): Record<string, unknown> {
        const symbol = typeof payload.symbol === "string" ? payload.symbol : undefined;
        const before = paperState.orders.length;
        paperState.setOrders(
            symbol === undefined
                ? []
                : paperState.orders.filter((o) => o.symbol !== symbol),
        );
        return ok({ successList: [], failureList: [], cancelled: before - paperState.orders.length });
    }

    private modifyOrder(payload: Record<string, unknown>): Record<string, unknown> {
        const orderId = String(payload.orderId ?? "");
        const orders = [...paperState.orders];
        const index = orders.findIndex((o) => o.orderId === orderId);
        if (index === -1) {
            throw new PaperExchangeError("PAPER_NO_ORDER", "tradeErrors.orderNotFound");
        }
        const qty = toDecimal(payload.qty);
        const price = toDecimal(payload.price);
        orders[index] = {
            ...orders[index],
            qty: qty ? qty.toString() : orders[index].qty,
            price: price ? price.toString() : orders[index].price,
        };
        paperState.setOrders(orders);
        return ok({ orderId, clientId: orders[index].clientOrderId });
    }

    private orderDetail(payload: Record<string, unknown>): Record<string, unknown> {
        const orderId = typeof payload.orderId === "string" ? payload.orderId : undefined;
        const clientId = typeof payload.clientId === "string" ? payload.clientId : undefined;
        const order = paperState.orders.find(
            (o) => (orderId && o.orderId === orderId) || (clientId && o.clientOrderId === clientId),
        );
        if (!order) {
            throw new PaperExchangeError("PAPER_NO_ORDER", "tradeErrors.orderNotFound");
        }
        return this.wireOrder(order);
    }

    private wireOrder(order: PaperOrder): Record<string, unknown> {
        // Only expose placement-time leverage recorded on the order. Legacy or
        // pre-feed orders without a stored value omit `leverage` so the gate
        // fails closed to 1x rather than borrowing a mutated current feed.
        const leverage = order.reduceOnly ? undefined : order.leverage;
        return {
            orderId: order.orderId,
            clientId: order.clientOrderId,
            id: order.orderId,
            symbol: order.symbol,
            side: order.side,
            type: order.orderType,
            amount: order.qty,
            qty: order.qty,
            price: order.price,
            filled: "0",
            fee: "0",
            realizedPNL: "0",
            reduceOnly: order.reduceOnly,
            status: "NEW",
            time: order.createdAt,
            ...(leverage !== undefined ? { leverage } : {}),
            // The plan's trigger, under the names the order list already
            // renders, so an attached stop reads the same as a venue's does.
            ...(order.planType === "TP" ? { tpPrice: order.triggerPrice } : {}),
            ...(order.planType === "SL" ? { slPrice: order.triggerPrice } : {}),
        };
    }

    /**
     * An executed fill in the shape the order-history list reads (FEAT-0327).
     *
     * `status: "FILLED"` because that is what it is: the history tab
     * distinguishes filled from cancelled, and a simulated fill that reported
     * anything else would sort itself into the wrong half of the tab.
     */
    private wireFill(fill: PaperFill): Record<string, unknown> {
        return {
            orderId: fill.orderId,
            id: fill.fillId,
            symbol: fill.symbol,
            side: fill.side,
            type: fill.orderType,
            price: fill.price,
            avgPrice: fill.price,
            amount: fill.qty,
            qty: fill.qty,
            filled: fill.qty,
            status: "FILLED",
            time: fill.createdAt,
            mtime: fill.createdAt,
            fee: fill.fee,
            realizedPNL: fill.realizedPnl,
            reduceOnly: fill.tradeSide === "CLOSE",
        };
    }

    // -- resting orders ------------------------------------------------------

    /**
     * Fills any resting order the feed has crossed. Called on each price
     * update; separate from `handle` because nothing requested it.
     */
    public settleRestingOrders(symbol: string, price: Decimal): void {
        const queue: PaperOrder[] = [...paperState.orders];
        const remaining: PaperOrder[] = [];
        let changed = false;

        for (let i = 0; i < queue.length; i++) {
            const order = queue[i];
            // A full close or position-wide plan replacement earlier in this
            // pass may already have cancelled this order from the book.
            if (!paperState.orders.some((o) => o.orderId === order.orderId)) {
                continue;
            }
            if (order.symbol !== symbol || !this.hasCrossed(order, price)) {
                remaining.push(order);
                continue;
            }
            // A position-bound plan must never fall back to closing a
            // replacement position on the same (symbol, side) after its own
            // position closed earlier in the same tick.
            if (
                order.positionId !== undefined &&
                !paperState.positions.some((p) => p.positionId === order.positionId)
            ) {
                changed = true;
                continue;
            }
            const closes = order.tradeSide === "CLOSE" || order.reduceOnly;
            // A position-wide plan closes what the position holds *now*, not
            // what it held when the plan was attached.
            const tracked =
                order.planScope === "position"
                    ? paperState.positions.find(
                          (p) => p.positionId === order.positionId,
                      )
                    : undefined;
            // FEAT-0819 — the owner the order rested with, read back through
            // the same guard a payload passes, so this fill is attributed the
            // way the market path attributes one.
            const { origin, attribution } = readProvenance(order);
            if (!closes) {
                const posSide: "long" | "short" = order.side === "BUY" ? "long" : "short";
                if (
                    isGridSlotReservedForOther(
                        order.symbol,
                        posSide,
                        attribution?.botId,
                        order.positionId,
                    )
                ) {
                    // A resting manual add that is no longer allowed is cancelled,
                    // not filled into the grid-owned position.
                    changed = true;
                    continue;
                }
            }
            changed = true;
            try {
                const qty = new Decimal(tracked?.amount ?? order.qty);
                const limitLevel =
                    order.orderType === "LIMIT" &&
                    order.planGroupId === undefined &&
                    order.triggerDirection === undefined
                        ? toDecimal(order.price)
                        : null;
                let fillRef = price;
                const useSlippage = limitLevel === null;
                // BUG-0864 — an order that rested in the book trades at its
                // own price, never at a better one the feed jumped to.
                const liquidity: "maker" | "taker" =
                    limitLevel !== null && order.liquidity === "maker" ? "maker" : "taker";
                if (limitLevel !== null && liquidity === "maker") {
                    fillRef = limitLevel;
                } else if (limitLevel !== null) {
                    const execSide: "BUY" | "SELL" = closes
                        ? order.side === "BUY"
                            ? "SELL"
                            : "BUY"
                        : order.side;
                    fillRef =
                        !closes && origin === "bot" && execSide === "SELL"
                            ? limitLevel
                            : execSide === "BUY"
                              ? Decimal.min(limitLevel, price)
                              : Decimal.max(limitLevel, price);
                }
                const fill = closes
                    ? this.applyClose(
                          order.symbol,
                          order.side,
                          qty,
                          fillRef,
                          useSlippage,
                          origin,
                          attribution,
                          liquidity,
                      )
                    : this.applyOpen(
                          order.symbol,
                          order.side,
                          qty,
                          fillRef,
                          this.entryLeverage(order.symbol, { leverage: order.leverage }),
                          origin,
                          attribution,
                          useSlippage,
                          liquidity,
                      );
                this.recordFill(fill, {
                    orderId: order.orderId,
                    ...(order.clientOrderId !== undefined
                        ? { clientOrderId: order.clientOrderId }
                        : {}),
                    symbol: order.symbol,
                    side: order.side,
                    orderType: order.orderType,
                    tradeSide: closes ? "CLOSE" : "OPEN",
                    origin,
                    attribution,
                    // FEAT-0812 / FEAT-0819 — stamp autonomous closes (attached
                    // plans and bot-owned reduce-only counter-orders) so the
                    // journal records exitOrigin: "bot" instead of "manual".
                    ...(closes && (order.planGroupId !== undefined || origin === "bot")
                        ? { exitBy: "plan" as const }
                        : {}),
                });
                // BUG-0839 — attach TP/SL plans when a resting entry fills,
                // mirroring the MARKET path, and queue them into this pass so
                // a stop already crossed at the fill quote triggers on the
                // same tick (and uncrossed plans land in `remaining`).
                if (!closes && (order.tpPrice !== undefined || order.slPrice !== undefined)) {
                    const attached = this.attachEntryPlans(
                        order.symbol,
                        order.side,
                        fill.qty,
                        {
                            tpPrice: order.tpPrice,
                            tpStopType: order.tpStopType,
                            tpOrderType: order.tpOrderType,
                            slPrice: order.slPrice,
                            slStopType: order.slStopType,
                            slOrderType: order.slOrderType,
                        },
                        fill.positionId,
                    );
                    queue.push(...attached);
                }
            } catch (err) {
                // A close with no position left is not an error worth
                // surfacing — the position went away, the order is moot.
                if (
                    !(
                        closes &&
                        err instanceof PaperExchangeError &&
                        err.code === "PAPER_NO_POSITION"
                    )
                ) {
                    logger.error(
                        "market",
                        `[Paper] Resting order ${order.orderId} (${order.symbol}) settlement failed`,
                        err,
                    );
                }
            }
        }

        if (changed) {
            // A full close inside applyClose already dropped this position's
            // plans, so intersect rather than assign: writing `remaining`
            // wholesale would resurrect a cancelled plan.
            const survivors = new Set(paperState.orders.map((o) => o.orderId));
            paperState.setOrders(remaining.filter((o) => survivors.has(o.orderId)));
            announceBookChange();
        }
    }

    private cancelMatchingOrders(predicate: (order: PaperOrder) => boolean): number {
        const remaining = paperState.orders.filter((o) => !predicate(o));
        const cancelled = paperState.orders.length - remaining.length;
        if (cancelled === 0) return 0;
        paperState.setOrders(remaining);
        announceBookChange();
        return cancelled;
    }

    /**
     * Cancels every resting order a bot owns — FEAT-0819, ADR-0027 point 3.
     *
     * A grid's stop and its stop-out cancel the ladder before they close the
     * position, so this reaches entries, counter-orders and the plans a bot
     * entry attached alike. It closes nothing: the position stays for the
     * caller to close through the gate.
     *
     * Ownership is read through the same guard a payload passes, so an
     * order whose origin this build does not recognise is not the bot's,
     * and an unattributed order never matches — not even an empty id.
     *
     * Not a venue endpoint: the venue cancels by symbol or by id, and the
     * runtime that needs this is paper-only (FEAT-0819).
     *
     * @returns how many orders were cancelled.
     */
    public cancelOrdersOwnedBy(botId: string): number {
        return this.cancelMatchingOrders(
            (o) => readProvenance(o).attribution?.botId === botId,
        );
    }

    /**
     * FEAT-0819 — cancels resting unfilled OPENING orders owned by `botId`
     * while preserving reduce-only counter-orders and protective plans (used
     * when a grid's `trend_filter` turns false).
     */
    public cancelOpeningOrdersOwnedBy(botId: string): number {
        return this.cancelMatchingOrders(
            (o) =>
                readProvenance(o).attribution?.botId === botId &&
                o.tradeSide !== "CLOSE" &&
                !o.reduceOnly,
        );
    }

    /**
     * BUG-0875 — the price the simulator settles resting orders against, or
     * `null` when the feed has none. A grid asks this before it places an
     * opening order, so "rests as a maker" is judged on the same price that
     * would otherwise fill the order on the next tick.
     */
    public referencePrice(symbol: string): Decimal | null {
        const price = priceFeed(symbol);
        return price !== null && price.isFinite() && price.gt(0) ? price : null;
    }

    private hasCrossed(order: PaperOrder, price: Decimal): boolean {
        const level = toDecimal(order.price) ?? toDecimal(order.triggerPrice);
        if (level === null) return false;
        // An attached plan carries its own direction, because a take-profit
        // and a stop-loss on the same position are the same side and fire
        // opposite ways.
        if (order.triggerDirection) {
            return order.triggerDirection === "above"
                ? price.gte(level)
                : price.lte(level);
        }
        const closes = order.tradeSide === "CLOSE" || order.reduceOnly;
        const executionSide = closes
            ? order.side === "BUY"
                ? "SELL"
                : "BUY"
            : order.side;
        // A plain limit order: a buy fills at or below its level, a sell at
        // or above it. Closing limit orders store the position's side (`BUY`
        // for long, `SELL` for short), so execution direction is inverted.
        return executionSide === "BUY" ? price.lte(level) : price.gte(level);
    }
}

export const paperExchange = new PaperExchange();
