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
 * BUG-0728 — every filled button role has to be readable in every theme.
 *
 * The primitive reads `--btn-<role>-bg` / `--btn-<role>-text`, while the
 * hand-written rules it replaced read `--accent-color` / `--danger-color` /
 * `--success-color`. The two families were never compared, so a theme could
 * ship a pair that is both different and unreadable: `theme-matrix` rendered
 * the paper submit as #00802b on #00ff41, 3.73:1, below AA for the
 * primitive's 14 px/700 body size. This gate resolves the **resting** pair the
 * CSS composes — theme block over `:root`, following `var()` chains — and
 * fails below 4.5:1.
 *
 * BUG-0760 added the hover pair (`--btn-*-hover-bg` with the same label) and
 * bans the mixed shape: a semantic fill (`--accent-color`, ...) under a
 * `--btn-*-text` label, which no theme promises to be readable. `warning` has
 * no hover token (BUG-0759): its hover only lowers the button opacity, so the
 * composite over the surface the button sits on is pinned here. A colour
 * syntax this gate cannot read is reported, not guessed at: `parseColorToRgb`
 * harvests numeric runs, so an `hsl()` value would otherwise be graded as if
 * it were `rgb()`.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { THEME_BACKGROUNDS } from "./lib/themeBackgrounds";
import { contrastRatio, parseColorToRgb } from "./lib/themeColors";
import type { Rgb } from "./lib/themeColors";
import {
    parseBlocks,
    readThemesCss,
    resolveToken,
    themeScopes,
} from "./tests/helpers/themeCss";

type Scopes = ReturnType<typeof themeScopes>;

/**
 * Roles that paint both a fill and a label. `warning` joined in BUG-0759 once
 * `--btn-warning-text` existed; the other four were gated by BUG-0728.
 */
const ROLES = ["default", "accent", "danger", "success", "warning"] as const;

/** Fill tokens per role; `warning` hovers by opacity instead. */
function fillStates(role: (typeof ROLES)[number]): readonly string[] {
    return role === "warning" ? ["bg"] : ["bg", "hover-bg"];
}

const SEMANTIC_FILL = String.raw`var\(--(?:accent|danger|success|warning|info|primary)-color\)`;
const ROLE_TEXT = String.raw`var\(--btn-[a-z]+-text\)`;
/** A fixed ink cannot follow a themed fill either (BUG-0932). */
const FIXED_INK = String.raw`(?:white|black|#fff(?:fff)?|#000(?:000)?)(?![\w-])`;

/**
 * Lines of utility classes and CSS rules that put a role label or a fixed white
 * or black on a semantic fill. A tint (`bg-[…]/10`) is not a fill.
 */
function mixedPairs(path: string, source: string): string[] {
    const found: string[] = [];
    const utility = new RegExp(String.raw`bg-\[${SEMANTIC_FILL}\](?!/)`);
    const label = new RegExp(
        String.raw`(?<![\w-])text-(?:\[(?:${ROLE_TEXT}|#fff(?:fff)?|#000(?:000)?)\]|white(?![\w-])|black(?![\w-]))`,
        "i",
    );
    source.split("\n").forEach((line, index) => {
        if (utility.test(line) && label.test(line)) found.push(`${path}:${index + 1}`);
    });
    // `class:` directives split the pair over two lines; the condition joins them.
    const directive = (name: string) =>
        new Set(
            Array.from(
                source.matchAll(new RegExp(String.raw`class:${name}=\{([^{}]*)\}`, "g")),
                (m) => m[1],
            ),
        );
    const filled = directive(String.raw`bg-\[${SEMANTIC_FILL}\]`);
    const inked = directive(
        String.raw`text-(?:\[(?:${ROLE_TEXT}|#[fF]{3}(?:[fF]{3})?|#000(?:000)?)\]|white|black)`,
    );
    for (const condition of filled) {
        if (inked.has(condition)) found.push(`${path}: class: {${condition}}`);
    }
    // A `class` attribute may break across lines; its static part is one list.
    for (const [, value] of source.matchAll(/\bclass="((?:[^"{}]|\{[^{}]*\})*)"/g)) {
        const fixed = value.replace(/\{[^{}]*\}/g, " ");
        if (utility.test(fixed) && label.test(fixed)) found.push(`${path}: ${fixed.trim()}`);
    }

    const styles = path.endsWith(".css")
        ? [source]
        : Array.from(source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]);
    const background = new RegExp(
        String.raw`(?:^|;)\s*background(?:-color)?\s*:[^;]*${SEMANTIC_FILL}`,
    );
    const colour = new RegExp(
        String.raw`(?:^|;)\s*color\s*:\s*(?:${ROLE_TEXT}|${FIXED_INK})`,
        "i",
    );
    for (const style of styles) {
        const clean = style.replace(/\/\*[\s\S]*?\*\//g, "");
        for (const [, selector, body] of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            if (background.test(body) && colour.test(body)) {
                found.push(`${path} ${selector.trim()}`);
            }
        }
    }
    return found;
}

/**
 * Smallest RGB distance a hover fill may sit from its resting fill; the weakest
 * shipped pair is the neutral button of `github-light`.
 */
const MIN_HOVER_DISTANCE = 9;

/** WCAG 2.1 AA for normal text; the primitive renders at 14 px/700. */
const MIN_CONTRAST = 4.5;

/** The literal forms this gate can measure; anything else is a failure. */
const MEASURABLE = /^(#[0-9a-f]{3,8}|rgba?\()/i;

/** Roles with a paired utility class (`.bg-<role>-paired`). */
const PAIRED_ROLES = ["accent", "danger", "success", "warning"] as const;
type PairedRole = (typeof PAIRED_ROLES)[number];

/**
 * BUG-0972 — filled `<button>` elements that still paint a failing paired
 * semantic fill, keyed `<path> <role>` with the number of buttons allowed.
 * The danger buttons came off this list in BUG-0972; the accent buttons are
 * tracked by BUG-0974. A count that changes in either direction fails the gate,
 * so a new one cannot creep in and a fixed one forces its entry out.
 */
const DOCUMENTED_PAIRED_BUTTONS: Readonly<Record<string, number>> = {
    "src/components/alerts/bots/GridBotEditor.svelte accent": 1,
    "src/components/alerts/manage/AlertFilters.svelte accent": 4,
    "src/components/shared/AddToPositionModal.svelte accent": 1,
    "src/components/shared/AdjustMarginModal.svelte accent": 1,
    "src/components/shared/AutoBackupRestoreModal.svelte accent": 1,
    "src/components/shared/BotsList.svelte accent": 1,
    "src/components/shared/ConfirmActionModal.svelte accent": 1,
    "src/components/shared/LeverageModal.svelte accent": 1,
    "src/components/shared/MarginModeModal.svelte accent": 1,
    "src/components/shared/PositionsList.svelte accent": 2,
    "src/components/shared/TpSlPriceInput.svelte accent": 1,
    "src/components/shared/windows/CandleChartView.svelte accent": 2,
};

interface Marker {
    label: string;
    scope: Map<string, string>;
}

/** The six rows of BUG-0759's evidence table, as the fills they resolve to. */
const DOCUMENTED_WARNING_FILLS: ReadonlyArray<readonly [string, string]> = [
    [".theme-default (shared :root)", "#facc15"],
    [".theme-light", "#953800"],
    [".theme-meteorite", "#ffe0ee"],
    [".theme-VIP", "#ff9800"],
    [".theme-matrix", "#ffff00"],
    [".theme-github-light", "#953800"],
];

/** The rule whose opacity the hover composite has to model. */
const WARNING_HOVER_RULE = /\.btn-base\.btn-warning:hover[^{]*\{([^}]*)\}/;

/**
 * Every place a label sits on a warning fill. The ratio gate below only proves
 * the tokens agree; these regexes hold the **wiring**, because in the default
 * theme the old fallbacks happened to equal the right ink and a computed value
 * therefore cannot tell a fixed rule from a broken one.
 */
const WARNING_LABEL_SITES: ReadonlyArray<
    readonly [source: string, site: string, pattern: RegExp]
> = [
    [
        "src/themes.css",
        ".btn-base.btn-warning",
        /\.btn-base\.btn-warning\s*\{[^}]*color:\s*var\(--btn-warning-text\)/,
    ],
    [
        "src/themes.css",
        ".bg-warning-paired",
        /\.bg-warning-paired\s*\{[^}]*color:\s*var\(--text-on-warning\)/,
    ],
    [
        "src/themes.css",
        ".badge-warning",
        /\.badge-warning\s*\{[^}]*color:\s*var\(--text-on-warning\)/,
    ],
    [
        "src/components/shared/CalculationDashboard.svelte",
        ".status-indicator.warning",
        /\.status-indicator\.warning\s*\{[^}]*color:\s*var\(--text-on-warning\)/,
    ],
    [
        "src/components/settings/HotkeySettings.svelte",
        "conflict toast",
        /bg-\[var\(--warning-color\)\][^"]*text-\[var\(--text-on-warning\)\]/,
    ],
    [
        "src/components/settings/PaperTradingSettings.svelte",
        "paper-mode status label",
        /'text-\[var\(--text-on-warning\)\]'/,
    ],
];

/** The root scope and one merged scope per theme, labelled as failures print. */
function themeMarkers({ root, themes }: Scopes): Marker[] {
    return [
        { label: ".theme-default (shared :root)", scope: root },
        ...themes.map((theme) => ({
            label: `.theme-${theme.name}`,
            scope: theme.scope,
        })),
    ];
}

/**
 * The opacity `.btn-base.btn-warning:hover` actually paints, read from the CSS
 * instead of restated here — a gate that keeps compositing at a value the
 * stylesheet no longer uses is a false green that reads as coverage.
 */
function warningHoverOpacity(): number {
    const body = WARNING_HOVER_RULE.exec(readThemesCss())?.[1] ?? "";
    const match = /opacity:\s*([\d.]+)/.exec(body);
    return match ? Number(match[1]) : Number.NaN;
}

/**
 * The colours a backdrop token paints. `--bg-primary` is a plain colour in most
 * themes and a `radial-gradient` in `meteorite`, `steel`, `insight` and `ever`;
 * a gradient contributes every stop it paints, so the composite is checked
 * against each surface a button can actually sit on instead of substituting a
 * different one.
 */
function backdropColours(token: string, scope: Map<string, string>): Rgb[] {
    const value = resolveToken(scope.get(token) ?? "", scope);
    if (value === null) return [];

    const stops = MEASURABLE.test(value)
        ? [value]
        : Array.from(
              value.matchAll(
                  /var\(\s*(--[\w-]+)\s*\)|#[0-9a-f]{3,8}|rgba?\([^)]*\)/gi,
              ),
          ).map((match) => (match[1] ? scope.get(match[1]) : match[0]));

    return stops
        .map((stop) => (stop === undefined ? null : resolveToken(stop, scope)))
        .filter((stop): stop is string => stop !== null && MEASURABLE.test(stop))
        .map((stop) => parseColorToRgb(stop))
        .filter((colour): colour is Rgb => colour !== null);
}

/**
 * Resolves one token to a colour, recording why it cannot be measured instead
 * of guessing. `parseColorToRgb` harvests numeric runs, so without the
 * `MEASURABLE` check an `hsl()` value or a gradient would be graded as a pair
 * the user never renders.
 */
function measurableColour(
    token: string,
    scope: Map<string, string>,
    label: string,
    failures: string[],
): Rgb | null {
    const raw = scope.get(token);
    if (raw === undefined) {
        failures.push(`${label}: ${token} not declared`);
        return null;
    }

    const literal = resolveToken(raw, scope);
    if (literal === null) {
        failures.push(`${label}: ${token} (${raw}) does not resolve to a colour`);
        return null;
    }
    if (!MEASURABLE.test(literal)) {
        failures.push(
            `${label}: ${token} (${literal}) uses a colour syntax this gate ` +
                `cannot measure`,
        );
        return null;
    }

    const colour = parseColorToRgb(literal);
    if (!colour) {
        failures.push(`${label}: ${token} (${literal}) does not parse as a colour`);
    }
    return colour;
}

/** `foreground` drawn at `opacity` over `backdrop`, per channel. */
function compositeOver(foreground: Rgb, backdrop: Rgb, opacity: number): Rgb {
    return foreground.map((channel, index) =>
        Math.round(opacity * channel + (1 - opacity) * backdrop[index]),
    ) as Rgb;
}

/**
 * Roles whose paired semantic fill (`--<role>-color` on `--text-on-<role>`)
 * misses AA in at least one theme, mapped to the theme labels and ratios.
 */
function failingPairedPairs(scopes: Scopes): Map<PairedRole, string[]> {
    const failing = new Map<PairedRole, string[]>();
    for (const marker of themeMarkers(scopes)) {
        for (const role of PAIRED_ROLES) {
            const problems: string[] = [];
            const bg = measurableColour(`--${role}-color`, marker.scope, marker.label, problems);
            const text = measurableColour(`--text-on-${role}`, marker.scope, marker.label, problems);
            if (!bg || !text) {
                failing.set(role, [...(failing.get(role) ?? []), ...problems]);
                continue;
            }
            const ratio = contrastRatio(bg, text);
            if (ratio < MIN_CONTRAST) {
                failing.set(role, [...(failing.get(role) ?? []), `${marker.label} ${ratio.toFixed(2)}:1`]);
            }
        }
    }
    return failing;
}

/**
 * `<button>` opening tags with comments blanked (preserving line numbers) so a
 * commented-out control is not graded. A regex over `>` would split on the
 * arrow in a handler inside `{...}`, so the tag ends at the first `>` outside
 * quotes and braces.
 */
function openingButtonTags(source: string): Array<{ tag: string; line: number }> {
    const visible = source.replace(/<!--[\s\S]*?-->/g, (comment) =>
        comment.replace(/[^\n]/g, " "),
    );
    const tags: Array<{ tag: string; line: number }> = [];
    const start = /<button\b/g;
    let match: RegExpExecArray | null;
    while ((match = start.exec(visible))) {
        let cursor = start.lastIndex;
        let braces = 0;
        let quote: string | null = null;
        for (; cursor < visible.length; cursor++) {
            const char = visible[cursor];
            if (quote !== null) {
                if (char === "\\") cursor++;
                else if (char === quote) quote = null;
            } else if (char === '"' || char === "'" || char === "`") {
                quote = char;
            } else if (char === "{") {
                braces++;
            } else if (char === "}") {
                braces--;
            } else if (char === ">" && braces === 0) {
                break;
            }
        }
        const tag = visible.slice(match.index, cursor + 1);
        const line = visible.slice(0, match.index).split("\n").length;
        tags.push({ tag, line });
        start.lastIndex = cursor + 1;
    }
    return tags;
}

/** Every paired background class a `<button>` style carries, hover included. */
function pairedButtonSites(
    path: string,
    source: string,
): Array<{ path: string; line: number; role: PairedRole }> {
    const sites: Array<{ path: string; line: number; role: PairedRole }> = [];
    for (const { tag, line } of openingButtonTags(source)) {
        const roles = new Set(
            Array.from(
                tag.matchAll(/(?:hover-)?bg-(accent|danger|success|warning)-paired\b/g),
                (match) => match[1] as PairedRole,
            ),
        );
        for (const role of roles) sites.push({ path, line, role });
    }
    return sites;
}

describe("BUG-0728 — filled button pairs meet AA in every theme", () => {
    it("covers every shipped theme and resolves both tokens of every role", () => {
        const scopes = themeScopes(parseBlocks(readThemesCss()));
        const { themes } = scopes;

        // A theme whose CSS block is renamed, wrapped in a descendant selector
        // or never written would otherwise drop out of the loop silently — the
        // root scope alone still contributes four passing pairs.
        expect(themes.length, "theme blocks parsed from themes.css").toBeGreaterThan(0);
        expect(
            ["dark", ...themes.map((theme) => theme.name)].sort(),
            "every shipped theme has one CSS scope",
        ).toEqual(Object.keys(THEME_BACKGROUNDS).sort());

        const markers = themeMarkers(scopes);

        const failures: string[] = [];
        for (const marker of markers) {
            for (const [role, state] of ROLES.flatMap((r) =>
                fillStates(r).map((st) => [r, st] as const),
            )) {
                const bgToken = `--btn-${role}-${state}`;
                const textToken = `--btn-${role}-text`;
                const bgValue = marker.scope.get(bgToken);
                const textValue = marker.scope.get(textToken);

                if (bgValue === undefined || textValue === undefined) {
                    failures.push(
                        `${marker.label}: ${bgToken} / ${textToken} not declared`,
                    );
                    continue;
                }

                const bgLiteral = resolveToken(bgValue, marker.scope);
                const textLiteral = resolveToken(textValue, marker.scope);

                if (!bgLiteral || !textLiteral) {
                    failures.push(
                        `${marker.label}: ${textToken} (${textValue}) on ` +
                            `${bgToken} (${bgValue}) does not resolve to a colour`,
                    );
                    continue;
                }

                if (
                    !MEASURABLE.test(bgLiteral) ||
                    !MEASURABLE.test(textLiteral)
                ) {
                    failures.push(
                        `${marker.label}: ${textLiteral} on ${bgLiteral} uses a ` +
                            `colour syntax this gate cannot measure`,
                    );
                    continue;
                }

                const bg = parseColorToRgb(bgLiteral);
                const text = parseColorToRgb(textLiteral);
                if (!bg || !text) {
                    failures.push(
                        `${marker.label}: ${textLiteral} on ${bgLiteral} does not ` +
                            `parse as a colour`,
                    );
                    continue;
                }

                const ratio = contrastRatio(bg, text);
                if (ratio < MIN_CONTRAST) {
                    failures.push(
                        `${marker.label}: ${textToken} ${textLiteral} on ` +
                            `${bgToken} ${bgLiteral} is ${ratio.toFixed(2)}:1`,
                    );
                }
            }
        }

        expect(
            failures,
            `${failures.length} filled button pair problem(s) ` +
                `(below ${MIN_CONTRAST}:1, unmeasurable, or undeclared)`,
        ).toEqual([]);
    });

    // BUG-0760: a hover that only satisfies the contrast gate is no hover.
    it("keeps every hover fill apart from its resting fill", () => {
        const failures: string[] = [];
        for (const marker of themeMarkers(themeScopes(parseBlocks(readThemesCss())))) {
            for (const role of ROLES.filter((r) => fillStates(r).includes("hover-bg"))) {
                const [rest, hover] = ["bg", "hover-bg"].map((state) =>
                    measurableColour(`--btn-${role}-${state}`, marker.scope, marker.label, failures),
                );
                if (!rest || !hover) continue;
                const distance = Math.hypot(...rest.map((channel, i) => channel - hover[i]));
                if (distance < MIN_HOVER_DISTANCE) {
                    failures.push(`${marker.label}: ${role} hover is ${distance.toFixed(1)} from rest`);
                }
            }
        }

        expect(failures, "hover fills that do not visibly react").toEqual([]);
    });

    // BUG-0760: no theme promises a semantic fill under a role label.
    it("lets no component put a role label or fixed ink on a semantic fill", () => {
        const root = join(process.cwd(), "src");
        const found = readdirSync(root, { recursive: true, encoding: "utf-8" })
            .filter((path) => /\.(svelte|css)$/.test(path))
            .flatMap((path) => mixedPairs(`src/${path}`, readFileSync(join(root, path), "utf-8")));

        expect(found, "use the --btn-<role>-bg / --btn-<role>-text pair").toEqual([]);
    });

    it.each(["white", "black", "[#fff]", "[#FFFFFF]", "[#000]", "[#000000]"])(
        "sees a pair split over two class: directives with text-%s",
        (ink) => {
            const source = [
                "<div",
                "    class:bg-[var(--accent-color)]={active}",
                `    class:text-${ink}={active}`,
                "></div>",
            ].join("\n");

            expect(mixedPairs("x.svelte", source)).toEqual(["x.svelte: class: {active}"]);
        },
    );

    /**
     * BUG-0972 — `.bg-<role>-paired` paints a semantic pair no button gate
     * measured: in `.theme-VIP` `--danger-color` on `--text-on-danger` is
     * white on #9c9c9c, 2.75:1 — the close-position submit button. A filled
     * button takes the `--btn-*` pair (`Button` `variant="danger"` or the
     * tokens directly). The pair is measured per theme, not hardcoded, so a
     * palette fix empties the allowlist instead of leaving dead exemptions.
     */
    it("lets no filled button paint a paired semantic fill that misses AA", () => {
        const failing = failingPairedPairs(themeScopes(parseBlocks(readThemesCss())));
        const root = join(process.cwd(), "src");
        const counts = new Map<string, number>();
        const details = new Map<string, string[]>();
        for (const path of readdirSync(root, { recursive: true, encoding: "utf-8" })
            .filter((entry) => entry.endsWith(".svelte"))) {
            const source = readFileSync(join(root, path), "utf-8");
            for (const site of pairedButtonSites(`src/${path}`, source)) {
                const reasons = failing.get(site.role);
                if (!reasons) continue;
                const key = `${site.path} ${site.role}`;
                counts.set(key, (counts.get(key) ?? 0) + 1);
                details.set(key, [
                    ...(details.get(key) ?? []),
                    `${site.path}:${site.line} (${reasons.join(", ")})`,
                ]);
            }
        }

        const problems: string[] = [];
        for (const [key, count] of counts) {
            const allowed = DOCUMENTED_PAIRED_BUTTONS[key] ?? 0;
            if (count > allowed) {
                problems.push(
                    `${key}: ${count} button(s) use a failing pair, ${allowed} allowed — ` +
                        `${details.get(key)!.join("; ")}`,
                );
            }
        }
        for (const [key, allowed] of Object.entries(DOCUMENTED_PAIRED_BUTTONS)) {
            const count = counts.get(key) ?? 0;
            if (count < allowed) {
                problems.push(
                    `${key}: allowlist says ${allowed}, only ${count} left — ` +
                        `lower or remove the entry in DOCUMENTED_PAIRED_BUTTONS`,
                );
            }
        }

        expect(problems, "buttons on a paired semantic fill below 4.5:1").toEqual([]);
    });

    /**
     * BUG-0759's evidence table, row for row. The generic loop above covers
     * these themes too, but it reports one line among many; these rows keep the
     * item's measured fills attached to the themes it named, so a palette edit
     * that flips a fill's lightness fails with the theme and the old fill.
     */
    it("pins the warning fills from the item and their label", () => {
        const scopes = themeScopes(parseBlocks(readThemesCss()));
        const markers = themeMarkers(scopes);
        // The root scope stands in for `dark`, so markers and theme keys are
        // the same set — a dropped theme block must not shrink this silently.
        expect(markers.length, "one marker per shipped theme").toBe(
            Object.keys(THEME_BACKGROUNDS).length,
        );

        const scopeByLabel = new Map(
            markers.map((marker) => [marker.label, marker.scope]),
        );
        const failures: string[] = [];

        for (const [label, documentedFill] of DOCUMENTED_WARNING_FILLS) {
            const scope = scopeByLabel.get(label);
            if (scope === undefined) {
                failures.push(`${label}: no such theme scope`);
                continue;
            }

            const bg = measurableColour("--btn-warning-bg", scope, label, failures);
            const text = measurableColour(
                "--btn-warning-text",
                scope,
                label,
                failures,
            );
            if (!bg || !text) continue;

            // Compare colours, not notation: `#FACC15` and `rgb(250, 204, 21)`
            // are the same fill, and a false red on a harmless refactor is its
            // own bug.
            const expected = parseColorToRgb(documentedFill);
            const drifted =
                !expected ||
                bg.some((channel, index) => channel !== expected[index]);
            if (drifted) {
                failures.push(
                    `${label}: --btn-warning-bg is rgb(${bg.join(", ")}), the ` +
                        `item measured ${documentedFill}`,
                );
            }

            const ratio = contrastRatio(bg, text);
            if (ratio < MIN_CONTRAST) {
                failures.push(
                    `${label}: the warning label on ${documentedFill} is ` +
                        `${ratio.toFixed(2)}:1`,
                );
            }
        }

        expect(failures, "warning pair per documented theme").toEqual([]);
    });

    /**
     * `.btn-base.btn-warning:hover` only lowers the button's opacity, so the
     * backdrop shows through both the fill and the label. The rows that carry
     * the warning buttons are painted with `--bg-primary`
     * (`DataMaintenance.svelte`), so that is the surface composited here —
     * every stop of it where the theme paints a gradient.
     */
    it("keeps the warning label readable at the hover opacity", () => {
        const opacity = warningHoverOpacity();
        expect(
            Number.isFinite(opacity),
            "opacity of .btn-base.btn-warning:hover in themes.css",
        ).toBe(true);

        const scopes = themeScopes(parseBlocks(readThemesCss()));
        const markers = themeMarkers(scopes);
        // The root scope stands in for `dark`, so markers and theme keys are
        // the same set — a dropped theme block must not shrink this silently.
        expect(markers.length, "one marker per shipped theme").toBe(
            Object.keys(THEME_BACKGROUNDS).length,
        );

        const failures: string[] = [];
        for (const marker of markers) {
            const bg = measurableColour(
                "--btn-warning-bg",
                marker.scope,
                marker.label,
                failures,
            );
            const text = measurableColour(
                "--btn-warning-text",
                marker.scope,
                marker.label,
                failures,
            );
            if (!bg || !text) continue;

            const backdrops = backdropColours("--bg-primary", marker.scope);
            if (backdrops.length === 0) {
                failures.push(
                    `${marker.label}: --bg-primary is not a measurable backdrop`,
                );
                continue;
            }

            for (const backdrop of backdrops) {
                const ratio = contrastRatio(
                    compositeOver(bg, backdrop, opacity),
                    compositeOver(text, backdrop, opacity),
                );
                if (ratio < MIN_CONTRAST) {
                    failures.push(
                        `${marker.label}: the warning label at ${opacity} ` +
                            `opacity over rgb(${backdrop.join(", ")}) is ` +
                            `${ratio.toFixed(2)}:1`,
                    );
                }
            }
        }

        expect(failures, "warning hover pair").toEqual([]);
    });

    /**
     * BUG-0759 — the wiring, not the ratio. Reverting any consumer above to
     * `--bg-primary`, `--text-secondary` or `text-black` leaves every ratio in
     * this file intact, because the gate measures tokens, not rules. This test
     * is the one that names the rule that lost the token.
     */
    it("wires every warning-fill label to the warning ink", () => {
        const sources = new Map<string, string>();
        const read = (path: string): string => {
            const cached = sources.get(path);
            if (cached !== undefined) return cached;
            const text = readFileSync(join(process.cwd(), path), "utf-8");
            sources.set(path, text);
            return text;
        };

        const failures: string[] = [];
        for (const [source, site, pattern] of WARNING_LABEL_SITES) {
            if (!pattern.test(read(source))) {
                failures.push(`${source} ${site}: does not read the warning ink`);
            }
        }

        if (/--text-on-warning\s*,/.test(read("src/themes.css"))) {
            failures.push(
                "src/themes.css: a --text-on-warning reference still carries " +
                    "a fallback, so a missing declaration degrades silently",
            );
        }

        expect(failures, "warning label wiring").toEqual([]);
    });
});
