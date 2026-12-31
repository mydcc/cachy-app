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
 * BUG-1066. Corner radii and recurring sizes come from tokens. One-off layout
 * measures stay as literals and are counted here, so a new one is a decision.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { compile } from "tailwindcss";

const SRC = join(process.cwd(), "src");

const SIZE_TOKENS: Record<string, string> = {
  "--scrollbar-size": "6px",
  "--scrollbar-size-thin": "4px",
  "--dot-size": "8px",
  "--dialog-min-width": "300px",
  "--list-max-height": "500px",
  "--chart-min-height": "200px",
  "--chart-min-height-tall": "250px",
  "--library-nav-min-width": "200px",
  "--library-nav-max-height": "35vh",
};

// Every class that reads a size token, and the declaration it has to produce.
const SIZE_CLASSES: Record<string, string> = {
  "@md:min-w-[var(--library-nav-min-width)]":
    "min-width: var(--library-nav-min-width)",
  "max-h-[var(--library-nav-max-height)]":
    "max-height: var(--library-nav-max-height)",
  "max-h-[var(--list-max-height)]": "max-height: var(--list-max-height)",
  "min-h-[var(--chart-min-height-tall)]":
    "min-height: var(--chart-min-height-tall)",
  "min-h-[var(--chart-min-height)]": "min-height: var(--chart-min-height)",
  "min-w-[var(--dialog-min-width)]": "min-width: var(--dialog-min-width)",
};

// The values the written-out radii had before they used these tokens.
const RADIUS_TOKENS: Record<string, string> = {
  "--radius-sm": "0.25rem",
  "--radius-md": "0.375rem",
  "--radius-lg": "0.5rem",
  "--radius-xl": "0.75rem",
  "--radius-full": "9999px",
};

// Radii that have a token, so they are never written out.
const TOKENED_RADII = [
  "0.25rem", // --radius-sm
  "4px", // --radius-sm
  "0.375rem", // --radius-md
  "6px", // --radius-md
  "0.5rem", // --radius-lg
  "8px", // --radius-lg
  "0.75rem", // --radius-xl
  "12px", // --radius-xl
  "9999px", // --radius-full
  "999px", // --radius-full
];

// What has no token, with the number of uses. Do not add to these.
const RADIUS_REST: Record<string, number> = {
  "0": 3,
  "0 0 0 var(--radius-xl)": 1,
  "0 0 var(--radius-xl) 0": 1,
  "0 0 var(--radius-xl) var(--radius-xl)": 2,
  "0 3px 3px 0": 1,
  "0 var(--radius-sm) var(--radius-sm) 0": 1,
  "0 var(--radius-xl) 0 0": 1,
  "0 var(--radius-xl) var(--radius-xl) 0": 1,
  "0.3rem": 1,
  "0.4rem": 2,
  "10px": 4,
  "18px": 1,
  "1px": 1,
  "20px": 2,
  "2px": 8,
  "3px": 8,
  "3px 0 0 3px": 1,
  "50%": 6,
  "var(--radius-xl) 0 0 0": 1,
  "var(--radius-xl) 0 0 var(--radius-xl)": 1,
  "var(--radius-xl) var(--radius-xl) 0 0": 1,
};
const CLASS_SIZE_REST: Record<string, number> = {
  "h-[12px]": 4,
  "h-[250px]": 14,
  "h-[28px]": 1,
  "h-[300px]": 1,
  "h-[56px]": 1,
  "max-h-[260px]": 1,
  "max-h-[300px]": 2,
  "max-h-[60vh]": 2,
  "max-h-[80vh]": 2,
  "max-h-[85vh]": 1,
  "max-h-[90vh]": 2,
  "max-w-[10rem]": 2,
  "max-w-[120px]": 2,
  "max-w-[140px]": 2,
  "max-w-[26rem]": 1,
  "max-w-[380px]": 1,
  "max-w-[520px]": 2,
  "max-w-[52rem]": 2,
  "max-w-[8rem]": 1,
  "min-h-[160px]": 1,
  "min-h-[90px]": 1,
  "min-w-[10rem]": 1,
  "min-w-[150px]": 1,
  "min-w-[200px]": 1,
  "min-w-[320px]": 2,
  "min-w-[50px]": 1,
  "min-w-[560px]": 1,
  "min-w-[60px]": 1,
  "min-w-[70px]": 1,
  "min-w-[80px]": 2,
  "w-[100px]": 2,
  "w-[22rem]": 2,
  "w-[24px]": 2,
  "w-[260px]": 1,
  "w-[320px]": 1,
  "w-[36px]": 2,
  "w-[3px]": 1,
  "w-[90vw]": 1,
};
const CSS_SIZE_REST: Record<string, number> = {
  "height: 0.25rem": 3,
  "height: 0.375rem": 1,
  "height: 0.382rem": 1,
  "height: 0.45rem": 1,
  "height: 0.5rem": 1,
  "height: 0.75rem": 2,
  "height: 0.875rem": 1,
  "height: 0.9rem": 1,
  "height: 1.15rem": 1,
  "height: 1.25rem": 1,
  "height: 1.4rem": 1,
  "height: 1.5px": 1,
  "height: 1.5rem": 4,
  "height: 1.75rem": 1,
  "height: 100px": 2,
  "height: 10px": 4,
  "height: 12px": 3,
  "height: 12rem": 1,
  "height: 150px": 1,
  "height: 16px": 3,
  "height: 18px": 3,
  "height: 1px": 6,
  "height: 1rem": 1,
  "height: 20px": 4,
  "height: 24px": 2,
  "height: 28px": 1,
  "height: 30px": 1,
  "height: 34px": 1,
  "height: 36px": 1,
  "height: 4px": 3,
  "height: 6px": 4,
  "height: 70px": 1,
  "height: 80px": 1,
  "height: 8px": 4,
  "max-height: 18rem": 1,
  "max-height: 26rem": 1,
  "max-height: 6.5rem": 1,
  "max-height: 8rem": 1,
  "max-width: 14rem": 3,
  "max-width: 17rem": 1,
  "max-width: 200px": 1,
  "max-width: 300px": 2,
  "max-width: 400px": 2,
  "max-width: 8rem": 1,
  "min-height: 2.25rem": 2,
  "min-height: 28px": 1,
  "min-height: 32px": 1,
  "min-height: 4.5rem": 1,
  "min-height: 80px": 1,
  "min-height: 8rem": 1,
  "min-width: 1.1rem": 1,
  "min-width: 16px": 1,
  "min-width: 180px": 1,
  "min-width: 2.25rem": 1,
  "min-width: 20px": 1,
  "min-width: 2rem": 1,
  "min-width: 300px": 1,
  "min-width: 32px": 1,
  "min-width: 35px": 1,
  "min-width: 60px": 1,
  "min-width: 8rem": 1,
  "min-width: 9rem": 1,
  "width: 0.375rem": 1,
  "width: 0.382rem": 1,
  "width: 0.45rem": 1,
  "width: 0.75rem": 2,
  "width: 0.875rem": 1,
  "width: 0.9rem": 1,
  "width: 1.15rem": 1,
  "width: 1.4rem": 1,
  "width: 1.5rem": 3,
  "width: 1.75rem": 1,
  "width: 10px": 3,
  "width: 12px": 3,
  "width: 18px": 1,
  "width: 1px": 8,
  "width: 1rem": 1,
  "width: 2.25rem": 1,
  "width: 2.5rem": 1,
  "width: 20px": 5,
  "width: 210px": 1,
  "width: 240px": 1,
  "width: 24px": 1,
  "width: 30px": 1,
  "width: 36px": 2,
  "width: 3px": 1,
  "width: 4px": 3,
  "width: 6px": 3,
  "width: 8px": 4,
  "width: 9rem": 1,
};

const RADIUS_DECL =
  /(?<![\w-])border(?:-(?:top|bottom|start|end)(?:-(?:left|right|start|end))?)?-radius\s*:\s*([^;}"\n]+)/g;
const RADIUS_CLASS = /(?<![\w-])(rounded(?:-[a-z]{1,2})?-\[\d[^\]]*\])/g;
const TOKEN_CLASS = new RegExp(
  `(?<![\\w:@-])((?:@?[a-z0-9]+:)*[a-z-]+-\\[var\\((?:${Object.keys(SIZE_TOKENS).join("|")})\\)\\])`,
  "g",
);
const CLASS_SIZE =
  /(?<![\w-])((?:min-|max-)?(?:w|h)|size)-\[(\d[\d.]*(?:px|rem|em|vh|vw))\]/g;
const CSS_SIZE =
  /(?<![\w-])((?:min-|max-)?(?:width|height))\s*:\s*(\d[\d.]*(?:px|rem|em))\s*(?=[;}"!])/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(svelte|ts|css)$/.test(entry.name) && !entry.name.includes(".test.")
      ? [path]
      : [];
  });
}

function count(
  pattern: RegExp,
  key: (match: RegExpMatchArray) => string | null,
): Record<string, number> {
  const found: Record<string, number> = {};
  for (const path of sourceFiles(SRC))
    for (const match of readFileSync(path, "utf-8").matchAll(pattern)) {
      const name = key(match);
      if (name) found[name] = (found[name] ?? 0) + 1;
    }
  return found;
}

// A radius counts as a literal when a number is left outside var().
function literalRadius(match: RegExpMatchArray): string | null {
  const value = match[1].replace("!important", "").trim();
  return /\d/.test(value.replace(/var\([^()]*\)/g, "")) ? value : null;
}

describe("BUG-1066 — radii and recurring sizes come from tokens", () => {
  it("defines every size and radius token exactly once", () => {
    const css = readFileSync(join(SRC, "themes.css"), "utf-8");

    for (const [token, value] of Object.entries({ ...SIZE_TOKENS, ...RADIUS_TOKENS })) {
      const defined = [...css.matchAll(new RegExp(`${token}\\s*:\\s*([^;]+);`, "g"))];
      expect(defined.map((m) => m[1]), token).toEqual([value]);
    }
  });

  it("writes no tokened radius, and no new untokened one", () => {
    const found = count(RADIUS_DECL, literalRadius);
    const parts = Object.keys(found).flatMap((value) => value.split(/\s+/));

    expect(parts.filter((part) => TOKENED_RADII.includes(part))).toEqual([]);
    expect(found).toEqual(RADIUS_REST);
  });

  it("writes no literal radius in a class", () => {
    expect(count(RADIUS_CLASS, (m) => m[1])).toEqual({});
  });

  it("turns every size token class into the declaration it means", async () => {
    const used = Object.keys(count(TOKEN_CLASS, (m) => m[1]));
    expect(used.sort()).toEqual(Object.keys(SIZE_CLASSES).sort());

    const { build } = await compile(
      "@theme { --container-md: 28rem; } @tailwind utilities;",
    );
    const css = build(used);

    for (const [name, declaration] of Object.entries(SIZE_CLASSES)) {
      const rule = `.${name.replace(/[^\w-]/g, "\\$&")} {`;
      const start = css.indexOf(rule);
      expect(start, name).toBeGreaterThanOrEqual(0);
      const body = css.slice(start + rule.length, css.indexOf("}", start));
      expect(body.trim(), name).toBe(`${declaration};`);
    }
  });

  it("writes no new literal size in a class", () => {
    expect(count(CLASS_SIZE, (m) => `${m[1]}-[${m[2]}]`)).toEqual(CLASS_SIZE_REST);
  });

  it("writes no new literal size in CSS", () => {
    expect(count(CSS_SIZE, (m) => `${m[1]}: ${m[2]}`)).toEqual(CSS_SIZE_REST);
  });
});
