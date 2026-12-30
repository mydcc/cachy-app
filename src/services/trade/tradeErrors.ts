/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * Trade error shapes, extracted from tradeService.ts (FEAT-0342).
 * Leaf module with no imports.
 */
export class BitunixApiError extends Error {
    /** Raw API message for internal classification (not for display) */
    public rawMessage: string;
    /** Translation key of a Bitunix venue code; unset for Bitget and HTTP statuses (BUG-1091). */
    public messageKey?: string;
    constructor(public code: number | string, message?: string, rawMessage?: string) {
        super(message || `Bitunix API Error ${code}`);
        this.name = "BitunixApiError";
        this.rawMessage = rawMessage || message || "";
    }

    formatDisplayMessage(t: (key: never) => string): string | null {
        return venueCodeText(this.messageKey, this.rawMessage, t);
    }
}

/**
 * The translated code text with the venue message in brackets. `null` keeps the
 * venue message alone: no key, no translation, or an unfilled `{placeholder}`
 * that would hide the values the venue named (BUG-1091).
 */
export function venueCodeText(
    key: string | undefined,
    detail: string,
    t: (key: never) => string,
): string | null {
    if (!key) return null;
    let text: string;
    try {
        text = t(key as never);
    } catch {
        // A broken translator must not hide the venue message.
        return null;
    }
    if (!text || text === key || /\{[a-zA-Z0-9_]+\}/.test(text)) return null;
    return `${text} (${detail})`;
}

/**
 * One reading of a venue envelope, shared by `signedRequest` and
 * `accountSettingRequest` so the two parsers cannot drift (BUG-0953 review).
 *
 * Success is exactly: HTTP ok, and `code` absent or "0". Anything else is a
 * failure — including a present-but-malformed `code` (`null`, `""`,
 * whitespace, a boolean/object) on an HTTP 200, which must never slip
 * through as success: the caller may act on `data` as though the venue had
 * accepted. Only a string/number `code` counts as a venue code; a malformed
 * one falls back to the HTTP status for the error code, and to `-1` (the
 * "no meaningful code" sentinel `extractEntryErrorDetail` excludes) when the
 * HTTP layer itself said ok. A failed HTTP layer with venue code "0" also
 * carries the HTTP status, deliberately: 408/429/5xx then classify as
 * transport failures downstream, exactly as the non-JSON path below does.
 */
export interface VenueEnvelopeInput {
    ok: boolean;
    status: number;
    code: unknown;
    msg: unknown;
    error: unknown;
    venueLabel: string;
}

export function isMalformedVenueCode(code: unknown): boolean {
    if (code === undefined) return false;
    if (typeof code === "number") return !Number.isFinite(code);
    if (typeof code === "string") return code.trim().length === 0;
    return true;
}

export function venueEnvelopeFailure(input: VenueEnvelopeInput): BitunixApiError | null {
    const codeStr =
        typeof input.code === "string" ||
        (typeof input.code === "number" && Number.isFinite(input.code))
            ? String(input.code).trim()
            : "";
    const hasVenueCode = codeStr.length > 0 && codeStr !== "0";
    const malformedCode = isMalformedVenueCode(input.code);
    if (input.ok && !hasVenueCode && !malformedCode) return null;

    const msgText =
        typeof input.msg === "string" && input.msg.trim().length > 0
            ? input.msg.trim()
            : typeof input.error === "string" && input.error.trim().length > 0
              ? input.error.trim()
              : "";
    const effectiveCode = hasVenueCode
        ? codeStr
        : !input.ok && input.status
          ? String(input.status)
          : "";
    const rawMsg =
        msgText ||
        (effectiveCode ? `${input.venueLabel} Error: ${effectiveCode}` : "Unknown API Error");
    const errCode = hasVenueCode
        ? typeof input.code === "number"
            ? input.code
            : codeStr
        : !input.ok
          ? input.status || -1
          : -1;
    const failure = new BitunixApiError(errCode, "apiErrors.generic", rawMsg);
    if (input.venueLabel === "Bitunix" && hasVenueCode && /^\d+$/.test(codeStr)) {
        failure.messageKey = `bitunixErrors.${codeStr}`;
    }
    return failure;
}

/**
 * A non-JSON body (a proxy 502 page, a plain-text 429): the HTTP status is
 * the only fact the venue left us, so it travels in `rawMessage` where the
 * trader-facing detail keeps it, instead of a bare generic label.
 */
export function invalidVenueResponseError(status: number, venueLabel: string): BitunixApiError {
    const rawMsg = status > 0 ? `${venueLabel} Error: ${status}` : undefined;
    return new BitunixApiError(status, "apiErrors.invalidResponse", rawMsg);
}

export const TRADE_ERRORS = {
    POSITION_NOT_FOUND: "tradeErrors.positionNotFound",
    POSITION_MODE_UNKNOWN: "tradeErrors.positionModeUnknown",
    POSITION_MODE_UNKNOWN_OPEN: "tradeErrors.positionModeUnknownOpen",
    ORDER_NOT_FOUND: "tradeErrors.orderNotFound",
    FETCH_FAILED: "trade.fetchFailed",
    CLOSE_ALL_FAILED: "trade.closeAllFailed",
    INVALID_SYMBOL: "trade.invalidSymbol",
};

export class TradeError extends Error {
    constructor(message: string, public code: string, public details?: unknown) {
        super(message);
        this.name = "TradeError";
    }
}

/**
 * The request was aborted by the client deadline before a response arrived
 * (PA-01). The order may or may not have reached the exchange: do NOT retry
 * automatically — reconcile state and tell the trader.
 */
export class OrderStatusUnknownError extends TradeError {
    constructor(cause?: unknown) {
        super("orderEntry.errors.statusUnknown", "ORDER_STATUS_UNKNOWN", cause);
        this.name = "OrderStatusUnknownError";
        if (cause !== undefined) this.cause = cause;
    }
}
