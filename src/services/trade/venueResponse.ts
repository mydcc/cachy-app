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

import { safeJsonParse } from "../../utils/safeJson";
import { unwrapApiEnvelope, type ApiEnvelope } from "../../utils/utils";
import {
    BitunixApiError,
    OrderStatusUnknownError,
    invalidVenueResponseError,
    venueEnvelopeFailure,
} from "./tradeErrors";

function parsePlainJsonObject(text: string): Record<string, unknown> | null {
    if (text.trim().length === 0) return null;
    try {
        const parsed: unknown = safeJsonParse(text);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
        return null;
    } catch {
        return null;
    }
}

function extractEnvelopeErrorMessage(
    parsed: Record<string, unknown>,
    unwrappedMessage: string | undefined,
): string {
    if (typeof unwrappedMessage === "string" && unwrappedMessage.trim().length > 0) {
        return unwrappedMessage.trim();
    }
    const errField = parsed.error;
    if (errField !== null && typeof errField === "object" && !Array.isArray(errField)) {
        const nestedMsg = (errField as Record<string, unknown>).message;
        if (typeof nestedMsg === "string" && nestedMsg.trim().length > 0) {
            return nestedMsg.trim();
        }
    }
    if (typeof errField === "string" && errField.trim().length > 0) {
        return errField.trim();
    }
    if (typeof parsed.msg === "string" && parsed.msg.trim().length > 0) {
        return parsed.msg.trim();
    }
    return "";
}

/**
 * Reads and validates a flat venue/proxy response envelope.
 *
 * Fail-closed rules for non-JSON, empty, `null`, array, or primitive bodies:
 * - `!response.ok`: throws `invalidVenueResponseError(response.status, venueLabel)`.
 * - `response.ok && options?.isMutating`: throws
 *   `new OrderStatusUnknownError(invalidVenueResponseError(response.status, venueLabel))`
 *   because a dispatched write with an unreadable HTTP 200 has an unknown
 *   exchange outcome and must trigger reconciliation rather than blind retry.
 * - `response.ok && !options?.isMutating`: throws
 *   `invalidVenueResponseError(response.status, venueLabel)`.
 */
export async function parseVenueResponseEnvelope<T = Record<string, unknown>>(
    response: Response,
    venueLabel: string,
    options?: { isMutating?: boolean },
): Promise<T> {
    const text = await response.text();
    const data = parsePlainJsonObject(text);
    if (data === null) {
        const invalid = invalidVenueResponseError(response.status, venueLabel);
        if (response.ok && options?.isMutating === true) {
            throw new OrderStatusUnknownError(invalid);
        }
        throw invalid;
    }

    const failure = venueEnvelopeFailure({
        ok: response.ok,
        status: response.status,
        code: data.code,
        msg: data.msg,
        error: data.error,
        venueLabel,
    });
    if (failure) {
        throw failure;
    }

    return data as T;
}

/**
 * Reads an internal Cachy `ApiEnvelope<T>` response without leaking raw
 * `SyntaxError` on non-JSON proxy pages (e.g. HTTP 502 HTML).
 *
 * - Non-JSON / empty / non-object body: throws
 *   `invalidVenueResponseError(response.status, fallbackLabel)`.
 * - `!response.ok` with valid JSON object: throws a `BitunixApiError`
 *   carrying `response.status` and envelope `error.message` (or
 *   `${fallbackLabel} Error: ${response.status}`).
 * - `response.ok` with valid JSON object: returns `unwrapApiEnvelope<T>(parsed)`.
 */
export async function readApiEnvelopeResponse<T>(
    response: Response,
    fallbackLabel: string,
): Promise<{ data: T | null; code?: string | number; message?: string }> {
    const text = await response.text();
    const parsed = parsePlainJsonObject(text);
    if (parsed === null) {
        throw invalidVenueResponseError(response.status, fallbackLabel);
    }

    const envelope = unwrapApiEnvelope<T>(parsed as ApiEnvelope<T>);
    if (!response.ok) {
        const envelopeMsg = extractEnvelopeErrorMessage(parsed, envelope.message);
        const rawMsg =
            envelopeMsg ||
            (response.status > 0 ? `${fallbackLabel} Error: ${response.status}` : "Unknown API Error");
        throw new BitunixApiError(response.status, "apiErrors.generic", rawMsg);
    }

    return envelope;
}
