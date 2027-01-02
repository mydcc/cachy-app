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
 * Copyright (C) 2026 MYDCT
 *
 * Trade Service
 * Handles order execution, validation, and lifecycle management.
 */

import { Decimal } from "decimal.js";
import { normalizeSymbol } from "../utils/symbolUtils";
import { omsService } from "./omsService";
import { logger } from "./logger";
import { toastService } from "./toastService.svelte";
import { _ } from "../locales/i18n";
import { get } from "svelte/store";
import { settingsState, type ApiKeys } from "../stores/settings.svelte";
import { marketState } from "../stores/market.svelte";
import { tradeState } from "../stores/trade.svelte";
import { effectsState } from "../stores/effects.svelte";
import {
    containsSensitiveErrorToken,
    formatVenueActionError,
    sanitizeErrorCode,
    sanitizeErrorText,
    type Translate,
} from "../utils/errorUtils";
import {
    BitunixPositionTierResponseSchema,
} from "../types/apiSchemas";
import type { NormalizedOrder, NormalizedPosition } from "../types/exchange";
import { appFetch } from "../lib/appAuth";
import { paperState } from "../stores/paperTrading.svelte";
import { paperAccountFeed } from "./paperAccountFeed";
import { paperExchange } from "./paperExchange";
import { capabilitiesOf } from "./exchangeCapabilities";

import { accountState } from "../stores/account.svelte";
import { keysForActiveAccount, activeAccountFor } from "../stores/settings/accounts";
import { accountEpoch } from "./accountEpoch.svelte";
import { positionsReadOrder, type AccountReadTicket } from "./accountReadOrder";
import { getRestingStopPrice } from "./tpslNormalize";

import {
    orderGate,
    assertGatePass,
    isLiveGridPass,
    accountFingerprint,
    OrderRefusedError,
    mutatingActionOf,
    BOT_PAPER_ONLY_MESSAGE_KEY,
    registerActualPositionMode,
    type GatePass,
    type OrderOrigin,
    type BotAttribution,
    type TransportContext,
} from "./orderGate";
import { resolveClosePositionMode } from "./trade/closeOrderFields";
import { exchangeSignedFetch, SIGNING_ERRORS } from "../utils/exchange/browserSigning";
import {
    cachyAction,
    planForRoute,
    signatureShapeFor,
    type Venue,
} from "../utils/exchange/restSigningPlan";
import {
    buildOrderDetailQueryParams,
    buildTpslWriteBody,
} from "../utils/exchange/venueQueries";

// Error shapes and order parameter contracts live in ./trade/* (FEAT-0342);
// re-exported here so existing importers keep working.
export { BitunixApiError, TradeError, TRADE_ERRORS, OrderStatusUnknownError } from "./trade/tradeErrors";
export type { TpSlOrder, PlaceOrderParams, ModifyOrderParams } from "./trade/tradeParams";
import {
    BitunixApiError,
    TRADE_ERRORS,
    OrderStatusUnknownError,
} from "./trade/tradeErrors";
import { parseVenueResponseEnvelope } from "./trade/venueResponse";

/** Client-side deadline (ms) for mutating order requests (PA-01). */
const ORDER_DEADLINE_MS = 15_000;
/** Spacing (ms) between live Bitunix `close_all_position` calls (1 req/sec/uid + 200 ms jitter margin, BUG-0970). */
const BITUNIX_CLOSE_ALL_PACE_MS = 1_200;
/** Max entries kept in `bulkCloseLimiters` before pruning expired idle keys. */
const BULK_CLOSE_LIMITER_MAX_ENTRIES = 16;
/** Max length (chars) of a failure reason surfaced in a close-all toast. */
const MAX_CLOSE_ALL_REASON_LENGTH = 140;
import type { TpSlOrder, PlaceOrderParams, ModifyOrderParams } from "./trade/tradeParams";
import type { TradingPairInfo } from "../stores/market/types";
// Payload validation/serialization and the intent builder (FEAT-0342). The
// intent builder takes the account half as an argument rather than reading
// the store itself: a service must not import stores.
import {
    completeIntent,
    parseOrderPayload,
    serializePayload,
    type AccountHalf,
    type PartialIntent,
} from "./trade/payloadCodec";
import {
    createSessionDispatch,
    createSessionPin,
    type DispatchContext,
} from "./trade/dispatchSession";
import { createPairMetaLoader } from "./trade/pairMeta";
import {
    createTpSlService,
    type HeldPositionStop,
    type HoldPositionStopParams,
    type ModifyTpSlParams,
    type PlaceTpSlParams,
    type SavedPositionTpSl,
    type SavePositionTpSlParams,
} from "./trade/tpSlService";
import { openPositionSize } from "./trade/positionStopPlan";
import { createAccountSettingsService, reconcileReadSignal } from "./trade/accountSettings";
import { createPositionLifecycleService } from "./trade/positionLifecycle";
import { createFlashCloseService } from "./trade/flashClose";
import { createModifyOrderService } from "./trade/modifyOrder";
import { createPlaceOrderService, newClientOrderId as mintClientOrderId } from "./trade/placeOrder";
import { createAddToPositionService, type AddToPositionParams } from "./trade/addToPosition";
import { createClosePositionService, type ClosePositionParams } from "./trade/closePosition";
import {
    createCloseAllPositionsService,
    type CloseAllOptions,
    type CloseAllSessionSnapshot,
} from "./trade/closeAllPositions";
import { createGridOrderService, type PlaceGridOrderParams } from "./trade/gridOrder";
export type { PlaceGridOrderParams } from "./trade/gridOrder";

/**
 * The credentials of an account that does not exist.
 *
 * Frozen: it is shared by the two gate-facing reads, and a caller that
 * mutated it would silently poison both.
 */
const EMPTY_KEYS: Readonly<ApiKeys> = Object.freeze({ key: "", secret: "" });

/**
 * The context a request is about to be sent under, read now.
 *
 * The same derivation as at approval time, deliberately: `activeAccountFor`
 * is venue-scoped, so reporting `activeAccountId` raw would name an account
 * the signature does not belong to.
 *
 * The BUG-0551 guard that consumes this — refusing a request whose context
 * moved under the signing await — lives in ./trade/dispatchSession and takes
 * this read as a port, because a service must not import stores.
 */
function readDispatchContext(): DispatchContext {
    const provider = settingsState.apiProvider;
    const account = activeAccountFor(
        settingsState.accounts,
        settingsState.activeAccountId,
        provider,
    );
    return {
        provider,
        accountId: account?.id,
        accountFingerprint: accountFingerprint(account?.keys.key),
        paperMode: paperState.enabled,
    };
}

class TradeService {
    /**
     * BUG-0551's per-attempt guard, bound to this service's context reads.
     * The rule lives in ./trade/dispatchSession; the reads are injected here
     * because they reach stores, which that module may not import.
     */
    private readonly dispatchUnderSession = createSessionDispatch(
        readDispatchContext,
        (session) => accountEpoch.isCurrent(session),
    );

    /** BUG-1007's pin for the close lanes, over the same context reads. */
    private readonly pinSession = createSessionPin(
        readDispatchContext,
        () => accountEpoch.current(),
        (session) => accountEpoch.isCurrent(session),
    );

    /** Pair metadata. The loader owns the in-flight bookkeeping. */
    private readonly pairMeta = createPairMetaLoader({
        // BUG-0961: the venue travels with the key. The store's cache key is
        // venue-independent (BUG-0599), so without it a provider switch would
        // keep rounding with the previous venue's precision.
        shouldFetchMeta: (key, venue) => marketState.shouldFetchMeta(key, venue),
        noteMetaFetch: (key, ok, venue) => marketState.noteMetaFetch(key, ok, venue),
        setSymbolMeta: (key, info) => marketState.setSymbolMeta(key, info),
        // A response that the switch overtook must not replace the new
        // venue's entry with the old venue's precision (BUG-0961).
        isActiveVenue: (venue) => (settingsState.apiProvider || "bitunix") === venue,
    });

    /**
     * Position freshness, exchange→OMS mirroring and flat verification.
     *
     * The port carries the raw `apiProvider` setting: origin coerced it in
     * `refreshPositionsForProvider` but compared it raw in
     * `fetchOpenPositionsFromApi`, and the module keeps both spellings so the
     * extraction stays verbatim rather than unifying them.
     */
    private readonly positionLifecycle = createPositionLifecycleService({
        activeProvider: () => settingsState.apiProvider,
        activeKeys: (provider) =>
            keysForActiveAccount(
                settingsState.accounts,
                settingsState.activeAccountId,
                provider,
            ),
        getPositions: () => omsService.getPositions(),
        updatePosition: (position) => omsService.updatePosition(position),
        removePosition: (symbol, side) => omsService.removePosition(symbol, side),
        paperFeed: () => paperAccountFeed(),
        hydratePositions: (positions, source) =>
            accountState.hydratePositions(positions, source),
        beginPositionsRead: () => positionsReadOrder.begin(),
        // The port types the ticket as opaque `unknown`; the facade reattaches
        // the brand. A bare `(ticket) => …` leaves it `unknown`, which the
        // branded `mayApply` rejects — the cast is the seam between the two.
        mayApplyPositionsRead: (ticket) =>
            positionsReadOrder.mayApply(ticket as AccountReadTicket),
    });

    /**
     * TP/SL reads and writes. Every write goes through the gate port, which
     * is the same `gatedRequest` the order paths use — there is no second
     * route to a state-mutating request.
     */
    private readonly tpSl = createTpSlService({
        pinSession: () => this.pinSession(),
        gatedRequest: <T,>(intent: PartialIntent) => this.gatedRequest<T>(intent),
        signedRequest: <T,>(
            endpoint: string,
            payload: Record<string, unknown>,
            pass?: GatePass,
            queryParams?: Record<string, string>,
            origin?: OrderOrigin,
            beforeSend?: () => Promise<void>,
        ) => this.signedRequest<T>(endpoint, payload, pass, queryParams, origin, undefined, undefined, beforeSend),
        // Both fallbacks kept, deliberately: `apiProvider` is typed
        // `"bitunix" | "bitget"` and can never be empty today, so the `||` is
        // dead on both sides — but two reads of the same store disagreeing in
        // shape is exactly what makes a reader stop trusting the pair.
        activeVenue: () => settingsState.apiProvider || "bitunix",
        hasActiveKeys: () => {
            const provider = settingsState.apiProvider || "bitunix";
            const keys = keysForActiveAccount(
                settingsState.accounts,
                settingsState.activeAccountId,
                provider,
            );
            return Boolean(keys?.key && keys?.secret);
        },
        isPaperMode: () => paperState.enabled,
        activeSymbol: () => tradeState.symbol,
        readPositionSize: async (positionId) =>
            openPositionSize(await this.readVenuePositions(), positionId),
    });

    /**
     * Leverage, margin mode, position mode and isolated-margin adjustments.
     *
     * The one lane that is deliberately *not* gated: these are account
     * settings rather than orders, so they carry no FEAT-0011 pass and refuse
     * in paper mode instead of pretending. That is the whole reason this lane
     * does not go through `signedRequest`; see `accountSettingRequest`.
     */
    private readonly accountSettings = createAccountSettingsService({
        activeVenue: () => settingsState.apiProvider || "bitunix",
        activeKeys: (provider) =>
            keysForActiveAccount(
                settingsState.accounts,
                settingsState.activeAccountId,
                provider,
            ),
        sessionFetch: () =>
            this.dispatchUnderSession(accountEpoch.current(), readDispatchContext()),
        isPaperMode: () => paperState.enabled,
        activeSymbol: () => tradeState.symbol,
        applyRemoteLeverageMargin: (leverage, marginMode) => {
            tradeState.remoteLeverage = leverage;
            tradeState.remoteMarginMode = marginMode;
            // FEAT-0011 measures staleness from here. Stamped only on a
            // successful read, so a failed refresh leaves the previous
            // timestamp to age out rather than looking freshly confirmed.
            tradeState.remoteAccountStateAt = Date.now();
        },
        readRemoteMarginMode: () => tradeState.remoteMarginMode,
        setPositionMode: (mode) => accountState.setPositionMode(mode),
        readPositionMode: () => accountState.positionMode,
        setMarginModeVerifying: (busy) => {
            accountState.marginModeVerifying = busy;
        },
        setPositionModeVerifying: (busy) => {
            accountState.positionModeVerifying = busy;
        },
        requestSync: () => accountState.requestSync(),
        // The toast lives here, not in the module: translation is the owner's
        // job, exactly as the order gate's refusal keys are translated in
        // `gatedRequest` rather than where the refusal is raised.
        warnUnconfirmed: () =>
            toastService.warning(get(_)("exchange.accountSettings.notConfirmed")),
    });

    /**
     * Full-close lane (see ./trade/flashClose). Every write goes through the
     * gate port, which is the same `gatedRequest` the order paths use.
     */
    private readonly flashClose = createFlashCloseService({
        pinSession: () => this.pinSession(),
        gatedRequest: <T,>(intent: PartialIntent) => this.gatedRequest<T>(intent),
        displayedAccount: () => this.displayedAccount(),
        ensurePositionFreshness: (symbol, side) =>
            this.ensurePositionFreshness(symbol, side),
        bitgetUtaCloseFields: (positionSide, marginMode) =>
            this.bitgetUtaCloseFields(positionSide, marginMode),
        accountPositionMode: () => accountState.positionMode,
        refreshAccountPositionMode: () => this.fetchPositionMode(),
        cancelAllOrders: (symbol, throwOnError, onBehalfOf) =>
            this.cancelAllOrders(symbol, throwOnError, onBehalfOf),
        refreshPositionsForProvider: () => this.refreshPositionsForProvider(),
        activeVenue: () => settingsState.apiProvider || "bitunix",
        lastPrice: (symbol) => marketState.data[symbol]?.lastPrice || new Decimal(0),
        triggerDuckEvent: (event) => effectsState.triggerDuckEvent(event),
        t: (key, options) =>
            (
                get(_) as (
                    key: string,
                    options?: { values?: Record<string, string> },
                ) => string
            )(key, options),
        notifyFailure: (msg) =>
            toastService.error(
                get(_)("trade.flashCloseFailed" as import("../locales/schema").TranslationKey, {
                    values: { msg },
                }),
            ),
        notifyRestingOrders: (symbol) =>
            toastService.error(
                get(_)(
                    "trade.flashCloseCancelFailed" as import("../locales/schema").TranslationKey,
                    { values: { symbol } },
                ),
            ),
    });

    /**
     * Safe-amend lane (see ./trade/modifyOrder). Same gate port, same rule:
     * no second route to a state-mutating request.
     */
    private readonly orderModify = createModifyOrderService({
        getOrderDetail: (orderId, clientId) => this.getOrderDetail(orderId, clientId),
        gatedRequest: <T,>(intent: PartialIntent) => this.gatedRequest<T>(intent),
        activeVenue: () => settingsState.apiProvider || "bitunix",
        accountSizeText: () => tradeState.accountSize,
        usdtBalance: () => this.usdtBalance(),
    });
    /**
     * Open lane (see ./trade/placeOrder). Same gate port, same rule:
     * no second route to a state-mutating request.
     */
    private readonly orderOpen = createPlaceOrderService({
        gatedRequest: <T,>(intent: PartialIntent) => this.gatedRequest<T>(intent),
        effectFor: (effect) => this.effectFor(effect),
        bitgetUtaOpenFields: (direction, marginMode) =>
            this.bitgetUtaOpenFields(direction, marginMode),
        activeVenue: () => settingsState.apiProvider || "bitunix",
        lookupSymbolMeta: (symbol) => this.lookupSymbolMeta(symbol),
        usdtBalance: () => this.usdtBalance(),
        isPaperMode: () => this.paperMode,
        pinSession: () => this.pinSession(),
        accountPositionMode: () => ({
            mode: accountState.positionMode,
            // A mode read with a previous API key says nothing about this account.
            at: accountEpoch.isCurrent(accountState.positionModeSession)
                ? accountState.positionModeAt
                : undefined,
        }),
        // With a deadline: a confirmed order must not go out long after the click.
        refreshAccountPositionMode: () => this.fetchPositionMode(reconcileReadSignal()),
    });

    /**
     * Add lane (see ./trade/addToPosition). `kind: "add"`, verified against
     * the previewed quantity — never routed through the open lane.
     */
    private readonly orderAdd = createAddToPositionService({
        ensurePositionFreshness: (symbol, side) =>
            this.ensurePositionFreshness(symbol, side),
        gatedRequest: <T,>(intent: PartialIntent) => this.gatedRequest<T>(intent),
        effectFor: (effect) => this.effectFor(effect),
        bitgetUtaOpenFields: (direction, marginMode) =>
            this.bitgetUtaOpenFields(direction, marginMode),
        activeVenue: () => settingsState.apiProvider || "bitunix",
        lookupSymbolMeta: (symbol) => this.lookupSymbolMeta(symbol),
        usdtBalance: () => this.usdtBalance(),
        accountSizeText: () => this.accountSizeText(),
        remoteAccountStateAt: () => this.remoteAccountStateAt(),
        restingStopPrice: (symbol, side, positionId) =>
            this.restingStopPrice(symbol, side, positionId),
    });

    /**
     * Single-close lane (see ./trade/closePosition). Shares the side
     * contract with the flash-close lane via `buildCloseOrderFields`.
     */
    private readonly orderClose = createClosePositionService({
        pinSession: () => this.pinSession(),
        ensurePositionFreshness: (symbol, side) =>
            this.ensurePositionFreshness(symbol, side),
        gatedRequest: <T,>(intent: PartialIntent) => this.gatedRequest<T>(intent),
        bitgetUtaCloseFields: (positionSide, marginMode) =>
            this.bitgetUtaCloseFields(positionSide, marginMode),
        accountPositionMode: () => accountState.positionMode,
        refreshAccountPositionMode: () => this.fetchPositionMode(),
        activeVenue: () => settingsState.apiProvider || "bitunix",
        lookupSymbolMeta: (symbol) => this.lookupSymbolMeta(symbol),
        notifyTradeResult: (kind, pnl) => this.notifyTradeResult(kind, pnl),
    });

    /**
     * Ref-counted suppression depth for eager per-write `requestSync()` during
     * a multi-symbol flatten so a 10-symbol close does not fire 10 overlapping
     * account/position fetches mid-loop (BUG-0970). When the outermost flatten
     * exits, one deferred `requestSync()` runs if any non-refused write ran.
     */
    private bulkSyncSuppressionDepth = 0;
    private deferredSyncNeeded = false;

    /**
     * Per-account serialized dispatch-spacing state for Bitunix
     * `close_all_position` (1 req/sec/uid, BUG-0970). Keyed by provider,
     * account id, and key fingerprint so concurrent or back-to-back runs on
     * the same account never collide.
     */
    private readonly bulkCloseLimiters = new Map<
        string,
        { tail: Promise<void>; nextAllowedAt: number; active: number }
    >();

    /**
     * Close-all lane (see ./trade/closeAllPositions). The single-close lane
     * arrives as a port; the toast-carrying reports stay owner-side.
     */
    private readonly orderCloseAll = createCloseAllPositionsService({
        activeVenue: () => settingsState.apiProvider || "bitunix",
        captureSession: () => this.captureCloseAllSession(),
        gatedRequest: <T,>(intent: PartialIntent, signal?: AbortSignal) =>
            this.gatedRequest<T>(intent, signal),
        readFreshPositions: (provider, signal) => this.readFreshPositions(provider, signal),
        verifyFlat: (provider, symbol) => this.verifyFlat(provider, symbol),
        reportFlattenShortfall: (args) => this.reportFlattenShortfall(args),
        closePosition: (params) => this.closePosition(params),
        cachedPositions: () => this.cachedPositions(),
        reportCloseAllFailure: (symbol, cause) => this.reportCloseAllFailure(symbol, cause),
        paceBulkClose: (session, signal) => this.paceBitunixBulkClose(session, signal),
    });

    /**
     * Grid bot lane (see ./trade/gridOrder) — FEAT-0819 stage 4.
     * Routes paper grid opening slots (`kind: "grid"`) and reduce-only
     * counter-orders (`kind: "reduce"`) through the same gate.
     */
    private readonly orderGrid = createGridOrderService({
        gatedRequest: <T,>(intent: PartialIntent) => this.gatedRequest<T>(intent),
        effectFor: (effect) => this.effectFor(effect),
        bitgetUtaOpenFields: (direction, marginMode) =>
            this.bitgetUtaOpenFields(direction, marginMode),
        bitgetUtaCloseFields: (positionSide, marginMode) =>
            this.bitgetUtaCloseFields(positionSide, marginMode),
        accountPositionMode: () => accountState.positionMode,
        positionModeOf: (positionId) =>
            positionId === undefined
                ? undefined
                : omsService.getPositions().find((p) => p.positionId === positionId)?.positionMode,
        marginModeOf: (symbol, positionSide) => {
            const held = omsService
                .getPositions()
                .find((p) => p.symbol === symbol && p.side === positionSide);
            return held?.marginModeKnown ? held.marginMode : undefined;
        },
        activeVenue: () => settingsState.apiProvider || "bitunix",
        lookupSymbolMeta: (symbol) => this.lookupSymbolMeta(symbol),
        usdtBalance: () => this.usdtBalance(),
        remoteAccountStateAt: () => this.remoteAccountStateAt(),
        accountSize: () => {
            const reading = this.usdtBalance();
            if (reading && reading.available.isFinite() && reading.available.gt(0)) {
                return reading.available;
            }
            return this.paperMode && paperState.balance.gt(0)
                ? paperState.balance
                : undefined;
        },
        leverage: () => {
            try {
                const raw = tradeState.leverage;
                if (raw !== null && raw !== undefined) {
                    const lev = new Decimal(String(raw));
                    if (lev.isFinite() && lev.gt(0)) return lev;
                }
            } catch {
                // fall through
            }
            if (tradeState.remoteLeverage && tradeState.remoteLeverage.gt(0)) {
                return tradeState.remoteLeverage;
            }
            return this.paperMode ? new Decimal(1) : undefined;
        },
    });

    // Helper to sign and send requests to backend
    // Test mocks this
    //
    // FEAT-0011: this is the transport, and it is not reachable for a
    // state-mutating order without a pass from the order gate. `pass` is
    // typed optional because read-only calls (history, pending,
    // order-detail, TP/SL listing) legitimately have none — for anything
    // that changes exchange state `assertGatePass` throws, so a call site
    // that skips the gate fails at runtime rather than sending an
    // unverified order. A source-level scan catches the same mistake
    // earlier; see src/tests/architecture/order_gate_bypass.test.ts.
    public async signedRequest<T>(
        endpoint: string,
        payload: Record<string, unknown>,
        pass?: GatePass,
        /**
         * The parameters the venue signature covers on a query-signed route.
         * Built by the caller from the same payload the server rebuilds them
         * from, so both sides sign identical bytes; ignored on body-signed
         * routes, where the body is what is signed.
         */
        queryParams?: Record<string, string>,
        /**
         * Where the order came from, when the caller is placing one
         * (BUG-0494). Only the gated entry path sets it; reads leave it
         * absent and keep their exact behaviour. A bot-stamped request with
         * paper trading off is refused here — loudly, before the paper seam
         * below could fall through to the live branch — as defence in depth
         * behind the gate's own approval-time refusal. Deliberately *before*
         * `assertGatePass`: provenance outranks the pass, and the refusal is
         * testable without minting one.
         */
        origin?: OrderOrigin,
        /**
         * FEAT-0806 — the acting bot's identity, when the origin carries one.
         * The paper seam below is its only consumer; the live branch never
         * puts it on the payload, because the payload is the exact bytes the
         * venue receives.
         */
        attribution?: BotAttribution,
        /** Optional caller cancellation signal, combined with the client deadline. */
        signal?: AbortSignal,
        /**
         * Awaited on the live path only, before anything is signed: how a
         * caller spaces out venue requests (BUG-1060). A simulated request
         * sends nothing and is not held.
         */
        beforeSend?: () => Promise<void>,
    ): Promise<T> {
        // Implementation for real app (simplified)
        // In test this is mocked
        const provider = settingsState.apiProvider;
        // Resolve the *account*, not just its keys, so the id reported to the
        // gate describes the credentials this request will actually carry.
        //
        // Reporting `settingsState.activeAccountId` raw was wrong: the lookup
        // is venue-scoped and falls back to the venue's account when the
        // active id names one on another exchange. The id would then name an
        // account the signature does not belong to — and because both sides
        // of the gate made the same claim, they agreed and the order went
        // out. A field that can be false about what it describes is worse
        // than no field.
        const account = activeAccountFor(
            settingsState.accounts,
            settingsState.activeAccountId,
            provider,
        );
        const keys = account?.keys ?? EMPTY_KEYS;

        // BUG-0494 — provenance outranks the pass. A bot-stamped order with
        // paper trading off never reaches the live branch below: the gate
        // already refuses it at approval time, and this repeats the refusal
        // for any path that reaches the transport directly. Deliberately
        // before `assertGatePass`, so the refusal is testable without
        // minting a pass and names the true cause instead of "bypassed".
        // FEAT-0879 (ADR-0031 decision 4): the one exception is a live grid's
        // order the gate admitted; `assertGatePass` below still validates
        // that pass, so a hand-rolled one gets no further than here.
        if (origin === "bot" && !paperState.enabled && !isLiveGridPass(pass)) {
            throw new OrderRefusedError({
                field: "mode",
                reason: "unsupported",
                messageKey: BOT_PAPER_ONLY_MESSAGE_KEY,
                values: {},
            });
        }

        // Re-read of the account the request will actually be signed with,
        // compared against the account the gate approved. Settings can change
        // between the click and the send; this is where that is caught.
        //
        // BUG-0551: built once and kept, because the signing await below is
        // the one gap between this read and the network — `dispatchUnderSession`
        // compares against this very object after signing, so the two checks
        // cannot drift apart.
        const transportContext: TransportContext = {
            endpoint,
            payload,
            provider,
            accountFingerprint: accountFingerprint(keys?.key),
            accountId: account?.id,
            paperMode: paperState.enabled,
        };
        assertGatePass(transportContext, pass);

        // FEAT-0012: THE seam. Live and paper differ here and nowhere else —
        // construction, the gate, the risk limits, OMS tracking, the journal
        // and the UI have all already run identically to reach this line.
        // Everything below it is the network; nothing below it runs in paper
        // mode, so a simulated order cannot produce an outbound request.
        if (paperState.enabled) {
            // FEAT-0806 — the simulator is the book of record for a
            // simulated fill, so origin and bot attribution reach it here
            // and only here. Below this line is the network, and the wire
            // payload stays byte-identical: a rule id is Class A strategy
            // (ADR-0001) and never leaves the device.
            const bookPayload =
                origin === undefined && attribution === undefined
                    ? payload
                    : {
                          ...payload,
                          ...(origin !== undefined ? { origin } : {}),
                          ...attribution,
                      };
            return (await paperExchange.handle(endpoint, bookPayload)) as T;
        }

        if (!keys || !keys.key) {
            throw new Error("apiErrors.missingCredentials");
        }

        // Every guarded route's Zod schema requires `exchange` in the body
        // (there is no header fallback for it, only for the credentials
        // above) — inject it here once rather than relying on every call
        // site to remember it. Callers that already set it (none currently
        // do) win, since they're spread after.
        const payloadWithExchange = { exchange: provider, ...payload };

        // Deep serialize Decimals to strings before JSON.stringify
        const serializedPayload = serializePayload(payloadWithExchange);

        // FEAT-0405 A5 — the orders schema is not a pass-through. It defaults
        // `marginCoin`, uppercases `side` and clamps `limit`, and the route
        // builds its rebuild of the signed bytes from *its* parse. Signing the
        // raw payload here would therefore be a different string and every
        // order would come back as `PRESIGNED_DIVERGENCE` before Bitunix saw
        // it — the same trap the account-settings transport sidesteps by
        // parsing first, and for the same reason.
        const signedPayload =
            endpoint === "/api/orders"
                ? parseOrderPayload(serializedPayload)
                : serializedPayload;

        const plan = planForRoute(endpoint);
        // A route whose shape varies per action is told which action it is
        // through its URL — see `cachyAction` in restSigningPlan.ts. The
        // caller already named it in the payload, so the transport moves it
        // to where the route looks rather than making every call site carry
        // the query string itself.
        //
        // The discriminator is the payload's `type` as well as its `action`:
        // `/api/orders` names its actions in `type` (the field its Zod schema
        // and its venue dispatch both switch on), and a read left without the
        // URL parameter would resolve as a body-signed action and be signed
        // wrongly. `/api/tpsl` uses `action`, so the two spellings are both
        // read here rather than making every call site carry a query string.
        const actionForUrl =
            typeof payload.action === "string"
                ? payload.action
                : typeof payload.type === "string"
                  ? payload.type
                  : undefined;
        const routeUrl =
            plan?.signedByAction && actionForUrl !== undefined
                ? `${endpoint}?action=${encodeURIComponent(actionForUrl)}`
                : endpoint;

        // Shape is resolved from the URL, the same way `signCachyRequest`
        // resolves it, because it decides *which bytes* go out: on a body-signed
        // action the exchange signature covers the builder's serialisation, on a
        // query-signed one the body is only Cachy's own wrapper and must stay an
        // object — fixing the read actions to the write builder would send a
        // JSON string where the route validates `{ exchange, action, params }`.
        //
        // FEAT-0405 A5 — every route in the table now reads an envelope, so this
        // is unconditional. The legacy branch that carried `X-Api-Secret` and
        // the set that gated it are gone: a route absent from the table has no
        // plan, and signing it is refused below rather than sent with a secret.
        if (!plan) {
            throw new Error(SIGNING_ERRORS.ROUTE_NOT_MIGRATED);
        }
        const shape = signatureShapeFor(plan, cachyAction(routeUrl));
        // `/api/tpsl` is the one route whose signed bytes are not the payload:
        // its write callers hand over the `{ exchange, action, …, params }`
        // wrapper (the gate reads symbol/orderId off the top level), while the
        // venue reads `params` — so the venue body is built from `params`
        // through the same builder the route rebuilds it with. Every other
        // body-signed payload already *is* the venue's own object.
        const params = (signedPayload as Record<string, unknown>)?.params;
        const signingPayload =
            shape === "body" &&
            endpoint === "/api/tpsl" &&
            typeof params === "object" &&
            params !== null &&
            !Array.isArray(params)
                ? buildTpslWriteBody(params as Record<string, unknown>)
                : signedPayload;

        await beforeSend?.();

        // PA-01: a client-side deadline on the money path. The server already
        // caps the upstream call at 8 s, but the browser->node leg has none;
        // a half-open link used to leave `submitting` true for minutes. A
        // read keeps its (longer) behaviour — only mutating actions get
        // the deadline, and an abort is surfaced as "status unknown".
        const isMutating = mutatingActionOf(payload, endpoint) !== null;
        const deadlineSignal = isMutating ? AbortSignal.timeout(ORDER_DEADLINE_MS) : undefined;
        const effectiveSignal =
            deadlineSignal && signal && typeof AbortSignal.any === "function"
                ? AbortSignal.any([deadlineSignal, signal])
                : (signal ?? deadlineSignal);
        let response: Response | undefined;
        try {
            response = await exchangeSignedFetch({
                  cachyPath: routeUrl,
                  // Declared, not just embedded: `routeUrl` already carries
                  // this in its query string, and the mismatch guard inside
                  // fires if the two ever disagree — one source of truth,
                  // checked twice.
                  action: actionForUrl,
                  keys: { apiKey: keys.key, apiSecret: keys.secret, passphrase: keys.passphrase },
                  // The *venue* method, which Bitget folds into its prehash and
                  // Bitunix ignores. Taken from the shape rather than from the
                  // caller's argument: a query-signed action reads, and signing
                  // it as `POST` would be a signature Bitget rejects.
                  method: shape === "body" ? "POST" : "GET",
                  // Named rather than inferred. The route used to enforce this
                  // itself, by reading `exchange` out of the body and answering
                  // 400 for anything but Bitunix; that check left with the
                  // secret, so without this line a Bitget account would sign a
                  // Bitunix envelope with Bitget keys and Bitunix could not tell.
                  venue: provider,
                  // BUG-0551: the signing await inside `exchangeSignedFetch` is
                  // the last place a context switch can slip through, so the
                  // dispatch itself is where the re-check lives. A read keeps
                  // its exact behaviour — `mutatingActionOf` says the payload
                  // carries no write, and a stale read is dropped at the store,
                  // not here.
                  fetchFn:
                      isMutating === false
                          ? appFetch
                          : this.dispatchUnderSession(
                                accountEpoch.current(),
                                transportContext,
                            ),
                  // Still named here: the route reads the provider to resolve
                  // its venue, and the envelope only carries credentials.
                  headers: { "X-Provider": provider },
                  // `signingPayload` is the venue's JSON object by construction —
                  // the shape `serializePayload` cannot express because it
                  // walks arrays and nested values too. The route re-validates
                  // the result with Zod, so a payload that is not an object is
                  // refused there rather than forwarded.
                  payload: signingPayload,
                  queryParams,
                  signal: effectiveSignal,
              });
        } catch (e) {
            // Caller-initiated cancellation propagates directly so multi-step
            // flows (e.g. panic flatten) can distinguish explicit abort from a
            // client-deadline timeout.
            if (signal?.aborted) {
                throw e;
            }
            const isAbort =
                e instanceof Error &&
                (e.name === "AbortError" || e.name === "TimeoutError" ||
                 (typeof DOMException !== "undefined" && e instanceof DOMException));
            if (isMutating && isAbort) {
                logger.warn("network", "[TradeService] order aborted by client deadline", e);
                throw new OrderStatusUnknownError(e);
            }
            throw e;
        }

        if (response === undefined) throw new OrderStatusUnknownError();
        const venueLabel = provider === "bitget" ? "Bitget" : "Bitunix";
        try {
            return await parseVenueResponseEnvelope<T>(response, venueLabel, {
                isMutating,
                allowArray: endpoint === "/api/tpsl" && !isMutating,
                callerSignal: signal,
            });
        } catch (e) {
            const safeDetail = (raw: string, fallback: string): string => {
                if (containsSensitiveErrorToken(raw)) {
                    return fallback;
                }
                const cleaned = sanitizeErrorText(raw, 200);
                return cleaned.length > 0 && !containsSensitiveErrorToken(cleaned)
                    ? cleaned
                    : fallback;
            };
            const safeCodeLabel = (code: unknown): string =>
                `${venueLabel} Error: ${sanitizeErrorCode(code) ?? "UNKNOWN"}`;
            if (e instanceof BitunixApiError) {
                logger.debug(
                    "api",
                    `[${venueLabel}] API Exception: ${safeDetail(e.rawMessage, safeCodeLabel(e.code))}`,
                );
            } else if (e instanceof OrderStatusUnknownError) {
                const causeDetail =
                    e.cause instanceof BitunixApiError
                        ? safeDetail(e.cause.rawMessage, safeCodeLabel(e.cause.code))
                        : safeDetail(e.message, String(sanitizeErrorCode(e.code) ?? "UNKNOWN"));
                logger.debug("api", `[${venueLabel}] Order status unknown: ${causeDetail}`);
            }
            throw e;
        }
    }

    /** Read-only: current leverage + margin mode for a symbol. Rationale and
     *  read contract: see ./trade/accountSettings.fetchLeverageMarginMode. */
    public async fetchLeverageMarginMode(symbol: string): Promise<void> {
        return this.accountSettings.fetchLeverageMarginMode(symbol);
    }

    /** Read-only: the account-wide position mode (FEAT-0068), straight from the
     * exchange. What populates the mode chip is on
     * ./trade/accountSettings.fetchPositionMode. */
    public async fetchPositionMode(signal?: AbortSignal): Promise<void> {
        return this.accountSettings.fetchPositionMode(signal);
    }

    /** Leverage for one symbol, on the exchange (FEAT-0068).
     * Rationale and the read-back contract: see
     * ./trade/accountSettings.changeLeverage. */
    public async changeLeverage(symbol: string, leverage: Decimal): Promise<void> {
        return this.accountSettings.changeLeverage(symbol, leverage);
    }

    /** Margin mode for one symbol (FEAT-0068). The venue refuses this while
     * positions are open; the full rule and the read-back contract are on
     * ./trade/accountSettings.changeMarginMode. */
    public async changeMarginMode(
        symbol: string,
        marginMode: "ISOLATION" | "CROSS",
    ): Promise<void> {
        return this.accountSettings.changeMarginMode(symbol, marginMode);
    }

    /** Position mode for the whole futures account (FEAT-0068). Rationale and
     * read-back contract: see ./trade/accountSettings.changePositionMode. */
    public async changePositionMode(positionMode: "ONE_WAY" | "HEDGE"): Promise<void> {
        return this.accountSettings.changePositionMode(positionMode);
    }

    /** Adds or withdraws margin on one isolated position (FEAT-0068). The full
     * rule is on ./trade/accountSettings.adjustPositionMargin. */
    public async adjustPositionMargin(params: {
        symbol: string;
        amount: Decimal;
        side?: "LONG" | "SHORT";
        positionId?: string;
    }): Promise<void> {
        return this.accountSettings.adjustPositionMargin(params);
    }

    /**
     * Read-only: precision, order-size limits, leverage range and status for
     * a symbol. Public endpoints, no credentials.
     *
     * BUG-0501: venue-dispatched internally — Bitunix reads market/
     * trading_pairs, Bitget reads V2 mix contracts — but one method, so the
     * adapter table keeps a single verb to declare. The loader, and the
     * in-flight bookkeeping that coalesces concurrent reads, live in
     * ./trade/pairMeta.
     */
    public async fetchTradingPairInfo(symbol: string): Promise<void> {
        await this.pairMeta.fetchTradingPairInfo(
            symbol,
            settingsState.apiProvider || "bitunix",
        );
    }

    // Read-only: maintenance-margin tiers for a symbol
    // (position/get_position_tiers). Public endpoint, no credentials.
    public async fetchPositionTiers(symbol: string): Promise<void> {
        try {
            const response = await appFetch(`/api/position-tiers?symbol=${encodeURIComponent(symbol)}`);
            if (!response.ok) return;
            const json = await response.json();

            const validation = BitunixPositionTierResponseSchema.safeParse(json);
            if (!validation.success) {
                logger.error("network", "[TradeService] Invalid position-tiers response", validation.error.issues);
                return;
            }
            const tiers = (validation.data.data ?? []).map(t => ({
                level: t.level,
                startValue: t.startValue ?? null,
                endValue: t.endValue ?? null,
                leverage: t.leverage,
                maintenanceMarginRate: t.maintenanceMarginRate ?? null,
            }));
            marketState.setPositionTiers(symbol, tiers);
        } catch (e) {
            logger.debug("api", "[TradeService] fetchPositionTiers failed", e);
        }
    }

    /**
     * The account half of the displayed state — the exchange and key the UI
     * currently shows as active. Every intent needs it; nothing else about
     * an intent is shared, so the rest is built per call site.
     *
     * The store read stays here; the intent builder that consumes it is in
     * ./trade/payloadCodec, which cannot read stores itself.
     */
    private displayedAccount(): AccountHalf {
        const provider = settingsState.apiProvider;
        // Same resolution as the transport, for the same reason: the id has
        // to name the account the fingerprint came from.
        const account = activeAccountFor(
            settingsState.accounts,
            settingsState.activeAccountId,
            provider,
        );
        return {
            provider,
            accountFingerprint: accountFingerprint((account?.keys ?? EMPTY_KEYS).key),
            // FEAT-0026. Be honest about what this is: a second *field*, not
            // yet a second *derivation* — both this and the transmit-time
            // read still come from `settingsState`. It is nonetheless a
            // strict improvement, because it catches an account switch that
            // leaves the key string unchanged, which the fingerprint cannot
            // see. Sourcing one of the two roots from what the user was
            // actually shown is the account chip's job, in the PR that adds
            // it.
            accountId: account?.id,
            paperMode: paperState.enabled,
        };
    }

    /** Fires `accountState.requestSync()`, or defers it until an active flatten finishes. */
    private triggerPostActionSync(): void {
        if (this.bulkSyncSuppressionDepth > 0) {
            this.deferredSyncNeeded = true;
            return;
        }
        try {
            accountState.requestSync();
        } catch (syncErr) {
            logger.warn("market", "[gatedRequest] post-action requestSync failed", syncErr);
        }
    }

    /**
     * FEAT-0011: verify, then transmit. Every mutating order in this service
     * goes through here — `signedRequest` refuses one that does not.
     */
    private async gatedRequest<T>(intent: PartialIntent, signal?: AbortSignal): Promise<T> {
        const full = completeIntent(intent, this.displayedAccount());
        try {
            const result = await orderGate.submit<T>(full, (pass) => {
                // FEAT-0806 — attribution and cancellation signal ride as
                // optional tail arguments. Callers without either keep their
                // exact five-argument call shape, which lane tests pin.
                if (signal !== undefined) {
                    return this.signedRequest<T>(
                        full.endpoint,
                        full.payload,
                        pass,
                        undefined,
                        full.origin,
                        full.attribution,
                        signal,
                    );
                }
                return full.attribution === undefined
                    ? this.signedRequest<T>(
                          full.endpoint,
                          full.payload,
                          pass,
                          undefined,
                          full.origin,
                      )
                    : this.signedRequest<T>(
                          full.endpoint,
                          full.payload,
                          pass,
                          undefined,
                          full.origin,
                          full.attribution,
                      );
            });
            // Eager post-action reconciliation on success (coalesced during bulk flatten).
            this.triggerPostActionSync();
            return result;
        } catch (e) {
            // A transport failure (timeout, half-open link, abort) may have
            // landed at the venue even though we never got a response (PA-01).
            // Reconcile before rethrowing so the UI reflects what is actually
            // there. A gate refusal never reached the network, so it does
            // not reconcile — that is the property the reconciliation tests
            // assert.
            if (!(e instanceof OrderRefusedError)) {
                this.triggerPostActionSync();
            }
            throw e;
        }
    }

    /**
     * Freshness, mirroring and flat verification live in
     * ./trade/positionLifecycle (FEAT-0342). The bodies moved verbatim; this
     * facade keeps the call sites and the signatures unchanged.
     */
    private ensurePositionFreshness(symbol: string, positionSide: "long" | "short") {
        return this.positionLifecycle.ensurePositionFreshness(symbol, positionSide);
    }

    private refreshPositionsForProvider(): Promise<void> {
        return this.positionLifecycle.refreshPositionsForProvider();
    }

    /**
     * Full-close of one position with optimistic rollback.
     *
     * The lane lives in ./trade/flashClose; this facade keeps the signature.
     *
     * @param confirmedAt When the user confirmed, as `Date.now()` — FEAT-0024.
     *   Omitted when no confirmation was needed. If the policy requires one and
     *   this is absent, the gate refuses rather than sending: a caller that
     *   forgets to ask stops, it does not proceed silently.
     */
    public async flashClosePosition(
        symbol: string,
        positionSide: "long" | "short",
        confirmedAt?: number,
    ) {
        return this.flashClose.flashClosePosition(symbol, positionSide, confirmedAt);
    }

    /** @param botId The bot cancelling its own order, for the audit (BUG-0882). */
    public async cancelOrder(symbol: string, orderId: string, botId?: string) {
        if (!symbol || !orderId) return;
        logger.log("market", `[Trade] Cancelling order ${orderId} for ${symbol}`);
        return await this.gatedRequest({
            kind: "cancel",
            endpoint: "/api/orders",
            payload: {
                symbol,
                orderId,
                type: "cancel-order"
            },
            displayed: { symbol, orderId },
            auditBotId: botId,
        });
    }

    /**
     * @param onBehalfOf The already-confirmed action this cancel is part of —
     *   FEAT-0024. `cancel-all` confirms by default, and this cancel is not
     *   always a decision of its own: `flashClosePosition` clears the
     *   position's stops as one step of the close the user already agreed to.
     *   Asking a second time for the same action would be a prompt the user
     *   cannot connect to anything they did, and leaving it unconfirmed makes
     *   the gate refuse a cleanup that was authorised.
     *
     *   A user-initiated cancel-all passes nothing and is confirmed on its own
     *   terms.
     */
    public async cancelAllOrders(
        symbol?: string,
        throwOnError = false,
        onBehalfOf?: { action: string; confirmedAt?: number },
    ) {
        logger.log("market", `[Trade] Cancelling all orders${symbol ? ` for ${symbol}` : ""}`);
        try {
             return await this.gatedRequest({
                kind: "bulk",
                endpoint: "/api/orders",
                payload: {
                    symbol: symbol || undefined,
                    type: "cancel-all"
                },
                displayed: symbol ? { symbol } : {},
                confirmAs: onBehalfOf?.action,
                confirmedAt: onBehalfOf?.confirmedAt,
             });
        } catch (e: unknown) {
             logger.warn("market", `[Trade] Failed to cancel orders${symbol ? ` for ${symbol}` : ""}`, e);
             if (throwOnError) throw e;
        }
    }

    /**
     * BUG-0597: UTA intent fields for a close. The caller names the position
     * side it is closing; this returns the transactional direction UTA wants
     * (`SELL` closes a long) plus the position side itself — never the
     * position-side convention the Bitunix branch of these call sites uses.
     *
     * Mode comes from the store (BUG-0596 positions lane). Only a positive
     * `one_way` omits `posSide`; an unknown mode reads as hedge, because a
     * `posSide` sent to a one-way account rejects at the venue while an
     * omitted one on hedge leaves the intent ambiguous. The reverse
     * staleness — mode flipped to hedge while the store still says one_way —
     * emits reduce-only without posSide on a hedge account: likely
     * venue-rejected (reduceOnly is one-way-only), but direction alone on
     * hedge is ambiguous if ever accepted. A mode change with open positions
     * is the operator's cue to re-sync before trading. `reduceOnly` is
     * one-way-only on UTA and never travels with `posSide` — the body
     * builder throws on the combination, so a hedge close arrives with it
     * false rather than relying on the venue to ignore it.
     *
     * `marginMode` is passed through unresolved (possibly ""): the builder
     * refuses an unknown mode instead of letting the venue default to cross.
     * BUG-1117: a close acts on a position that carries its own margin mode;
     * that venue-reported value wins over the account sync, which on Bitget
     * nothing ever writes.
     */
    private bitgetUtaCloseFields(positionSide: "long" | "short", reportedMarginMode?: string): {
        side: "BUY" | "SELL";
        posSide?: "LONG" | "SHORT";
        reduceOnly: boolean;
        marginMode?: string;
    } {
        const side = positionSide === "long" ? "SELL" : "BUY";
        // Undefined (not "") when never synced: the gate only compares margin
        // mode when both sides carry one, so an empty string would read as a
        // present-but-wrong value and refuse with a mismatch. The body builder
        // still requires it and throws when it is absent.
        const marginMode =
            this.strictMarginMode(reportedMarginMode) ||
            this.strictMarginMode(tradeState.remoteMarginMode) ||
            undefined;
        if ((accountState.positionMode ?? "").toLowerCase() === "one_way") {
            return { side, reduceOnly: true, marginMode };
        }
        return {
            side,
            posSide: positionSide.toUpperCase() as "LONG" | "SHORT",
            reduceOnly: false,
            marginMode,
        };
    }

    /**
     * BUG-1117: only spellings a venue actually uses count. Anything else —
     * empty, garbled, or a history spelling like `fixed` — is unknown, never
     * cross by default. Display code keeps `normalizeMarginMode`; the wire
     * does not share its any-non-isolated-is-cross rule.
     */
    private strictMarginMode(value: string | undefined): "" | "cross" | "isolation" {
        const text = (value ?? "").toLowerCase();
        if (text === "isolated" || text === "isolation") return "isolation";
        if (text === "cross" || text === "crossed") return "cross";
        return "";
    }

    /**
     * BUG-0597: UTA intent fields for an open. Direction implies the position
     * side (`BUY` opens long) except in one-way mode, where no `posSide`
     * travels at all.
     */
    private bitgetUtaOpenFields(direction: "BUY" | "SELL", reportedMarginMode?: string): {
        posSide?: "LONG" | "SHORT";
        marginMode?: string;
    } {
        return {
            posSide:
                (accountState.positionMode ?? "").toLowerCase() === "one_way"
                    ? undefined
                    : direction === "BUY"
                      ? "LONG"
                      : "SHORT",
            // BUG-1117: an add acts on a position that carries its margin
            // mode; a fresh open has none and keeps the account-sync source.
            marginMode:
                this.strictMarginMode(reportedMarginMode) ||
                this.strictMarginMode(tradeState.remoteMarginMode) ||
                undefined,
        };
    }

    /**
     * Instrument metadata for the size guards, best-effort: a partial whose
     * metadata never loaded states no minimum, and the gate refuses it
     * rather than approving an unmeasurable size (BUG-0509, BUG-0501).
     */
    private lookupSymbolMeta(symbol: string): TradingPairInfo | undefined {
        return marketState?.symbolMeta?.[normalizeSymbol(symbol, settingsState.apiProvider || "bitunix")];
    }

    /**
     * The settlement asset's free balance (USDT-M only), read for the
     * active mode only (BUG-0565). A mismatch — or no measurement at all —
     * hands the gate `undefined`, and the existing unmeasured path engages
     * (BUG-0511, recorded as `availableMarginUnmeasured`).
     */
    private usdtBalance(): { available: Decimal; at: number } | undefined {
        const reading = accountState.readUsdtBalance(paperState.enabled ? "paper" : "live");
        return reading ? { available: reading.available, at: reading.at } : undefined;
    }

    /** Raw account-size text; the lane parses it (BUG-0508). */
    private accountSizeText(): string {
        return tradeState.accountSize;
    }

    /** When the venue last confirmed leverage and margin mode. */
    private remoteAccountStateAt(): number | undefined {
        return tradeState.remoteAccountStateAt;
    }

    /** The position's resting stop, scoped by id (BUG-0510, BUG-0524). */
    private restingStopPrice(
        symbol: string,
        side: "long" | "short",
        positionId?: string | null,
    ): Decimal | null {
        return getRestingStopPrice(symbol, side, positionId);
    }

    /** Duck-event fan-out for a closed trade; effects are owner-side. */
    private notifyTradeResult(kind: "trade_win" | "trade_loss", pnl: Decimal): void {
        effectsState.triggerDuckEvent({ type: kind, pnl });
    }

    /**
     * Captures the active session identity (epoch + provider + account + paper
     * mode) so multi-step close-all runs detect switches mid-flight and fail
     * closed rather than dispatching to the new account (BUG-0970).
     */
    private captureCloseAllSession(): CloseAllSessionSnapshot {
        const account = this.displayedAccount();
        return {
            epochSeq: accountEpoch.current().seq,
            provider: account.provider === "bitget" ? "bitget" : "bitunix",
            accountId: account.accountId,
            accountFingerprint: account.accountFingerprint,
            paperMode: Boolean(account.paperMode),
        };
    }

    /**
     * Serialized per-account dispatch-spacing gate for live Bitunix
     * `close_all_position` calls (1 req/sec/uid, BUG-0970). Paper mode
     * dispatches immediately; live calls reserve the next slot from dispatch
     * time (capped at `BITUNIX_CLOSE_ALL_PACE_MS` against backward clock
     * steps) and honour `AbortSignal` without leaking timers.
     */
    private pruneIdleBulkCloseLimiters(now: number): void {
        if (this.bulkCloseLimiters.size <= BULK_CLOSE_LIMITER_MAX_ENTRIES) return;
        for (const [entryKey, entry] of this.bulkCloseLimiters.entries()) {
            if (entry.active === 0 && entry.nextAllowedAt <= now) {
                this.bulkCloseLimiters.delete(entryKey);
            }
        }
    }

    private paceBitunixBulkClose(
        session: CloseAllSessionSnapshot,
        signal?: AbortSignal,
    ): Promise<void> {
        if (session.paperMode) return Promise.resolve();
        this.pruneIdleBulkCloseLimiters(Date.now());
        const key = `${session.provider}:${session.accountId ?? ""}:${session.accountFingerprint}`;
        const state = this.bulkCloseLimiters.get(key) ?? {
            tail: Promise.resolve(),
            nextAllowedAt: 0,
            active: 0,
        };
        state.active += 1;
        this.bulkCloseLimiters.set(key, state);

        const makeAbortError = (): Error => {
            if (signal?.reason instanceof Error) return signal.reason;
            const err = new Error(
                typeof signal?.reason === "string" && signal.reason.length > 0
                    ? signal.reason
                    : "Aborted",
            );
            err.name = "AbortError";
            return err;
        };

        const waitForSlot = async (): Promise<void> => {
            try {
                if (signal?.aborted) throw makeAbortError();
                const now = Date.now();
                const delayMs = Math.min(
                    BITUNIX_CLOSE_ALL_PACE_MS,
                    Math.max(0, state.nextAllowedAt - now),
                );
                if (delayMs > 0) {
                    await new Promise<void>((resolve, reject) => {
                        const onAbort = () => {
                            clearTimeout(timer);
                            reject(makeAbortError());
                        };
                        const timer = setTimeout(() => {
                            signal?.removeEventListener("abort", onAbort);
                            resolve();
                        }, delayMs);
                        if (signal) {
                            signal.addEventListener("abort", onAbort, { once: true });
                        }
                    });
                }
                if (signal?.aborted) throw makeAbortError();
                state.nextAllowedAt = Date.now() + BITUNIX_CLOSE_ALL_PACE_MS;
            } finally {
                state.active = Math.max(0, state.active - 1);
            }
        };

        const turn = state.tail.then(waitForSlot, waitForSlot);
        state.tail = turn.then(
            () => undefined,
            () => undefined,
        );
        return turn;
    }

    /**
     * Cached book for close-all discrepancy, outage, and no-keys coverage:
     * unions OMS positions with the displayed account store so neither source
     * can hide open exposure when `/api/positions` under-reports or fails.
     */
    private cachedPositions(): Array<{ symbol: string; side: string }> {
        const oms = omsService.getPositions() ?? [];
        const ui = accountState.positions ?? [];
        if (ui.length === 0) return oms;
        if (oms.length === 0) return ui;
        const seen = new Set(oms.map((p) => `${p.symbol}:${p.side.toLowerCase()}`));
        const extra = ui.filter((p) => !seen.has(`${p.symbol}:${p.side.toLowerCase()}`));
        return [...oms, ...extra];
    }

    /**
     * Non-secret diagnostic metadata for close-all error logs (never logs the
     * raw cause object or sensitive/unbounded error codes, preserving consistent
     * sanitization across log & toast).
     */
    private describeCloseAllCause(cause: unknown): { name: string; code?: string | number } {
        const rawName = cause instanceof Error ? cause.name : typeof cause;
        const name = containsSensitiveErrorToken(rawName)
            ? "Error"
            : sanitizeErrorText(rawName, 64) || "Error";
        if (cause && typeof cause === "object" && "code" in cause) {
            const code = sanitizeErrorCode((cause as { code?: unknown }).code);
            if (code !== undefined) {
                return { name, code };
            }
        }
        return { name };
    }

    /**
     * Resolves a human-readable cause for close-all failure toasts/logs
     * (BUG-0970 / FEAT-0985): delegates to `formatVenueActionError` with the
     * Close-All policy (140-char cap, Abort/Timeout mapping, sensitive-token
     * masking, dotted-key translation, placeholder suppression, catch-to-empty).
     */
    private formatCloseAllReason(cause: unknown): string {
        return formatVenueActionError(cause, {
            t: (key, vars) => (get(_) as Translate)(key, vars),
            maxLength: MAX_CLOSE_ALL_REASON_LENGTH,
            fallbackKey: null,
            emptySentinelStrings: ["undefined", "null"],
            mapErrorName: {
                AbortError: "trade.closeAllAborted",
                TimeoutError: "orderEntry.errors.statusUnknown",
            },
            translateDottedKeys: true,
            suppressPlaceholders: true,
            placeholderFallback: "empty",
            catchToEmpty: true,
        });
    }

    /**
     * Catch-tail of the close-all path: toast with the real venue/gate cause
     * when available, then throw. Translation is the owner's job, exactly as
     * the order gate's refusal keys are translated in `gatedRequest`.
     */
    private reportCloseAllFailure(symbol: string | undefined, cause: unknown): never {
        const failedSymbols = symbol?.trim() || "all";
        const reason = this.formatCloseAllReason(cause);
        logger.error(
            "market",
            `[CloseAll] Close-all failed for ${failedSymbols}${reason ? `: ${reason}` : ""}`,
            this.describeCloseAllCause(cause),
        );
        if (reason) {
            toastService.error(
                get(_)("trade.closeAllFailedWithReason" as import("../locales/schema").TranslationKey, {
                    values: { failedSymbols, reason },
                }),
            );
        } else {
            toastService.error(
                get(_)("trade.closeAllFailed" as import("../locales/schema").TranslationKey, {
                    values: { failedSymbols },
                }),
            );
        }
        throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause });
    }

    /** Attempt id — see ./trade/placeOrder. */
    public newClientOrderId(): string {
        return mintClientOrderId();
    }

    /**
     * The time in force to put on a limit order.
     *
     * FEAT-0069 made GTC the default, because Bitunix documents `effect` as
     * required on a limit order and dropping it there fails the request.
     * FEAT-0017 qualifies that: a venue declaring no time in force has no
     * value this default could stand for, so filling one in invents a field.
     *
     * It was not a harmless invention. `orderPlacementService` resolves
     * `undefined` for such a venue on purpose, and `?? "GTC"` put the value
     * straight back — so the gate refused the order over a time in force the
     * trader never chose and the panel showed as "—".
     *
     * An explicit value is always honoured, including one the venue cannot
     * take: that one travels and is refused by name, which is the loud
     * failure a silent downgrade would have hidden.
     */
    private effectFor(effect: PlaceOrderParams["effect"]): PlaceOrderParams["effect"] {
        if (effect !== undefined) return effect;
        const venue = capabilitiesOf(settingsState.apiProvider);
        return venue.timeInForce.length > 0 ? "GTC" : undefined;
    }

    /** Risk-sized entry — see ./trade/placeOrder. */
    public async placeOrder(params: PlaceOrderParams) {
        return this.orderOpen.placeOrder(params);
    }

    /** Scale-in — see ./trade/addToPosition. */
    public async addToPosition(params: AddToPositionParams) {
        return this.orderAdd.addToPosition(params);
    }

    /** Partial or full close — see ./trade/closePosition. */
    public async closePosition(params: ClosePositionParams) {
        return this.orderClose.closePosition(params);
    }

    /** Paper grid order (opening slot or reduce-only counter-order) — see ./trade/gridOrder. */
    public async placeGridOrder(params: PlaceGridOrderParams) {
        return this.orderGrid.placeGridOrder(params);
    }

    /**
     * Exchange-fresh position list for the close-all paths (BUG-0514).
     *
     * Reads the provider-agnostic `/api/positions` route — the same read the
     * positions panel uses — and hydrates the result into the store, so the
     * caller sees what the exchange sees. A position opened in the venue's
     * own UI, missed during a WebSocket outage, or never snapshotted is
     * invisible in the cache and would otherwise survive the flatten while
     * the call reports success.
     *
     * Returns null when no read is possible (no keys to sign with) — the
     * caller then proceeds on the cache and reports unverified. Throws
     * `FETCH_FAILED` on a failed read rather than returning a possibly
     * partial list: flattening blind and reporting success is the defect
     * this exists to prevent. In paper mode returns the simulated book: the
     * OMS mirror only catches up on the next price tick, so it cannot
     * verify a flatten that just ran.
     */
    private readFreshPositions(
        provider: Venue,
        signal?: AbortSignal,
    ): Promise<NormalizedPosition[] | null> {
        return this.positionLifecycle.readFreshPositions(provider, signal);
    }

    /**
     * FEAT-0879 — the active Bitunix account's open positions, read from the
     * venue now. Throws when no read is possible: a live grid's book that
     * cannot list the account's positions must stay unread, never empty.
     */
    public async readVenuePositions(): Promise<NormalizedPosition[]> {
        const positions = await this.readFreshPositions("bitunix");
        if (positions === null) throw new Error("apiErrors.missingCredentials");
        return positions;
    }

    private verifyFlat(
        provider: Venue,
        symbol?: string,
    ): Promise<{ leftover: string[]; unverified: boolean }> {
        return this.positionLifecycle.verifyFlat(provider, symbol);
    }

    /**
     * Reports a flatten that stopped short and throws. Failed attempts and
     * still-open leftovers are named; an unconfirmable run says exactly
     * that. Exactly one toast per run — the outer catch rethrows an already
     * reported `CLOSE_ALL_FAILED` untouched.
     */
    private reportFlattenShortfall(args: {
        failedCount: number;
        failedSymbols: string[];
        leftover: string[];
        unverified: boolean;
        symbol?: string;
        failureCauses?: unknown[];
    }): never {
        const { failedCount, failedSymbols, leftover, unverified, symbol, failureCauses } = args;
        const names = [...new Set([...failedSymbols, ...leftover])];
        const reasons = [
            ...new Set(
                (failureCauses ?? [])
                    .map((cause) => this.formatCloseAllReason(cause))
                    .filter((r) => r.length > 0),
            ),
        ];
        const reason = reasons.join("; ");
        const causeMeta = (failureCauses ?? []).map((cause) =>
            this.describeCloseAllCause(cause),
        );
        if (unverified && failedCount === 0 && leftover.length === 0) {
            logger.error(
                "market",
                `[CloseAll] Closes sent but flat could not be confirmed${reason ? ` (${reason})` : ""}`,
                causeMeta.length > 0 ? { causes: causeMeta } : undefined,
            );
            const scope = symbol || "all";
            if (reason) {
                toastService.error(
                    get(_)("trade.closeAllUnverifiedWithReason" as import("../locales/schema").TranslationKey, {
                        values: { scope, reason },
                    }),
                );
            } else {
                toastService.error(
                    get(_)("trade.closeAllUnverified" as import("../locales/schema").TranslationKey, {
                        values: { scope },
                    }),
                );
            }
        } else {
            const joined = names.join(", ");
            logger.error(
                "market",
                `[CloseAll] Failed to close ${failedCount} positions, ${leftover.length} still open: ${joined}${reason ? ` (${reason})` : ""}`,
                causeMeta.length > 0 ? { causes: causeMeta } : undefined,
            );
            const scope = joined || symbol || "all";
            if (reason) {
                toastService.error(
                    get(_)("trade.closeAllFailedWithReason" as import("../locales/schema").TranslationKey, {
                        values: { failedSymbols: scope, reason },
                    }),
                );
            } else {
                toastService.error(
                    get(_)("trade.closeAllFailed" as import("../locales/schema").TranslationKey, {
                        values: { failedSymbols: scope },
                    }),
                );
            }
        }
        const cause =
            failureCauses && failureCauses.length === 1
                ? failureCauses[0]
                : failureCauses && failureCauses.length > 0
                  ? failureCauses
                  : undefined;
        throw new Error(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
            cause !== undefined ? { cause } : undefined,
        );
    }

    /** Flatten — see ./trade/closeAllPositions. */
    public async closeAllPositions(symbol?: string, options?: CloseAllOptions) {
        this.bulkSyncSuppressionDepth += 1;
        try {
            return await this.orderCloseAll.closeAllPositions(symbol, options);
        } finally {
            this.bulkSyncSuppressionDepth -= 1;
            if (this.bulkSyncSuppressionDepth === 0 && this.deferredSyncNeeded) {
                this.deferredSyncNeeded = false;
                this.triggerPostActionSync();
            }
        }
    }

    public async getOrderDetail(orderId?: string, clientId?: string): Promise<NormalizedOrder> {
        if (!orderId && !clientId) {
            throw new Error("Either orderId or clientId must be provided");
        }
        return await this.signedRequest<NormalizedOrder>(
            "/api/orders",
            {
                type: "order-detail",
                orderId,
                clientId,
            },
            undefined,
            // `order-detail` is one of the three query-signed actions, so the
            // venue signature covers these parameters rather than the body —
            // built here through the same function the route rebuilds them with.
            buildOrderDetailQueryParams({ orderId, clientId }),
        );
    }

    /**
     * Safe amend by re-reading the live order first.
     *
     * The lane lives in ./trade/modifyOrder; this facade keeps the signature.
     */
    public async modifyOrder(params: ModifyOrderParams) {
        return this.orderModify.modifyOrder(params);
    }

    /**
     * Whether this service is currently simulating rather than calling out.
     *
     * Exposed so a venue adapter can tell "this venue has no wired route" from
     * "nothing would be sent anyway" without reading the store itself — the
     * adapter layer may not (`eslint.architecture.boundaries.js`), and a store
     * may not import this service either
     * (`src/tests/architecture/exchange_boundary.test.ts`). The seam this
     * describes is the one in `signedRequest` below.
     *
     * BUG-0669: `bitgetAdapter.fetchTpSlOrders` answers `SUPPORTS.tpSl ? … : []`,
     * which is true of the venue and false of paper, where the simulator holds
     * the plan a paper entry booked.
     */
    public get paperMode(): boolean {
        return paperState.enabled;
    }

    public async fetchTpSlOrders(
        view: "pending" | "history" = "pending",
        options?: { background?: boolean },
    ): Promise<TpSlOrder[]> {
        return this.tpSl.fetchTpSlOrders(view, options);
    }

    public async cancelTpSlOrder(order: TpSlOrder) {
        return this.tpSl.cancelTpSlOrder(order);
    }

    /**
     * Modifies one leg of an existing TP/SL order (BUG-0293).
     *
     * The wire shape and why it is per-leg is documented on the module that
     * builds it, ./trade/tpSlService.
     */
    public async modifyTpSlOrder(params: ModifyTpSlParams): Promise<unknown> {
        return this.tpSl.modifyTpSlOrder(params);
    }

    /** BUG-1040 — the trader's levels for the whole position; see ./trade/tpSlService. */
    public async savePositionTpSl(params: SavePositionTpSlParams): Promise<SavedPositionTpSl> {
        return this.tpSl.savePositionTpSl(params);
    }

    /** BUG-1039 — a bot's stop on its position, unless a closer one rests. */
    public async holdPositionStop(params: HoldPositionStopParams): Promise<HeldPositionStop> {
        return this.tpSl.holdPositionStop(params);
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
    public async placeTpSlOrder(params: PlaceTpSlParams): Promise<unknown> {
        return this.tpSl.placeTpSlOrder(params);
    }
}

export const tradeService = new TradeService();

// BUG-1005: the gate checks a close's claimed position mode against this,
// resolved by the same rule the close lanes use (position's mode, account's
// mode, no disagreement). Unknown or contradictory is `undefined`, which the
// gate refuses.
registerActualPositionMode((positionId) => {
    try {
        return resolveClosePositionMode(
            omsService.getPositions().find((p) => p.positionId === positionId)?.positionMode,
            accountState.positionMode,
        );
    } catch (error) {
        if (!(error instanceof OrderRefusedError)) throw error;
        return undefined;
    }
});
