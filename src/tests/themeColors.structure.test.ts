/*
 * BUG-1066 — a raw palette class ignores the theme, so none may be added.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHART_TOKENS } from "../lib/chart/chartColors";

const PALETTE_CLASS =
  /(?<![\w-])(?:bg|text|border|ring|fill|stroke|from|to|via|outline|shadow|divide|decoration|accent|caret|placeholder)(?:-[trblxy])?-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?![\w-])/g;

const BLACK_OR_WHITE_CLASS =
  /(?<![\w-])(?:bg|text|border|ring|fill|stroke|from|to|via|outline|shadow|divide|decoration|accent|caret|placeholder)(?:-[trblxy])?-(?:white|black)(?![\w-])/g;

// Every such variable is declared in `:root`, so the literal never applies and
// only hides a misspelt name.
const LITERAL_FALLBACK = /var\(--[\w-]+,\s*(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([^()]*\))\)/g;

const NAMED =
  "aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgray|darkgreen|darkgrey|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|darkslateblue|darkslategray|darkslategrey|darkturquoise|darkviolet|deeppink|deepskyblue|dimgray|dimgrey|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gray|green|greenyellow|grey|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|lightgoldenrodyellow|lightgray|lightgreen|lightgrey|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategray|lightslategrey|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategray|slategrey|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen";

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
  const LITERAL = new RegExp(
    String.raw`(?<![\w&{-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])` +
      String.raw`|(?<![\w-])(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\(\s*-?[\d.]` +
      String.raw`|(?<![\w-])color\(` +
      String.raw`|(?<![\w.$-])(?:${NAMED})(?![\w.(-])`,
    "i",
  );
  const STRING = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g;

  // Comments only: a "/*" or "//" inside a string must not swallow code.
  const uncommented = (text: string) =>
    text.replace(
      new RegExp(String.raw`(${STRING.source})|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<=^|[\s{;])\/\/.*$`, "gm"),
      (_, string?: string) => string ?? "",
    );

  // The expression between the brace at `start` and its partner.
  const braced = (text: string, start: number) => {
    let depth = 0;
    let quote = "";
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = "";
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) return text.slice(start + 1, i);
    }
    return text.slice(start + 1);
  };

  // Values of `a: b` declarations; selectors and font names are not colours.
  const declared = (css: string) =>
    css
      .split(/([;{}])/)
      .flatMap((part, i, parts) => (i % 2 || parts[i + 1] === "{" ? [] : [part.trim()]))
      .filter((part) => !/^font(-family)?\s*:/i.test(part))
      .map((part) => part.slice(part.indexOf(":") + 1));

  const styles = (file: string, text: string) => {
    const sheet = (css: string) => declared(css.replace(STRING, ""));
    if (file.endsWith(".css")) return sheet(text);

    const found = [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].flatMap((m) => sheet(m[1]));
    for (const m of text.matchAll(/(?<![\w-])style(?::[\w-]+(?:\|important)?)?=(?=["'{])/g)) {
      const at = m.index + m[0].length;
      if (text[at] === "{") {
        // Only strings can hold a colour here; identifiers are not literals.
        found.push(...(braced(text, at).match(STRING) ?? []).flatMap((v) => declared(v.slice(1, -1))));
      } else {
        const end = text.indexOf(text[at], at + 1);
        found.push(...declared(text.slice(at + 1, end)));
      }
    }
    // Tailwind arbitrary values (`bg-[...]`) and properties (`[color:...]`).
    for (const m of text.matchAll(/-\[([^\]\s]+)\]|(?<![\w-])\[[a-z-]+:([^\]\s]+)\]/g)) {
      found.push((m[1] ?? m[2]).replace(/_/g, " "));
    }
    return found;
  };
  const literals = (file: string, text: string) =>
    styles(file, uncommented(text))
      .map((value) => value.replace(/url\([^)]*\)/g, "").trim())
      .filter((value) => LITERAL.test(value));

  it("recognises a literal in every style syntax", () => {
    const flagged = [
      "<style>a { color: #FFF; }</style>",
      "<style>a { box-shadow: 0 0 1px rgba(0,0,0,.1); }</style>",
      "<style>a { background: Red; }</style>",
      "<style>a { color: teal }</style>",
      "<style>a { color: color(display-p3 1 0 0); }</style>",
      "<style>a { color: hwb(120 40% 40%); }</style>",
      '<p style="color: white"></p>',
      '<p style:color="#fff"></p>',
      "<p style:background={on ? 'red' : 'var(--shade)'}></p>",
      "<p style:background={`linear-gradient(${c} 0%, #fff 100%)`}></p>",
      "<p style:color={fn({ a: 1 }) ?? '#fff'}></p>",
      '<p style={on ? "color: navy" : ""}></p>',
      '<p style={{ color: "#fff" }}></p>',
      '<p class="bg-[#fff]"></p>',
      '<p class="bg-[white]"></p>',
      '<p class="text-[color:oklch(0.5_0.1_20)]"></p>',
      '<p class="[color:#fff]"></p>',
      '<script>const s = "/*";</script><style>a { color: #fff; }</style><style>b { /* end */ }</style>',
    ];

    expect(flagged.filter((sample) => literals("x.svelte", sample).length !== 1)).toEqual([]);
  });

  it("leaves tokens, selectors and text alone", () => {
    const clean = [
      "<style>d { white-space: nowrap; color: var(--on-shade); border-color: var(--green-500); }</style>",
      '<style>d { font-family: "Red Hat Display"; fill: url(#fff); content: "red"; }</style>',
      "<style>#dead { color: transparent; }</style>",
      '<p style:color={theme.gold} style:width={tan} style="left: {x}px"></p>',
      '<!-- style="color: red" -->\n<script>\n// style="color: red"\n</script>',
      '<p class="bg-[var(--shade)] ring-[color:var(--accent-color)]"></p>',
    ];

    expect(clean.flatMap((sample) => literals("x.svelte", sample))).toEqual([]);
  });

  it("writes no literal colour into a style", () => {
    const src = join(process.cwd(), "src");
    const files = readdirSync(src, { recursive: true, encoding: "utf-8" }).filter(
      (file) => /\.(svelte|css)$/.test(file) && file !== "themes.css",
    );
    expect(files.length).toBeGreaterThan(100);

    expect(
      files.flatMap((file) =>
        literals(file, readFileSync(join(src, file), "utf-8")).map((part) => `${file}: ${part}`),
      ),
    ).toEqual([]);
  });
});

// A string that is nothing but a colour.
const QUOTED = new RegExp(
  String.raw`["'\`](?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\([^"'\`]*|(?:${NAMED}))["'\`]`,
  "gi",
);

// The live chart draws on a canvas: its colours come from chartColors.ts.
describe("BUG-1066 — live chart colours", () => {
  it("recognises a quoted colour", () => {
    const sample = `a("#fff"); b('rgba(0, 0, 0, 0.5)'); c(\`oklch(0.5 0.1 20)\`); d("Red"); e("transparent", "red-line")`;

    expect(sample.match(QUOTED)).toHaveLength(4);
  });

  const src = join(process.cwd(), "src");
  const files = ["lib/chart", "services/chart"].flatMap((dir) =>
    readdirSync(join(src, dir), { recursive: true, encoding: "utf-8" })
      .filter((file) => /\.ts$/.test(file) && !/\.test\.ts$/.test(file) && !["chartColors.ts", "chartJsTheme.ts"].includes(file))
      .map((file) => `${dir}/${file}`),
  );

  // The fallbacks are a safety net; a shipped theme must never need them.
  it("declares every chart token for all themes", () => {
    const css = code(readFileSync(join(src, "themes.css"), "utf-8"));
    const root = [...css.matchAll(/(?<![\w-]):root[^{}]*\{([^{}]*)\}/g)].map((m) => m[1]).join("");

    expect(CHART_TOKENS).toHaveLength(8);
    expect(CHART_TOKENS.filter((token) => !new RegExp(`${token}\\s*:`).test(root))).toEqual([]);
  });

  // The chart skips a recolour unless one of CHART_TOKENS changed.
  it("reads no theme value outside the chart tokens", () => {
    const read = ["components/shared/windows/CandleChartView.svelte", ...files].flatMap((file) =>
      [...code(readFileSync(join(src, file), "utf-8")).matchAll(/["'`](--[\w-]+)["'`]/g)].map(
        (m) => m[1],
      ),
    );

    expect(read.length).toBeGreaterThan(0);
    expect(read.filter((name) => !(CHART_TOKENS as string[]).includes(name))).toEqual([]);
  });

  it.each(["components/shared/windows/CandleChartView.svelte", ...files])(
    "%s holds no literal colour",
    (file) => {
      expect(code(readFileSync(join(src, file), "utf-8")).match(QUOTED) ?? []).toEqual([]);
    },
  );
});

describe("BUG-1066 — journal chart colours", () => {
  const src = join(process.cwd(), "src");
  const files = readdirSync(join(src, "components/shared/charts"), {
    recursive: true,
    encoding: "utf-8",
  })
    .filter((file) => file.endsWith(".svelte"))
    .map((file) => `components/shared/charts/${file}`);

  it.each([
    "lib/chartSetup.ts",
    "components/shared/journal/JournalCharts.svelte",
    "components/shared/journal/JournalDeepDive.svelte",
    ...files,
  ])("%s holds no literal colour", (file) => {
    expect(code(readFileSync(join(src, file), "utf-8")).match(QUOTED) ?? []).toEqual([]);
  });
});
