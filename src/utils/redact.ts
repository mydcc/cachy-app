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
 * Credential redaction for anything written to disk or handed to the user.
 *
 * `src/lib/server/logger.ts` does the same job server-side, but it extends
 * Node's EventEmitter and cannot be imported into the browser bundle, so the
 * key patterns are restated here rather than shared. They must be kept in
 * step; `redact.test.ts` pins the list.
 */

export const REDACTED = "***REDACTED***";

/**
 * Keys that look sensitive but are not, so a real value is not replaced with
 * a placeholder that makes an audit record useless for diagnosis.
 */
const SAFE_KEYS = new Set([
    "max_tokens",
    "total_tokens",
    "completion_tokens",
    "prompt_tokens",
    "token_type",
    "expires_in",
    "created_at",
    "updated_at",
    "author",
    "authority",
    // Cachy's own non-secret account identifier — see accountFingerprint().
    "accountfingerprint",
    "fingerprint",
]);

const SENSITIVE_PATTERNS: RegExp[] = [
    /passw(or)?d/i,
    /passphrase/i,
    /secret/i,
    /token/i,
    /api[-_]?key/i,
    /signature/i,
    /authorization/i,
    /bearer/i,
    /^private[-_]?key$/i,
    // Segment-bounded, not anchored: matches `sign`, `x-api-sign`,
    // `ACCESS-SIGN` and `api-sign`, but not ordinary words containing
    // "sign" (`signal`, `assigned`, `designation`). BUG-0497.
    /(^|[-_])sign($|[-_])/i,
];

export function isSensitiveKey(key: string): boolean {
    if (SAFE_KEYS.has(key.toLowerCase())) return false;
    return SENSITIVE_PATTERNS.some((pattern) => pattern.test(key));
}

/**
 * Returns a deep copy with every sensitive value replaced. Never mutates the
 * input — the caller is usually holding the live payload that is about to be
 * transmitted, and redacting it in place would send a redacted order.
 *
 * Cycles become the string "[Circular]" and depth is capped, so a malformed
 * object cannot make this recurse forever on the way to disk.
 */
export function redactDeep(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
    if (depth > 12) return "[Depth limit]";
    if (value === null || value === undefined) return value;

    if (typeof value === "string") return redactString(value);
    if (typeof value !== "object") return value;

    if (seen.has(value as object)) return "[Circular]";
    seen.add(value as object);

    if (Array.isArray(value)) {
        return value.map((item) => redactDeep(item, depth + 1, seen));
    }

    // Decimal and other class instances stringify rather than being walked —
    // their internals are noise in an audit record.
    if (value.constructor && value.constructor !== Object) {
        const asAny = value as { toString?: () => string };
        if (typeof asAny.toString === "function" && asAny.toString !== Object.prototype.toString) {
            return asAny.toString();
        }
    }

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
        out[key] = isSensitiveKey(key)
            ? REDACTED
            : redactDeep((value as Record<string, unknown>)[key], depth + 1, seen);
    }
    return out;
}

/**
 * Normalizes a candidate key captured from free text (e.g. `"API Key"`,
 * `"private key"`) before passing it to `isSensitiveKey` so `SAFE_KEYS` and
 * `SENSITIVE_PATTERNS` govern string redaction consistently without regex
 * duplication or ReDoS risk.
 */
function isSensitiveTextKey(rawKey: string): boolean {
    const trimmed = rawKey.trim();
    if (!trimmed) return false;
    return isSensitiveKey(trimmed) || isSensitiveKey(trimmed.replace(/\s+/g, "_"));
}

/**
 * Redacts credentials that appear inside a free-text string — an error
 * message quoting a request URL, for instance. Conservative by design: it
 * only rewrites recognisable `key=value`, `key: value`, `"key": "value"`,
 * `Authorization: Bearer ...`, PEM private key blocks, and URL authority
 * credentials rather than guessing at bare tokens.
 */
export function redactString(input: string): string {
    let out = input;

    // 1. PEM private key blocks
    out = out.replace(
        /(-{5}BEGIN [A-Z ]+ PRIVATE KEY-{5})[\s\S]*?(-{5}END [A-Z ]+ PRIVATE KEY-{5})/g,
        `$1\n${REDACTED}\n$2`,
    );

    // 2. Unquoted Authorization headers (e.g. "Authorization: Bearer <token>")
    out = out.replace(
        /\b(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)([^\s&,;"'}\r\n]+)/gi,
        (_match, prefix: string) => `${prefix}${REDACTED}`,
    );

    // 3. Quoted "key": "value" / 'key': 'value' in embedded JSON or object logs
    out = out.replace(
        /(["'])([A-Za-z0-9_ -]{1,64})\1(\s*:\s*)(?:("(?:[^"\\]|\\.)*")|('(?:[^'\\]|\\.)*'))/g,
        (match, q: string, key: string, sep: string, dqVal?: string) => {
            if (!isSensitiveTextKey(key)) return match;
            const vq = dqVal !== undefined ? '"' : "'";
            return `${q}${key}${q}${sep}${vq}${REDACTED}${vq}`;
        },
    );

    // 4. Unquoted key=value / key: value / key="value" in query strings & logs
    // Match key+separator first so non-sensitive prefixes (e.g. "failed: apiKey=...")
    // cannot swallow a sensitive key=value inside their value; sticky match keeps O(n).
    const keySepRe =
        /(?:^|(?<=[\s?&{,;([]))((?:api\s+key|private\s+key|[A-Za-z0-9_-]{1,64}))(\s*[=:]\s*)/gi;
    const valueRe = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s&,;"'}\])]+/y;
    let rebuilt = "";
    let cursor = 0;
    let m: RegExpExecArray | null;
    while ((m = keySepRe.exec(out)) !== null) {
        const key = m[1];
        if (!isSensitiveTextKey(key)) continue;
        const valStart = m.index + m[0].length;
        valueRe.lastIndex = valStart;
        const vm = valueRe.exec(out);
        if (!vm) continue;
        const sep = m[2];
        const rawVal = vm[0];
        rebuilt += out.slice(cursor, m.index);
        if (rawVal.startsWith('"') || rawVal.startsWith("'")) {
            const vq = rawVal[0];
            rebuilt += `${key}${sep}${vq}${REDACTED}${vq}`;
        } else {
            rebuilt += `${key}=${REDACTED}`;
        }
        cursor = valStart + rawVal.length;
        keySepRe.lastIndex = cursor;
    }
    if (cursor > 0) {
        out = rebuilt + out.slice(cursor);
    }

    // 5. Credentials embedded in a URL's authority section
    out = out.replace(/(\/\/[^/\s:@]+):([^/\s@]+)@/g, `$1:${REDACTED}@`);

    return out;
}
