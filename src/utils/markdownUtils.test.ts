// @vitest-environment happy-dom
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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/*
 * BUG-0695 — KaTeX warned about every typographic dash inside a formula.
 *
 * An assistant answer that writes a range as `$BTC–USDT$` logged
 * `Unrecognized Unicode character "–"` for each one, in strict mode. In math a
 * minus is meant anyway, so the dashes are rewritten inside math spans only —
 * in prose they are correct typography, and code is never touched.
 */

import { describe, expect, it, vi } from "vitest";
import {
  normalizeMathDashes,
  renderSafeMarkdown,
  renderTrustedMarkdown,
} from "./markdownUtils";

describe("normalizeMathDashes", () => {
  it("rewrites typographic dashes inside inline and display math", () => {
    expect(normalizeMathDashes("$BTC\u2013USDT$")).toBe("$BTC-USDT$");
    expect(normalizeMathDashes("$$a \u2014 b$$")).toBe("$$a - b$$");
    expect(normalizeMathDashes("$x \u2212 y$")).toBe("$x - y$");
    expect(normalizeMathDashes("$a\u2012b$")).toBe("$a-b$");
    expect(normalizeMathDashes("$a\u2015b$")).toBe("$a-b$");
  });

  it("leaves a dash in prose alone", () => {
    const prose = "Range BTC\u2013USDT, handelsüblich";
    expect(normalizeMathDashes(prose)).toBe(prose);
  });

  it("leaves code alone", () => {
    const fenced = "```js\nconst range = '$a\u2013b$';\n```";
    expect(normalizeMathDashes(fenced)).toBe(fenced);
    const inline = "`$a\u2013b$`";
    expect(normalizeMathDashes(inline)).toBe(inline);
  });

  it("normalizes every math span on a line", () => {
    expect(normalizeMathDashes("$a\u2013b$ and $c\u2013d$")).toBe(
      "$a-b$ and $c-d$",
    );
  });

  it("needs a closing delimiter before it rewrites anything", () => {
    const unclosed = "$5\u20136 off";
    expect(normalizeMathDashes(unclosed)).toBe(unclosed);
    // A price pair is prose (the tokenizer's price guard): the span between
    // the two prices is not math, so its dash keeps prose typography.
    expect(normalizeMathDashes("$5 \u2013 $6 too")).toBe("$5 \u2013 $6 too");
  });

  it("leaves an escaped dollar alone", () => {
    // `\$` is plain prose that happens to contain a dollar sign.
    const prices = "Preis \\$100 \u2013 \\$200";
    expect(normalizeMathDashes(prices)).toBe(prices);
    expect(normalizeMathDashes("\\$a\u2013\\$b")).toBe("\\$a\u2013\\$b");
  });
});

describe("renderSafeMarkdown math output", () => {
  it("renders the assistant's own path without the typographic dash", () => {
    const html = renderSafeMarkdown("**Range** $BTC\u2013USDT$");
    // A string on the SSR path, a DocumentFragment in the browser. The rendered
    // text is what matters here — and it also carries KaTeX's own annotation of
    // the source, so this fails if the normalization is missing on this path.
    const text = typeof html === "string" ? html : (html.textContent ?? "");
    expect(text).toContain("BTC");
    expect(text).not.toContain("\u2013");
  });
});

describe("renderTrustedMarkdown math output", () => {
  it("renders a dash range from math, not from typography", () => {
    const html = renderTrustedMarkdown("**Range** $BTC\u2013USDT$");
    expect(html).toContain("katex");
    expect(html).not.toContain("\u2013");
  });
});

/*
 * Parity corpus for the in-house KaTeX tokenizer (replaces
 * `marked-katex-extension`). Frozen against the extension's behaviour on
 * katex 0.18: assertions are semantic (classes, annotations, structure), not
 * HTML snapshots, so a katex bump may change markup details without
 * re-freezing this corpus. If an assertion here has to change, the tokenizer
 * — not the corpus — is presumed wrong until proven otherwise.
 */
describe("KaTeX tokenizer parity corpus", () => {
  const count = (html: string, needle: string) => html.split(needle).length - 1;

  it("renders inline `$...$` as inline (non-display) math", () => {
    const html = renderTrustedMarkdown("Price $x^2$ end");
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("katex-display");
    expect(html).toContain('encoding="application/x-tex">x^2</annotation>');
    expect(html).not.toContain("$x");
    expect(html).toContain("Price");
    expect(html).toContain("end");
  });

  it("renders inline `$$...$$` as display math", () => {
    const html = renderTrustedMarkdown("Value $$x^2$$ end");
    expect(html).toContain("katex-display");
    expect(html).toContain('encoding="application/x-tex">x^2</annotation>');
  });

  it("renders block `$$` over lines as display math", () => {
    const html = renderTrustedMarkdown("$$\nx^2\n$$");
    expect(html).toContain("katex-mathml");
    expect(html).toContain('display="block"');
    expect(html).toContain('encoding="application/x-tex">x^2</annotation>');
  });

  it("renders block single-`$` over lines as math", () => {
    const html = renderTrustedMarkdown("$\nx^2\n$");
    expect(html).toContain("katex-mathml");
    expect(html).toContain('encoding="application/x-tex">x^2</annotation>');
  });

  it("leaves an unclosed `$` as plain text", () => {
    const html = renderTrustedMarkdown("cost $5 off today");
    expect(html).not.toContain("katex");
    expect(html).toContain("$5");
  });

  it("leaves escaped `\\$` as plain text", () => {
    const html = renderTrustedMarkdown("Price \\$100 today");
    expect(html).not.toContain("katex");
    expect(html).toContain("$100");
  });

  it("does not parse math inside inline code or fenced code", () => {
    const span = renderTrustedMarkdown("Use `$x^2$` literally");
    expect(span).toContain("<code>$x^2$</code>");
    expect(span).not.toContain("katex");

    const fenced = renderTrustedMarkdown("```\n$x^2$\n```");
    expect(fenced).toContain("$x^2$");
    expect(fenced).not.toContain("katex");
  });

  it("renders an invalid formula in KaTeX's error style instead of throwing", () => {
    const html = renderTrustedMarkdown("Bad $\\nope{}$ end");
    expect(html).toContain("katex");
    // throwOnError:false — the source is shown in KaTeX's error colour.
    expect(html).toContain('encoding="application/x-tex">\\nope{}</annotation>');
    expect(html).toContain("#cc0000");
  });

  it("parses math glued to surrounding text (nonStandard)", () => {
    const html = renderTrustedMarkdown("a$x^2$b");
    expect(html).toContain('class="katex"');
    expect(html.startsWith("a")).toBe(true);
    expect(html).toMatch(/b\s*$/);
  });

  it("renders two inline formulas on one line", () => {
    const html = renderTrustedMarkdown("$a$ and $b$");
    expect(count(html, 'class="katex"')).toBe(2);
  });

  it("renders math inside a link", () => {
    const html = renderTrustedMarkdown("[$x^2$](https://example.com)");
    const anchor = html.indexOf("<a ");
    const math = html.indexOf("katex");
    const close = html.indexOf("</a>");
    expect(anchor).toBeGreaterThan(-1);
    expect(math).toBeGreaterThan(anchor);
    expect(close).toBeGreaterThan(math);
  });

  it("treats a price pair as prose, not math: `$5 and $6`", () => {
    // Deliberate behaviour change from the extension (which framed "5 and" as
    // a formula and swallowed both prices): a `$` directly followed by an
    // amount that ends at a boundary never opens math. Pinned here so the
    // change of mind is visible in the corpus, not silent.
    const html = renderTrustedMarkdown("$5 and $6 total");
    expect(html).not.toContain("katex");
    expect(html).toContain("$5 and $6 total");
  });

  it("treats amounts in prose as prose, but math after them still renders", () => {
    const prose = renderTrustedMarkdown("costs $5.50, then $6.25 more");
    expect(prose).not.toContain("katex");
    expect(prose).toContain("$5.50");
    expect(prose).toContain("$6.25");

    const mixed = renderTrustedMarkdown("costs $5, risk is $x^2$ today");
    expect(count(mixed, 'class="katex"')).toBe(1);
    expect(mixed).toContain('encoding="application/x-tex">x^2</annotation>');
    expect(mixed).toContain("$5");
  });

  it("treats suffixed amounts and price ranges as prose", () => {
    for (const md of [
      "pay $5k and $6k total",
      "up $5m, down $6m",
      "fee $5% and $6% total",
      "range $5-$10 today",
      "range $5\u2013$10 today",
      "rate $5/day and $6/day",
      'quoted "$5" and "$6"',
      "pay $5\u20ac and $6\u20ac total",
    ]) {
      const html = renderTrustedMarkdown(md);
      expect(html, md).not.toContain("katex");
    }
    const dashed = renderTrustedMarkdown("$5 \u2013 $6 too");
    expect(dashed).toContain("\u2013");
    expect(dashed).not.toContain("katex");
  });

  it("still treats a digit-led span as math when the amount does not end at a boundary", () => {
    const coeff = renderTrustedMarkdown("Value $5x$ end");
    expect(coeff).toContain('encoding="application/x-tex">5x</annotation>');

    const power = renderTrustedMarkdown("Value $2^10$ end");
    expect(power).toContain('encoding="application/x-tex">2^10</annotation>');

    // Decimal-led: the amount must be maximal — dropping the decimal part to
    // end at the `.` boundary would misclassify these as prices.
    const decimal = renderTrustedMarkdown("Value $5.5x$ end");
    expect(decimal).toContain('encoding="application/x-tex">5.5x</annotation>');

    const thousands = renderTrustedMarkdown("Value $1,000x$ end");
    expect(thousands).toContain(
      'encoding="application/x-tex">1,000x</annotation>',
    );
  });

  it("leaves display math starting with a digit untouched (`$$5 + 3$$`)", () => {
    const html = renderTrustedMarkdown("Result $$5 + 3$$ end");
    expect(html).toContain("katex-display");
    expect(html).toContain('encoding="application/x-tex">5 + 3</annotation>');
  });

  it("does not produce links from math (trust stays off)", () => {
    const html = renderTrustedMarkdown("$\\href{https://example.com}{click}$");
    expect(html).toContain("katex");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain('href="https://example.com"');
  });

  it("leaves a bare `$$` without a closing pair as plain text", () => {
    const html = renderTrustedMarkdown("a $$ b");
    expect(html).not.toContain("katex");
  });

  it("leaves `$$$$` (empty display math) as plain text", () => {
    const html = renderTrustedMarkdown("a $$$$ b");
    expect(html).not.toContain("katex");
    expect(html).toContain("$$$$");
  });

  it("renders block math mid-document, display only for `$$`", () => {
    const display = renderTrustedMarkdown("Before\n\n$$\nx^2\n$$\n\nAfter");
    expect(display).toContain("katex-display");
    expect(display).toContain('display="block"');
    expect(display).toContain("Before");
    expect(display).toContain("After");

    // Single-`$` block is a block token but stays inline-mode (extension
    // quirk, pinned so a port cannot silently flip it to display).
    const single = renderTrustedMarkdown("Before\n\n$\nx^2\n$\n\nAfter");
    expect(single).toContain("katex-mathml");
    expect(single).not.toContain("katex-display");
    expect(single).not.toContain('display="block"');
    expect(single).toContain("Before");
    expect(single).toContain("After");
  });

  it("renders `\\ce{...}` in error style (mhchem is not loaded, as before)", () => {
    const html = renderTrustedMarkdown("$\\ce{H2O}$");
    expect(html).toContain("katex");
    expect(html).toContain('encoding="application/x-tex">\\ce{H2O}</annotation>');
    expect(html).toContain("#cc0000");
  });

  it("renders an escaped `$` inside math as a dollar sign", () => {
    const html = renderTrustedMarkdown("$a\\$b$");
    expect(html).toContain('encoding="application/x-tex">a\\$b</annotation>');
  });

  it("finds valid math after an earlier `$` that opens nothing on its line", () => {
    const html = renderTrustedMarkdown("cost $5\nmath $x^2$ end");
    expect(html).toContain('encoding="application/x-tex">x^2</annotation>');
    expect(html).toContain("$5");
  });

  it("does not warn for accented Unicode in math (strict handler ignores unicodeTextInMathMode)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const html = renderTrustedMarkdown("$caf\u00e9$");
      expect(html).toContain("katex");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("still warns via strict mode for other LaTeX-incompatible input", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      renderTrustedMarkdown("$\\sout{x}$");
      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0])).toContain("mathVsSout");
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps KaTeX structure on the sanitized fragment path (renderSafeMarkdown)", () => {
    const inline = renderSafeMarkdown("Price $x^2$ end");
    expect(inline).toBeInstanceOf(DocumentFragment);
    if (inline instanceof DocumentFragment) {
      expect(inline.querySelector(".katex")).not.toBeNull();
      expect(inline.querySelector(".katex-display")).toBeNull();
      expect(inline.textContent).toContain("Price");
    }

    const display = renderSafeMarkdown("Value $$x^2$$ end");
    expect(display).toBeInstanceOf(DocumentFragment);
    if (display instanceof DocumentFragment) {
      expect(display.querySelector(".katex-display")).not.toBeNull();
    }
  });

  it("falls back to escaped source text instead of blanking the message when KaTeX throws RangeError", () => {
    // `\frac{` nested 5000 deep overflows KaTeX's parser stack; throwOnError
    // only converts ParseError, so without the renderer catch the callers'
    // catch returns "" for the whole message (verified red before the fix).
    const nested = "$" + "\\frac{".repeat(5000) + "x" + "}".repeat(5000) + "$";
    const html = renderTrustedMarkdown(`A ${nested} B`);
    expect(html).not.toBe("");
    expect(html).toContain("A ");
    expect(html).toMatch(/ B\s*$/);
    expect(html).toContain("\\frac{\\frac{");
    expect(html).not.toContain("katex-error");
  });

  it("renders an oversized formula as plain source text instead of invoking KaTeX", () => {
    const huge = "$" + "a".repeat(15_000) + "$";
    const html = renderTrustedMarkdown(huge);
    expect(html).not.toContain("katex");
    expect(html).toContain("a".repeat(100));
  });

  it("does not rescan a flood of escaped dollars quadratically", () => {
    const flood = "$" + "\\$".repeat(32_000) + " end";
    const started = Date.now();
    const html = renderTrustedMarkdown(flood);
    const elapsed = Date.now() - started;
    // Extension behaviour measured ≈6.2s here; the escape skip in start()
    // brings this to milliseconds. Generous bound for loaded CI runners.
    expect(elapsed).toBeLessThan(3000);
    expect(html).not.toContain("katex");
  });
});
