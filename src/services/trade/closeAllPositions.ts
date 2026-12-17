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
/**
 * Close-all lane — extracted from tradeService.ts (FEAT-0342).
 *
 * One method, verbatim: venue-native bulk close on bitunix, verified loop
 * over an exchange-fresh list everywhere else (BUG-0514 — no guessed wire
 * format for a call that closes real positions, BUG-0001). Never reports
 * success while anything remains open. Everything it needs from the owner
 * arrives as a port — including the single-close lane itself and the
 * toast-carrying shortfall reports, which stay owner-side exactly as in
 * ./accountSettings.
 */

import { logger } from "../logger";
import { TRADE_ERRORS } from "./tradeErrors";
import type { ClosePositionParams } from "./closePosition";
import type { PartialIntent } from "./payloadCodec";
import type { NormalizedPosition } from "../../types/exchange";
import type { Venue } from "../../utils/exchange/restSigningPlan";
import type { TpSlVenue } from "./tpSlService";

export interface CloseAllSessionSnapshot {
    /** Account session epoch seq from `accountEpoch.current().seq`. */
    readonly epochSeq: number;
    /** Active exchange provider at run start. */
    readonly provider: TpSlVenue;
    /** Active account id at run start (undefined when single/unconfigured). */
    readonly accountId: string | undefined;
    /** Fingerprint of the active account's API key at run start. */
    readonly accountFingerprint: string;
    /** Paper vs live mode at run start. */
    readonly paperMode: boolean;
}

export interface CloseAllProgress {
    /** Zero-based index of the symbol currently being closed. */
    readonly completed: number;
    /** Total symbols scheduled for this run. */
    readonly total: number;
    /** Symbol currently being dispatched. */
    readonly currentSymbol?: string;
}

export interface CloseAllResult {
    /** Number of close requests dispatched (0 when the account was already flat). */
    readonly closedCount: number;
    /** Raw per-request venue responses (1 for scoped Bitunix, N for multi-symbol/fallback). */
    readonly responses: unknown[];
}

export interface CloseAllOptions {
    /**
     * Optional cancellation signal.
     * - Bitunix: checked before pre-read, before/during per-account pacing,
     *   and forwarded to in-flight bulk-close requests; post-abort `verifyFlat`
     *   still runs on its own bounded timeout so leftovers are reported.
     * - Non-Bitunix fallback: checked before pre-read and before dispatching
     *   parallel `closePosition` calls (Bitget fallback does not use Bitunix's
     *   1 req/s bulk-close limiter).
     */
    readonly signal?: AbortSignal;
    /** Optional progress callback emitted once per dispatched symbol/position. */
    readonly onProgress?: (progress: CloseAllProgress) => void;
}

export interface CloseAllPositionsPorts {
    /** The venue the UI is configured for; decides the close-all path. */
    activeVenue(): TpSlVenue;
    /**
     * Captures the account/mode/epoch identity at run start and between awaits
     * so an account, venue, or paper/live switch mid-flatten aborts fail-closed
     * rather than closing positions on the newly selected account or verifying
     * flat against the wrong book (BUG-0970).
     */
    captureSession(): CloseAllSessionSnapshot;
    /** The order gate. Every write goes through it — there is no other path. */
    gatedRequest: <T>(intent: PartialIntent, signal?: AbortSignal) => Promise<T>;
    /** Exchange-fresh position list; null means no read was possible. */
    readFreshPositions(provider: Venue, signal?: AbortSignal): Promise<NormalizedPosition[] | null>;
    /** Post-run flat verification against the venue. */
    verifyFlat(
        provider: Venue,
        symbol?: string,
    ): Promise<{ leftover: string[]; unverified: boolean }>;
    /** Names the shortfall with one toast and throws (owner-side). */
    reportFlattenShortfall(args: {
        failedCount: number;
        failedSymbols: string[];
        leftover: string[];
        unverified: boolean;
        symbol?: string;
        /** Underlying errors from failed per-symbol closes, for toast/log display. */
        failureCauses?: unknown[];
    }): void;
    /** The single-close lane; the fallback path flattens through it. */
    closePosition(params: ClosePositionParams): Promise<unknown>;
    /** Cached book for discrepancy/outage/no-keys coverage (owner-side). */
    cachedPositions(): Array<{ symbol: string; side: string }>;
    /** Catch-tail: failure toast with cause, then throws (owner-side). */
    reportCloseAllFailure(symbol: string | undefined, cause: unknown): void;
    /**
     * Serialized per-account dispatch-spacing gate called before every native
     * Bitunix `close-all-positions` call (including the first symbol and
     * symbol-scoped calls, enforcing Bitunix's 1 req/sec/uid limit across
     * concurrent or back-to-back runs). Resolves immediately in paper mode.
     */
    paceBulkClose(session: CloseAllSessionSnapshot, signal?: AbortSignal): Promise<void>;
}

/**
 * Consecutive transport/timeout failures that trip the loop circuit breaker on
 * multi-symbol Bitunix flattens so a full venue outage does not trap the UI
 * for N × 15 s (BUG-0970). Gate refusals and venue business errors do not
 * count toward this threshold so partial-failure continuation stays intact.
 */
const MAX_CONSECUTIVE_TRANSPORT_FAILURES = 3;

function sameSession(a: CloseAllSessionSnapshot, b: CloseAllSessionSnapshot): boolean {
    return (
        a.epochSeq === b.epochSeq &&
        a.provider === b.provider &&
        a.accountId === b.accountId &&
        a.accountFingerprint === b.accountFingerprint &&
        a.paperMode === b.paperMode
    );
}

function uniqueSymbols(list: ReadonlyArray<{ symbol?: string | null }>): string[] {
    return [
        ...new Set(
            list
                .map((p) => p.symbol?.trim())
                .filter((s): s is string => Boolean(s)),
        ),
    ];
}

/**
 * Orders unique symbols from a fresh exchange snapshot by descending estimated
 * notional (size × mark/entry price) so the largest risk exposure is closed
 * first if a run is later aborted or trips the outage breaker. Ties preserve
 * venue order (stable sort).
 */
function uniqueSymbolsByNotional(list: ReadonlyArray<NormalizedPosition>): string[] {
    const notionals = new Map<string, number>();
    for (const p of list) {
        const sym = p.symbol?.trim();
        if (!sym) continue;
        const size = Number(p.size);
        const mark = Number(p.markPrice);
        const entry = Number(p.entryPrice);
        const price = Number.isFinite(mark) && mark > 0 ? mark : Number.isFinite(entry) && entry > 0 ? entry : 0;
        const est = Number.isFinite(size) && size > 0 && price > 0 ? size * price : 0;
        notionals.set(sym, (notionals.get(sym) ?? 0) + est);
    }
    return [...notionals.keys()].sort((a, b) => (notionals.get(b) ?? 0) - (notionals.get(a) ?? 0));
}

function isAbortError(err: unknown): boolean {
    return (
        err instanceof Error &&
        (err.name === "AbortError" || err.name === "TimeoutError")
    );
}

function isOrderStatusUnknownError(err: unknown): boolean {
    return err instanceof Error && err.name === "OrderStatusUnknownError";
}

function isTransportOrTimeoutError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    if (err.name === "OrderStatusUnknownError" || err.name === "TimeoutError") return true;
    if (err.name === "TypeError") return true;
    if (err.name === "BitunixApiError" && "code" in err) {
        const code = Number((err as { code?: unknown }).code);
        if (code === 408 || code === 429 || (code >= 500 && code <= 599)) return true;
    }
    return false;
}

function toAbortError(reason: unknown): Error {
    if (reason instanceof Error) return reason;
    const err = new Error(typeof reason === "string" && reason.length > 0 ? reason : "Aborted");
    err.name = "AbortError";
    return err;
}

function emitProgress(
    onProgress: CloseAllOptions["onProgress"],
    progress: CloseAllProgress,
): void {
    if (!onProgress) return;
    try {
        onProgress(progress);
    } catch {
        // UI progress callback failure must never interrupt a panic flatten.
    }
}

export function createCloseAllPositionsService(ports: CloseAllPositionsPorts) {
    async function closeAllPositions(
        symbol?: string,
        options?: CloseAllOptions,
    ): Promise<CloseAllResult> {
        const signal = options?.signal;
        if (symbol !== undefined && symbol.trim().length === 0) {
            // Never widen an explicit blank/whitespace symbol to an account-wide
            // flatten of all positions.
            ports.reportCloseAllFailure(symbol, new Error(TRADE_ERRORS.INVALID_SYMBOL));
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED);
        }
        const scopedSymbol = symbol?.trim();
        logger.log("market", `[CloseAll] Closing all positions${scopedSymbol ? ` for ${scopedSymbol}` : ""}`);
        try {
            const provider = ports.activeVenue();
            const startSession = ports.captureSession();

            if (provider === "bitunix" && scopedSymbol) {
                let aborted = Boolean(signal?.aborted);
                let sessionChanged = false;
                let result: unknown;
                const failedSymbols: string[] = [];
                const failureCauses: unknown[] = [];
                let dispatched = false;

                if (!aborted) {
                    try {
                        await ports.paceBulkClose(startSession, signal);
                    } catch (err) {
                        if (signal?.aborted || isAbortError(err)) {
                            aborted = true;
                            failureCauses.push(err);
                        } else {
                            throw err;
                        }
                    }
                } else {
                    failureCauses.push(toAbortError(signal?.reason));
                }

                if (!aborted && !sameSession(startSession, ports.captureSession())) {
                    sessionChanged = true;
                    failureCauses.push(new Error("orderGate.sessionRotated"));
                } else if (!aborted && signal?.aborted) {
                    aborted = true;
                    failureCauses.push(toAbortError(signal.reason));
                } else if (!aborted) {
                    try {
                        result = await ports.gatedRequest(
                            {
                                kind: "bulk",
                                endpoint: "/api/orders",
                                payload: {
                                    type: "close-all-positions",
                                    symbol: scopedSymbol,
                                },
                                displayed: { symbol: scopedSymbol },
                            },
                            signal,
                        );
                        dispatched = true;
                    } catch (err) {
                        if (signal?.aborted || isAbortError(err)) {
                            aborted = true;
                            failureCauses.push(err);
                        } else if (isOrderStatusUnknownError(err)) {
                            // A timed-out request may have landed on the venue:
                            // verify flat so leftovers and the timeout cause
                            // are reported together.
                            failedSymbols.push(scopedSymbol);
                            failureCauses.push(err);
                        } else {
                            throw err;
                        }
                    }
                }

                // Verify flat unless the active session switched (never read a
                // different account's book as proof for the original account).
                let leftover: string[] = [];
                let unverified = aborted || sessionChanged;
                if (!sessionChanged && sameSession(startSession, ports.captureSession())) {
                    const check = await ports.verifyFlat(provider, scopedSymbol);
                    leftover = check.leftover;
                    unverified = unverified || check.unverified;
                    if (!sameSession(startSession, ports.captureSession())) {
                        // Session switched while verifyFlat was in flight — drop
                        // its leftover list so symbols from the new account are
                        // never named in the shortfall toast.
                        leftover = [];
                        unverified = true;
                        failureCauses.push(new Error("orderGate.sessionRotated"));
                    }
                } else if (!sessionChanged) {
                    unverified = true;
                    failureCauses.push(new Error("orderGate.sessionRotated"));
                }

                if (failedSymbols.length > 0 || leftover.length > 0 || unverified) {
                    ports.reportFlattenShortfall({
                        failedCount: failedSymbols.length,
                        failedSymbols,
                        leftover,
                        unverified,
                        symbol: scopedSymbol,
                        failureCauses,
                    });
                    // Unreachable under the port contract (the report
                    // throws) — the fallthrough guard if a future port ever
                    // returns instead: never report success while anything
                    // remains open.
                    throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED);
                }
                return { closedCount: dispatched ? 1 : 0, responses: dispatched ? [result] : [] };
            }

            if (provider === "bitunix") {
                // BUG-0970: Bitunix documents `symbol` as optional on
                // `POST /api/v1/futures/trade/close_all_position`, but live
                // rejects `{}` with 10002 (Parameter Error) and enforces
                // 1 req/sec/uid. Enumerate open symbols from an exchange-fresh
                // read (falling back to cached symbols only when the read fails,
                // has no keys, or contradicts a non-empty local cache with `[]`)
                // and call the same native endpoint sequentially per unique
                // symbol with serialized per-account pacing and session pinning.
                const cachedBefore = ports.cachedPositions();
                const cachedSymbols = uniqueSymbols(cachedBefore);

                let fresh: NormalizedPosition[] | null = null;
                let cacheMismatchUnverified = false;
                let aborted = Boolean(signal?.aborted);
                const failureCauses: unknown[] = [];

                if (aborted) {
                    failureCauses.push(toAbortError(signal?.reason));
                } else {
                    try {
                        fresh = await ports.readFreshPositions(provider, signal);
                    } catch (readErr) {
                        if (signal?.aborted || isAbortError(readErr)) {
                            aborted = true;
                            failureCauses.push(readErr);
                        } else if (cachedSymbols.length === 0) {
                            throw readErr;
                        } else {
                            // Transient `/api/positions` failure while we know
                            // open symbols locally: still attempt closing the
                            // cached symbols, then let `verifyFlat` prove the
                            // full account flat (if `verifyFlat` fails or finds
                            // leftovers, `readErr` rides along in the shortfall).
                            failureCauses.push(readErr);
                        }
                    }
                }

                let symbols: string[];
                if (aborted) {
                    symbols = [];
                } else if (fresh === null) {
                    if (failureCauses.length === 0) {
                        // No credentials to read the exchange: unverified.
                        cacheMismatchUnverified = true;
                    }
                    symbols = cachedSymbols;
                } else {
                    const freshSymbols = uniqueSymbolsByNotional(fresh);
                    if (freshSymbols.length === 0 && cachedSymbols.length > 0) {
                        // Direct contradiction: exchange read returned `[]`
                        // while cached/UI book holds open positions. Issue
                        // idempotent per-symbol closes to protect exposure and
                        // keep unverified with an explicit reason so two empty
                        // reads from a degraded endpoint cannot fake flat.
                        cacheMismatchUnverified = true;
                        failureCauses.push(new Error("trade.closeAllCacheMismatch"));
                        symbols = cachedSymbols;
                    } else {
                        // Exchange returned an authoritative non-empty list (or
                        // both fresh and cache are empty): never dispatch ghost
                        // closes for stale cached symbols absent from `fresh`.
                        symbols = freshSymbols;
                    }
                }

                const results: unknown[] = [];
                const failedSymbols: string[] = [];
                let sessionChanged = false;
                let circuitBroken = false;
                let consecutiveTransportFailures = 0;

                for (let i = 0; i < symbols.length; i++) {
                    if (!sameSession(startSession, ports.captureSession())) {
                        sessionChanged = true;
                        failureCauses.push(new Error("orderGate.sessionRotated"));
                        break;
                    }
                    if (signal?.aborted) {
                        aborted = true;
                        failureCauses.push(toAbortError(signal.reason));
                        break;
                    }
                    const sym = symbols[i];
                    emitProgress(options?.onProgress, {
                        completed: i,
                        total: symbols.length,
                        currentSymbol: sym,
                    });
                    try {
                        await ports.paceBulkClose(startSession, signal);
                        if (!sameSession(startSession, ports.captureSession())) {
                            sessionChanged = true;
                            failureCauses.push(new Error("orderGate.sessionRotated"));
                            break;
                        }
                        if (signal?.aborted) {
                            aborted = true;
                            failureCauses.push(toAbortError(signal.reason));
                            break;
                        }
                        const res = await ports.gatedRequest(
                            {
                                kind: "bulk",
                                endpoint: "/api/orders",
                                payload: {
                                    type: "close-all-positions",
                                    symbol: sym,
                                },
                                displayed: { symbol: sym },
                            },
                            signal,
                        );
                        results.push(res);
                        consecutiveTransportFailures = 0;
                    } catch (err) {
                        if (signal?.aborted || isAbortError(err)) {
                            aborted = true;
                            failureCauses.push(err);
                            break;
                        }
                        failedSymbols.push(sym);
                        failureCauses.push(err);
                        if (isTransportOrTimeoutError(err)) {
                            consecutiveTransportFailures += 1;
                            if (
                                consecutiveTransportFailures >= MAX_CONSECUTIVE_TRANSPORT_FAILURES &&
                                i + 1 < symbols.length
                            ) {
                                circuitBroken = true;
                                break;
                            }
                        } else {
                            consecutiveTransportFailures = 0;
                        }
                    }
                }

                let leftover: string[] = [];
                let unverified =
                    cacheMismatchUnverified || aborted || sessionChanged || circuitBroken;
                if (!sessionChanged && sameSession(startSession, ports.captureSession())) {
                    const check = await ports.verifyFlat(provider, undefined);
                    leftover = check.leftover;
                    unverified = unverified || check.unverified;
                    if (!sameSession(startSession, ports.captureSession())) {
                        leftover = [];
                        unverified = true;
                        failureCauses.push(new Error("orderGate.sessionRotated"));
                    }
                } else if (!sessionChanged) {
                    unverified = true;
                    failureCauses.push(new Error("orderGate.sessionRotated"));
                }

                if (failedSymbols.length > 0 || leftover.length > 0 || unverified) {
                    ports.reportFlattenShortfall({
                        failedCount: failedSymbols.length,
                        failedSymbols,
                        leftover,
                        unverified,
                        symbol: undefined,
                        failureCauses,
                    });
                    throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED);
                }
                return { closedCount: results.length, responses: results };
            }

            /*
             * Fallback for non-Bitunix providers (BUG-0514): no verified
             * native bulk-close is wired. Bitget documents
             * POST /api/v2/mix/order/close-positions ("Flash Close Position",
             * symbol optional) and the UTA API documents an account-wide
             * close — but neither wire format is verified against the venue
             * (no local reference, no sandbox run), and BUG-0001 is the
             * standing reminder not to guess an exchange's wire format for a
             * call that closes real positions. FEAT-0525 pins the full Bitget
             * reference; until then the loop below over an exchange-fresh
             * list is the complete path, not a placeholder.
             */
            // A failed read throws FETCH_FAILED: flattening blind and
            // reporting success is the defect. No keys means no read is
            // possible — proceed on the cache best-effort (the closes then
            // refuse at signing) and let verification report unverified.
            const fresh = signal?.aborted
                ? null
                : await ports.readFreshPositions(provider, signal);
            if (!sameSession(startSession, ports.captureSession())) {
                ports.reportFlattenShortfall({
                    failedCount: 0,
                    failedSymbols: [],
                    leftover: [],
                    unverified: true,
                    symbol: scopedSymbol,
                    failureCauses: [new Error("orderGate.sessionRotated")],
                });
                throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED);
            }
            const toClose = (fresh ?? ports.cachedPositions())
                .filter((p) => !scopedSymbol || p.symbol === scopedSymbol)
                .map((p) => ({
                    symbol: p.symbol,
                    positionSide: (p.side.toLowerCase() === "short" ? "short" : "long") as
                        "long" | "short",
                }));
            const abortedBeforeClose = Boolean(signal?.aborted);
            let fallbackCompleted = 0;
            if (!abortedBeforeClose && toClose.length > 0) {
                emitProgress(options?.onProgress, {
                    completed: 0,
                    total: toClose.length,
                    currentSymbol: toClose[0]?.symbol,
                });
            }
            const results = abortedBeforeClose
                ? []
                : await Promise.allSettled(
                      toClose.map(async (p) => {
                          try {
                              return await ports.closePosition({
                                  symbol: p.symbol,
                                  positionSide: p.positionSide,
                                  forceFullClose: true,
                              });
                          } finally {
                              fallbackCompleted += 1;
                              if (fallbackCompleted < toClose.length) {
                                  emitProgress(options?.onProgress, {
                                      completed: fallbackCompleted,
                                      total: toClose.length,
                                      currentSymbol: toClose[fallbackCompleted]?.symbol,
                                  });
                              }
                          }
                      }),
                  );

            const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
            const failedSymbols = [
                ...new Set(
                    results
                        .map((r, i) => r.status === "rejected" ? (toClose[i]?.symbol ?? `position[${i}]`) : null)
                        .filter((s): s is string => s !== null),
                ),
            ];
            const failureCauses: unknown[] = failures.map((f) => f.reason);
            if (abortedBeforeClose) {
                failureCauses.push(toAbortError(signal?.reason));
            }

            let leftover: string[] = [];
            let unverified = abortedBeforeClose;
            if (sameSession(startSession, ports.captureSession())) {
                const check = await ports.verifyFlat(provider, scopedSymbol);
                leftover = check.leftover;
                unverified = unverified || check.unverified;
                if (!sameSession(startSession, ports.captureSession())) {
                    leftover = [];
                    unverified = true;
                    failureCauses.push(new Error("orderGate.sessionRotated"));
                }
            } else {
                unverified = true;
                failureCauses.push(new Error("orderGate.sessionRotated"));
            }

            if (failures.length > 0 || leftover.length > 0 || unverified) {
                ports.reportFlattenShortfall({
                    failedCount: failures.length,
                    failedSymbols,
                    leftover,
                    unverified,
                    symbol: scopedSymbol,
                    failureCauses,
                });
                // Same fallthrough guard as the native path above.
                throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED);
            }

            return { closedCount: results.length, responses: results };
        } catch (e: unknown) {
            // Already reported specifically above (failed/leftover/unverified
            // toast) — rethrow untouched so the trader is not toasted twice,
            // once with names and once without.
            if (e instanceof Error && e.message === TRADE_ERRORS.CLOSE_ALL_FAILED) throw e;
            ports.reportCloseAllFailure(scopedSymbol, e);
            // Same fallthrough guard: the report throws under its contract.
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: e });
        }
    }
    return { closeAllPositions };
}
