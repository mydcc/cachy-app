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
 * BUG-1066. A colour written in a script, a shader or markup does not follow the
 * theme. Every file that writes one in a form below is listed with the number of
 * uses and the reason. Style blocks and class names are covered by
 * themeColors.structure.test.ts, except in themes.css, which neither test reads.
 *
 * Not seen: a colour name in a ternary, a list, a return, a gradient or a var()
 * fallback, a colour as a decimal or eight-digit number or put together from
 * variables, and one literal swapped for another, which keeps the count.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { CSS_COLOUR_NAMES } from "./cssColourNames";

const SRC = join(process.cwd(), "src");

const FALLBACK = "used only where the theme variable does not resolve";
const CONSOLE = "browser console style, which cannot read CSS variables";
const ENGINE = "fallbacks for the theme colours, and fixed tints of the 3D scene";
const ART = "3D art, the same in every theme";
const ZERO_SUMS = "theme fallbacks, fixed tints, and black start values of shader sums";
const ALLOWED: Record<string, [uses: number, reason: string]> = {
  "actions/burn.ts": [2, "sentinel the fire shader ignores, and the colour for an unknown mode"],
  "assets/favicon.svg": [17, "brand mark, the same in every theme"],
  "app.html": [30, "theme backgrounds painted before any stylesheet loads, and the browser theme colour"],
  "components/shared/AmbientTopline.svelte": [2, "transparent clear colour, and the white core of the line"],
  "components/shared/CandlestickChart.svelte": [6, FALLBACK],
  "components/shared/FXOverlay.svelte": [4, "white scene lights and material base, and one view direction, not a colour"],
  "components/shared/FireOverlay.svelte": [1, "transparent clear colour of a canvas"],
  "components/shared/FireShader.ts": [5, "white highlights, a black start value, and the fixed orange and yellow of the classic fire"],
  "components/shared/IndicatorLessonChart.svelte": [33, FALLBACK],
  "components/shared/JournalContent.svelte": [5, FALLBACK],
  "components/shared/ThreeBackground.svelte": [5, FALLBACK],
  "components/shared/backgrounds/TradeFlowBackground.svelte": [8, FALLBACK],
  "components/shared/backgrounds/engines/BlockEngine.ts": [10, ENGINE],
  "components/shared/backgrounds/engines/CityEngine.ts": [5, "theme fallbacks, and the light direction of the shader"],
  "components/shared/backgrounds/engines/EqualizerEngine.ts": [6, "theme fallbacks, and the black start value of a shader sum"],
  "components/shared/backgrounds/engines/GalaxyFlowEngine.ts": [5, ENGINE],
  "components/shared/backgrounds/engines/RaindropsEngine.ts": [7, ZERO_SUMS],
  "components/shared/backgrounds/engines/SonarEngine.ts": [6, ENGINE],
  "components/shared/backgrounds/engines/StarDustEngine.ts": [1, "start value, replaced by the theme colour"],
  "components/shared/backgrounds/shaders/noise.ts": [10, "coordinates of the noise function, not colours"],
  "components/shared/backgrounds/tradeFlow.worker.ts": [12, "start values of the scene colours, black where the theme background is not a plain colour, and fixed scene lights"],
  "lib/chart/chartColors.ts": [11, "theme fallbacks, and the colours of a price line whose caller passes none"],
  "lib/chart/chartJsTheme.ts": [8, FALLBACK],
  "lib/pets/DuckAccessories.ts": [7, ART],
  "lib/pets/DuckLogic.ts": [3, ART],
  "lib/physics/StressLogic.ts": [2, ART],
  "lib/themeBackgrounds.ts": [29, "theme backgrounds for code that needs the value in script"],
  "lib/themeColors.ts": [6, FALLBACK],
  "routes/+layout.svelte": [11, CONSOLE],
  "services/candlestickPatterns.ts": [139, "pattern data, mapped to theme tokens when drawn"],
  "services/chartPatterns.helpers.ts": [14, FALLBACK],
  "services/logger.ts": [10, CONSOLE],
  "stores/fireStore.svelte.ts": [1, "default when the caller passes no colour"],
  "stores/settings/settingsTypes.ts": [3, "defaults of colours the user can change"],
  "utils/colors.ts": [3, "result for server rendering and unreadable input"],
};

const LITERALS: RegExp[] = [
  // hex, but not an HTML entity such as &#039;
  /(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g,
  // colour functions with a written-out channel
  /(?<![\w-])(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\(\s*[-\d.]/gi,
  /(?<![\w-])color\(\s*(?:srgb|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz)/gi,
  // six-digit numbers as three.js takes them
  /\b0x[0-9a-fA-F]{6}\b/gi,
  // vectors written out in shaders
  /\bvec[34]\(\s*-?\d[\d.]*(?:\s*,\s*-?\d[\d.]*)*\s*\)/g,
  // colour names assigned to a colour
  new RegExp(
    `(?:fillStyle|strokeStyle|shadowColor|[cC]olou?r\\w*|background|\\bfill|\\bstroke)["']?\\s*(?:[:=]|\\?\\?|\\|\\|)\\s*["'\`](?:${CSS_COLOUR_NAMES})["'\`]`,
    "gi",
  ),
  // colour names passed as a colour
  new RegExp(
    `(?:addColorStop|Colou?r|\\.set)\\(\\s*(?:[\\d.]+,\\s*)?["'\`](?:${CSS_COLOUR_NAMES})["'\`]`,
    "gi",
  ),
  // colour names in a CSS declaration inside a string or an attribute
  new RegExp(
    `(?<![\\w-])(?:color|background(?:-color)?|border(?:-[a-z]+)?|outline|fill|stroke)\\s*:\\s*(?:[\\w.]+\\s+)*(?:${CSS_COLOUR_NAMES})(?![\\w(-])`,
    "gi",
  ),
  new RegExp(
    `setAttribute\\(\\s*["'](?:fill|stroke|color)["']\\s*,\\s*["'](?:${CSS_COLOUR_NAMES})["']`,
    "gi",
  ),
];

// A comment may name a colour. A slash-star counts as one only after space or
// punctuation, so that "image/*" in a string hides nothing.
const COMMENTS =
  /(?<=^|[\s{};(,])\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<=^|\s)\/\/.*$/gm;

function uses(source: string): number {
  const code = source.replace(COMMENTS, "");
  return LITERALS.reduce((n, pattern) => n + (code.match(pattern)?.length ?? 0), 0);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === join(SRC, "tests") ? [] : sourceFiles(path);
    return entry.isFile() && /(?<!\.d)\.(svelte|ts|js|html|svg)$/.test(entry.name) && !entry.name.includes(".test.")
      ? [path]
      : [];
  });
}

describe("BUG-1066 — colours written outside the stylesheets", () => {
  it("keeps a colour that follows a slash-star inside a string", () => {
    expect(uses('<input accept="image/*" />\n<p fill="#ff8800" />\n<style>/* x */</style>')).toBe(1);
  });

  it("lists every file that writes one, with the number of uses", () => {
    const found = Object.fromEntries(
      sourceFiles(SRC)
        .map((path) => [relative(SRC, path).split(sep).join("/"), uses(readFileSync(path, "utf-8"))] as const)
        .filter(([, n]) => n > 0),
    );
    const allowed = Object.fromEntries(
      Object.entries(ALLOWED).map(([file, [n]]) => [file, n]),
    );

    expect(found).toEqual(allowed);
  });

  it.each([
    'const a = "#ff8800";',
    "ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';",
    'ctx.fillStyle = "RGB(0, 0, 0)";',
    'const a = "oklch(0.7 0.1 200)";',
    'const a = "color(display-p3 1 0 0)";',
    "new THREE.Color(0x00ff88)",
    "baseColor = vec4(1.0, 0.53, 0.0, 1.0).rgb;",
    'ctx.strokeStyle = "white";',
    'ctx.strokeStyle = "Crimson";',
    'const c = colour.color ?? "red";',
    'gradient.addColorStop(0, "black");',
    '<path fill="white" />',
    "new THREE.Color(0XFF8800)",
    'const colour = "red";',
    '<p style="color: red">',
    'el.style.cssText = "border: 1px solid red";',
    'node.setAttribute("fill", "red");',
    'ctx.fillStyle =\n  "red";',
    "gl = vec4(\n  -0.5, 0.36,\n  -0.57, 0.02);",
  ])("sees the colour in %s", (line) => {
    expect(uses(line)).toBe(1);
  });

  it.each([
    'html.replace(/\'/g, "&#039;")',
    "// the old colour was #ff8800",
    'ctx.fillStyle = "transparent";',
    "const fill = `rgba(${r}, ${g}, ${b}, 0.4)`;",
    "gl_FragColor = vec4(color, alpha);",
    "const price = color(d.value);",
    "const offsetBasis = 0x811c9dc5;",
    "{#each rows as row}",
    "const x = 1; // was #ff8800",
    "const x = 1; /* was #ff8800 */",
    "/*\n   was #ff8800\n*/",
    "<!--\n  was #ff8800\n-->",
  ])("leaves %s alone", (line) => {
    expect(uses(line)).toBe(0);
  });
});
