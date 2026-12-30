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
 *
 * A message that echoes a key, signature or token is replaced by the generic
 * label (BUG-1092).
 */
export function getDisplayMessage(e: unknown, t?: Translate): string {
    const message = composeDisplayMessage(e, t);
    if (!containsSensitiveErrorToken(message)) return message;
    try {
        return t ? t("apiErrors.generic") : "apiErrors.generic";
    } catch {
        return "apiErrors.generic";
    }
}

/** Unmasked. Only for callers that apply their own masking and code fallback. */
function composeDisplayMessage(e: unknown, t?: Translate): string {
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

const SENSITIVE_SIGNING_PATTERN = /SIGNING_[A-Z0-9_]+/i;
const SENSITIVE_BEARER_PATTERN = /\bBearer(?:\s+|:)\S+/i;
const SENSITIVE_HEX_PATTERN = /[A-Fa-f0-9]{32,}/;
const SENSITIVE_JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const SENSITIVE_BASE64_PATTERN =
    /(?<![A-Za-z0-9+/=])(?=[A-Za-z0-9+/]*[+/=])(?=[A-Za-z0-9+/]*[A-Z])(?=[A-Za-z0-9+/]*[a-z])(?=[A-Za-z0-9+/]*[0-9])[A-Za-z0-9+/]{32,}={0,2}(?![A-Za-z0-9+/=])/;
const SENSITIVE_KV_SECRET_PATTERN =
    /\b(?:api[-_]?key|api[-_]?secret|secret[-_]?key|passphrase|password|access[-_]?token|refresh[-_]?token|private[-_]?key)\s*[:=]\s*\S+/i;
const DOTTED_I18N_KEY_PATTERN = /^[a-z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
// Linear-time identifier placeholder pattern (matches `{symbol}`, `{side}`, etc.
// without quadratic backtracking on repeated `{` or suppressing raw JSON / prose).
const PLACEHOLDER_PATTERN = /\{[a-zA-Z0-9_]+\}/;

/**
 * Matches placeholder venue error strings that carry no actionable detail on
 * their own (`""`, `"apiErrors.generic"`, `"apiErrors.invalidResponse"`, or
 * `"Unknown API Error"`).
 */
export function isGenericVenueErrorText(value: string): boolean {
    const trimmed = value.trim();
    return (
        trimmed.length === 0 ||
        trimmed === "apiErrors.generic" ||
        trimmed === "apiErrors.invalidResponse" ||
        trimmed === "Unknown API Error"
    );
}

/**
 * Detects client-side signing codes (`SIGNING_*`, case-insensitive, including
 * prefixed/suffixed forms), HTTP `Bearer` tokens (`Bearer <tok>` / `Bearer:<tok>`),
 * >=32-character hex strings (API keys, signatures, hashes), bare JWTs,
 * mixed-class base64 secrets/signatures, and echoed `apiKey=`/`password=`/
 * `passphrase=`/`secret=` key-value pairs that must never reach trader-facing
 * toasts, banners, or logs.
 */
export function containsSensitiveErrorToken(value: string): boolean {
    return (
        SENSITIVE_SIGNING_PATTERN.test(value) ||
        SENSITIVE_BEARER_PATTERN.test(value) ||
        SENSITIVE_HEX_PATTERN.test(value) ||
        SENSITIVE_JWT_PATTERN.test(value) ||
        SENSITIVE_BASE64_PATTERN.test(value) ||
        SENSITIVE_KV_SECRET_PATTERN.test(value)
    );
}

/**
 * Sanitizes an error `code` value before writing it to structured logs:
 * preserves finite numbers, trims/caps strings, and omits strings containing
 * sensitive tokens.
 */
export function sanitizeErrorCode(
    code: unknown,
    maxLength = 64,
): string | number | undefined {
    if (typeof code === "number") {
        return Number.isFinite(code) ? code : undefined;
    }
    if (typeof code === "string") {
        const trimmed = code.trim();
        if (trimmed.length === 0 || containsSensitiveErrorToken(trimmed)) {
            return undefined;
        }
        return sanitizeErrorText(trimmed, maxLength);
    }
    return undefined;
}

/**
 * Collapses whitespace to a single line and optionally caps length with a
 * trailing ellipsis (`…`). Pass `maxLength = null` to disable truncation.
 */
export function sanitizeErrorText(value: string, maxLength: number | null = 200): string {
    const singleLine = value.replace(/\s+/g, " ").trim();
    if (maxLength === null) return singleLine;
    if (maxLength <= 0) return "";
    if (singleLine.length <= maxLength) return singleLine;
    return maxLength === 1 ? "…" : `${singleLine.slice(0, maxLength - 1)}…`;
}

function extractRawCodeFallback(e: unknown): string | null {
    if (
        !e ||
        typeof e !== "object" ||
        !("code" in e) ||
        (e as { name?: unknown }).name !== "BitunixApiError"
    ) {
        return null;
    }
    const rawCode = (e as { code?: unknown }).code;
    const codeStr =
        typeof rawCode === "string" || typeof rawCode === "number"
            ? String(rawCode).trim()
            : "";
    if (codeStr.length === 0 || codeStr === "-1" || codeStr === "0") {
        return null;
    }
    return `API Error (${codeStr})`;
}

/**
 * Extracts trader-facing detail for an order-entry failure (BUG-0953 / FEAT-0985).
 *
 * Prefers `getDisplayMessage(e)`. When a `BitunixApiError` carries only a
 * generic placeholder alongside a meaningful venue or HTTP code, preserves
 * that code so the trader is not left staring at a generic failure label.
 * Sensitive tokens on any branch replace the entire output with exact
 * `"apiErrors.generic"`.
 */
export function extractEntryErrorDetail(e: unknown): string {
    const display = composeDisplayMessage(e).trim();
    if (containsSensitiveErrorToken(display)) {
        return "apiErrors.generic";
    }
    if (isGenericVenueErrorText(display)) {
        const codeFallback = extractRawCodeFallback(e);
        if (codeFallback !== null) {
            return containsSensitiveErrorToken(codeFallback)
                ? "apiErrors.generic"
                : codeFallback;
        }
    }
    return display;
}

export interface FormatVenueActionErrorOptions {
    t: Translate;
    /** Max output length for raw text after whitespace normalization; `null` disables truncation. Default: `200`. */
    maxLength?: number | null;
    /**
     * Fallback translation key when no usable detail exists.
     * `null` (or omitted) returns `""`.
     */
    fallbackKey?: TranslationKey | null;
    /** Literal display strings treated as empty (e.g. `["undefined", "null"]`). */
    emptySentinelStrings?: readonly string[];
    /** Map `Error.name` (e.g. `"AbortError"`, `"TimeoutError"`) directly to a translation key. */
    mapErrorName?: Partial<Record<string, TranslationKey>>;
    /**
     * Translate arbitrary dotted i18n keys matching `^[a-z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$`,
     * falling back to `t("apiErrors.generic")` when missing/untranslated, or when
     * `t` throws (returns `""` on throw when `catchToEmpty` is enabled).
     */
    translateDottedKeys?: boolean;
    /**
     * Generic keys (e.g. `["apiErrors.generic", "apiErrors.invalidResponse"]`) translated
     * directly when display text matched one of them and code fallback yielded nothing.
     */
    translateGenericKeys?: readonly TranslationKey[];
    /**
     * Suppress strings containing `{identifier}` placeholders (`\{[a-zA-Z0-9_]+\}`):
     * - `true` / `"all"`: suppress on both translated dotted keys and raw prose.
     * - `"translated"`: suppress only on translated dotted keys (preserves raw venue prose with `{...}`).
     * - `false` / omitted: do not suppress placeholders.
     */
    suppressPlaceholders?: boolean | "all" | "translated";
    /**
     * Replacement when placeholder suppression triggers:
     * `"empty"` -> `""`, `"generic"` -> `t("apiErrors.generic")`. Default: `"empty"`.
     */
    placeholderFallback?: "empty" | "generic";
    /**
     * Consult code fallback when display text is generic so non-sentinel
     * `BitunixApiError` codes render as `"API Error (<code>)"`.
     */
    useCodeFallback?: boolean;
    /**
     * Wrap formatting in `try/catch` returning `""` so a faulty formatter or
     * translator never masks the caller's failure path.
     */
    catchToEmpty?: boolean;
}

function formatVenueActionErrorInner(
    e: unknown,
    options: FormatVenueActionErrorOptions,
): string {
    const {
        t,
        maxLength = 200,
        fallbackKey = null,
        emptySentinelStrings,
        mapErrorName,
        translateDottedKeys = false,
        translateGenericKeys,
        suppressPlaceholders = false,
        placeholderFallback = "empty",
        useCodeFallback = false,
        catchToEmpty = false,
    } = options;

    const genericLabel = (): string => {
        try {
            const label = t("apiErrors.generic");
            if (typeof label !== "string" || containsSensitiveErrorToken(label)) {
                return "";
            }
            return label;
        } catch {
            return "";
        }
    };
    const safeTranslateKey = (key: TranslationKey): string => {
        try {
            const translated = t(key);
            if (typeof translated !== "string") {
                return catchToEmpty ? "" : genericLabel();
            }
            return translated;
        } catch {
            return catchToEmpty ? "" : genericLabel();
        }
    };
    const finalize = (candidate: string, capRaw: boolean): string => {
        if (containsSensitiveErrorToken(candidate)) {
            return genericLabel();
        }
        return capRaw ? sanitizeErrorText(candidate, maxLength) : candidate;
    };
    const fallback = (): string => {
        if (!fallbackKey) return "";
        return finalize(safeTranslateKey(fallbackKey), false);
    };
    const placeholderReplacement = (): string =>
        placeholderFallback === "generic" ? genericLabel() : "";

    if (mapErrorName) {
        const errorName =
            e instanceof Error
                ? e.name
                : e &&
                    typeof e === "object" &&
                    "name" in e &&
                    typeof (e as { name?: unknown }).name === "string"
                  ? (e as { name: string }).name
                  : undefined;
        if (errorName && Object.hasOwn(mapErrorName, errorName)) {
            const mappedKey = mapErrorName[errorName];
            if (mappedKey) {
                return finalize(safeTranslateKey(mappedKey), false);
            }
        }
    }

    if (e === null || e === undefined) {
        return fallback();
    }

    const display = composeDisplayMessage(e, t).trim();
    if (!display) {
        if (useCodeFallback) {
            const codeFallback = extractRawCodeFallback(e);
            if (codeFallback !== null) {
                return finalize(codeFallback, true);
            }
        }
        return fallback();
    }
    if (emptySentinelStrings && emptySentinelStrings.includes(display)) {
        return fallback();
    }

    if (containsSensitiveErrorToken(display)) {
        return genericLabel();
    }

    if (useCodeFallback && isGenericVenueErrorText(display)) {
        const codeFallback = extractRawCodeFallback(e);
        if (codeFallback !== null) {
            return finalize(codeFallback, true);
        }
        if (
            translateGenericKeys &&
            translateGenericKeys.includes(display as TranslationKey)
        ) {
            return finalize(safeTranslateKey(display as TranslationKey), false);
        }
        return fallback();
    }

    if (
        !translateDottedKeys &&
        isGenericVenueErrorText(display) &&
        (translateGenericKeys || fallbackKey)
    ) {
        if (
            translateGenericKeys &&
            translateGenericKeys.includes(display as TranslationKey)
        ) {
            return finalize(safeTranslateKey(display as TranslationKey), false);
        }
        return fallback();
    }

    if (translateDottedKeys && DOTTED_I18N_KEY_PATTERN.test(display)) {
        let translated: string;
        try {
            translated = t(display as TranslationKey);
        } catch {
            return catchToEmpty ? "" : genericLabel();
        }
        if (!translated || translated === display) {
            return genericLabel();
        }
        if (suppressPlaceholders && PLACEHOLDER_PATTERN.test(translated)) {
            return placeholderReplacement();
        }
        return finalize(translated, false);
    }

    if (
        (suppressPlaceholders === true || suppressPlaceholders === "all") &&
        PLACEHOLDER_PATTERN.test(display)
    ) {
        return placeholderReplacement();
    }

    return finalize(display, true);
}

/**
 * Unified trader-facing error formatter and sanitizer across venue action
 * surfaces (FEAT-0985). Callers configure their surface policy explicitly
 * while sharing generic-placeholder detection, sensitive-token whole-output
 * masking, dotted-key translation, placeholder suppression, and truncation.
 */
export function formatVenueActionError(
    e: unknown,
    options: FormatVenueActionErrorOptions,
): string {
    if (!options.catchToEmpty) {
        return formatVenueActionErrorInner(e, options);
    }
    try {
        return formatVenueActionErrorInner(e, options);
    } catch {
        return "";
    }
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
    // FEAT-0405 / BUG-1092 — signing refusals (SIGNING_*) and echoed secrets
    // become the generic failure label instead of reaching a toast.
    return containsSensitiveErrorToken(msg) ? "apiErrors.generic" : msg;
}
