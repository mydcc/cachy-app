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
 * ADR-0038 — rendered contrast sweep across every shipped theme.
 *
 * The token gate in `src/themes.buttonContrast.test.ts` proves the palette
 * pairs. This spec proves the browser renders them: it walks the visible text
 * (including opacity-faded and SVG text), disabled buttons, input boundaries
 * and focus indicators on the main screens and measures the computed colours
 * per theme. It catches an override or an inherited rule that never appears
 * in the token file.
 *
 * Runs locally with:
 *   npx playwright test tests/e2e/theme-contrast.spec.ts --reporter=list
 */

import { test, expect, type Page } from "@playwright/test";
import { THEME_BACKGROUNDS, isLightTheme } from "../../src/lib/themeBackgrounds";

test.use({ serviceWorkers: "block" });
test.describe.configure({ timeout: 180_000 });

const BASE_ORIGIN = "http://localhost:4173";

const SCREENS = [
    { name: "calculator", url: "/" },
    { name: "settings", url: "/?action=settings" },
    { name: "journal", url: "/?action=journal" },
    { name: "market", url: "/?action=market" },
] as const;

const THEMES = Object.entries(THEME_BACKGROUNDS);

interface MeasureResult {
    textSamples: number;
    disabledSamples: number;
    inputSamples: number;
    focusSamples: number;
    expectedDisabled: number;
    expectedInputs: number;
    expectedFocus: number;
    violations: string[];
}

function isLocalRequest(url: string): boolean {
    try {
        return new URL(url).origin === BASE_ORIGIN;
    } catch {
        return false;
    }
}

async function measureRenderedTheme(
    page: Page,
    theme: string,
    background: string,
): Promise<MeasureResult> {
    await page.evaluate(
        ({ theme, background, light }) => {
            const html = document.documentElement;
            for (const root of [html, document.body]) {
                for (const className of [...root.classList]) {
                    if (className.startsWith("theme-")) root.classList.remove(className);
                }
            }
            if (theme !== "dark") html.classList.add(`theme-${theme}`);
            html.style.backgroundColor = background;
            html.style.backgroundImage = "none";
            html.style.colorScheme = light ? "light" : "dark";
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
            for (const animation of document.getAnimations()) {
                try {
                    animation.finish();
                } catch {
                    animation.cancel();
                }
            }
        },
        { theme, background, light: isLightTheme(theme) },
    );

    return page.evaluate(() => {
        const violations: string[] = [];
        let textSamples = 0;
        let disabledSamples = 0;
        let inputSamples = 0;
        let focusSamples = 0;
        let expectedDisabled = 0;
        let expectedInputs = 0;
        let expectedFocus: number;

        interface Colour {
            rgb: [number, number, number];
            alpha: number;
        }

        const parseColour = (value: string | null | undefined): Colour | null => {
            if (!value) return null;
            const rgb = value.match(
                /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/,
            );
            if (rgb) {
                const alphaRaw = rgb[4];
                const alpha = alphaRaw?.endsWith("%")
                    ? Number(alphaRaw.slice(0, -1)) / 100
                    : alphaRaw !== undefined
                      ? Number(alphaRaw)
                      : 1;
                return {
                    rgb: [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])],
                    alpha,
                };
            }
            const srgb = value.match(
                /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\)$/,
            );
            if (srgb) {
                const alphaRaw = srgb[4];
                const alpha = alphaRaw?.endsWith("%")
                    ? Number(alphaRaw.slice(0, -1)) / 100
                    : alphaRaw !== undefined
                      ? Number(alphaRaw)
                      : 1;
                return {
                    rgb: [
                        Number(srgb[1]) * 255,
                        Number(srgb[2]) * 255,
                        Number(srgb[3]) * 255,
                    ],
                    alpha,
                };
            }
            return null;
        };

        const luminance = (rgb: [number, number, number]): number => {
            const linear = (channel: number): number => {
                const scaled = channel / 255;
                return scaled <= 0.03928
                    ? scaled / 12.92
                    : ((scaled + 0.055) / 1.055) ** 2.4;
            };
            return (
                0.2126 * linear(rgb[0]) +
                0.7152 * linear(rgb[1]) +
                0.0722 * linear(rgb[2])
            );
        };

        const ratio = (a: [number, number, number], b: [number, number, number]): number => {
            const la = luminance(a);
            const lb = luminance(b);
            return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        };

        const blend = (
            foreground: [number, number, number],
            background: [number, number, number],
            alpha: number,
        ): [number, number, number] =>
            foreground.map((channel, index) =>
                Math.round(alpha * channel + (1 - alpha) * background[index]),
            ) as [number, number, number];

        const gradientStops = (image: string): [number, number, number][] => {
            if (!image || image === "none" || !/gradient\(/.test(image)) return [];
            const stops: [number, number, number][] = [];
            const pattern = /rgba?\([^)]*\)|color\(srgb\s+[^)]*\)/g;
            for (const match of image.matchAll(pattern)) {
                const parsed = parseColour(match[0]);
                if (parsed) stops.push(parsed.rgb);
            }
            return stops;
        };

        const describe = (element: Element): string => {
            const tag = element.tagName.toLowerCase();
            const classText =
                typeof element.className === "string"
                    ? element.className
                          .trim()
                          .split(/\s+/)
                          .filter((name) => !name.includes("svelte-"))
                          .slice(0, 4)
                          .join(".")
                    : "";
            const text = (element.textContent ?? "")
                .trim()
                .replace(/\s+/g, " ")
                .slice(0, 40);
            return `${tag}${classText ? `.${classText}` : ""} "${text}"`;
        };

        const backdropsOf = (element: Element): [number, number, number][] => {
            interface Layer {
                stops: [number, number, number][];
                alpha: number;
            }
            const layers: Layer[] = [];
            let rootStops: [number, number, number][] | null = null;
            for (let current: Element | null = element; current; current = current.parentElement) {
                const style = getComputedStyle(current);
                const stops = gradientStops(style.backgroundImage);
                if (stops.length > 0) {
                    layers.push({ stops, alpha: 1 });
                    rootStops = stops;
                    break;
                }
                const background = parseColour(style.backgroundColor);
                if (background && background.alpha > 0) {
                    if (background.alpha >= 0.999) {
                        layers.push({ stops: [background.rgb], alpha: 1 });
                        rootStops = [background.rgb];
                        break;
                    }
                    layers.push({ stops: [background.rgb], alpha: background.alpha });
                }
            }
            let startIndex = layers.length - 1;
            if (rootStops) {
                // The outermost collected layer already is the opaque root.
                startIndex = layers.length - 2;
            } else {
                const htmlBackground =
                    parseColour(getComputedStyle(document.documentElement).backgroundColor)?.rgb ??
                    [15, 23, 42];
                rootStops = [htmlBackground];
            }
            return rootStops.map((base) => {
                let colour = base;
                for (let index = startIndex; index >= 0; index--) {
                    const layer = layers[index];
                    colour = blend(layer.stops[0], colour, layer.alpha);
                }
                return colour;
            });
        };

        const visible = (element: Element): boolean => {
            const style = getComputedStyle(element);
            if (style.display === "none" || style.visibility === "hidden") return false;
            const rect = element.getBoundingClientRect();
            return rect.width >= 1 && rect.height >= 1;
        };

        const cumulativeOpacity = (element: Element): number => {
            let opacity = 1;
            for (let current: Element | null = element; current; current = current.parentElement) {
                opacity *= Number(getComputedStyle(current).opacity || 1);
            }
            return opacity;
        };

        // 1. Every visible text node, excluding hidden/decorative and disabled
        //    text (disabled controls have their own 3:1 floor below). Faded
        //    text and translucent foregrounds are composited, not skipped.
        const seen = new Set<Element>();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
            if (!(node.textContent ?? "").trim()) continue;
            const element = node.parentElement;
            if (!element || seen.has(element)) continue;
            seen.add(element);
            if (["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA"].includes(element.tagName)) {
                continue;
            }
            if (element.closest(".sr-only, [aria-hidden='true']")) continue;
            if (element.closest(":disabled, [aria-disabled='true']")) continue;
            const insideSvg = !!element.closest("svg");
            if (insideSvg && !element.closest("text, tspan")) continue;
            if (!visible(element)) continue;

            const style = getComputedStyle(element);
            const rawForeground = insideSvg
                ? style.fill === "currentColor"
                    ? style.color
                    : style.fill
                : style.color;
            const foreground = parseColour(rawForeground);
            if (!foreground) continue;
            const opacity = cumulativeOpacity(element);
            const effectiveAlpha = foreground.alpha * opacity;
            if (effectiveAlpha <= 0.01) continue;
            textSamples += 1;

            const isLarge =
                parseFloat(style.fontSize) >= 24 ||
                (parseFloat(style.fontSize) >= 18.66 &&
                    Number(style.fontWeight) >= 700);
            const required = isLarge ? 3 : 4.5;
            const backdrops = backdropsOf(element);
            let worst = Number.POSITIVE_INFINITY;
            let worstBackdrop = backdrops[0] ?? [15, 23, 42];
            for (const backdrop of backdrops) {
                const rendered = blend(foreground.rgb, backdrop, effectiveAlpha);
                const value = ratio(rendered, backdrop);
                if (value < worst) {
                    worst = value;
                    worstBackdrop = backdrop;
                }
            }
            if (worst < required) {
                violations.push(
                    `text ${describe(element)} ${worst.toFixed(2)}:1 < ${required}:1 ` +
                        `${rawForeground} opacity ${opacity.toFixed(2)} on rgb(${worstBackdrop.join(",")})`,
                );
            }
        }

        // 2. Disabled buttons: the whole button is composited with its opacity
        //    over every surface behind it; require the readable inactive floor.
        for (const element of document.querySelectorAll<HTMLElement>(
            ".btn-base:disabled, .btn-base[aria-disabled='true'], button:disabled, button[aria-disabled='true']",
        )) {
            if (!visible(element)) continue;
            expectedDisabled += 1;
            const style = getComputedStyle(element);
            const text = parseColour(style.color);
            if (!text) continue;
            const fill = parseColour(style.backgroundColor);
            const backdrops = backdropsOf(element.parentElement ?? element);
            if (backdrops.length === 0) continue;
            const opacity = cumulativeOpacity(element);
            disabledSamples += 1;
            for (const backdrop of backdrops) {
                const fillBase =
                    fill && fill.alpha > 0
                        ? blend(fill.rgb, backdrop, fill.alpha)
                        : backdrop;
                const fillAfterOpacity = blend(fillBase, backdrop, opacity);
                const textGroup = blend(text.rgb, fillBase, text.alpha);
                const textAfterOpacity = blend(textGroup, backdrop, opacity);
                const value = ratio(fillAfterOpacity, textAfterOpacity);
                if (value < 3) {
                    violations.push(
                        `disabled ${describe(element)} ${value.toFixed(2)}:1 < 3:1 ` +
                            `${style.color} on ${style.backgroundColor} opacity ${opacity.toFixed(2)}`,
                    );
                }
            }
        }

        // 3. Input boundaries: every present side must be distinguishable from
        //    both the surrounding surface and the field fill (WCAG 1.4.11, 3:1).
        for (const element of document.querySelectorAll<HTMLElement>(
            "input:not([type='hidden']):not([type='checkbox']):not([type='radio']):not([type='range']):not([type='color']):not([type='file']), select, textarea",
        )) {
            if (element.matches(":disabled")) continue;
            if (!visible(element)) continue;
            expectedInputs += 1;
            const readSides = (element: Element) => {
                const style = getComputedStyle(element);
                return [
                    { width: parseFloat(style.borderTopWidth), color: style.borderTopColor, style: style.borderTopStyle },
                    { width: parseFloat(style.borderRightWidth), color: style.borderRightColor, style: style.borderRightStyle },
                    { width: parseFloat(style.borderBottomWidth), color: style.borderBottomColor, style: style.borderBottomStyle },
                    { width: parseFloat(style.borderLeftWidth), color: style.borderLeftColor, style: style.borderLeftStyle },
                ].filter((side) => side.width > 0 && side.style !== "none");
            };
            let boundary = element;
            let sides = readSides(boundary);
            // Some composite fields border a wrapper (`input-field`) around a
            // bare transparent inner input; that wrapper is the boundary.
            for (let depth = 0; sides.length === 0 && boundary.parentElement && depth < 2; depth++) {
                boundary = boundary.parentElement;
                sides = readSides(boundary);
            }
            inputSamples += 1;
            if (sides.length === 0) {
                violations.push(
                    `input boundary ${describe(element)} has no visible border`,
                );
                continue;
            }
            const style = getComputedStyle(boundary);
            const outerBackdrops = backdropsOf(boundary.parentElement ?? boundary);
            if (outerBackdrops.length === 0) continue;
            const fill = parseColour(style.backgroundColor);
            for (const side of sides) {
                const border = parseColour(side.color);
                if (!border) continue;
                for (const outer of outerBackdrops) {
                    const borderRendered = blend(border.rgb, outer, border.alpha);
                    const inner =
                        fill && fill.alpha > 0
                            ? blend(fill.rgb, outer, fill.alpha)
                            : outer;
                    const value = Math.min(
                        ratio(borderRendered, outer),
                        ratio(borderRendered, inner),
                    );
                    if (value < 3) {
                        violations.push(
                            `input boundary ${describe(element)} ${value.toFixed(2)}:1 < 3:1 ${side.color}`,
                        );
                    }
                }
            }
        }

        // 4. Focus indicators: keyboard-focus representative visible controls
        //    and compare the focused style with the resting style. A static
        //    shadow that does not change on focus is not a focus indicator.
        const focusables = Array.from(
            document.querySelectorAll<HTMLElement>(
                "input:not([type='hidden']):not(:disabled):not([aria-disabled='true']), " +
                    "select:not(:disabled):not([aria-disabled='true']), " +
                    "textarea:not(:disabled):not([aria-disabled='true']), " +
                    "button:not(:disabled):not([aria-disabled='true']), " +
                    "a[href]:not([aria-disabled='true']), " +
                    "[tabindex]:not([tabindex='-1']):not([aria-disabled='true'])",
            ),
        )
            .filter(visible)
            .slice(0, 16);
        expectedFocus = focusables.length;

        const readFocusStyle = (element: HTMLElement) => {
            const style = getComputedStyle(element);
            return {
                outlineStyle: style.outlineStyle,
                outlineWidth: style.outlineWidth,
                outlineColor: style.outlineColor,
                boxShadow: style.boxShadow,
                borderTopColor: style.borderTopColor,
                borderRightColor: style.borderRightColor,
                borderBottomColor: style.borderBottomColor,
                borderLeftColor: style.borderLeftColor,
                borderTopWidth: style.borderTopWidth,
                borderRightWidth: style.borderRightWidth,
                borderBottomWidth: style.borderBottomWidth,
                borderLeftWidth: style.borderLeftWidth,
            };
        };

        const shadowColours = (shadow: string): string[] =>
            shadow.match(/rgba?\([^)]*\)|color\(srgb\s+[^)]*\)/g) ?? [];

        for (const target of focusables) {
            const before = readFocusStyle(target);
            target.focus({ focusVisible: true });
            if (document.activeElement !== target) continue;
            const after = readFocusStyle(target);
            focusSamples += 1;
            const indicators: string[] = [];

            const outlineVisible =
                after.outlineStyle !== "none" && parseFloat(after.outlineWidth) > 0;
            if (
                outlineVisible &&
                (before.outlineStyle !== after.outlineStyle ||
                    before.outlineWidth !== after.outlineWidth ||
                    before.outlineColor !== after.outlineColor)
            ) {
                indicators.push(after.outlineColor);
            }
            if (after.boxShadow !== "none" && after.boxShadow !== before.boxShadow) {
                indicators.push(...shadowColours(after.boxShadow));
            }
            for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
                const colorKey = `border${side}Color` as const;
                const widthKey = `border${side}Width` as const;
                if (
                    parseFloat(after[widthKey]) > 0 &&
                    (after[colorKey] !== before[colorKey] ||
                        after[widthKey] !== before[widthKey])
                ) {
                    indicators.push(after[colorKey]);
                }
            }
            const backdrops = backdropsOf(target.parentElement ?? target);
            const visibleIndicators = indicators
                .map((raw) => ({ raw, colour: parseColour(raw) }))
                .filter(
                    (entry): entry is { raw: string; colour: Colour } =>
                        entry.colour !== null && entry.colour.alpha > 0,
                );
            if (visibleIndicators.length === 0) {
                violations.push(`focus ${describe(target)} has no visible indicator`);
            } else {
                for (const entry of visibleIndicators) {
                    for (const backdrop of backdrops) {
                        const rendered = blend(
                            entry.colour.rgb,
                            backdrop,
                            entry.colour.alpha,
                        );
                        const value = ratio(rendered, backdrop);
                        if (value < 3) {
                            violations.push(
                                `focus ${describe(target)} ${value.toFixed(2)}:1 < 3:1 ${entry.raw}`,
                            );
                        }
                    }
                }
            }
            target.blur();
        }

        return {
            textSamples,
            disabledSamples,
            inputSamples,
            focusSamples,
            expectedDisabled,
            expectedInputs,
            expectedFocus,
            violations,
        };
    });
}

for (const screen of SCREENS) {
    test(`${screen.name} meets contrast in every shipped theme`, async ({ page, context }) => {
        await context.route("**/*", (route) =>
            isLocalRequest(route.request().url()) ? route.continue() : route.abort(),
        );
        await context.routeWebSocket(/.*/, (ws) => {
            void ws.close();
        });
        await page.addInitScript(() => {
            localStorage.setItem("cachy_theme", "dark");
            if (!localStorage.getItem("cryptoCalculatorSettings")) {
                localStorage.setItem(
                    "cryptoCalculatorSettings",
                    JSON.stringify({ disclaimerAccepted: true, language: "en" }),
                );
            }
            localStorage.setItem("cachy_performance_warning_shown", "true");
        });
        await page.goto(screen.url);
        await page.locator("main, .calculator-container, .window-frame").first().waitFor({
            state: "visible",
            timeout: 15_000,
        });
        await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
        // Measuring a token swap must read the settled palette, not a colour
        // mid-transition or mid-animation.
        await page.addStyleTag({
            content:
                "*, *::before, *::after { transition: none !important; animation: none !important; }",
        });
        await page.waitForTimeout(450);
        await page.evaluate(
            () =>
                new Promise<void>((resolve) =>
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
                ),
        );

        const failures: string[] = [];
        let textSamples = 0;
        let disabledSamples = 0;
        let inputSamples = 0;
        let focusSamples = 0;
        const perTheme: Array<{ theme: string; result: MeasureResult }> = [];

        for (const [theme, background] of THEMES) {
            const result = await measureRenderedTheme(page, theme, background);
            perTheme.push({ theme, result });
            textSamples += result.textSamples;
            disabledSamples += result.disabledSamples;
            inputSamples += result.inputSamples;
            focusSamples += result.focusSamples;
            for (const violation of result.violations.slice(0, 25)) {
                failures.push(`${screen.name}/${theme}: ${violation}`);
            }
            if (result.violations.length > 25) {
                failures.push(
                    `${screen.name}/${theme}: +${result.violations.length - 25} more`,
                );
            }
        }

        for (const { theme, result } of perTheme) {
            expect(
                result.textSamples,
                `${screen.name}/${theme} measured visible text`,
            ).toBeGreaterThan(0);
            if (result.expectedDisabled > 0) {
                expect(
                    result.disabledSamples,
                    `${screen.name}/${theme} measured disabled buttons`,
                ).toBeGreaterThan(0);
            }
            if (result.expectedInputs > 0) {
                expect(
                    result.inputSamples,
                    `${screen.name}/${theme} measured input boundaries`,
                ).toBeGreaterThan(0);
            }
            if (result.expectedFocus > 0) {
                expect(
                    result.focusSamples,
                    `${screen.name}/${theme} measured focus indicators`,
                ).toBeGreaterThan(0);
            }
        }
        expect(failures, "rendered contrast failures").toEqual([]);
        expect(
            textSamples + disabledSamples + inputSamples + focusSamples,
            "the sweep measured at least one sample",
        ).toBeGreaterThan(0);
    });
}
