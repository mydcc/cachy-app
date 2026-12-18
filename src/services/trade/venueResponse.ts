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
 * Shared exchange proxy response envelope readers (FEAT-0988).
 *
 * Keeps `src/services/trade/tradeErrors.ts` a zero-import leaf module while
 * giving every signed fetch caller one fail-closed JSON parser and envelope
 * validator:
 *
 * - `parseVenueResponseEnvelope`: flat venue/proxy envelopes (`/api/orders`,
 *   `/api/account-settings`). Rejects non-JSON, empty (`""`), `null`, array,
 *   and primitive bodies fail-closed — never falls through to `{}` as success.
 *   On HTTP 200 unreadable responses for mutating writes, throws
 *   `OrderStatusUnknownError` so traders get reconcile guidance rather than
 *   silent success or a misleading rejection code.
 * - `readApiEnvelopeResponse`: internal Cachy `ApiEnvelope<T>` endpoints
 *   (`/api/positions`, `/api/leverage-margin-mode`, `/api/account`). Never
 *   leaks raw `SyntaxError` on proxy HTML errors and always preserves HTTP
 *   status via `BitunixApiError`.
 */

import {
    containsSensitiveErrorToken,
    sanitizeErrorCode,
    sanitizeErrorText,
} from "../../utils/errorUtils";
import { safeJsonParse } from "../../utils/safeJson";
import { unwrapApiEnvelope, type ApiEnvelope } from "../../utils/utils";
import {
    BitunixApiError,
    OrderStatusUnknownError,
    invalidVenueResponseError,
    isMalformedVenueCode,
    venueEnvelopeFailure,
} from "./tradeErrors";

const UPSTREAM_TEXT_MAX_LENGTH = 200;

function parseJsonValue(text: string): { ok: true; value: unknown } | { ok: false } {
    if (text.trim().length === 0) return { ok: false };
    try {
        return { ok: true, value: safeJsonParse(text) };
    } catch {
        return { ok: false };
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeUpstreamMessage(raw: unknown): string {
    if (typeof raw !== "string") return "";
    // Check sensitive patterns on the full string BEFORE truncation so a
    // >=32-char hex/token straddling the 200-char boundary cannot leave a
    // truncated prefix behind, and re-check after whitespace collapsing.
    if (containsSensitiveErrorToken(raw)) {
        return "";
    }
    const cleaned = sanitizeErrorText(raw, UPSTREAM_TEXT_MAX_LENGTH);
    if (cleaned.length === 0 || containsSensitiveErrorToken(cleaned)) {
        return "";
    }
    return cleaned;
}

function extractEnvelopeErrorMessage(
    parsed: Record<string, unknown>,
    unwrappedMessage: string | undefined,
): string {
    const fromUnwrapped = sanitizeUpstreamMessage(unwrappedMessage);
    if (fromUnwrapped.length > 0) {
        return fromUnwrapped;
    }
    const errField = parsed.error;
    if (isPlainObject(errField)) {
        const nestedMsg = sanitizeUpstreamMessage(errField.message);
        if (nestedMsg.length > 0) {
            return nestedMsg;
        }
    }
    const directErr = sanitizeUpstreamMessage(errField);
    if (directErr.length > 0) {
        return directErr;
    }
    const directMsg = sanitizeUpstreamMessage(parsed.msg);
    if (directMsg.length > 0) {
        return directMsg;
    }
    return "";
}

function extractEnvelopeErrorCode(
    parsed: Record<string, unknown>,
    unwrappedCode: string | number | undefined,
): string | number | undefined {
    const fromUnwrapped = sanitizeErrorCode(unwrappedCode);
    if (fromUnwrapped !== undefined) return fromUnwrapped;
    const errField = parsed.error;
    if (isPlainObject(errField)) {
        const nestedCode = sanitizeErrorCode(errField.code);
        if (nestedCode !== undefined) {
            return nestedCode;
        }
    }
    return sanitizeErrorCode(parsed.code);
}

/**
 * Reads and validates a flat venue/proxy response envelope.
 *
 * Fail-closed rules for stream errors, non-JSON, empty, `null`, array
 * (unless explicitly permitted for documented list-read routes), or primitive
 * bodies:
 * - Caller-initiated abort (`options?.callerSignal?.aborted`): rethrows the
 *   abort error unchanged so multi-step flows can distinguish explicit cancel.
 * - `!response.ok`: throws `invalidVenueResponseError(response.status, venueLabel)`.
 * - `response.ok && options?.isMutating`: throws
 *   `new OrderStatusUnknownError(cause)` because a dispatched write with an
 *   unreadable HTTP 200 or malformed `code` has an unknown exchange outcome
 *   and must trigger reconciliation rather than blind retry.
 * - `response.ok && !options?.isMutating`: throws
 *   `invalidVenueResponseError(response.status, venueLabel)`.
 */
export async function parseVenueResponseEnvelope<T = Record<string, unknown>>(
    response: Response,
    venueLabel: string,
    options?: {
        isMutating?: boolean;
        allowArray?: boolean;
        callerSignal?: AbortSignal;
    },
): Promise<T> {
    let text: string;
    try {
        text = await response.text();
    } catch (e) {
        if (options?.callerSignal?.aborted) {
            throw e;
        }
        const invalid = invalidVenueResponseError(response.status, venueLabel);
        if (response.ok && options?.isMutating === true) {
            throw new OrderStatusUnknownError(invalid);
        }
        throw invalid;
    }

    const parsed = parseJsonValue(text);
    if (
        parsed.ok &&
        Array.isArray(parsed.value) &&
        options?.allowArray === true &&
        response.ok &&
        options?.isMutating !== true
    ) {
        return parsed.value as T;
    }

    if (!parsed.ok || !isPlainObject(parsed.value)) {
        const invalid = invalidVenueResponseError(response.status, venueLabel);
        if (response.ok && options?.isMutating === true) {
            throw new OrderStatusUnknownError(invalid);
        }
        throw invalid;
    }

    const data = parsed.value;
    const failure = venueEnvelopeFailure({
        ok: response.ok,
        status: response.status,
        code: data.code,
        msg: data.msg,
        error: data.error,
        venueLabel,
    });
    if (failure) {
        if (response.ok && options?.isMutating === true && isMalformedVenueCode(data.code)) {
            throw new OrderStatusUnknownError(failure);
        }
        throw failure;
    }

    return data as T;
}

/**
 * Reads an internal Cachy `ApiEnvelope<T>` response without leaking raw
 * `SyntaxError` on non-JSON proxy pages (e.g. HTTP 502 HTML).
 *
 * - Stream / body read error: rethrows on caller abort, otherwise throws
 *   `invalidVenueResponseError(response.status, fallbackLabel)`.
 * - Non-JSON / empty / non-object body: throws
 *   `invalidVenueResponseError(response.status, fallbackLabel)`.
 * - `!response.ok` with valid JSON object: throws a `BitunixApiError`
 *   carrying `response.status` and sanitized envelope `error.message` (or
 *   `${fallbackLabel} Error: ${response.status}`).
 * - `response.ok` with valid JSON object: returns unwrapped envelope data;
 *   any explicit non-`true` `success` field (including non-booleans like
 *   `"false"` or `0`) is treated fail-closed as `{ data: null, ... }`.
 */
export async function readApiEnvelopeResponse<T>(
    response: Response,
    fallbackLabel: string,
    options?: { callerSignal?: AbortSignal },
): Promise<{ data: T | null; code?: string | number; message?: string }> {
    let text: string;
    try {
        text = await response.text();
    } catch (e) {
        if (options?.callerSignal?.aborted) {
            throw e;
        }
        throw invalidVenueResponseError(response.status, fallbackLabel);
    }

    const parsedResult = parseJsonValue(text);
    if (!parsedResult.ok || !isPlainObject(parsedResult.value)) {
        throw invalidVenueResponseError(response.status, fallbackLabel);
    }

    const parsed = parsedResult.value;
    const envelope = unwrapApiEnvelope<T>(parsed as ApiEnvelope<T>);
    const sanitizedMsg = extractEnvelopeErrorMessage(parsed, envelope.message);

    if (!response.ok) {
        const rawMsg =
            sanitizedMsg ||
            (response.status > 0 ? `${fallbackLabel} Error: ${response.status}` : "Unknown API Error");
        throw new BitunixApiError(response.status, "apiErrors.generic", rawMsg);
    }

    if ("success" in parsed && parsed.success !== undefined && parsed.success !== true) {
        const errCode = extractEnvelopeErrorCode(parsed, envelope.code);
        return {
            data: null,
            ...(errCode !== undefined ? { code: errCode } : {}),
            ...(sanitizedMsg ? { message: sanitizedMsg } : {}),
        };
    }

    if (envelope.data === null) {
        const errCode = extractEnvelopeErrorCode(parsed, envelope.code);
        return {
            data: null,
            ...(errCode !== undefined ? { code: errCode } : {}),
            ...(sanitizedMsg ? { message: sanitizedMsg } : {}),
        };
    }

    return envelope;
}
