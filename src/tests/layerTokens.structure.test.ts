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
 * BUG-1066, ADR-0006. A z-index of 100 or more competes with other parts of the
 * app, so it comes from a --z-* token. Smaller values order things inside one
 * component and stay where they are.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(process.cwd(), "src");
const GLOBAL_FROM = 100;

// Literals that are not shared with anything else. A new one needs a token.
const ONE_OFF = [
  "components/shared/charts/CalendarHeatmap.svelte 9999", // hover tooltip
  "components/shared/windows/WindowFrame.svelte 100", // resize grip, inside the frame
  "components/shared/windows/WindowFrame.svelte 1000", // settings popup, inside the frame
  "lib/windows/WindowBase.svelte.ts 100", // default before the manager assigns one
  "routes/+layout.svelte 200", // fire overlay, window layer
  "routes/+layout.svelte 20000", // fire overlay, modal layer
  "routes/+layout.svelte 9999", // window-controls title bar
].sort();

// CSS, inline styles, style directives, props and fields; quoted keys and
// setProperty; then Tailwind classes.
const LITERALS = [
  /(?:z-index\s*:|\bzIndex(?:\s*:\s*number)?\s*[:=]|style:z-index\s*=)\s*[{"']?\s*(?:\$state\()?\s*(\d[\d_]*)/g,
  /\bz-?[iI]ndex["']\s*(?:\]\s*=|[,:])\s*["']?\s*(\d[\d_]*)/g,
  /(?<![\w.-])z-\[?(\d[\d_]*)\]?(?![\w-])/g,
];

function literals(source: string): number[] {
  return LITERALS.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((m) => Number(m[1].replace(/_/g, ""))),
  );
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(svelte|ts|css)$/.test(entry.name) && !entry.name.includes(".test.")
      ? [path]
      : [];
  });
}

describe("BUG-1066 — global layers come from --z-* tokens", () => {
  it("recognises every way a z-index is written", () => {
    expect(literals("z-index: 9999;")).toEqual([9999]);
    expect(literals("<X zIndex={200} />")).toEqual([200]);
    expect(literals('style:z-index="300"')).toEqual([300]);
    expect(literals("zIndex: number = $state(100);")).toEqual([100]);
    expect(literals("zIndex = $state(100);")).toEqual([100]);
    expect(literals('class="z-[100] z-500 !z-[1_000]"')).toEqual([100, 500, 1000]);
    expect(literals("el.style.setProperty('z-index', '400')")).toEqual([400]);
    expect(literals("style['zIndex'] = '600'; ({ \"z-index\": 700 })")).toEqual([
      600, 700,
    ]);
    expect(literals("z-index: var(--z-toast); z-[var(--z-popover)]")).toEqual([]);
  });

  it("writes no global z-index as a literal", () => {
    const found = sourceFiles(SRC).flatMap((path) =>
      literals(readFileSync(path, "utf-8"))
        .filter((value) => value >= GLOBAL_FROM)
        .map((value) => `${relative(SRC, path)} ${value}`),
    );

    expect(found.sort()).toEqual(ONE_OFF);
  });

  // Exactly one definition each, so no theme can quietly move a layer.
  it("keeps the values the literals had", () => {
    const css = readFileSync(join(SRC, "themes.css"), "utf-8");
    const defined = (token: string) =>
      [...css.matchAll(new RegExp(`${token}\\s*:\\s*([^;]+);`, "g"))].map(
        (m) => m[1],
      );

    expect(defined("--z-anchored")).toEqual(["100"]);
    expect(defined("--z-popover")).toEqual(["10000"]);
  });

  // A local --z-* would hide a literal behind var().
  it("defines --z-* tokens in themes.css only", () => {
    const elsewhere = sourceFiles(SRC)
      .filter((path) => relative(SRC, path) !== "themes.css")
      .filter((path) =>
        /(?<![\w(-])--z-[\w-]+["']?\s*[:,]\s*["']?\d/.test(
          readFileSync(path, "utf-8"),
        ),
      )
      .map((path) => relative(SRC, path));

    expect(elsewhere).toEqual([]);
  });
});
