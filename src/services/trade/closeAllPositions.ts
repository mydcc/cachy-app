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
    /** Number of symbols completed so far. */
    readonly completed: number;
    /** Total symbols scheduled for this run. */
    readonly total: number;
    /** Symbol currently being closed (or just closed). */
    readonly currentSymbol?: string;
}

export interface CloseAllOptions {
    /** Optional cancellation signal checked before and between symbols. */
    readonly signal?: AbortSignal;
    /** Optional progress callback for multi-symbol flattens. */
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
    gatedRequest: <T>(intent: PartialIntent) => Promise<T>;
    /** Exchange-fresh position list; null means no read was possible. */
    readFreshPositions(provider: Venue): Promise<NormalizedPosition[] | null>;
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

function isAbortError(err: unknown): boolean {
    return (
        err instanceof Error &&
        (err.name === "AbortError" || err.name === "TimeoutError")
    );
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
    async function closeAllPositions(symbol?: string, options?: CloseAllOptions) {
        const signal = options?.signal;
        if (symbol !== undefined && symbol.trim().length === 0) {
            // Never widen an explicit blank/whitespace symbol to an account-wide
            // flatten of all positions.
            ports.reportCloseAllFailure(symbol, new Error("Invalid symbol"));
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
                const failureCauses: unknown[] = [];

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
                    result = await ports.gatedRequest({
                        kind: "bulk",
                        endpoint: "/api/orders",
                        payload: {
                            type: "close-all-positions",
                            symbol: scopedSymbol,
                        },
                        displayed: { symbol: scopedSymbol },
                    });
                }

                // The venue enumerates, so the work list cannot be stale —
                // but a mid-flatten race (opened during the run), a partial
                // fill, an abort, or a mid-run account switch all apply here.
                // Never verify flat against a different account's book.
                let leftover: string[] = [];
                let unverified = aborted || sessionChanged;
                if (!sessionChanged && sameSession(startSession, ports.captureSession())) {
                    const check = await ports.verifyFlat(provider, scopedSymbol);
                    leftover = check.leftover;
                    unverified = unverified || check.unverified;
                    if (!sameSession(startSession, ports.captureSession())) {
                        unverified = true;
                        failureCauses.push(new Error("orderGate.sessionRotated"));
                    }
                } else if (!sessionChanged) {
                    unverified = true;
                    failureCauses.push(new Error("orderGate.sessionRotated"));
                }

                if (leftover.length > 0 || unverified) {
                    ports.reportFlattenShortfall({
                        failedCount: 0,
                        failedSymbols: [],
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
                return result;
            }

            if (provider === "bitunix") {
                // BUG-0970: Bitunix documents `symbol` as optional on
                // `POST /api/v1/futures/trade/close_all_position`, but live
                // rejects `{}` with 10002 (Parameter Error) and enforces
                // 1 req/sec/uid. Enumerate open symbols from an exchange-fresh
                // read (unioned with pre-read cached/UI symbols so an
                // under-reporting or transiently failing `/api/positions` read
                // never drops known exposure or fakes flat) and call the same
                // native endpoint sequentially per unique symbol with
                // serialized per-account pacing and session pinning.
                const cachedBefore = ports.cachedPositions();
                const cachedSymbols = uniqueSymbols(cachedBefore);

                let fresh: NormalizedPosition[] | null = null;
                let preReadUnverified = false;
                const failureCauses: unknown[] = [];

                try {
                    fresh = await ports.readFreshPositions(provider);
                } catch (readErr) {
                    if (cachedSymbols.length === 0) {
                        throw readErr;
                    }
                    // Transient `/api/positions` failure during a panic flatten
                    // while we already know open symbols locally: attempt
                    // closing the cached symbols anyway, then verify flat and
                    // keep the run unverified (fail-closed) so unknown
                    // positions can never be masked as success.
                    preReadUnverified = true;
                    failureCauses.push(readErr);
                }

                let symbols: string[];
                if (fresh === null) {
                    preReadUnverified = true;
                    symbols = cachedSymbols;
                } else {
                    const freshSymbols = uniqueSymbols(fresh);
                    if (freshSymbols.length === 0 && cachedSymbols.length > 0) {
                        // Direct contradiction: exchange read returned empty
                        // while cached/UI book holds open positions. Still
                        // issue idempotent per-symbol closes to protect money,
                        // and mark unverified so two empty reads from a
                        // degraded endpoint cannot produce a false-flat toast.
                        preReadUnverified = true;
                    }
                    symbols = [...new Set([...freshSymbols, ...cachedSymbols])];
                }

                const results: unknown[] = [];
                const failedSymbols: string[] = [];
                let sessionChanged = false;
                let aborted = false;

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
                        const res = await ports.gatedRequest({
                            kind: "bulk",
                            endpoint: "/api/orders",
                            payload: {
                                type: "close-all-positions",
                                symbol: sym,
                            },
                            displayed: { symbol: sym },
                        });
                        results.push(res);
                    } catch (err) {
                        if (signal?.aborted || isAbortError(err)) {
                            aborted = true;
                            failureCauses.push(err);
                            break;
                        }
                        failedSymbols.push(sym);
                        failureCauses.push(err);
                    }
                    emitProgress(options?.onProgress, {
                        completed: i + 1,
                        total: symbols.length,
                        currentSymbol: sym,
                    });
                }

                let leftover: string[] = [];
                let unverified = preReadUnverified || aborted || sessionChanged;
                if (!sessionChanged && sameSession(startSession, ports.captureSession())) {
                    const check = await ports.verifyFlat(provider, undefined);
                    leftover = check.leftover;
                    unverified = unverified || check.unverified;
                    if (!sameSession(startSession, ports.captureSession())) {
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
                return results;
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
            const fresh = await ports.readFreshPositions(provider);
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
            const results = abortedBeforeClose
                ? []
                : await Promise.allSettled(
                      toClose.map((p) =>
                          ports.closePosition({
                              symbol: p.symbol,
                              positionSide: p.positionSide,
                              forceFullClose: true,
                          }),
                      ),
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

            return results;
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
