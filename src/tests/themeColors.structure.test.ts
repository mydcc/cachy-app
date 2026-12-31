/*
 * BUG-1066 — a raw palette class ignores the theme, so none may be added.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PALETTE_CLASS =
  /(?<![\w-])(?:bg|text|border|ring|fill|stroke|from|to|via|outline|shadow|divide|decoration|accent|caret|placeholder)(?:-[trblxy])?-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?![\w-])/g;

const BLACK_OR_WHITE_CLASS =
  /(?<![\w-])(?:bg|text|border|ring|fill|stroke|from|to|via|outline|shadow|divide|decoration|accent|caret|placeholder)(?:-[trblxy])?-(?:white|black)(?![\w-])/g;

// Every such variable is declared in `:root`, so the literal never applies and
// only hides a misspelt name.
const LITERAL_FALLBACK = /var\(--[\w-]+,\s*(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([^()]*\))\)/g;

/** Comments may name a palette colour; only code is checked. */
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<=^|\s)\/\/.*$/gm, "");

describe("BUG-1066 — colour classes", () => {
  it("recognises a palette class", () => {
    const sample = 'class="group-hover:bg-emerald-500/10 text-red-400" class:border-green-900={x}';

    expect(sample.match(PALETTE_CLASS)).toEqual([
      "bg-emerald-500",
      "text-red-400",
      "border-green-900",
    ]);
  });

  it("recognises black, white and a literal fallback", () => {
    expect('hover:bg-black/80 text-white'.match(BLACK_OR_WHITE_CLASS)).toEqual([
      "bg-black",
      "text-white",
    ]);
    expect("var(--a, #fff) var(--b, rgba(0, 0, 0, 0.2)) var(--c, var(--d))".match(LITERAL_FALLBACK)).toEqual([
      "var(--a, #fff)",
      "var(--b, rgba(0, 0, 0, 0.2))",
    ]);
  });

  // The later declaration silently wins and repaints every earlier user.
  it("declares each variable once per rule in themes.css", () => {
    const css = code(readFileSync(join(process.cwd(), "src", "themes.css"), "utf-8"));
    const twice = [...css.matchAll(/\{([^{}]*)\}/g)].flatMap(([, body]) => {
      const names = [...body.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)].map(([, name]) => name);
      return names.filter((name, index) => names.indexOf(name) !== index);
    });

    expect(twice).toEqual([]);
  });

  it.each([
    ["raw palette class", PALETTE_CLASS],
    ["black or white class", BLACK_OR_WHITE_CLASS],
    ["literal fallback behind a theme variable", LITERAL_FALLBACK],
  ])("uses no %s", (_name, pattern) => {
    const src = join(process.cwd(), "src");
    const files = readdirSync(src, { recursive: true, encoding: "utf-8" }).filter(
      (file) => /\.(svelte|ts|css)$/.test(file) && !/\.test\.ts$/.test(file),
    );
    expect(files.length).toBeGreaterThan(500);

    const found = files.flatMap((file) =>
      (code(readFileSync(join(src, file), "utf-8")).match(pattern) ?? []).map(
        (hit) => `${file}: ${hit}`,
      ),
    );

    expect(found).toEqual([]);
  });
});

// An undeclared variable drops the whole declaration without any error.
describe("BUG-1066 — theme variables", () => {
  // Declared by Tailwind's default theme, not in this repository.
  const BUILT_IN = new Set(["--font-mono"]);
  const DECLARED = /(?<![\w-])(--[\w-]+)\s*:(?!:)|style:(--[\w-]+)|setProperty\(\s*["'`](--[\w-]+)/g;
  const USED =
    /(?:var\(\s*|(?:getVar|readCssColor|resolveColor|getComputedColor|getPropertyValue)\(\s*["'`])(--[\w-]+)(?![\w${-])/g;

  it("recognises a declaration and a use", () => {
    const sample = '--a: 1; style:--b={x} setProperty("--c", y) var(--d) readCssColor("--e") var(--f-${g})';

    expect([...sample.matchAll(DECLARED)].map((m) => m[1] ?? m[2] ?? m[3])).toEqual(["--a", "--b", "--c"]);
    expect([...sample.matchAll(USED)].map((m) => m[1])).toEqual(["--d", "--e"]);
  });

  it("reads no variable that is declared nowhere", () => {
    const src = join(process.cwd(), "src");
    const sources = readdirSync(src, { recursive: true, encoding: "utf-8" })
      .filter((file) => /\.(svelte|ts|css|html)$/.test(file) && !/\.test\.ts$/.test(file))
      .map((file) => [file, code(readFileSync(join(src, file), "utf-8"))] as const);
    expect(sources.length).toBeGreaterThan(500);

    const declared = new Set(
      sources.flatMap(([, text]) => [...text.matchAll(DECLARED)].map((m) => m[1] ?? m[2] ?? m[3])),
    );
    const missing = sources.flatMap(([file, text]) =>
      [...text.matchAll(USED)]
        .map((m) => m[1])
        .filter((name) => !declared.has(name) && !BUILT_IN.has(name))
        .map((name) => `${file}: ${name}`),
    );

    expect(missing).toEqual([]);
  });
});

// A literal colour in a style cannot follow the theme.
describe("BUG-1066 — literal colours in styles", () => {
  const LITERAL =
    /(?<![\w&{-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgb|hsl)a?\(\s*[\d.]|\b(?:oklch|oklab|lab|lch)\(\s*[\d.]|(?<![\w.$-])(?:white|black|red|green|blue|yellow|orange|purple|pink|gray|grey)(?![\w.:(-])/i;
  // <style> blocks, style attributes, style: directives and arbitrary-value classes.
  const STYLE =
    /<style[^>]*>([\s\S]*?)<\/style>|\bstyle="([^"]*)"|\bstyle='([^']*)'|\bstyle:[\w-]+(?:\|important)?=(\{[^}]*\}|"[^"]*"|'[^']*')|(?<![\w-])[a-z-]+-\[((?:#|rgba?\(|hsla?\()[^\]]*)\]/g;
  const styles = (file: string, text: string) =>
    file.endsWith(".css") ? [text] : [...text.matchAll(STYLE)].map((m) => m.slice(1).find((g) => g !== undefined) ?? "");
  const literals = (file: string, text: string) =>
    styles(file, text)
      .flatMap((block) => block.split(/[;{}]/))
      .map((part) => part.replace(/white-space|font-family[^,]*/g, "").trim())
      .filter((part) => LITERAL.test(part));

  it("recognises a literal and leaves tokens alone", () => {
    const flagged = [
      "<style>a { color: #FFF; }</style>",
      "<style>a { box-shadow: 0 0 1px rgba(0,0,0,.1); }</style>",
      "<style>a { background: Red; }</style>",
      '<p style="color: white"></p>',
      '<p style:color="#fff"></p>',
      "<p style:background={on ? 'red' : 'var(--shade)'}></p>",
      '<p class="bg-[#fff]"></p>',
    ];
    const clean =
      '<style>d { white-space: nowrap; font-family: "Red Hat Display"; color: var(--on-shade); border-color: var(--green-500); }</style>';

    expect(flagged.filter((sample) => literals("x.svelte", sample).length !== 1)).toEqual([]);
    expect(literals("x.svelte", clean)).toEqual([]);
  });

  it("writes no literal colour into a style", () => {
    const src = join(process.cwd(), "src");
    const files = readdirSync(src, { recursive: true, encoding: "utf-8" }).filter(
      (file) => /\.(svelte|css)$/.test(file) && file !== "themes.css",
    );
    expect(files.length).toBeGreaterThan(100);

    expect(
      files.flatMap((file) =>
        literals(file, code(readFileSync(join(src, file), "utf-8"))).map((part) => `${file}: ${part}`),
      ),
    ).toEqual([]);
  });
});
