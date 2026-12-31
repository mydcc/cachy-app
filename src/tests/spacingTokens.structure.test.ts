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
 * BUG-1066. Padding, margin and gap come from the --space-* scale (ADR-0014).
 * Values off the scale stay as literals and are counted here; do not add to them.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(process.cwd(), "src");

// The values the written-out spacing had before it used these tokens.
const SPACE_TOKENS: Record<string, string> = {
  "--space-1": "0.25rem",
  "--space-2": "0.5rem",
  "--space-3": "0.75rem",
  "--space-4": "1rem",
  "--space-5": "1.25rem",
  "--space-6": "1.5rem",
  "--space-7": "1.75rem",
  "--space-8": "2rem",
};

// Values that have a token, so they are never written out.
const TOKENED = [
  "4px", // --space-1
  "0.25rem", // --space-1
  "8px", // --space-2
  "0.5rem", // --space-2
  "12px", // --space-3
  "0.75rem", // --space-3
  "16px", // --space-4
  "1rem", // --space-4
  "20px", // --space-5
  "1.25rem", // --space-5
  "24px", // --space-6
  "1.5rem", // --space-6
  "28px", // --space-7
  "1.75rem", // --space-7
  "32px", // --space-8
  "2rem", // --space-8
];

// Tokened values that stay written out, each for a reason.
const EXEMPT = [
  // Inside the 34px-high minimized window chip, so it must not scale.
  {
    file: "components/shared/windows/WindowFrame.svelte",
    declaration: "padding: 4px 10px;",
  },
];

const REST: Record<string, number> = {
  "-0.25rem": 1,
  "-1px": 4,
  "-6px": 1,
  "0.05rem": 1,
  "0.125rem": 2,
  "0.15rem": 10,
  "0.1875rem": 1,
  "0.1rem": 5,
  "0.2em": 1,
  "0.2rem": 5,
  "0.35rem": 17,
  "0.375rem": 5,
  "0.3em": 1,
  "0.3rem": 9,
  "0.45rem": 1,
  "0.4em": 1,
  "0.4rem": 13,
  "0.55rem": 1,
  "0.5em": 3,
  "0.625rem": 4,
  "0.65rem": 3,
  "0.6rem": 9,
  "0.85rem": 3,
  "0.875rem": 1,
  "0.8rem": 2,
  "0.9rem": 2,
  "1.1rem": 1,
  "1.5em": 2,
  "1.85rem": 1,
  "10px": 8,
  "1em": 2,
  "1px": 5,
  "2.5rem": 3,
  "2px": 11,
  "3px": 1,
  "40px": 1,
  "5px": 1,
  "5rem": 1,
  "6px": 14,
};
const CLASS_REST: Record<string, number> = {
  "mt-[-10px]": 1,
};

const DECL =
  /(?<![\w-])(?:scroll-)?(?:(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|(?:row-|column-)?gap)\s*:\s*([^;}"{]+)/g;
const UNIT = "(?:(?:px|rem|em|vmin|vmax|vh|vw|dvh|svh|ch|cm|mm|in|pt|pc)\\b|%)";
const LITERAL = new RegExp(`(?<![\\w.])-?\\d*\\.?\\d+${UNIT}`, "g");
const CLASS = new RegExp(
  `(?<![\\w-])-?(?:(?:scroll-)?[pm][xytrblse]?|gap(?:-[xy])?|space-[xy])-\\[[^\\]]*\\d${UNIT}[^\\]]*\\]`,
  "g",
);

// Drops the lines of top-level <script> blocks.
function withoutScripts(source: string): string {
  let inScript = false;
  return source
    .split("\n")
    .filter((line) => {
      if (!inScript && !line.startsWith("<script")) return true;
      inScript = !line.includes("</script>");
      return false;
    })
    .join("\n");
}

// Only .svelte and .css without <script>: console styles there cannot resolve
// var(). Spacing that a script sets (element.style, style: directives, built
// strings) is therefore not covered.
function styledSources(dir: string): { path: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return styledSources(path);
    if (!/\.(svelte|css)$/.test(entry.name) || entry.name.includes(".test."))
      return [];
    const text = withoutScripts(readFileSync(path, "utf-8"));
    return [{ path: relative(SRC, path), text }];
  });
}

function count(values: string[]): Record<string, number> {
  const found: Record<string, number> = {};
  for (const value of values) found[value] = (found[value] ?? 0) + 1;
  return found;
}

describe("BUG-1066 — spacing comes from tokens", () => {
  const files = styledSources(SRC);
  const sources = files.map(({ path, text }) =>
    EXEMPT.filter((e) => e.file === path).reduce(
      (rest, e) => rest.replace(e.declaration, ""),
      text,
    ),
  );

  it("has no stale exception", () => {
    for (const { file, declaration } of EXEMPT) {
      const found = files.find((f) => f.path === file)?.text ?? "";
      expect(found.split(declaration).length - 1, file).toBe(1);
    }
  });

  it("defines every space token exactly once", () => {
    const css = readFileSync(join(SRC, "themes.css"), "utf-8");
    const root = css.match(/:root,\s*\.theme-default\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

    for (const [token, value] of Object.entries(SPACE_TOKENS)) {
      const defined = [...css.matchAll(new RegExp(`${token}\\s*:\\s*([^;]+);`, "g"))];
      expect(defined.map((m) => m[1]), token).toEqual([value]);
      expect(root, token).toContain(`${token}: ${value};`);
    }
  });

  it("writes no tokened spacing, and no new untokened one", () => {
    const found = count(
      sources.flatMap((text) =>
        [...text.matchAll(DECL)].flatMap((decl) =>
          (decl[1].match(LITERAL) ?? []).map((v) => v.replace(/^\./, "0.")),
        ),
      ),
    );

    expect(Object.keys(found).filter((v) => TOKENED.includes(v))).toEqual([]);
    expect(found).toEqual(REST);
  });

  it("writes no new literal spacing in a class", () => {
    expect(count(sources.flatMap((text) => text.match(CLASS) ?? []))).toEqual(
      CLASS_REST,
    );
  });
});
