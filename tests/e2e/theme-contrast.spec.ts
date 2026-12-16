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
 * pairs. This spec proves the browser renders them: on each screen it waits
 * for that screen's own root, then walks the visible text (including
 * opacity-faded and SVG text), disabled/unavailable controls, placeholders,
 * input boundaries/shadow fields and focus indicators (including sibling
 * rings) over the real theme backgrounds and gradient layers. It catches an
 * override or an inherited rule that never appears in the token file.
 *
 * Runs locally with:
 *   npx playwright test tests/e2e/theme-contrast.spec.ts --reporter=list
 */

import { test, expect, type Page } from "@playwright/test";
import { THEME_BACKGROUNDS, isLightTheme } from "../../src/lib/themeBackgrounds";

test.use({ serviceWorkers: "block" });
test.describe.configure({ timeout: 180_000 });

const BASE_ORIGIN = "http://localhost:4173";

interface ScreenDef {
    name: string;
    url: string;
    /** Visible marker of this screen itself (not the always-present shell). */
    ready: string;
    /** Explicit minima independent of the live selector count. */
    min: {
        text: number;
        disabled: number;
        inputs: number;
        focus: number;
        placeholders: number;
    };
    /** Representative focus categories sampled per theme. */
    focusSelectors: string[];
}

const SCREENS: ScreenDef[] = [
    {
        name: "calculator",
        url: "/",
        ready: "main.calculator-wrapper",
        min: { text: 10, disabled: 1, inputs: 2, focus: 2, placeholders: 1 },
        focusSelectors: [
            "main .input-field:not(:disabled)",
            "main select:not(:disabled)",
            "main button.btn-base:not(:disabled)",
            "main button:not(:disabled)",
            "main input[type='checkbox']:not(:disabled)",
            "main a[href]",
        ],
    },
    {
        name: "settings",
        url: "/?action=settings",
        ready: "[data-testid='settings-content']",
        min: { text: 10, disabled: 0, inputs: 2, focus: 2, placeholders: 1 },
        focusSelectors: [
            "[data-testid='settings-content'] input:not(:disabled)",
            "[data-testid='settings-content'] select:not(:disabled)",
            "[data-testid='settings-content'] button:not(:disabled)",
            "[data-testid='settings-content'] a[href]",
            "[data-testid='settings-content'] [tabindex]:not([tabindex='-1'])",
        ],
    },
    {
        name: "journal",
        url: "/?action=journal",
        ready: "[data-testid='journal-content']",
        min: { text: 5, disabled: 0, inputs: 0, focus: 2, placeholders: 0 },
        focusSelectors: [
            "[data-testid='journal-content'] input:not(:disabled)",
            "[data-testid='journal-content'] select:not(:disabled)",
            "[data-testid='journal-content'] button:not(:disabled)",
            "[data-testid='journal-content'] a[href]",
        ],
    },
    {
        name: "market",
        url: "/?action=market",
        ready: "[data-testid='market-dashboard']",
        min: { text: 5, disabled: 0, inputs: 0, focus: 2, placeholders: 0 },
        focusSelectors: [
            "[data-testid='market-dashboard'] input:not(:disabled)",
            "[data-testid='market-dashboard'] select:not(:disabled)",
            "[data-testid='market-dashboard'] button:not(:disabled)",
            "[data-testid='market-dashboard'] a[href]",
        ],
    },
];

const THEMES = Object.entries(THEME_BACKGROUNDS);

interface MeasureResult {
    textSamples: number;
    disabledSamples: number;
    inputSamples: number;
    focusSamples: number;
    placeholderSamples: number;
    expectedDisabled: number;
    expectedInputs: number;
    expectedFocus: number;
    expectedPlaceholders: number;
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
    focusSelectors: string[],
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
            // Let the theme stylesheet paint its real background-image
            // (radial gradients in meteorite/steel/insight/ever).
            html.style.backgroundImage = "";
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

    return page.evaluate(
        ({ baseBackground, focusSelectors }) => {
            const violations: string[] = [];
            let textSamples = 0;
            let disabledSamples = 0;
            let inputSamples = 0;
            let focusSamples = 0;
            let placeholderSamples = 0;
            let expectedDisabled: number;
            let expectedInputs = 0;
            let expectedFocus: number;
            let expectedPlaceholders = 0;
            const unparsedColours = new Set<string>();

            interface Colour {
                rgb: [number, number, number];
                alpha: number;
            }

            const styleCache = new WeakMap<Element, CSSStyleDeclaration>();
            const styleOf = (element: Element): CSSStyleDeclaration => {
                let style = styleCache.get(element);
                if (!style) {
                    style = getComputedStyle(element);
                    styleCache.set(element, style);
                }
                return style;
            };

            const parseColour = (value: string | null | undefined): Colour | null => {
                if (!value) return null;
                const trimmed = value.trim();
                const lower = trimmed.toLowerCase();
                if (
                    trimmed === "" ||
                    lower === "none" ||
                    lower === "transparent" ||
                    lower === "currentcolor" ||
                    lower === "inherit" ||
                    lower === "initial" ||
                    lower === "unset"
                ) {
                    return null;
                }
                const rgb = trimmed.match(
                    /^rgba?\(\s*([\d.]+%?)[,\s]+([\d.]+%?)[,\s]+([\d.]+%?)(?:[,\s/]+([\d.]+%?))?\s*\)$/,
                );
                if (rgb) {
                    const channel = (raw: string): number =>
                        raw.endsWith("%")
                            ? (Number(raw.slice(0, -1)) / 100) * 255
                            : Number(raw);
                    const alphaRaw = rgb[4];
                    const alpha = alphaRaw?.endsWith("%")
                        ? Number(alphaRaw.slice(0, -1)) / 100
                        : alphaRaw !== undefined
                          ? Number(alphaRaw)
                          : 1;
                    return {
                        rgb: [channel(rgb[1]), channel(rgb[2]), channel(rgb[3])],
                        alpha,
                    };
                }
                const srgb = trimmed.match(
                    /^color\(srgb\s+([\d.]+%?)\s+([\d.]+%?)\s+([\d.]+%?)(?:\s*\/\s*([\d.]+%?))?\)$/,
                );
                if (srgb) {
                    const channel = (raw: string): number =>
                        raw.endsWith("%")
                            ? (Number(raw.slice(0, -1)) / 100) * 255
                            : Number(raw) * 255;
                    const alphaRaw = srgb[4];
                    const alpha = alphaRaw?.endsWith("%")
                        ? Number(alphaRaw.slice(0, -1)) / 100
                        : alphaRaw !== undefined
                          ? Number(alphaRaw)
                          : 1;
                    return {
                        rgb: [channel(srgb[1]), channel(srgb[2]), channel(srgb[3])],
                        alpha,
                    };
                }
                const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
                if (hex) {
                    const value = hex[1];
                    const pairs =
                        value.length === 3
                            ? value.split("").map((char) => char + char)
                            : value.match(/.{2}/g) ?? [];
                    if (pairs.length === 3) {
                        return {
                            rgb: pairs.map((pair) => parseInt(pair, 16)) as [
                                number,
                                number,
                                number,
                            ],
                            alpha: 1,
                        };
                    }
                }
                unparsedColours.add(trimmed);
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

            const ratio = (
                a: [number, number, number],
                b: [number, number, number],
            ): number => {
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

            const gradientStops = (image: string): Colour[] => {
                if (!image || image === "none" || !/gradient\(/.test(image)) return [];
                const stops: Colour[] = [];
                for (const match of image.matchAll(
                    /rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b/gi,
                )) {
                    const parsed = parseColour(match[0]);
                    if (parsed) stops.push(parsed);
                }
                return stops;
            };

            const backgroundInfoCache = new WeakMap<
                Element,
                { colour: Colour | null; stops: Colour[] }
            >();
            const backgroundInfoOf = (
                element: Element,
            ): { colour: Colour | null; stops: Colour[] } => {
                let info = backgroundInfoCache.get(element);
                if (!info) {
                    const style = styleOf(element);
                    info = {
                        colour: parseColour(style.backgroundColor),
                        stops: gradientStops(style.backgroundImage),
                    };
                    backgroundInfoCache.set(element, info);
                }
                return info;
            };

            const backdropCache = new WeakMap<Element, [number, number, number][]>();
            const baseRgb =
                parseColour(baseBackground)?.rgb ?? ([15, 23, 42] as [number, number, number]);
            const backdropsOf = (element: Element): [number, number, number][] => {
                const cached = backdropCache.get(element);
                if (cached) return cached;
                const chain: Element[] = [];
                for (
                    let current: Element | null = element;
                    current;
                    current = current.parentElement
                ) {
                    chain.unshift(current);
                }
                let candidates: [number, number, number][] = [baseRgb];
                for (const current of chain) {
                    const info = backgroundInfoOf(current);
                    const next: [number, number, number][] = [];
                    for (const base of candidates) {
                        const under =
                            info.colour && info.colour.alpha > 0
                                ? blend(info.colour.rgb, base, info.colour.alpha)
                                : base;
                        if (info.stops.length > 0) {
                            for (const stop of info.stops) {
                                next.push(blend(stop.rgb, under, stop.alpha));
                            }
                        } else {
                            next.push(under);
                        }
                    }
                    const seen = new Set<string>();
                    candidates = next
                        .filter((colour) => {
                            const key = colour.map((channel) => Math.round(channel)).join(",");
                            if (seen.has(key)) return false;
                            seen.add(key);
                            return true;
                        })
                        .slice(0, 32);
                    if (candidates.length === 0) candidates = [baseRgb];
                }
                backdropCache.set(element, candidates);
                return candidates;
            };

            const strictVisible = (element: Element): boolean => {
                const style = styleOf(element);
                if (
                    style.display === "none" ||
                    style.visibility === "hidden" ||
                    style.visibility === "collapse"
                ) {
                    return false;
                }
                const rect = element.getBoundingClientRect();
                if (rect.width <= 1 || rect.height <= 1) return false;
                if (
                    style.clip === "rect(0px, 0px, 0px, 0px)" ||
                    style.clip === "rect(0, 0, 0, 0)" ||
                    style.clipPath === "inset(50%)" ||
                    style.clipPath === "inset(100%)"
                ) {
                    return false;
                }
                return true;
            };

            const focusableRendered = (element: Element): boolean => {
                const style = styleOf(element);
                if (style.display === "none" || style.visibility === "hidden") {
                    return false;
                }
                const rect = element.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            };

            const cumulativeOpacity = (element: Element): number => {
                let opacity = 1;
                for (
                    let current: Element | null = element;
                    current;
                    current = current.parentElement
                ) {
                    opacity *= Number(styleOf(current).opacity || 1);
                }
                return opacity;
            };

            // 1. Every visible text node, excluding hidden/decorative and
            //    disabled text (disabled controls have their own 3:1 floor).
            const skippedTextAncestor =
                ".sr-only, [aria-hidden='true'], :disabled, [disabled], [aria-disabled='true'], .disabled, .disabled-row, .unavailable";
            const seenTextElements = new Set<Element>();
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            let node: Node | null;
            while ((node = walker.nextNode())) {
                if (!(node.textContent ?? "").trim()) continue;
                const element = node.parentElement;
                if (!element || seenTextElements.has(element)) continue;
                seenTextElements.add(element);
                if (
                    ["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA"].includes(
                        element.tagName,
                    )
                ) {
                    continue;
                }
                if (element.closest(skippedTextAncestor)) continue;
                const insideSvg = !!element.closest("svg");
                if (insideSvg && !element.closest("text, tspan")) continue;
                if (!strictVisible(element)) continue;

                const style = styleOf(element);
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

            // 2. Disabled / unavailable controls and wrappers: buttons,
            //    inputs and wrapper states are measured with their opacity
            //    composited over every outer backdrop, requiring 3:1.
            const disabledRootSelector = [
                ":disabled",
                "[disabled]",
                "[aria-disabled='true']",
                ".unavailable",
                ".disabled",
                ".disabled-row",
            ].join(",");
            const disabledRoots = Array.from(
                document.querySelectorAll<HTMLElement>(disabledRootSelector),
            ).filter(
                (element) =>
                    strictVisible(element) &&
                    !element.parentElement?.closest(disabledRootSelector),
            );
            expectedDisabled = disabledRoots.length;

            for (const root of disabledRoots) {
                const outerBackdrops = backdropsOf(root.parentElement ?? root);
                if (outerBackdrops.length === 0) continue;
                const foregroundElements: Array<{ element: Element; colour: Colour }> = [];
                const rootStyle = styleOf(root);
                const rootColour = parseColour(
                    root.closest("svg") ? rootStyle.fill : rootStyle.color,
                );
                if (rootColour) foregroundElements.push({ element: root, colour: rootColour });

                const rootWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
                let textNode: Node | null;
                const seenDisabledElements = new Set<Element>([root]);
                while ((textNode = rootWalker.nextNode())) {
                    if (!(textNode.textContent ?? "").trim()) continue;
                    const element = textNode.parentElement;
                    if (!element || seenDisabledElements.has(element)) continue;
                    seenDisabledElements.add(element);
                    if (
                        ["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA"].includes(
                            element.tagName,
                        )
                    ) {
                        continue;
                    }
                    if (element.closest(".sr-only, [aria-hidden='true']")) continue;
                    const insideSvg = !!element.closest("svg");
                    if (insideSvg && !element.closest("text, tspan")) continue;
                    const style = styleOf(element);
                    const colour = parseColour(
                        insideSvg
                            ? style.fill === "currentColor"
                                ? style.color
                                : style.fill
                            : style.color,
                    );
                    if (colour) foregroundElements.push({ element, colour });
                }

                let measured = false;
                for (const { element, colour } of foregroundElements) {
                    let fill: Colour | null = null;
                    for (
                        let current: Element | null = element;
                        current;
                        current = current.parentElement
                    ) {
                        const background = parseColour(styleOf(current).backgroundColor);
                        if (background && background.alpha > 0) {
                            fill = background;
                            break;
                        }
                        if (current === root) break;
                    }
                    const opacity = cumulativeOpacity(element);
                    if (opacity <= 0.01) continue;
                    measured = true;
                    for (const backdrop of outerBackdrops) {
                        const fillBase =
                            fill && fill.alpha > 0
                                ? blend(fill.rgb, backdrop, fill.alpha)
                                : backdrop;
                        const fillAfterOpacity = blend(fillBase, backdrop, opacity);
                        const textGroup = blend(colour.rgb, fillBase, colour.alpha);
                        const textAfterOpacity = blend(textGroup, backdrop, opacity);
                        const value = ratio(fillAfterOpacity, textAfterOpacity);
                        if (value < 3) {
                            violations.push(
                                `disabled ${describe(root)} (${describe(element)}) ` +
                                    `${value.toFixed(2)}:1 < 3:1 opacity ${opacity.toFixed(2)} ` +
                                    `on rgb(${backdrop.join(",")})`,
                            );
                        }
                    }
                }
                if (measured) disabledSamples += 1;
            }

            // 3. Input boundaries: every present side (or a visible focus/field
            //    shadow) must be distinguishable from the outer surface and
            //    the field fill (WCAG 1.4.11, 3:1).
            const inputElements = Array.from(
                document.querySelectorAll<HTMLElement>(
                    "input:not([type='hidden']):not([type='checkbox']):not([type='radio']):not([type='range']):not([type='color']):not([type='file']), select, textarea",
                ),
            );
            for (const element of inputElements) {
                if (element.matches(":disabled")) continue;
                if (element.getAttribute("aria-disabled") === "true") continue;
                if (!strictVisible(element)) continue;
                expectedInputs += 1;
                const readSides = (boundary: Element) => {
                    const style = styleOf(boundary);
                    return [
                        {
                            property: "border-top",
                            width: parseFloat(style.borderTopWidth),
                            color: style.borderTopColor,
                            borderStyle: style.borderTopStyle,
                        },
                        {
                            property: "border-right",
                            width: parseFloat(style.borderRightWidth),
                            color: style.borderRightColor,
                            borderStyle: style.borderRightStyle,
                        },
                        {
                            property: "border-bottom",
                            width: parseFloat(style.borderBottomWidth),
                            color: style.borderBottomColor,
                            borderStyle: style.borderBottomStyle,
                        },
                        {
                            property: "border-left",
                            width: parseFloat(style.borderLeftWidth),
                            color: style.borderLeftColor,
                            borderStyle: style.borderLeftStyle,
                        },
                    ].filter(
                        (side) =>
                            side.width > 0 &&
                            side.borderStyle !== "none" &&
                            side.borderStyle !== "hidden",
                    );
                };
                const shadowColours = (shadow: string): string[] =>
                    shadow && shadow !== "none"
                        ? Array.from(
                              shadow.matchAll(
                                  /rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b/gi,
                              ),
                              (match) => match[0],
                          )
                        : [];

                let boundary: Element = element;
                let sides = readSides(boundary);
                let shadows = shadowColours(styleOf(boundary).boxShadow);
                for (
                    let depth = 0;
                    sides.length === 0 &&
                    shadows.length === 0 &&
                    boundary.parentElement &&
                    depth < 2;
                    depth++
                ) {
                    const parent = boundary.parentElement;
                    const parentClass =
                        typeof parent.className === "string" ? parent.className : "";
                    if (!/(?:input|field|control|wrapper)/i.test(parentClass)) break;
                    boundary = parent;
                    sides = readSides(boundary);
                    shadows = shadowColours(styleOf(boundary).boxShadow);
                }
                inputSamples += 1;
                if (sides.length === 0 && shadows.length === 0) {
                    violations.push(
                        `input boundary ${describe(element)} has no visible border or shadow`,
                    );
                    continue;
                }
                const boundaryStyle = styleOf(boundary);
                const outerBackdrops = backdropsOf(boundary.parentElement ?? boundary);
                if (outerBackdrops.length === 0) continue;
                const fill = parseColour(boundaryStyle.backgroundColor);
                const checkIndicator = (
                    raw: string,
                    label: string,
                ): void => {
                    const indicator = parseColour(raw);
                    if (!indicator) return;
                    for (const outer of outerBackdrops) {
                        const indicatorRendered = blend(
                            indicator.rgb,
                            outer,
                            indicator.alpha,
                        );
                        const inner =
                            fill && fill.alpha > 0
                                ? blend(fill.rgb, outer, fill.alpha)
                                : outer;
                        const value = Math.min(
                            ratio(indicatorRendered, outer),
                            ratio(indicatorRendered, inner),
                        );
                        if (value < 3) {
                            violations.push(
                                `input boundary ${describe(element)} ${label} ` +
                                    `${value.toFixed(2)}:1 < 3:1 ${raw}`,
                            );
                        }
                    }
                };
                if (sides.length > 0) {
                    for (const side of sides) {
                        checkIndicator(side.color, side.property);
                    }
                } else {
                    for (const shadow of shadows) {
                        checkIndicator(shadow, "box-shadow");
                    }
                }
            }

            // 3b. Placeholders: visible placeholder text must meet AA,
            //     including the pseudo-element's own opacity.
            const placeholderElements = Array.from(
                document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
                    "input[placeholder], textarea[placeholder]",
                ),
            );
            for (const element of placeholderElements) {
                if (element.matches(":disabled")) continue;
                if (element.getAttribute("aria-disabled") === "true") continue;
                if (!strictVisible(element)) continue;
                if (element.value && element.value.length > 0) continue;
                expectedPlaceholders += 1;
                const placeholderStyle = getComputedStyle(element, "::placeholder");
                const colour = parseColour(placeholderStyle.color);
                if (!colour) continue;
                const opacity =
                    cumulativeOpacity(element) *
                    Number(placeholderStyle.opacity || "1");
                if (colour.alpha * opacity <= 0.01) continue;
                placeholderSamples += 1;
                for (const backdrop of backdropsOf(element)) {
                    const rendered = blend(
                        colour.rgb,
                        backdrop,
                        colour.alpha * opacity,
                    );
                    const value = ratio(rendered, backdrop);
                    if (value < 4.5) {
                        violations.push(
                            `placeholder ${describe(element)} ${value.toFixed(2)}:1 < 4.5:1 ` +
                                `${placeholderStyle.color} opacity ${opacity.toFixed(2)}`,
                        );
                    }
                }
            }

            // 4. Focus indicators: deterministic per-category representative
            //    controls; compare focused vs resting style on the target and
            //    its related siblings/children (peer-focus-visible rings).
            const focusStyles = (element: Element) => {
                const style = styleOf(element);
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
                    borderTopStyle: style.borderTopStyle,
                    borderRightStyle: style.borderRightStyle,
                    borderBottomStyle: style.borderBottomStyle,
                    borderLeftStyle: style.borderLeftStyle,
                };
            };
            const shadowColours = (shadow: string): string[] =>
                shadow && shadow !== "none"
                    ? Array.from(
                          shadow.matchAll(
                              /rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b/gi,
                          ),
                          (match) => match[0],
                      )
                    : [];

            const focusableSelector =
                "input:not([type='hidden']):not(:disabled):not([aria-disabled='true']), " +
                "select:not(:disabled):not([aria-disabled='true']), " +
                "textarea:not(:disabled):not([aria-disabled='true']), " +
                "button:not(:disabled):not([aria-disabled='true']), " +
                "a[href]:not([aria-disabled='true']), " +
                "[tabindex]:not([tabindex='-1']):not([aria-disabled='true'])";
            const allFocusables = Array.from(
                document.querySelectorAll<HTMLElement>(focusableSelector),
            ).filter(focusableRendered);
            const selectedFocusables: HTMLElement[] = [];
            const selectedSet = new Set<HTMLElement>();
            const addFocusable = (element: HTMLElement): void => {
                if (selectedFocusables.length >= 12 || selectedSet.has(element)) return;
                selectedSet.add(element);
                selectedFocusables.push(element);
            };
            for (const selector of focusSelectors) {
                const candidate = allFocusables.find(
                    (element) =>
                        element.matches(selector) && !selectedSet.has(element),
                );
                if (candidate) addFocusable(candidate);
            }
            const remaining = allFocusables.filter((element) => !selectedSet.has(element));
            const slots = Math.max(0, 12 - selectedFocusables.length);
            for (let index = 0; index < slots && index < remaining.length; index++) {
                const position = Math.min(
                    remaining.length - 1,
                    Math.floor((index * remaining.length) / slots),
                );
                addFocusable(remaining[position]);
            }
            expectedFocus = selectedFocusables.length;

            const relatedElements = (target: HTMLElement): Element[] => {
                const related = new Set<Element>([target]);
                for (const child of Array.from(target.children)) related.add(child);
                const parent = target.parentElement;
                if (parent) {
                    related.add(parent);
                    for (const sibling of Array.from(parent.children)) {
                        related.add(sibling);
                        for (const child of Array.from(sibling.children)) {
                            related.add(child);
                        }
                    }
                }
                return [...related];
            };

            for (const target of selectedFocusables) {
                const related = relatedElements(target);
                const before = new Map<Element, ReturnType<typeof focusStyles>>();
                for (const element of related) before.set(element, focusStyles(element));
                target.focus({ focusVisible: true });
                if (document.activeElement !== target) {
                    violations.push(`focus ${describe(target)} could not be focused`);
                    target.blur();
                    continue;
                }
                focusSamples += 1;
                const indicators: Array<{ raw: string; element: Element }> = [];
                for (const element of related) {
                    const previous = before.get(element);
                    if (!previous) continue;
                    const current = focusStyles(element);
                    const outlineVisible =
                        current.outlineStyle !== "none" &&
                        current.outlineStyle !== "hidden" &&
                        parseFloat(current.outlineWidth) > 0;
                    if (
                        outlineVisible &&
                        (previous.outlineStyle !== current.outlineStyle ||
                            previous.outlineWidth !== current.outlineWidth ||
                            previous.outlineColor !== current.outlineColor)
                    ) {
                        indicators.push({ raw: current.outlineColor, element });
                    }
                    if (
                        current.boxShadow !== "none" &&
                        current.boxShadow !== previous.boxShadow
                    ) {
                        for (const raw of shadowColours(current.boxShadow)) {
                            indicators.push({ raw, element });
                        }
                    }
                    const sides = [
                        "borderTop",
                        "borderRight",
                        "borderBottom",
                        "borderLeft",
                    ] as const;
                    for (const prefix of sides) {
                        const colorKey = `${prefix}Color` as const;
                        const widthKey = `${prefix}Width` as const;
                        const styleKey = `${prefix}Style` as const;
                        if (
                            parseFloat(current[widthKey]) > 0 &&
                            current[styleKey] !== "none" &&
                            current[styleKey] !== "hidden" &&
                            (current[colorKey] !== previous[colorKey] ||
                                current[widthKey] !== previous[widthKey] ||
                                current[styleKey] !== previous[styleKey])
                        ) {
                            indicators.push({ raw: current[colorKey], element });
                        }
                    }
                }
                const visibleIndicators = indicators
                    .map((entry) => ({
                        raw: entry.raw,
                        element: entry.element,
                        colour: parseColour(entry.raw),
                    }))
                    .filter(
                        (
                            entry,
                        ): entry is {
                            raw: string;
                            element: Element;
                            colour: Colour;
                        } => entry.colour !== null && entry.colour.alpha > 0,
                    );
                if (visibleIndicators.length === 0) {
                    violations.push(
                        `focus ${describe(target)} has no visible indicator`,
                    );
                } else {
                    const evaluations = visibleIndicators.map((entry) => {
                        const backdrops = backdropsOf(
                            entry.element.parentElement ?? entry.element,
                        );
                        let minimum = Number.POSITIVE_INFINITY;
                        let worstBackdrop = backdrops[0] ?? [15, 23, 42];
                        for (const backdrop of backdrops) {
                            const rendered = blend(
                                entry.colour.rgb,
                                backdrop,
                                entry.colour.alpha,
                            );
                            const value = ratio(rendered, backdrop);
                            if (value < minimum) {
                                minimum = value;
                                worstBackdrop = backdrop;
                            }
                        }
                        return { entry, minimum, worstBackdrop };
                    });
                    // A decorative drop-shadow may coexist with the actual ring;
                    // one readable indicator for the target is enough.
                    if (!evaluations.some((entry) => entry.minimum >= 3)) {
                        for (const { entry, minimum, worstBackdrop } of evaluations) {
                            violations.push(
                                `focus ${describe(target)} (${describe(entry.element)}) ` +
                                    `${minimum.toFixed(2)}:1 < 3:1 ${entry.raw} on rgb(${worstBackdrop.join(",")})`,
                            );
                        }
                    }
                }
                target.blur();
            }

            if (unparsedColours.size > 0) {
                violations.push(
                    `unparsed computed colours: ${[...unparsedColours]
                        .slice(0, 10)
                        .join("; ")}`,
                );
            }

            return {
                textSamples,
                disabledSamples,
                inputSamples,
                focusSamples,
                placeholderSamples,
                expectedDisabled,
                expectedInputs,
                expectedFocus,
                expectedPlaceholders,
                violations,
            };
        },
        { baseBackground: background, focusSelectors },
    );
}

for (const screen of SCREENS) {
    test(`${screen.name} meets contrast in every shipped theme`, async ({
        page,
        context,
    }) => {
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
        const screenRoot = page.locator(screen.ready).first();
        await screenRoot.waitFor({ state: "visible", timeout: 15_000 });
        await expect(screenRoot, `${screen.name} screen root is visible`).toBeVisible();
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
        let totalText = 0;
        let totalFocus = 0;
        const perTheme: Array<{ theme: string; result: MeasureResult }> = [];

        for (const [theme, background] of THEMES) {
            const result = await measureRenderedTheme(
                page,
                theme,
                background,
                screen.focusSelectors,
            );
            perTheme.push({ theme, result });
            totalText += result.textSamples;
            totalFocus += result.focusSamples;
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
                `${screen.name}/${theme} visible text samples`,
            ).toBeGreaterThanOrEqual(screen.min.text);
            expect(
                result.focusSamples,
                `${screen.name}/${theme} focus indicator samples`,
            ).toBeGreaterThanOrEqual(screen.min.focus);
            if (screen.min.inputs > 0) {
                expect(
                    result.inputSamples,
                    `${screen.name}/${theme} input boundary samples`,
                ).toBeGreaterThanOrEqual(screen.min.inputs);
            }
            if (screen.min.disabled > 0) {
                expect(
                    result.disabledSamples,
                    `${screen.name}/${theme} disabled control samples`,
                ).toBeGreaterThanOrEqual(screen.min.disabled);
            }
            if (screen.min.placeholders > 0) {
                expect(
                    result.placeholderSamples,
                    `${screen.name}/${theme} placeholder samples`,
                ).toBeGreaterThanOrEqual(screen.min.placeholders);
            }
            expect(
                result.focusSamples,
                `${screen.name}/${theme} every selected focus target was measured`,
            ).toBe(result.expectedFocus);
            if (result.expectedDisabled > 0) {
                expect(
                    result.disabledSamples,
                    `${screen.name}/${theme} disabled controls present were measured`,
                ).toBeGreaterThan(0);
            }
            if (result.expectedInputs > 0) {
                expect(
                    result.inputSamples,
                    `${screen.name}/${theme} inputs present were measured`,
                ).toBeGreaterThan(0);
            }
            if (result.expectedPlaceholders > 0) {
                expect(
                    result.placeholderSamples,
                    `${screen.name}/${theme} placeholders present were measured`,
                ).toBeGreaterThan(0);
            }
        }
        expect(failures, "rendered contrast failures").toEqual([]);
        expect(totalText, "the sweep measured visible text").toBeGreaterThan(0);
        expect(totalFocus, "the sweep measured focus indicators").toBeGreaterThan(0);
    });
}
