/*
 * BUG-1066 — a raw palette class ignores the theme, so none may be added.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PALETTE_CLASS =
  /(?<![\w-])(?:bg|text|border|ring|fill|stroke|from|to|via|outline|shadow|divide|decoration|accent|caret|placeholder)(?:-[trblxy])?-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?![\w-])/g;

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

  it("uses no raw palette class", () => {
    const src = join(process.cwd(), "src");
    const files = readdirSync(src, { recursive: true, encoding: "utf-8" }).filter(
      (file) => /\.(svelte|ts|css)$/.test(file) && !/\.test\.ts$/.test(file),
    );
    expect(files.length).toBeGreaterThan(500);

    const found = files.flatMap((file) =>
      (code(readFileSync(join(src, file), "utf-8")).match(PALETTE_CLASS) ?? []).map(
        (cls) => `${file}: ${cls}`,
      ),
    );

    expect(found).toEqual([]);
  });
});
