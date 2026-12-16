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
    focusIndicatorSites,
    mixedSemanticPairs,
    rawSemanticForegroundSites,
    rawSemanticPairSites,
    tintedSemanticPairSites,
} from "./tests/helpers/contrastScan";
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

/**
 * Smallest RGB distance a hover fill may sit from its resting fill; the weakest
 * shipped pair is the neutral button of `github-light`.
 */
const MIN_HOVER_DISTANCE = 9;

/** WCAG 2.1 AA for normal text; the primitive renders at 14 px/700. */
const MIN_CONTRAST = 4.5;
/** WCAG 1.4.11 non-text contrast: control boundaries and focus indicators. */
const MIN_NON_TEXT_CONTRAST = 3;
/** Disabled controls are exempt from AA, but still need a readable floor. */
const MIN_DISABLED_CONTRAST = 3;

/** The literal forms this gate can measure; anything else is a failure. */
const MEASURABLE = /^(#[0-9a-f]{3,8}|rgba?\()/i;

/** Paired fills (utilities and badges) and the tokens each must paint (BUG-0974). */
const PAIRED_UTILITY_RULES: ReadonlyArray<
    readonly [selector: string, background: string, foreground: string]
> = [
    [".bg-accent-paired", "--btn-accent-bg", "--btn-accent-text"],
    [".bg-success-paired", "--btn-success-bg", "--btn-success-text"],
    [".bg-danger-paired", "--btn-danger-bg", "--btn-danger-text"],
    [".bg-warning-paired", "--warning-color", "--text-on-warning"],
    [".hover-bg-accent-paired:hover", "--btn-accent-hover-bg", "--btn-accent-text"],
    [".hover-bg-success-paired:hover", "--btn-success-hover-bg", "--btn-success-text"],
    [".hover-bg-danger-paired:hover", "--btn-danger-hover-bg", "--btn-danger-text"],
    [".badge-accent", "--btn-accent-bg", "--btn-accent-text"],
    [".badge-success", "--btn-success-bg", "--btn-success-text"],
    [".badge-danger", "--btn-danger-bg", "--btn-danger-text"],
    [".badge-warning", "--warning-color", "--text-on-warning"],
];

/** Roles with a semantic pair (`--<role>-color` / `--text-on-<role>`). */
const PAIRED_ROLES = ["accent", "success", "danger", "warning"] as const;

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

/** The opacity the disabled rule paints; read from CSS, not restated. */
function disabledButtonOpacity(): number {
    const rule = cssRules(readThemesCss()).find(
        ({ selector }) =>
            selector.includes(".btn-base:disabled") &&
            selector.includes('.btn-base[aria-disabled="true"]'),
    );
    const value = rule ? declarationsOf(rule.body).get("opacity")?.value : undefined;
    return value === undefined ? Number.NaN : Number(value);
}

const SURFACE_TOKENS = [
    "--bg-primary",
    "--bg-secondary",
    "--bg-tertiary",
] as const;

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

interface CssDeclaration {
    value: string;
    important: boolean;
}

/** Selector blocks with comments removed, so a comment cannot match a rule. */
function cssRules(css: string): Array<{ selector: string; body: string }> {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
    return Array.from(
        clean.matchAll(/([^{}]+)\{([^{}]*)\}/g),
        ([, selector, body]) => ({
            selector: selector.trim().replace(/\s+/g, " "),
            body,
        }),
    );
}

/** Normal `property: value` declarations, with `!important` kept separately. */
function declarationsOf(body: string): Map<string, CssDeclaration> {
    const declarations = new Map<string, CssDeclaration>();
    for (const part of body.split(";")) {
        const match = /^\s*([-\w]+)\s*:\s*([\s\S]*?)\s*$/.exec(part);
        if (!match) continue;
        const important = /!\s*important\s*$/i.test(match[2]);
        const value = match[2]
            .replace(/!\s*important\s*$/i, "")
            .trim()
            .replace(/\s+/g, " ");
        declarations.set(match[1].toLowerCase(), { value, important });
    }
    return declarations;
}

/** All production sources under `src/`, read once per test file. */
let repoSourcesCache: Array<{ path: string; source: string }> | null = null;

function repoSources(): Array<{ path: string; source: string }> {
    if (repoSourcesCache === null) {
        const root = join(process.cwd(), "src");
        repoSourcesCache = readdirSync(root, { recursive: true, encoding: "utf-8" })
            .filter(
                (path) =>
                    /\.(svelte|css|ts)$/.test(path) &&
                    !/\.(test|spec)\.ts$/.test(path) &&
                    !path.includes("tests/helpers/"),
            )
            .map((path) => ({
                path: `src/${path}`,
                source: readFileSync(join(root, path), "utf-8"),
            }));
    }
    return repoSourcesCache;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseOpacity(value: string): number | null {
    const match = /^(-?(?:\d+\.?\d*|\.\d+))(%)?$/.exec(value.trim());
    if (!match) return null;
    const numeric = Number(match[1]);
    return match[2] ? numeric / 100 : numeric;
}

/**
 * Disabled-state selectors and utilities may not dim below the 0.75 floor.
 * Class-based disabled states are derived from markup (`class:refused` on an
 * `aria-disabled` control) so a component-scoped name cannot fall through.
 */
function stylesheetTexts(path: string, source: string): string[] {
    if (path.endsWith(".css")) return [source];
    if (!path.endsWith(".svelte")) return [];
    return Array.from(
        source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi),
        (match) => match[1],
    );
}

function disabledOpacityViolations(
    files: ReadonlyArray<{ path: string; source: string }>,
): string[] {
    const failures: string[] = [];
    const disabledClasses = new Set(["refused", "disabled", "unavailable"]);
    for (const { source } of files) {
        for (const tag of source.matchAll(
            /<[a-zA-Z][^>]*\baria-disabled\b[^>]*>/gs,
        )) {
            for (const match of tag[0].matchAll(/\bclass:([A-Za-z0-9_-]+)/g)) {
                disabledClasses.add(match[1]);
            }
        }
    }
    const selectorPattern = new RegExp(
        `:disabled|\\[disabled\\]|\\[aria-disabled(?:\\s*=\\s*["']true["'])?\\]|\\.(?:${[
            ...disabledClasses,
        ]
            .map(escapeRegExp)
            .join("|")})\\b`,
    );

    for (const { path, source } of files) {
        for (const css of stylesheetTexts(path, source)) {
            for (const match of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
                const selector = match[1]
                    .replace(/\/\*[\s\S]*?\*\//g, "")
                    .replace(/\s+/g, " ")
                    .trim();
                const withoutNot = selector.replace(/:not\([^)]*\)/g, "");
                if (!selectorPattern.test(withoutNot)) continue;
                for (const declaration of match[2].matchAll(
                    /(?:^|;)\s*opacity\s*:\s*([^;]+)/gi,
                )) {
                    const raw = declaration[1]
                        .replace(/!\s*important\s*$/i, "")
                        .trim();
                    const value = parseOpacity(raw);
                    if (value === null) {
                        failures.push(
                            `${path} ${selector}: unreadable disabled opacity ${raw}`,
                        );
                    } else if (value < 0.75) {
                        failures.push(
                            `${path} ${selector}: disabled opacity ${raw} < 0.75`,
                        );
                    }
                }
            }
        }
        for (const match of source.matchAll(
            /(?:^|[\s"'`])((?:[\w-]+:)*(?:disabled|aria-disabled):!?opacity-(?:\[[^\]]+\]|[\w.%-]+))/g,
        )) {
            const token = match[1];
            const raw = token
                .replace(/^.*opacity-/, "")
                .replace(/^\[|\]$/g, "");
            let value: number | null;
            if (raw.endsWith("%")) {
                value = parseOpacity(raw);
            } else if (/^\d*\.?\d+$/.test(raw)) {
                const numeric = Number(raw);
                value = numeric > 1 ? numeric / 100 : numeric;
            } else {
                value = parseOpacity(raw);
            }
            if (value === null) {
                failures.push(`${path}: ${token} unreadable opacity`);
            } else if (value < 0.75) {
                failures.push(`${path}: ${token} < 0.75`);
            }
        }
    }
    return failures;
}

/** All rules in themes.css whose selector is exactly `selector`. */
function cssRuleBodies(selector: string): string[] {
    return cssRules(readThemesCss())
        .filter((rule) => rule.selector === selector)
        .map((rule) => rule.body);
}

/**
 * Roles whose semantic pair misses AA in at least one theme, mapped to the
 * measured labels and ratios.
 */
function failingPairedRoles(scopes: Scopes): Map<string, string[]> {
    const failing = new Map<string, string[]>();
    for (const marker of themeMarkers(scopes)) {
        for (const role of PAIRED_ROLES) {
            const reasons: string[] = [];
            const background = measurableColour(
                `--${role}-color`,
                marker.scope,
                marker.label,
                reasons,
            );
            const text = measurableColour(
                `--text-on-${role}`,
                marker.scope,
                marker.label,
                reasons,
            );
            if (!background || !text) {
                failing.set(role, [...(failing.get(role) ?? []), ...reasons]);
                continue;
            }
            const ratio = contrastRatio(background, text);
            if (ratio < MIN_CONTRAST) {
                failing.set(role, [
                    ...(failing.get(role) ?? []),
                    `${marker.label} ${ratio.toFixed(2)}:1`,
                ]);
            }
        }
    }
    return failing;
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
        const found = repoSources().flatMap(({ path, source }) =>
            mixedSemanticPairs(path, source),
        );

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

            expect(mixedSemanticPairs("x.svelte", source)).toEqual([
                "x.svelte: class: {active}",
            ]);
        },
    );

    /**
     * BUG-0974 — the accent, success and danger paired utility classes must
     * paint the gated button pairs, not the semantic `--<role>-color` /
     * `--text-on-<role>` pairs. Those miss AA in up to 16 themes
     * (`.theme-VIP` danger 2.75:1, github-dark accent 2.53:1), so every badge
     * and button carrying one read badly. The `--btn-*` pairs are covered by
     * the ratio tests above in every theme. Warning keeps its semantic pair,
     * which already meets AA and is checked here too.
     */
    it("paints the paired utility classes with the intended token pairs", () => {
        const problems: string[] = [];
        for (const [selector, background, foreground] of PAIRED_UTILITY_RULES) {
            const bodies = cssRuleBodies(selector);
            if (bodies.length !== 1) {
                problems.push(
                    `${selector}: expected one rule in src/themes.css, found ${bodies.length}`,
                );
                continue;
            }
            const declarations = declarationsOf(bodies[0]);
            const backgroundDeclaration = declarations.get("background-color");
            const foregroundDeclaration = declarations.get("color");
            if (
                backgroundDeclaration?.value !== `var(${background})` ||
                !backgroundDeclaration.important
            ) {
                problems.push(
                    `${selector}: background-color must be var(${background}) !important`,
                );
            }
            if (
                foregroundDeclaration?.value !== `var(${foreground})` ||
                !foregroundDeclaration.important
            ) {
                problems.push(`${selector}: color must be var(${foreground}) !important`);
            }
        }
        expect(problems, "paired utility classes off the intended tokens").toEqual([]);
    });

    /**
     * BUG-0974 — direct semantic pairs bypass the utility classes entirely.
     * They are measured per theme, not hardcoded, so a palette fix empties
     * the check instead of leaving dead exemptions.
     */
    it("lets no component pair a failing semantic fill with a semantic label", () => {
        const failing = failingPairedRoles(themeScopes(parseBlocks(readThemesCss())));
        const found = repoSources().flatMap(({ path, source }) =>
            rawSemanticPairSites(path, source, failing.keys()),
        );

        expect(
            found,
            `raw semantic fill/label pairs below ${MIN_CONTRAST}:1 ` +
                `(roles: ${[...failing.keys()].join(", ") || "none"})`,
        ).toEqual([]);
    });

    it("sees a raw semantic fill under a semantic label", () => {
        const failing = new Map([["danger", [".theme-VIP 2.75:1"]]]);
        const utility = [
            '<button class="bg-[var(--danger-color)] text-[var(--text-on-danger)]">',
            "</button>",
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", utility, failing.keys())).toEqual([
            "x.svelte:1 danger utility pair",
        ]);

        const hover = [
            "<button",
            '  class="hover:bg-[var(--danger-color)] hover:text-[var(--text-on-danger)]"',
            "></button>",
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", hover, failing.keys())).toEqual([
            "x.svelte:2 danger utility pair",
        ]);

        const css = [
            "<style>",
            "  .danger:hover {",
            "    background: var(--danger-color);",
            "    color: var(--text-on-danger);",
            "  }",
            "</style>",
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", css, failing.keys())).toEqual([
            "x.svelte .danger:hover danger rule pair",
        ]);

        const surfaceInk = [
            "<style>",
            "  .arm-btn {",
            "    background: var(--danger-color);",
            "    color: var(--bg-primary);",
            "  }",
            "</style>",
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", surfaceInk, failing.keys())).toEqual([
            "x.svelte .arm-btn danger rule pair",
        ]);
    });

    it("keeps disabled buttons readable over every surface", () => {
        const opacity = disabledButtonOpacity();
        expect(
            Number.isFinite(opacity),
            "opacity of the disabled .btn-base rule in themes.css",
        ).toBe(true);
        expect(opacity).toBeGreaterThan(0);
        expect(opacity, "a disabled state must stay visibly distinct").toBeLessThan(1);
        expect(
            opacity,
            "a disabled button must stay at or above the 0.75 readability floor",
        ).toBeGreaterThanOrEqual(0.75);

        const scopes = themeScopes(parseBlocks(readThemesCss()));
        const failures: string[] = [];
        for (const marker of themeMarkers(scopes)) {
            for (const role of ROLES) {
                const fill = measurableColour(
                    `--btn-${role}-bg`,
                    marker.scope,
                    marker.label,
                    failures,
                );
                const text = measurableColour(
                    `--btn-${role}-text`,
                    marker.scope,
                    marker.label,
                    failures,
                );
                if (!fill || !text) continue;
                for (const surfaceToken of SURFACE_TOKENS) {
                    const backdrops = backdropColours(surfaceToken, marker.scope);
                    if (backdrops.length === 0) {
                        failures.push(
                            `${marker.label}: ${surfaceToken} is not a measurable backdrop`,
                        );
                        continue;
                    }
                    for (const backdrop of backdrops) {
                        const ratio = contrastRatio(
                            compositeOver(fill, backdrop, opacity),
                            compositeOver(text, backdrop, opacity),
                        );
                        if (ratio < MIN_DISABLED_CONTRAST) {
                            failures.push(
                                `${marker.label}: disabled ${role} over ` +
                                    `${surfaceToken} at ${opacity} opacity is ` +
                                    `${ratio.toFixed(2)}:1`,
                            );
                        }
                    }
                }
            }
        }
        expect(
            failures,
            `disabled controls below ${MIN_DISABLED_CONTRAST}:1`,
        ).toEqual([]);
    });

    it("keeps the focus ring and the input boundary visible on every surface", () => {
        const scopes = themeScopes(parseBlocks(readThemesCss()));
        const failures: string[] = [];
        for (const marker of themeMarkers(scopes)) {
            for (const token of ["--focus-ring-color", "--input-border-color"]) {
                const colour = measurableColour(
                    token,
                    marker.scope,
                    marker.label,
                    failures,
                );
                if (!colour) continue;
                for (const surfaceToken of SURFACE_TOKENS) {
                    const backdrops = backdropColours(surfaceToken, marker.scope);
                    if (backdrops.length === 0) {
                        failures.push(
                            `${marker.label}: ${surfaceToken} is not a measurable backdrop`,
                        );
                        continue;
                    }
                    for (const backdrop of backdrops) {
                        const ratio = contrastRatio(colour, backdrop);
                        if (ratio < MIN_NON_TEXT_CONTRAST) {
                            failures.push(
                                `${marker.label}: ${token} on ${surfaceToken} is ` +
                                    `${ratio.toFixed(2)}:1`,
                            );
                        }
                    }
                }
            }
        }
        expect(
            failures,
            `non-text indicators below ${MIN_NON_TEXT_CONTRAST}:1`,
        ).toEqual([]);
    });

    it("keeps semantic inks and text tokens at AA on every surface", () => {
        const scopes = themeScopes(parseBlocks(readThemesCss()));
        const failures: string[] = [];
        const tokens = [
            "--text-primary",
            "--text-secondary",
            "--text-tertiary",
            "--accent-ink",
            "--danger-ink",
            "--success-ink",
            "--warning-ink",
        ];
        for (const marker of themeMarkers(scopes)) {
            for (const token of tokens) {
                const colour = measurableColour(
                    token,
                    marker.scope,
                    marker.label,
                    failures,
                );
                if (!colour) continue;
                for (const surfaceToken of SURFACE_TOKENS) {
                    const backdrops = backdropColours(surfaceToken, marker.scope);
                    if (backdrops.length === 0) {
                        failures.push(
                            `${marker.label}: ${surfaceToken} is not a measurable backdrop`,
                        );
                        continue;
                    }
                    for (const backdrop of backdrops) {
                        const ratio = contrastRatio(colour, backdrop);
                        if (ratio < MIN_CONTRAST) {
                            failures.push(
                                `${marker.label}: ${token} on ${surfaceToken} is ` +
                                    `${ratio.toFixed(2)}:1`,
                            );
                        }
                    }
                }
            }
        }
        expect(failures, `text/ink tokens below ${MIN_CONTRAST}:1`).toEqual([]);
    });

    it("wires focus indicators to the gated focus ring token", () => {
        const found = repoSources().flatMap(({ path, source }) =>
            focusIndicatorSites(path, source),
        );
        expect(
            found,
            "focus indicators must use var(--focus-ring-color), not the raw accent",
        ).toEqual([]);
    });

    it("keeps semantic text off its own translucent tint", () => {
        const found = repoSources().flatMap(({ path, source }) =>
            tintedSemanticPairSites(path, source),
        );
        expect(
            found,
            "use the solid --btn-<role>-bg / --btn-<role>-text pair instead",
        ).toEqual([]);
    });

    it("sees a focus indicator wired to the raw accent", () => {
        const utility = [
            "<button class=\"focus-visible:outline-[var(--accent-color)]\"></button>",
        ].join("\n");
        expect(focusIndicatorSites("x.svelte", utility)).toEqual([
            "x.svelte:1 focus-visible:outline-[var(--accent-color)]",
        ]);

        const css = [
            "<style>",
            "  .x:focus-visible { outline: 2px solid var(--accent-color); }",
            "</style>",
        ].join("\n");
        expect(focusIndicatorSites("x.svelte", css)).toEqual([
            "x.svelte .x:focus-visible outline",
        ]);
    });

    it("sees semantic text on its own translucent tint", () => {
        const source = [
            '<div class="bg-[var(--danger-color)]/10 text-[var(--danger-color)]"></div>',
        ].join("\n");
        expect(tintedSemanticPairSites("x.svelte", source)).toEqual([
            "x.svelte:1 danger tint pair",
        ]);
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

    it("keeps disabled control opacity at or above the 0.75 floor", () => {
        const failures = disabledOpacityViolations(repoSources());
        expect(
            failures,
            "disabled controls below the 0.75 readability floor",
        ).toEqual([]);
    });

    it("catches class-derived disabled opacity below the floor", () => {
        const source = [
            "<button class:refused aria-disabled={refused ? 'true' : undefined}>",
            "</button>",
            "<style>",
            "  .alert-action.refused { opacity: 0.45; }",
            "  .x:disabled { opacity: 50%; }",
            "</style>",
            '<div class="disabled:opacity-[0.5] aria-disabled:opacity-50"></div>',
        ].join("\n");
        const failures = disabledOpacityViolations([
            { path: "x.svelte", source },
        ]);
        expect(failures.some((line) => line.includes(".refused"))).toBe(true);
        expect(failures.some((line) => line.includes("disabled opacity 50%"))).toBe(
            true,
        );
        expect(
            failures.some((line) => line.includes("disabled:opacity-[0.5]")),
        ).toBe(true);
    });

    it("keeps transparent and outlined button variants readable when disabled", () => {
        const opacity = disabledButtonOpacity();
        const scopes = themeScopes(parseBlocks(readThemesCss()));
        const variants: ReadonlyArray<{
            name: string;
            fill: string | null;
            text: string;
        }> = [
            { name: "ghost", fill: null, text: "--accent-ink" },
            // `.btn-base.btn-ghost-danger:disabled` switches to the shared
            // inactive ink; its danger colour misses 3:1 at 0.75 opacity in
            // ever and matrix.
            { name: "ghost-danger", fill: null, text: "--text-secondary" },
            { name: "ghost-muted", fill: null, text: "--text-secondary" },
            { name: "outline-accent", fill: null, text: "--accent-ink" },
            { name: "outline", fill: "--bg-tertiary", text: "--text-primary" },
        ];
        const failures: string[] = [];

        for (const marker of themeMarkers(scopes)) {
            for (const variant of variants) {
                const text = measurableColour(
                    variant.text,
                    marker.scope,
                    marker.label,
                    failures,
                );
                const fill = variant.fill
                    ? measurableColour(
                          variant.fill,
                          marker.scope,
                          marker.label,
                          failures,
                      )
                    : null;
                if (!text) continue;
                for (const surfaceToken of SURFACE_TOKENS) {
                    const backdrops = backdropColours(surfaceToken, marker.scope);
                    if (backdrops.length === 0) {
                        failures.push(
                            `${marker.label}: ${surfaceToken} is not a measurable backdrop`,
                        );
                        continue;
                    }
                    for (const backdrop of backdrops) {
                        const textPixel = compositeOver(text, backdrop, opacity);
                        const fillPixel = fill
                            ? compositeOver(fill, backdrop, opacity)
                            : backdrop;
                        const ratio = contrastRatio(fillPixel, textPixel);
                        if (ratio < MIN_DISABLED_CONTRAST) {
                            failures.push(
                                `${marker.label}: disabled .btn-${variant.name} over ` +
                                    `${surfaceToken} is ${ratio.toFixed(2)}:1`,
                            );
                        }
                    }
                }
            }
        }

        expect(
            failures,
            `disabled button variants below ${MIN_DISABLED_CONTRAST}:1`,
        ).toEqual([]);
    });

    it("keeps raw semantic colour off foreground text in every source form", () => {
        const found = repoSources().flatMap(({ path, source }) =>
            rawSemanticForegroundSites(path, source),
        );
        expect(
            found,
            "foreground text must use --<role>-ink or --text-* tokens",
        ).toEqual([]);
    });

    it("scans dynamic classes, scripts, inline styles, SVG text and TS maps", () => {
        const failing = new Map([["danger", [".x 1.0:1"]]]);

        const dynamic = [
            '<div class="bg-[var(--danger-color)] {err ? \'text-[var(--text-on-danger)]\' : \'\'}"></div>',
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", dynamic, failing.keys())).toEqual([
            "x.svelte:1 danger utility pair",
        ]);

        const script = [
            "<script>",
            '  const cls = "bg-[var(--danger-color)] text-[var(--text-on-danger)]";',
            "</script>",
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", script, failing.keys())).toEqual([
            "x.svelte:2 danger utility pair",
        ]);

        const tsMap = [
            'export const cls = "bg-[var(--danger-color)] text-[var(--text-on-danger)]";',
        ].join("\n");
        expect(rawSemanticPairSites("x.ts", tsMap, failing.keys())).toEqual([
            "x.ts:1 danger utility pair",
        ]);

        const inline = [
            '<div style:background="var(--danger-color)" style:color="var(--text-on-danger)"></div>',
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", inline, failing.keys())).toEqual([
            "x.svelte:1 danger style pair",
        ]);

        const gradient = [
            "<style>",
            "  .x { background: linear-gradient(var(--danger-color), transparent); color: var(--text-on-danger); }",
            "</style>",
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", gradient, failing.keys())).toEqual([
            "x.svelte .x danger rule pair",
        ]);

        const legacyTint = [
            '<button class="bg-[var(--danger-color)] bg-opacity-10 text-[var(--danger-ink)]"></button>',
        ].join("\n");
        expect(tintedSemanticPairSites("x.svelte", legacyTint)).toEqual([
            "x.svelte:1 danger tint pair",
        ]);

        const focusVariants = [
            '<button class="focus-visible:ring-[color:var(--accent-color)] focus:border-[var(--accent-color)]"></button>',
        ].join("\n");
        expect(focusIndicatorSites("x.svelte", focusVariants)).toEqual([
            "x.svelte:1 focus-visible:ring-[color:var(--accent-color)]",
            "x.svelte:1 focus:border-[var(--accent-color)]",
        ]);

        const focusBorderCss = [
            "<style>",
            "  .x:focus { border: 1px solid var(--accent-color); }",
            "</style>",
        ].join("\n");
        expect(focusIndicatorSites("x.svelte", focusBorderCss)).toEqual([
            "x.svelte .x:focus border",
        ]);

        const svgText = [
            '<svg><text fill="var(--danger-color)">x</text></svg>',
        ].join("\n");
        expect(rawSemanticForegroundSites("x.svelte", svgText)).toEqual([
            "x.svelte:1 fill danger",
        ]);

        const inlineColor = [
            '<div style:color="var(--danger-color)"></div>',
        ].join("\n");
        expect(rawSemanticForegroundSites("x.svelte", inlineColor)).toEqual([
            "x.svelte:1 style color danger",
        ]);

        const rawText = [
            '<span class="text-[var(--danger-color)]"></span>',
        ].join("\n");
        expect(rawSemanticForegroundSites("x.svelte", rawText)).toEqual([
            "x.svelte:1 text-[var(--danger-color)]",
        ]);

        const directivePair = [
            "<div",
            "    class:bg-[var(--danger-color)]={active}",
            "    class:text-[var(--text-on-danger)]={active}",
            "></div>",
        ].join("\n");
        expect(
            rawSemanticPairSites("x.svelte", directivePair, failing.keys()),
        ).toEqual(["x.svelte:2 danger class pair"]);

        const rawInk = [
            '<button class="bg-[var(--danger-color)] text-[var(--danger-ink)]"></button>',
        ].join("\n");
        expect(rawSemanticPairSites("x.svelte", rawInk, failing.keys())).toEqual([
            "x.svelte:1 danger utility pair",
        ]);

        const foregroundDirective = [
            "<div",
            "    class:text-[var(--danger-color)]={active}",
            "></div>",
        ].join("\n");
        expect(
            rawSemanticForegroundSites("x.svelte", foregroundDirective),
        ).toEqual(["x.svelte:2 text-[var(--danger-color)]"]);

        const svgFillUtility = [
            '<svg><text class="fill-[var(--danger-color)]">x</text></svg>',
        ].join("\n");
        expect(rawSemanticForegroundSites("x.svelte", svgFillUtility)).toEqual([
            "x.svelte:1 fill-[var(--danger-color)]",
        ]);

        const svgStyleFill = [
            '<svg><text style="fill: var(--danger-color)">x</text></svg>',
        ].join("\n");
        expect(rawSemanticForegroundSites("x.svelte", svgStyleFill)).toEqual([
            "x.svelte:1 style fill danger",
        ]);

        const svgCssFill = [
            "<style>",
            "    text { fill: var(--danger-color); }",
            "</style>",
        ].join("\n");
        expect(rawSemanticForegroundSites("x.svelte", svgCssFill)).toEqual([
            "x.svelte text fill danger",
        ]);

        const hardcoded = [
            '<span class="text-[#00ff88]"></span>',
        ].join("\n");
        expect(rawSemanticForegroundSites("x.svelte", hardcoded)).toEqual([
            "x.svelte:1 text-[#00ff88]",
        ]);

        const peerFocus = [
            '<button class="peer-focus-visible:ring-[var(--accent-color)]"></button>',
        ].join("\n");
        expect(focusIndicatorSites("x.svelte", peerFocus)).toEqual([
            "x.svelte:1 peer-focus-visible:ring-[var(--accent-color)]",
        ]);

        const directionalBorder = [
            "<style>",
            "    .x:focus { border-top: 1px solid var(--accent-color); }",
            "</style>",
        ].join("\n");
        expect(focusIndicatorSites("x.svelte", directionalBorder)).toEqual([
            "x.svelte .x:focus border-top",
        ]);

        const scriptFocus = [
            "<script>",
            '    const c = "focus-visible:outline-[var(--accent-color)]";',
            "</script>",
        ].join("\n");
        expect(focusIndicatorSites("x.svelte", scriptFocus)).toEqual([
            "x.svelte:2 focus-visible:outline-[var(--accent-color)]",
        ]);

        const tintedAncestor = [
            '<div class="bg-[var(--danger-color)]/10">',
            '    <span class="text-[var(--danger-ink)]">x</span>',
            "</div>",
        ].join("\n");
        expect(tintedSemanticPairSites("x.svelte", tintedAncestor)).toEqual([
            "x.svelte:2 danger tint pair",
        ]);

        const tintedNeutralText = [
            '<div class="bg-[var(--warning-color)]/10">',
            '    <span class="text-[var(--text-primary)]">x</span>',
            "</div>",
        ].join("\n");
        expect(tintedSemanticPairSites("x.svelte", tintedNeutralText)).toEqual([
            "x.svelte:2 warning tint pair",
        ]);
    });
});
