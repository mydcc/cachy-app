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

import type { TranslationKey } from "../locales/schema";

/** The shape of svelte-i18n's `$_`, so call sites can pass it unchanged. */
export type Translate = (key: TranslationKey, vars?: Record<string, unknown>) => string;

/**
 * Optional protocol implemented by domain errors that know how to render a
 * localized, trader-facing message without `utils/` importing service classes.
 * Return `null` to fall back to the default `rawMessage` / `message` path.
 */
export interface DisplayableError {
    formatDisplayMessage(t: Translate): string | null;
}

export function getErrorMessage(e: unknown): string {
    if (e instanceof Error) return e.message;
    if (typeof e === 'string') return e;
    if (e && typeof e === 'object' && 'message' in e) return String((e as { message?: unknown }).message);
    return String(e);
}

/**
 * Returns a human-readable message suitable for display in toasts/modals.
 *
 * `BitunixApiError.message` intentionally carries an i18n key such as
 * "apiErrors.generic" for sanitized propagation, with the raw gateway text
 * preserved in `rawMessage`. Callers that surface errors directly to the
 * user must prefer `rawMessage`, falling back to the Error message for
 * non-API errors (e.g. "tradeErrors.positionNotFound").
 */
export function getDisplayMessage(e: unknown, t?: Translate): string {
    if (
        t &&
        e &&
        typeof e === 'object' &&
        'formatDisplayMessage' in e &&
        typeof (e as Partial<DisplayableError>).formatDisplayMessage === 'function'
    ) {
        try {
            const formatted = (e as DisplayableError).formatDisplayMessage(t);
            if (typeof formatted === 'string' && formatted.length > 0) return formatted;
        } catch {
            // Fall through to rawMessage / Error.message so a broken formatter
            // never masks the underlying failure cause.
        }
    }
    if (e && typeof e === 'object' && 'rawMessage' in e) {
        const raw = (e as { rawMessage?: unknown }).rawMessage;
        if (typeof raw === 'string' && raw.length > 0) return raw;
    }
    return getErrorMessage(e);
}

/**
 * Extracts trader-facing detail for an order-entry failure (BUG-0953).
 *
 * Prefers `getDisplayMessage(e)`. When a `BitunixApiError` carries only a
 * generic placeholder (`""`, `"apiErrors.generic"`, `"apiErrors.invalidResponse"`,
 * or `"Unknown API Error"`) alongside a meaningful venue or HTTP code, preserves
 * that code so the trader is not left staring at a generic failure label.
 */
export function extractEntryErrorDetail(e: unknown): string {
    const display = getDisplayMessage(e).trim();
    const isGeneric =
        display.length === 0 ||
        display === "apiErrors.generic" ||
        display === "apiErrors.invalidResponse" ||
        display === "Unknown API Error";
    if (
        isGeneric &&
        e &&
        typeof e === "object" &&
        "code" in e &&
        (e as { name?: unknown }).name === "BitunixApiError"
    ) {
        const rawCode = (e as { code?: unknown }).code;
        const codeStr =
            typeof rawCode === "string" || typeof rawCode === "number"
                ? String(rawCode).trim()
                : "";
        if (codeStr.length > 0 && codeStr !== "-1" && codeStr !== "0") {
            return `API Error (${codeStr})`;
        }
    }
    return display;
}

export function getBitunixErrorKey(code: number | string): string {
    // Map Bitunix error codes to translation keys
    const codeStr = String(code);
    return `bitunixErrors.${codeStr}`;
}

export function mapApiErrorToLabel(error: unknown): string {
    // Use rawMessage from BitunixApiError for classification if available
    let msg = getErrorMessage(error);
    if (error && typeof error === 'object' && 'rawMessage' in error && typeof (error as { rawMessage?: unknown }).rawMessage === 'string') {
        msg = (error as { rawMessage?: string }).rawMessage || msg;
    }
    const lowerMsg = msg.toLowerCase();

    // Map common authentication errors
    if (lowerMsg.includes("key") && (lowerMsg.includes("invalid") || lowerMsg.includes("incorrect"))) {
        return "settings.errors.invalidApiKey";
    }

    if (lowerMsg.includes("ip") && (lowerMsg.includes("allow") || lowerMsg.includes("whitelist"))) {
        return "settings.errors.ipNotAllowed";
    }

    // Simple mapping for now, can be expanded
    if (msg.includes("429")) return "apiErrors.tooManyRequests";
    if (msg.includes("401")) return "apiErrors.unauthorized";
    // FEAT-0405 — client-side signing refusals (SIGNING_*) never left the
    // device, so no trader can act on the code. Map them to the generic
    // failure label instead of surfacing the raw code in a toast.
    if (/^SIGNING_[A-Z_]+$/.test(msg.trim())) return "apiErrors.generic";
    return msg;
}
