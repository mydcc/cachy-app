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
 * pairs. This spec proves the browser renders them: it walks the visible text,
 * disabled buttons, input boundaries and focus indicators on the main screens
 * and measures the computed colours per theme. It catches an override or an
 * inherited rule that never appears in the token file.
 *
 * Runs locally with:
 *   npx playwright test tests/e2e/theme-contrast.spec.ts --reporter=list
 */

import { test, expect, type Page } from "@playwright/test";
import { THEME_BACKGROUNDS } from "../../src/lib/themeBackgrounds";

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
    violations: string[];
}

async function measureRenderedTheme(
    page: Page,
    theme: string,
    background: string,
): Promise<MeasureResult> {
    await page.evaluate(
        ({ theme, background }) => {
            const html = document.documentElement;
            for (const className of [...html.classList]) {
                if (className.startsWith("theme-")) html.classList.remove(className);
            }
            if (theme !== "dark") html.classList.add(`theme-${theme}`);
            html.style.backgroundColor = background;
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
        },
        { theme, background },
    );

    return page.evaluate(() => {
        const violations: string[] = [];
        let textSamples = 0;
        let disabledSamples = 0;
        let inputSamples = 0;
        let focusSamples = 0;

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

        // 1. Every visible text node, excluding hidden/decorative and disabled
        //    text (disabled controls have their own 3:1 floor below).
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
            if (element.closest(".sr-only, [aria-hidden='true'], svg")) continue;
            if (element.closest(":disabled, [aria-disabled='true']")) continue;
            if (!visible(element)) continue;

            let faded = false;
            for (let current: Element | null = element; current; current = current.parentElement) {
                const opacity = Number(getComputedStyle(current).opacity || 1);
                if (opacity < 0.999) {
                    faded = true;
                    break;
                }
            }
            if (faded) continue;

            const style = getComputedStyle(element);
            const foreground = parseColour(style.color);
            if (!foreground || foreground.alpha < 0.999) continue;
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
                const value = ratio(foreground.rgb, backdrop);
                if (value < worst) {
                    worst = value;
                    worstBackdrop = backdrop;
                }
            }
            if (worst < required) {
                violations.push(
                    `text ${describe(element)} ${worst.toFixed(2)}:1 < ${required}:1 ` +
                        `${style.color} on rgb(${worstBackdrop.join(",")})`,
                );
            }
        }

        // 2. Disabled buttons: the whole button is composited with its opacity
        //    over the surface behind it; require the readable inactive floor.
        for (const element of document.querySelectorAll<HTMLElement>(
            ".btn-base:disabled, .btn-base[aria-disabled='true'], button:disabled",
        )) {
            if ((element as HTMLElement & { __contrastChecked?: boolean }).__contrastChecked) {
                continue;
            }
            (element as HTMLElement & { __contrastChecked?: boolean }).__contrastChecked = true;
            if (!visible(element)) continue;
            const style = getComputedStyle(element);
            const text = parseColour(style.color);
            if (!text) continue;
            const fill = parseColour(style.backgroundColor);
            const backdrops = backdropsOf(element.parentElement ?? element);
            if (backdrops.length === 0) continue;
            let opacity = 1;
            for (let current: Element | null = element; current; current = current.parentElement) {
                opacity *= Number(getComputedStyle(current).opacity || 1);
            }
            const backdrop = backdrops[0];
            const compositedFill =
                fill && fill.alpha > 0
                    ? blend(fill.rgb, backdrop, fill.alpha)
                    : backdrop;
            const fillAfterOpacity = blend(compositedFill, backdrop, opacity);
            const textAfterOpacity = blend(text.rgb, backdrop, opacity * text.alpha);
            const value = ratio(fillAfterOpacity, textAfterOpacity);
            disabledSamples += 1;
            if (value < 3) {
                violations.push(
                    `disabled ${describe(element)} ${value.toFixed(2)}:1 < 3:1 ` +
                        `${style.color} on ${style.backgroundColor} opacity ${opacity.toFixed(2)}`,
                );
            }
        }

        // 3. Input boundaries: the field border must be distinguishable from
        //    the surface around it (WCAG 1.4.11, 3:1).
        for (const element of document.querySelectorAll<HTMLElement>(
            "input:not([type='hidden']):not([type='checkbox']):not([type='radio']):not([type='range']):not([type='color']):not([type='file']), select, textarea",
        )) {
            if (element.matches(":disabled")) continue;
            if (!visible(element)) continue;
            const style = getComputedStyle(element);
            if (parseFloat(style.borderTopWidth) <= 0 || style.borderTopStyle === "none") {
                continue;
            }
            const border = parseColour(style.borderTopColor);
            if (!border) continue;
            const backdrops = backdropsOf(element.parentElement ?? element);
            if (backdrops.length === 0) continue;
            const value = Math.min(...backdrops.map((backdrop) => ratio(border.rgb, backdrop)));
            inputSamples += 1;
            if (value < 3) {
                violations.push(
                    `input boundary ${describe(element)} ${value.toFixed(2)}:1 < 3:1 ` +
                        `${style.borderTopColor}`,
                );
            }
        }

        // 4. Focus indicator on the first editable control: the global focus
        //    ring (or a component outline) is composited over the surface.
        const focusTarget = document.querySelector<HTMLElement>(
            "input:not([type='hidden']):not(:disabled), select:not(:disabled), textarea:not(:disabled)",
        );
        if (focusTarget && visible(focusTarget)) {
            focusTarget.focus();
            const style = getComputedStyle(focusTarget);
            const indicatorColours: string[] = [];
            if (
                style.outlineStyle !== "none" &&
                parseFloat(style.outlineWidth) > 0
            ) {
                indicatorColours.push(style.outlineColor);
            }
            for (const shadow of style.boxShadow.match(
                /rgba?\([^)]*\)|color\(srgb\s+[^)]*\)/g,
            ) ?? []) {
                indicatorColours.push(shadow);
            }
            const backdrops = backdropsOf(focusTarget.parentElement ?? focusTarget);
            focusSamples += 1;
            if (indicatorColours.length === 0) {
                violations.push(`focus ${describe(focusTarget)} has no visible indicator`);
            } else {
                for (const raw of indicatorColours) {
                    const colour = parseColour(raw);
                    if (!colour) continue;
                    for (const backdrop of backdrops) {
                        const value = ratio(colour.rgb, backdrop);
                        if (value < 3) {
                            violations.push(
                                `focus ${describe(focusTarget)} ${value.toFixed(2)}:1 < 3:1 ${raw}`,
                            );
                        }
                    }
                }
            }
            focusTarget.blur();
        }

        return {
            textSamples,
            disabledSamples,
            inputSamples,
            focusSamples,
            violations,
        };
    });
}

for (const screen of SCREENS) {
    test(`${screen.name} meets contrast in every shipped theme`, async ({ page }) => {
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
        await page.route("**/*", (route) =>
            route.request().url().startsWith("http://localhost:4173")
                ? route.continue()
                : route.abort(),
        );
        await page.goto(screen.url);
        await page.locator("main, .calculator-container, .window-frame").first().waitFor({
            state: "visible",
            timeout: 15_000,
        });
        await page.waitForTimeout(600);
        // Measuring a token swap must read the settled palette, not a colour
        // mid-transition from the previous theme.
        await page.addStyleTag({
            content:
                "*, *::before, *::after { transition: none !important; }",
        });

        const failures: string[] = [];
        let textSamples = 0;
        let disabledSamples = 0;
        let inputSamples = 0;
        let focusSamples = 0;

        for (const [theme, background] of THEMES) {
            const result = await measureRenderedTheme(page, theme, background);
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

        expect(textSamples, "the sweep must have measured visible text").toBeGreaterThan(0);
        expect(failures, "rendered contrast failures").toEqual([]);
        expect(inputSamples > 0 || focusSamples > 0 || disabledSamples > 0).toBe(true);
    });
}
