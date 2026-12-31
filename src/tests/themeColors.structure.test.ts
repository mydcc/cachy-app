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
