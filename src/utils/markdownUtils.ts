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

import { marked } from "marked";
import type { TokenizerAndRendererExtension, Tokens } from "marked";
import katex from "katex";
import DOMPurify from "dompurify";

/**
 * In-house KaTeX tokenizer for the global `marked` instance (FEAT-0537;
 * replaces `marked-katex-extension`, whose peer range `katex <0.19` blocked
 * the katex update — FEAT-0641). Ported from that extension with the options
 * this module previously passed, fixed. Two deliberate hardening deviations
 * from the extension are marked at `renderKaTeX` and `inlineKaTeX.start`.
 *
 * Portions adapted from marked-katex-extension:
 *   MIT License — Copyright (c) 2021 @markedjs
 *   Permission is hereby granted, free of charge, to any person obtaining a
 *   copy of this software and associated documentation files (the
 *   "Software"), to deal in the Software without restriction, including
 *   without limitation the rights to use, copy, modify, merge, publish,
 *   distribute, sublicense, and/or sell copies of the Software, and to permit
 *   persons to whom the Software is furnished to do so, subject to the
 *   following conditions: The above copyright notice and this permission
 *   notice shall be included in all copies or substantial portions of the
 *   Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 *   EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 *   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
 *   IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 *   CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
 *   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
 *   SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 * - `nonStandard: true` — `$...$` is math even glued to surrounding text.
 * - `throwOnError: false` — a bad formula renders in KaTeX's error style
 *   instead of throwing while streaming an assistant answer.
 * - `trust: false` — was KaTeX's default when the extension left it unset;
 *   now explicit so a changed KaTeX default cannot silently allow
 *   `\href`/`\htmlClass` etc. from untrusted markdown.
 * `displayMode` is per-token: `$$` (inline or block) → display, single `$` → inline.
 * `markdownLoader` consumes this setup via its `ensureKatexCss` import and
 * must not re-register an extension.
 */
const INLINE_MATH_RULE = /^(\${1,2})(?!\$)((?:\\.|[^\\\n])*?(?:\\.|[^\\\n$]))\1/;
const BLOCK_MATH_RULE = /^(\${1,2})\n((?:\\[^]|[^\\])+?)\n\1(?:\n|$)/;

interface KaTeXToken extends Tokens.Generic {
    text: string;
    displayMode: boolean;
}

/**
 * Formulas longer than this render as plain source text. KaTeX's cost grows
 * quadratically with formula length (≈2.2 s at 50k chars, measured on both
 * 0.18 and 0.19), and streamed assistant output re-renders whole tokens per
 * chunk; real formulas are orders of magnitude below this cap.
 */
const MAX_MATH_LENGTH = 10_000;

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * KaTeX strict-mode handler. Only `unicodeTextInMathMode` is silenced:
 * accented letters inside a formula (e.g. `$café$`) still render, but the
 * default `"warn"` logged a console warning for every such formula on every
 * streamed chunk. Every other strict code keeps KaTeX's default warning, so
 * genuinely incompatible input stays visible. Rendering is unchanged either
 * way — this only filters the log. Returns `"ignore"` for the silenced code
 * and `"warn"` (KaTeX's default) for everything else.
 *
 * Note: `katex/contrib/mhchem` (`\ce{...}`) is deliberately not loaded —
 * no content in this app uses chemistry notation, and the contrib adds
 * ~34 KB to the markdown chunk for an unused feature. `\ce` renders in
 * KaTeX's error style (pinned in the corpus) until content needs it.
 */
function katexStrict(errorCode: string): "ignore" | "warn" {
    return errorCode === "unicodeTextInMathMode" ? "ignore" : "warn";
}

function renderKaTeX(token: Tokens.Generic, newlineAfter: boolean): string {
    const t = token as KaTeXToken;
    const suffix = newlineAfter ? "\n" : "";
    if (t.text.length > MAX_MATH_LENGTH) {
        return escapeHtml(t.text) + suffix;
    }
    try {
        return (
            katex.renderToString(t.text, {
                throwOnError: false,
                trust: false,
                strict: katexStrict,
                displayMode: t.displayMode,
            }) + suffix
        );
    } catch {
        // Hardening deviation from the extension: `throwOnError: false` only
        // converts ParseError. Deeply nested input (e.g. `\frac{` ×5000)
        // throws RangeError, which without this catch blanks the whole
        // message via the callers' catch. Fall back to the escaped source.
        return escapeHtml(t.text) + suffix;
    }
}

/**
 * A `$` directly followed by an amount that ends at a boundary: `$5`,
 * `$5.50,`, `$6.25 more`. Such a `$` is a price, not a math opener — without
 * this guard the nonStandard rule framed "$5 and $6" as the formula "5 and"
 * and swallowed both prices. Deliberate deviation from the extension.
 * Digit-led formulas survive because their amount does not end at a boundary
 * (`$5x$`, `$2^10$`, `$5.5x$`), and `$$…$$` display math is untouched (the
 * second `$` means the amount pattern cannot match). Inline only; the block
 * rule has no prose-price ambiguity.
 *
 * The amount is maximal: separator groups are consumed greedily and
 * `(?![.,]\d)` forbids giving a group back, so `$5.5x$` cannot shrink to a
 * "price" ending at the `.` boundary. Boundaries after the amount (with an
 * optional `k`/`m`/`%` suffix) cover prose shapes: space/punctuation, quotes,
 * `€`, `%`-rates, `/day` rates, and `-`/`–` ranges. Trade-off, deliberate:
 * a digit-led inline formula whose amount is followed by one of those
 * characters (`$5-$x$`, `$5/2$`) reads as prose; the `$$…$$` display form
 * still renders it.
 */
const PRICE_LIKE_DOLLAR =
    /^\$\d+(?:[.,]\d+)*(?![.,]\d)(?:[kKmM%])?(?=[\s.,;:!?)"'\/\-–—€$\]}]|$)/;

/** True when the `$` at `index` is escaped by an odd run of backslashes. */
function isEscapedDollar(src: string, index: number): boolean {
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && src[i] === "\\"; i--) {
        backslashes++;
    }
    return backslashes % 2 === 1;
}

const inlineKaTeX: TokenizerAndRendererExtension = {
    name: "inlineKatex",
    level: "inline",
    start(src: string) {
        let indexSrc = src;
        while (indexSrc) {
            const index = indexSrc.indexOf("$");
            if (index === -1) {
                return;
            }
            // Hardening deviation from the extension: skip `$` candidates
            // escaped as `\$`. Retrying the full regex at every escaped `$`
            // made a `\$` flood quadratic (≈6.2 s at 32k escapes in one line,
            // measured); an escaped `$` never opens math, so skipping it
            // cannot change a successful parse.
            const rest = indexSrc.substring(index);
            if (
                !isEscapedDollar(indexSrc, index) &&
                !PRICE_LIKE_DOLLAR.test(rest) &&
                rest.match(INLINE_MATH_RULE)
            ) {
                return index;
            }
            indexSrc = indexSrc.substring(index + 1).replace(/^\$+/, "");
        }
    },
    tokenizer(src: string) {
        if (PRICE_LIKE_DOLLAR.test(src)) {
            return;
        }
        const match = src.match(INLINE_MATH_RULE);
        if (match) {
            return {
                type: "inlineKatex",
                raw: match[0],
                text: match[2].trim(),
                displayMode: match[1].length === 2,
            } as KaTeXToken;
        }
    },
    renderer(token: Tokens.Generic) {
        return renderKaTeX(token, false);
    },
};

const blockKaTeX: TokenizerAndRendererExtension = {
    name: "blockKatex",
    level: "block",
    tokenizer(src: string) {
        const match = src.match(BLOCK_MATH_RULE);
        if (match) {
            return {
                type: "blockKatex",
                raw: match[0],
                text: match[2].trim(),
                displayMode: match[1].length === 2,
            } as KaTeXToken;
        }
    },
    renderer(token: Tokens.Generic) {
        return renderKaTeX(token, true);
    },
};

marked.use({ extensions: [inlineKaTeX, blockKaTeX] });

/**
 * Typographic dashes a model likes to use inside a formula, where KaTeX warns
 * about every one of them in strict mode and where a minus is meant anyway.
 */
const MATH_DASHES = /[\u2012\u2013\u2014\u2015\u2212]/g;

/**
 * Segments in which a `$` does not open math: fenced blocks, inline code,
 * display math, inline math — in that order of precedence. A `$` escaped with a
 * backslash never opens or closes a span, so `Preis \$100 – \$200` keeps its
 * typography (the span scan would otherwise rewrite plain prose).
 *
 * Known shapes this scan cannot see through, all cosmetic: an unclosed fence or
 * inline code span, double-backtick inline code, and 4-space-indented blocks.
 */
const MATH_SEGMENT =
    /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`|(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)\$[^$\n]+(?<!\\)\$)/g;

/**
 * Rewrites typographic dashes to ASCII `-` **inside math spans only**.
 *
 * KaTeX's strict mode logs `Unrecognized Unicode character "–"` for each of
 * them, which turns every assistant answer that writes a range like
 * `$BTC–USDT$` into console noise. Outside math the dash is correct typography
 * and is left alone, and code is never touched. The shapes this scan cannot see
 * through are listed at `MATH_SEGMENT`.
 */
export function normalizeMathDashes(markdown: string): string {
    return markdown.replace(MATH_SEGMENT, (segment) => {
        const isDisplayMath = segment.startsWith("$$");
        if (!isDisplayMath && !segment.startsWith("$")) return segment;
        // A price-like span is prose for the tokenizer (see
        // PRICE_LIKE_DOLLAR), so its dashes keep prose typography here too.
        if (!isDisplayMath && PRICE_LIKE_DOLLAR.test(segment)) return segment;
        const delimiter = isDisplayMath ? "$$" : "$";
        const inner = segment.slice(delimiter.length, -delimiter.length);
        return `${delimiter}${inner.replace(MATH_DASHES, "-")}${delimiter}`;
    });
}

/**
 * Renders Markdown to HTML with sanitization (DOMPurify).
 * Handles AI streaming artifacts (e.g. JSON blocks).
 *
 * SECURITY: Returns empty string during SSR to prevent XSS/hydration mismatches
 * from untrusted content.
 */
export function renderSafeMarkdown(text: string): string | DocumentFragment {
    try {
        if (!text) return "";

        // Hide JSON blocks that likely contain actions, even while streaming
        const cleaned = text
            .replace(/```json\s*[\s\S]*?("action"|$)[\s\S]*?(?:```|$)/g, "")
            .trim();

        const raw = marked.parse(normalizeMathDashes(cleaned)) as string;

        if (typeof window !== "undefined") {
            // Newer DOMPurify types allow `null`; render nothing then.
            return DOMPurify.sanitize(raw, { RETURN_DOM_FRAGMENT: true }) ?? "";
        }

        // SSR Fallback: Return empty string to prevent XSS.
        return "";
    } catch (e) {
        console.error("Markdown rendering error:", e);
        return "";
    }
}

/**
 * Renders Markdown to HTML WITHOUT client-side sanitization on the server.
 * MUST ONLY BE USED FOR TRUSTED, STATIC CONTENT (e.g. internal Markdown files).
 *
 * Allows SEO content to be rendered on the server.
 */
export function renderTrustedMarkdown(text: string): string {
    try {
        if (!text) return "";

        // Hide JSON blocks (consistent behavior)
        const cleaned = text
            .replace(/```json\s*[\s\S]*?("action"|$)[\s\S]*?(?:```|$)/g, "")
            .trim();

        const raw = marked.parse(normalizeMathDashes(cleaned)) as string;

        if (typeof window !== "undefined") {
            // On client, we can still sanitize for extra safety,
            // though for trusted content it's technically optional.
            // But consistency is good.
            return DOMPurify.sanitize(raw);
        }

        // SSR: Return raw HTML because we trust the source.
        return raw;
    } catch (e) {
        console.error("Markdown rendering error:", e);
        return "";
    }
}

let katexCssPromise: Promise<unknown> | null = null;

/**
 * Injects KaTeX math styles on demand (Vite applies the CSS import as a side
 * effect). The promise is cached — safe to call from every markdown render
 * path. A failure only affects math styling, so it degrades to console.debug.
 */
export function ensureKatexCss(): Promise<unknown> {
    if (!katexCssPromise) {
        katexCssPromise = import("katex/dist/katex.min.css").catch((e: unknown) => {
            console.debug("KaTeX CSS failed to load dynamically:", e);
        });
    }
    return katexCssPromise;
}
