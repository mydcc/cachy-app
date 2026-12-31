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

/*
 * BUG-1066. Font sizes come from tokens. `--text-9px/10px/11px` are fixed: they
 * do not follow a window's font size, unlike `--text-xs` and its siblings.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { compile } from "tailwindcss";

const SRC = join(process.cwd(), "src");
const FIXED = [9, 10, 11];

// Literals that have a token, so they are never written out.
const TOKENED = [
  "9px", "10px", "11px", // --text-9px, --text-10px, --text-11px
  "0.7rem", "0.75rem", "0.875rem", "1rem", "1.125rem", "1.25rem", "1.5rem", // --type-*
];

// What has no token yet, with the number of uses. Do not add to these.
const CLASS_REST: Record<string, number> = {
  "0.6rem": 2,
  "0.65rem": 1,
  "0.7rem": 1,
  "0.75rem": 1,
  "6rem": 1,
  "8px": 1,
  "8rem": 1,
  "13px": 6,
};
const CSS_REST: Record<string, number> = {
  "0.55rem": 1,
  "0.5625rem": 1,
  "0.6rem": 2,
  "0.625rem": 2,
  "0.65rem": 6,
  "0.6875rem": 5,
  "0.72rem": 7,
  "0.78rem": 12,
  "0.8rem": 23,
  "0.8125rem": 5,
  "0.82rem": 2,
  "0.85rem": 22,
  "0.9rem": 10,
  "0.95rem": 5,
  "1.05rem": 1,
  "1.1rem": 5,
  "1.2rem": 1,
  "1.75rem": 1,
  "2rem": 1,
  "1.1em": 3,
  "8px": 1,
  "13px": 1,
  "85%": 1,
};

const CLASS_LITERAL = /(?<![\w-])text-\[([\d.]+(?:px|rem|em))\]/g;
const CSS_LITERAL = /(?<![\w-])font-size\s*:\s*([\d.]+(?:px|rem|em|%))/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(svelte|ts|css)$/.test(entry.name) && !entry.name.includes(".test.")
      ? [path]
      : [];
  });
}

function count(pattern: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const path of sourceFiles(SRC))
    for (const match of readFileSync(path, "utf-8").matchAll(pattern))
      found[match[1]] = (found[match[1]] ?? 0) + 1;
  return found;
}

describe("BUG-1066 — font sizes come from tokens", () => {
  it("sets the size and nothing else for the fixed steps", async () => {
    const theme =
      readFileSync(join(SRC, "app.css"), "utf-8").match(
        /@theme static \{[^}]*\}/,
      )?.[0] ?? "";
    const { build } = await compile(`${theme}\n@tailwind utilities;`);
    const css = build(FIXED.map((n) => `text-${n}px`));

    for (const n of FIXED) {
      const rule = css.match(new RegExp(`\\.text-${n}px \\{([^}]*)\\}`))?.[1];
      expect(rule?.trim()).toBe(`font-size: var(--text-${n}px);`);
      expect(css).toContain(`--text-${n}px: ${n}px;`);
    }
  });

  it("writes no font size in a class", () => {
    expect(count(CLASS_LITERAL)).toEqual(CLASS_REST);
  });

  it("writes no tokened font size in CSS, and no new untokened one", () => {
    const found = count(CSS_LITERAL);

    expect(Object.keys(found).filter((v) => TOKENED.includes(v))).toEqual([]);
    expect(found).toEqual(CSS_REST);
  });
});
