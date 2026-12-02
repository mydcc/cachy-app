// @vitest-environment happy-dom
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
 * FEAT-0685 — the frame's text-size control has to reach the content.
 *
 * `WindowFrame` has always applied a px `font-size` to `.window-content`, but
 * the app's type scale is the Tailwind token scale (v4 emits
 * `font-size: var(--text-sm)`), so a px size on the wrapper does not touch it:
 * the control would appear and do nothing for the prose. The frame therefore
 * also publishes `--text-scale`, the size relative to the window default, which
 * the tokens in `themes.css` multiply by. This pins both halves.
 *
 * The window used here opts into the control the same way the readers and the
 * Academy do; whether the Academy *opts in* is pinned separately in
 * `WindowRegistry.test.ts`.
 *
 * BUG-0710 — header controls raise their window: pressing one must reach the
 * frame's focus handler, and keyboard activation must do the same. Escape is
 * the one key the control group does not swallow.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import en from "../../../locales/locales/en.json";

function lookup(key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
}

/**
 * The real `$_` substitutes `{name}` placeholders from the second argument; the
 * mock has to do the same, or a test cannot tell a reason that names its bound
 * from one that leaves the placeholder in.
 *
 * Supported subset: simple `{name}` interpolation only. No ICU plurals or
 * `select` — a message that needs those would render its raw template here.
 */
function translate(key: string, vars?: { values?: Record<string, unknown> }): string {
    const template = lookup(key) ?? key;
    if (!vars?.values) return template;
    return Object.entries(vars.values).reduce(
        (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
        template,
    );
}

vi.mock("../../../locales/i18n", async () => {
    const { readable } = await import("svelte/store");
    return {
        _: readable(translate),
        locale: readable("en"),
        setLocale: vi.fn(),
    };
});

import WindowFrame from "./WindowFrame.svelte";
import {
    WINDOW_FONT_MAX,
    WINDOW_FONT_MIN,
    WINDOW_ZOOM_MAX,
    WINDOW_ZOOM_MIN,
    WindowBase,
} from "../../../lib/windows/WindowBase.svelte";
import { windowManager } from "../../../lib/windows/WindowManager.svelte";
import { Z_LAYERS } from "../../../lib/windows/zLayers";
import { settingsState } from "../../../stores/settings.svelte";
import { DEFAULT_WINDOW_FONT_SIZE } from "../../../lib/constants";
import EmptyStub from "../../../tests/helpers/EmptyStub.svelte";
import ModalHostContent from "../../../tests/helpers/ModalHostContent.svelte";
import { loadWindowView, resetWindowViewLoadersForTests } from "./windowViewLoaders";

/** A window that opts into the font-size control, as the readers and the Academy do. */
class ProbeWindow extends WindowBase {
    constructor() {
        super({ title: "Probe", windowType: "guide" });
        /*
         * Set on the instance rather than inherited from a window type: the
         * constructor copies only a fixed list of options (`allowFontSize` is not
         * in it), so relying on `windowType` would make this test's precondition
         * another window's config, and its failure message would name that other
         * window.
         */
        this.allowFontSize = true;
    }

    get component() {
        return EmptyStub;
    }
}

/** A window type that never opted in. */
class PlainWindow extends WindowBase {
    constructor() {
        super({ title: "Plain", windowType: "window" });
    }

    get component() {
        return EmptyStub;
    }
}

let host: HTMLElement | null = null;
let component: Record<string, unknown> | null = null;

function mountFrame(win: WindowBase = new ProbeWindow()): {
    content: () => HTMLElement;
    win: WindowBase;
} {
    host = document.createElement("div");
    document.body.appendChild(host);

    component = mount(WindowFrame, { target: host, props: { window: win } }) as never;
    flushSync();

    const content = () => {
        const element = host?.querySelector<HTMLElement>(".window-content");
        if (!element) throw new Error("the frame rendered no content element");
        return element;
    };
    content();
    return { content, win };
}

beforeEach(() => {
    // The frame persists geometry under the window's own key. A fresh window
    // must not inherit the previous case's pinned snapshot, or the pin-restore
    // assertions become order-dependent.
    localStorage.clear();
});

afterEach(() => {
    vi.restoreAllMocks();
    if (component) unmount(component as never);
    component = null;
    host?.remove();
    host = null;
});

describe("FEAT-0685 — the text-size control reaches the window content", () => {
    it("publishes the plain size and the scale factor the type tokens read", () => {
        const { content, win } = mountFrame();

        // At the default size the factor is exactly 1: nothing moves until the
        // trader steps it.
        expect(content().style.fontSize).toBe(`${DEFAULT_WINDOW_FONT_SIZE}px`);
        expect(content().style.getPropertyValue("--text-scale")).toBe("1");

        // One step up: the plain size grows for text that inherits, and the
        // factor grows with it for text sized by the type scale.
        win.setFontSize(DEFAULT_WINDOW_FONT_SIZE + 1);
        flushSync();

        expect(content().style.fontSize).toBe(`${DEFAULT_WINDOW_FONT_SIZE + 1}px`);
        expect(content().style.getPropertyValue("--text-scale")).toBe(
            String((DEFAULT_WINDOW_FONT_SIZE + 1) / DEFAULT_WINDOW_FONT_SIZE),
        );
    });

    it("clamps the size the same way the control does", () => {
        const { content, win } = mountFrame();

        win.setFontSize(4);
        flushSync();
        expect(content().style.fontSize).toBe("8px");

        win.setFontSize(99);
        flushSync();
        expect(content().style.fontSize).toBe("32px");
    });

    it("renders the two buttons for a window that opted in, and steps by one", () => {
        const { win } = mountFrame();
        const button = (label: string) =>
            host?.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`) ?? null;

        const increase = button(lookup("windows.aria.increaseFont"));
        expect(increase, "the window rendered no A+ button").not.toBeNull();
        expect(button(lookup("windows.aria.decreaseFont"))).not.toBeNull();

        const before = win.fontSize;
        increase!.click();
        flushSync();

        expect(win.fontSize).toBe(before + 1);
    });

    it("renders no control for a window that never opted in", () => {
        // The flag is the only reason the buttons exist, so an opted-out window
        // must render none — and must not scale, whatever its stored size says.
        const { content } = mountFrame(new PlainWindow());

        expect(host?.querySelector(`[aria-label="${lookup("windows.aria.increaseFont")}"]`)).toBeNull();
        expect(host?.querySelector(`[aria-label="${lookup("windows.aria.decreaseFont")}"]`)).toBeNull();
        expect(content().style.getPropertyValue("--text-scale")).toBe("1");
    });

    it("publishes a usable factor even for a size the setter would never allow", () => {
        const { content, win } = mountFrame();

        // A legacy or hand-edited store can hold anything. `NaN` is the dangerous
        // one: it is *set*, so the tokens' `var(…, 1)` fallback cannot rescue
        // them and every sized element in the window would lose its size.
        win.fontSize = Number.NaN;
        flushSync();
        expect(content().style.getPropertyValue("--text-scale")).toBe("1");

        win.fontSize = 0;
        flushSync();
        expect(content().style.getPropertyValue("--text-scale")).toBe("1");
    });
});

describe("BUG-0710 — a header control raises its window", () => {
    it("brings the window to front when a header control is pressed", () => {
        const win = new ProbeWindow();
        const action = vi.fn();
        win.headerControls = [{ label: "5m", active: true, action }];
        mountFrame(win);

        const control = host?.querySelector<HTMLButtonElement>(".header-ctrl-btn");
        const frame = host?.querySelector<HTMLElement>(".window-frame");
        expect(control, "the frame rendered no header control").not.toBeNull();
        expect(frame, "the frame rendered no window element").not.toBeNull();

        const bringToFront = vi.spyOn(windowManager, "bringToFront");
        control!.dispatchEvent(
            new Event("pointerdown", { bubbles: true, cancelable: true }),
        );
        flushSync();

        // Pressing a control is a press inside the window, not a special case:
        // the frame's own focus handler has to see it.
        expect(bringToFront).toHaveBeenCalledWith(win.id);
        expect(action).not.toHaveBeenCalled();
        // ... and the header's drag guard still keeps the control from
        // starting a window drag.
        expect(frame!.classList.contains("dragging")).toBe(false);

        // bringToFront() sets isFocused; the click guard must not raise twice.
        win.isFocused = true;
        control!.click();
        flushSync();
        expect(action).toHaveBeenCalledTimes(1);
        expect(bringToFront).toHaveBeenCalledTimes(1);
    });

    it("brings the window to front on keyboard activation", () => {
        const win = new ProbeWindow();
        const action = vi.fn();
        win.headerControls = [{ label: "5m", active: true, action }];
        mountFrame(win);

        const control = host?.querySelector<HTMLButtonElement>(".header-ctrl-btn");
        expect(control, "the frame rendered no header control").not.toBeNull();

        const bringToFront = vi.spyOn(windowManager, "bringToFront");
        win.isFocused = false;
        control!.focus();
        control!.click();
        flushSync();

        // Tab/Enter produces no pointerdown, so the click handler owns the
        // raise for the keyboard path.
        expect(bringToFront).toHaveBeenCalledWith(win.id);
        expect(action).toHaveBeenCalledTimes(1);
    });

    it("lets Escape through but keeps other keys inside the control group", () => {
        const win = new ProbeWindow();
        win.headerControls = [{ label: "5m", active: true, action: vi.fn() }];
        mountFrame(win);

        const control = host?.querySelector<HTMLButtonElement>(".header-ctrl-btn");
        expect(control, "the frame rendered no header control").not.toBeNull();
        control!.focus();

        const reachedWindow = vi.fn();
        window.addEventListener("keydown", reachedWindow);

        control!.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "Escape",
                bubbles: true,
                cancelable: true,
            }),
        );
        expect(reachedWindow).toHaveBeenCalledTimes(1);

        control!.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "a",
                bubbles: true,
                cancelable: true,
            }),
        );
        expect(reachedWindow).toHaveBeenCalledTimes(1);

        window.removeEventListener("keydown", reachedWindow);
    });

    it("still starts a drag from the header background", () => {
        mountFrame();
        const frame = host?.querySelector<HTMLElement>(".window-frame");
        const header = host?.querySelector<HTMLElement>(".window-header");
        expect(frame, "the frame rendered no window element").not.toBeNull();
        expect(header, "the frame rendered no header").not.toBeNull();

        header!.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                clientX: 100,
                clientY: 100,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(frame!.classList.contains("dragging")).toBe(true);

        header!.dispatchEvent(
            new PointerEvent("pointerup", { pointerId: 1, bubbles: true }),
        );
        flushSync();
        expect(frame!.classList.contains("dragging")).toBe(false);
    });
});

describe("FEAT-0616 — magnetic edge snapping", () => {
    it("previews an edge, cancels when leaving it, and pins on release", () => {
        const oldWidth = window.innerWidth;
        const oldHeight = window.innerHeight;
        Object.defineProperty(window, "innerWidth", {
            value: 1024,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: 768,
            configurable: true,
        });

        try {
            const { win } = mountFrame();
            win.isPinned = false;
            win.pinSide = "none";
            win.x = 100;
            win.y = 100;
            win.width = 640;
            win.height = 480;
            flushSync();

            const header = host!.querySelector<HTMLElement>(".window-header");
            expect(header).not.toBeNull();
            header!.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 500,
                    clientY: 100,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            flushSync();

            header!.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 10,
                    clientY: 100,
                    bubbles: true,
                }),
            );
            flushSync();

            const preview =
                host!.querySelector<HTMLElement>(".snap-preview");
            expect(preview).not.toBeNull();
            expect(preview!.style.width).toBe("512px");
            expect(preview!.style.height).toBe("768px");

            header!.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 500,
                    clientY: 100,
                    bubbles: true,
                }),
            );
            flushSync();
            expect(host!.querySelector(".snap-preview")).toBeNull();

            header!.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 10,
                    clientY: 100,
                    bubbles: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 1,
                    clientX: 10,
                    clientY: 100,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(host!.querySelector(".snap-preview")).toBeNull();
            expect(win.isPinned).toBe(true);
            expect(win.pinSide).toBe("left");
            expect(win.x).toBe(0);
            expect(win.y).toBe(0);
            expect(win.width).toBe(512);
            expect(win.height).toBe(768);
        } finally {
            Object.defineProperty(window, "innerWidth", {
                value: oldWidth,
                configurable: true,
            });
            Object.defineProperty(window, "innerHeight", {
                value: oldHeight,
                configurable: true,
            });
        }
    });

    it("offers the same snap actions from the keyboard", () => {
        const { win } = mountFrame();
        const frame = host!.querySelector<HTMLElement>(".window-frame");
        expect(frame).not.toBeNull();
        expect(frame!.getAttribute("aria-keyshortcuts")).toContain(
            "Alt+Shift+ArrowRight",
        );
        expect(frame!.getAttribute("aria-keyshortcuts")).toContain(
            "Alt+Shift+ArrowUp",
        );
        expect(
            frame!
                .getAttribute("aria-keyshortcuts")!
                .split(/\s+/)
                .sort(),
        ).toEqual([
            "Alt+Shift+ArrowDown",
            "Alt+Shift+ArrowLeft",
            "Alt+Shift+ArrowRight",
            "Alt+Shift+ArrowUp",
        ]);

        win.isFocused = true;
        flushSync();
        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowRight",
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();

        expect(win.isPinned).toBe(true);
        expect(win.pinSide).toBe("right");
        expect(win.x).toBe(window.innerWidth / 2);

        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowUp",
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.pinSide).toBe("top-right");
        expect(win.y).toBe(0);
        expect(win.height).toBe(Math.round(window.innerHeight / 2));

        // A corner collapses back to the half on the pressed axis.
        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowUp",
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.pinSide).toBe("top");

        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowLeft",
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.pinSide).toBe("top-left");
        expect(frame!.classList.contains("pinned-top-left")).toBe(true);
    });

    it("previews and commits a top half", () => {
        const oldWidth = window.innerWidth;
        const oldHeight = window.innerHeight;
        Object.defineProperty(window, "innerWidth", {
            value: 1024,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: 768,
            configurable: true,
        });

        try {
            const { win } = mountFrame();
            win.x = 100;
            win.y = 100;
            win.width = 640;
            win.height = 480;
            flushSync();

            const header = host!.querySelector<HTMLElement>(".window-header");
            expect(header).not.toBeNull();

            header!.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 500,
                    clientY: 100,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 512,
                    clientY: 10,
                    bubbles: true,
                }),
            );
            flushSync();

            const preview =
                host!.querySelector<HTMLElement>(".snap-preview");
            expect(preview).not.toBeNull();
            expect(preview!.style.left).toBe("0px");
            expect(preview!.style.top).toBe("0px");
            expect(preview!.style.width).toBe("1024px");
            expect(preview!.style.height).toBe("384px");

            header!.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 1,
                    clientX: 512,
                    clientY: 10,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(true);
            expect(win.pinSide).toBe("top");
            expect(win.x).toBe(0);
            expect(win.y).toBe(0);
            expect(win.width).toBe(1024);
            expect(win.height).toBe(384);
        } finally {
            Object.defineProperty(window, "innerWidth", {
                value: oldWidth,
                configurable: true,
            });
            Object.defineProperty(window, "innerHeight", {
                value: oldHeight,
                configurable: true,
            });
        }
    });

    it("previews and commits a bottom-right corner", () => {
        const oldWidth = window.innerWidth;
        const oldHeight = window.innerHeight;
        Object.defineProperty(window, "innerWidth", {
            value: 1024,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: 768,
            configurable: true,
        });

        try {
            const { win } = mountFrame();
            win.x = 100;
            win.y = 100;
            win.width = 640;
            win.height = 480;
            flushSync();

            const header = host!.querySelector<HTMLElement>(".window-header");
            expect(header).not.toBeNull();

            header!.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 500,
                    clientY: 100,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 1020,
                    clientY: 760,
                    bubbles: true,
                }),
            );
            flushSync();

            const preview =
                host!.querySelector<HTMLElement>(".snap-preview");
            expect(preview).not.toBeNull();
            expect(preview!.style.left).toBe("512px");
            expect(preview!.style.top).toBe("384px");
            expect(preview!.style.width).toBe("512px");
            expect(preview!.style.height).toBe("384px");

            header!.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 1,
                    clientX: 1020,
                    clientY: 760,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(true);
            expect(win.pinSide).toBe("bottom-right");
            expect(win.x).toBe(512);
            expect(win.y).toBe(384);
            expect(win.width).toBe(512);
            expect(win.height).toBe(384);
            const frame = host!.querySelector<HTMLElement>(".window-frame");
            expect(frame!.classList.contains("pinned-bottom-right")).toBe(
                true,
            );
        } finally {
            Object.defineProperty(window, "innerWidth", {
                value: oldWidth,
                configurable: true,
            });
            Object.defineProperty(window, "innerHeight", {
                value: oldHeight,
                configurable: true,
            });
        }
    });

    it("detaches a pinned window on the first drag movement", () => {
        const oldWidth = window.innerWidth;
        const oldHeight = window.innerHeight;
        Object.defineProperty(window, "innerWidth", {
            value: 1024,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: 768,
            configurable: true,
        });

        try {
            const { win } = mountFrame();
            win.x = 120;
            win.y = 90;
            win.width = 600;
            win.height = 480;
            win.snapToSide("left");
            flushSync();

            expect(win.isPinned).toBe(true);
            expect(win.width).toBe(512);

            const header = host!.querySelector<HTMLElement>(".window-header");
            expect(header).not.toBeNull();

            header!.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 200,
                    clientY: 50,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 400,
                    clientY: 50,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(false);
            // The drag keeps the tiled width and follows the pointer; it does
            // not jump back to the pre-snap rectangle.
            expect(win.x).toBe(200);
            expect(win.width).toBe(512);

            header!.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 1,
                    clientX: 400,
                    clientY: 50,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(false);
        } finally {
            Object.defineProperty(window, "innerWidth", {
                value: oldWidth,
                configurable: true,
            });
            Object.defineProperty(window, "innerHeight", {
                value: oldHeight,
                configurable: true,
            });
        }
    });

    it("keeps a pinned window pinned on a click without movement", () => {
        const { win } = mountFrame();
        win.snapToSide("left");
        flushSync();

        const header = host!.querySelector<HTMLElement>(".window-header");
        header!.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                clientX: 200,
                clientY: 50,
                bubbles: true,
                cancelable: true,
            }),
        );
        header!.dispatchEvent(
            new PointerEvent("pointerup", {
                pointerId: 1,
                clientX: 200,
                clientY: 50,
                bubbles: true,
            }),
        );
        flushSync();

        expect(win.isPinned).toBe(true);
    });

    it.each([
        [3, true, 0],
        [4, true, 0],
        [5, false, 5],
    ])(
        "detaches only beyond the 4 px threshold (%i px)",
        (dx, staysPinned, expectedX) => {
            const oldWidth = window.innerWidth;
            const oldHeight = window.innerHeight;
            Object.defineProperty(window, "innerWidth", {
                value: 1024,
                configurable: true,
            });
            Object.defineProperty(window, "innerHeight", {
                value: 768,
                configurable: true,
            });

            try {
                const { win } = mountFrame();
                win.snapToSide("left");
                flushSync();
                expect(win.width).toBe(512);

                const header =
                    host!.querySelector<HTMLElement>(".window-header");
                header!.dispatchEvent(
                    new PointerEvent("pointerdown", {
                        pointerId: 1,
                        clientX: 200,
                        clientY: 50,
                        bubbles: true,
                        cancelable: true,
                    }),
                );
                header!.dispatchEvent(
                    new PointerEvent("pointermove", {
                        pointerId: 1,
                        clientX: 200 + dx,
                        clientY: 50,
                        bubbles: true,
                    }),
                );
                flushSync();

                expect(win.isPinned).toBe(staysPinned);
                expect(win.x).toBe(expectedX);

                header!.dispatchEvent(
                    new PointerEvent("pointerup", {
                        pointerId: 1,
                        clientX: 200 + dx,
                        clientY: 50,
                        bubbles: true,
                    }),
                );
                flushSync();
            } finally {
                Object.defineProperty(window, "innerWidth", {
                    value: oldWidth,
                    configurable: true,
                });
                Object.defineProperty(window, "innerHeight", {
                    value: oldHeight,
                    configurable: true,
                });
            }
        },
    );

    it("keeps the pin when pointercancel arrives before the threshold", () => {
        const { win } = mountFrame();
        win.snapToSide("left");
        flushSync();

        const header = host!.querySelector<HTMLElement>(".window-header");
        header!.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                clientX: 200,
                clientY: 50,
                bubbles: true,
                cancelable: true,
            }),
        );
        header!.dispatchEvent(
            new PointerEvent("pointermove", {
                pointerId: 1,
                clientX: 203,
                clientY: 50,
                bubbles: true,
            }),
        );
        header!.dispatchEvent(
            new PointerEvent("pointercancel", {
                pointerId: 1,
                clientX: 203,
                clientY: 50,
                bubbles: true,
            }),
        );
        flushSync();

        expect(win.isPinned).toBe(true);
        expect(host!.querySelector(".dragging")).toBeNull();
    });

    it("keeps a detach when pointercancel arrives after the threshold", () => {
        const oldWidth = window.innerWidth;
        const oldHeight = window.innerHeight;
        Object.defineProperty(window, "innerWidth", {
            value: 1024,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: 768,
            configurable: true,
        });

        try {
            const { win } = mountFrame();
            win.snapToSide("left");
            flushSync();

            const header = host!.querySelector<HTMLElement>(".window-header");
            header!.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 200,
                    clientY: 50,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 206,
                    clientY: 50,
                    bubbles: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointercancel", {
                    pointerId: 1,
                    clientX: 206,
                    clientY: 50,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(false);
            expect(win.x).toBe(6);
            expect(host!.querySelector(".dragging")).toBeNull();
        } finally {
            Object.defineProperty(window, "innerWidth", {
                value: oldWidth,
                configurable: true,
            });
            Object.defineProperty(window, "innerHeight", {
                value: oldHeight,
                configurable: true,
            });
        }
    });

    it("offers a pin toggle while pinned and restores the floating geometry", () => {
        const { win } = mountFrame();
        win.x = 120;
        win.y = 90;
        win.width = 600;
        win.height = 480;
        win.snapToSide("left");
        flushSync();

        const frame = host!.querySelector<HTMLElement>(".window-frame");
        const unpin = host!.querySelector<HTMLButtonElement>(
            `[aria-label="${lookup("windows.aria.unpin")}"]`,
        );
        expect(unpin, "the pinned window rendered no unpin control").not.toBeNull();

        unpin!.click();
        flushSync();

        expect(win.isPinned).toBe(false);
        expect(win.x).toBe(120);
        expect(win.y).toBe(90);
        expect(win.width).toBe(600);
        expect(win.height).toBe(480);
        // The control stays mounted as the pin action; removing it between
        // the two clicks of a double-click would hand the second click to a
        // neighbour control.
        expect(frame!.style.left).toBe("120px");
        expect(frame!.style.width).toBe("600px");
        const pin = host!.querySelector<HTMLButtonElement>(
            `[aria-label="${lookup("windows.aria.pin")}"]`,
        );
        expect(pin, "the unpinned window lost its pin control").not.toBeNull();

        pin!.click();
        flushSync();
        expect(win.isPinned).toBe(true);

        // The second click of a double-click must not toggle a third time.
        pin!.dispatchEvent(
            new MouseEvent("click", { bubbles: true, detail: 2 }),
        );
        pin!.dispatchEvent(
            new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
        );
        flushSync();
        expect(win.isPinned).toBe(true);
        expect(win.isMaximized).toBe(false);
    });

    it("does not start a drag when the pin control is pressed", () => {
        const { win } = mountFrame();
        win.x = 120;
        win.y = 90;
        win.width = 600;
        win.height = 480;
        win.snapToSide("left");
        flushSync();

        const pin = host!.querySelector<HTMLButtonElement>(
            `[aria-label="${lookup("windows.aria.unpin")}"]`,
        );
        expect(pin).not.toBeNull();
        const frame = host!.querySelector<HTMLElement>(".window-frame");

        pin!.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                clientX: 20,
                clientY: 50,
                bubbles: true,
                cancelable: true,
            }),
        );
        pin!.dispatchEvent(
            new PointerEvent("pointermove", {
                pointerId: 1,
                clientX: 220,
                clientY: 50,
                bubbles: true,
            }),
        );
        flushSync();

        expect(win.isPinned).toBe(true);
        expect(win.x).toBe(0);
        expect(frame!.classList.contains("dragging")).toBe(false);
    });

    it("suppresses the double-click that follows a drag that moved the window", () => {
        const oldWidth = window.innerWidth;
        const oldHeight = window.innerHeight;
        Object.defineProperty(window, "innerWidth", {
            value: 1024,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: 768,
            configurable: true,
        });

        try {
            const { win } = mountFrame();
            win.snapToSide("left");
            flushSync();

            const header = host!.querySelector<HTMLElement>(".window-header");
            header!.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 200,
                    clientY: 50,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 206,
                    clientY: 50,
                    bubbles: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 1,
                    clientX: 206,
                    clientY: 50,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(false);
            expect(win.x).toBe(6);

            header!.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 2,
                    clientX: 206,
                    clientY: 50,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header!.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 2,
                    clientX: 206,
                    clientY: 50,
                    bubbles: true,
                }),
            );
            header!.dispatchEvent(
                new MouseEvent("dblclick", {
                    bubbles: true,
                    cancelable: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(false);
            expect(win.isMaximized).toBe(false);
            expect(win.x).toBe(6);
        } finally {
            Object.defineProperty(window, "innerWidth", {
                value: oldWidth,
                configurable: true,
            });
            Object.defineProperty(window, "innerHeight", {
                value: oldHeight,
                configurable: true,
            });
        }
    });

    it("unpins on double-click in the title area too", () => {
        const { win } = mountFrame();
        win.x = 120;
        win.y = 90;
        win.width = 600;
        win.height = 480;
        win.snapToSide("left");
        flushSync();

        const title = host!.querySelector<HTMLElement>(".header-content");
        title!.dispatchEvent(
            new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
        );
        flushSync();

        expect(win.isPinned).toBe(false);
        expect(win.x).toBe(120);
        expect(win.width).toBe(600);
    });

    it("still maximizes an unpinned window on double-click", () => {
        const { win } = mountFrame();
        const header = host!.querySelector<HTMLElement>(".window-header");
        header!.dispatchEvent(
            new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
        );
        flushSync();

        expect(win.isPinned).toBe(false);
        expect(win.isMaximized).toBe(true);
    });

    it("renders the persisted pin state and unpins from the restored snapshot", () => {
        localStorage.setItem(
            "cachy_win_guide",
            JSON.stringify({
                x: 0,
                y: 0,
                width: 512,
                height: 768,
                isMaximized: false,
                isMinimized: false,
                isPinned: true,
                pinSide: "left",
                pinRestore: { x: 120, y: 90, width: 600, height: 480 },
                opacity: 1,
                fontSize: 14,
                zoomLevel: 1,
                showPriceInTitle: false,
                symbol: "",
            }),
        );

        const { win } = mountFrame();
        expect(win.isPinned).toBe(true);

        const unpin = host!.querySelector<HTMLButtonElement>(
            `[aria-label="${lookup("windows.aria.unpin")}"]`,
        );
        expect(unpin).not.toBeNull();
        unpin!.click();
        flushSync();

        expect(win.isPinned).toBe(false);
        expect(win.x).toBe(120);
        expect(win.y).toBe(90);
        expect(win.width).toBe(600);
        expect(win.height).toBe(480);
    });

    it("hides the pin control while the window is minimized", () => {
        const { win } = mountFrame();
        win.snapToSide("left");
        win.isMinimized = true;
        flushSync();

        expect(
            host!.querySelector(`[aria-label="${lookup("windows.aria.unpin")}"]`),
        ).toBeNull();
    });

    it("keeps a pinned non-draggable window releasable from the header", () => {
        const { win } = mountFrame();
        win.isDraggable = false;
        win.x = 120;
        win.y = 90;
        win.width = 600;
        win.height = 480;
        win.snapToSide("left");
        flushSync();

        const header = host!.querySelector<HTMLElement>(".window-header");
        header!.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                clientX: 200,
                clientY: 50,
                bubbles: true,
                cancelable: true,
            }),
        );
        header!.dispatchEvent(
            new PointerEvent("pointermove", {
                pointerId: 1,
                clientX: 400,
                clientY: 50,
                bubbles: true,
            }),
        );
        flushSync();
        expect(win.isPinned).toBe(true);

        header!.dispatchEvent(
            new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
        );
        flushSync();
        expect(win.isPinned).toBe(false);
        expect(win.x).toBe(120);
    });

    it("unpins on double-click while pinned", () => {
        const { win } = mountFrame();
        win.x = 120;
        win.y = 90;
        win.width = 600;
        win.height = 480;
        win.snapToSide("left");
        flushSync();

        const header = host!.querySelector<HTMLElement>(".window-header");
        header!.dispatchEvent(
            new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
        );
        flushSync();

        expect(win.isPinned).toBe(false);
        expect(win.x).toBe(120);
        expect(win.width).toBe(600);
    });
});

describe("FEAT-0545 — the feed control follows the duck master switch", () => {
    it("hides the feed button while the companion is off", () => {
        const previous = settingsState.showDuck;
        try {
            const win = new ProbeWindow();
            win.allowFeedDuck = true;
            settingsState.showDuck = false;
            mountFrame(win);

            const feed = () =>
                host!.querySelector(
                    'button[aria-label="Feed Duck (Profit)"]',
                );

            expect(feed()).toBeNull();

            settingsState.showDuck = true;
            flushSync();
            expect(win.allowFeedDuck).toBe(true);
            expect(settingsState.showDuck).toBe(true);
            expect(feed()).not.toBeNull();
        } finally {
            settingsState.showDuck = previous;
        }
    });
});

describe("FEAT-0737 — the frame is a focus target for the window switcher", () => {
    it("exposes the window id and is programmatically focusable", () => {
        const { content, win } = mountFrame();
        const frame = content().closest<HTMLElement>(".window-frame");

        if (!frame) throw new Error("the frame rendered no .window-frame root");
        expect(frame.dataset.windowId).toBe(win.id);
        expect(frame.tabIndex).toBe(-1);

        frame.focus();
        expect(document.activeElement).toBe(frame);
    });
});

describe("FEAT-0738 — preview and commit agree for every zone", () => {
    const oldWidth = window.innerWidth;
    const oldHeight = window.innerHeight;

    beforeEach(() => {
        Object.defineProperty(window, "innerWidth", {
            value: 1024,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: 768,
            configurable: true,
        });
    });

    afterEach(() => {
        Object.defineProperty(window, "innerWidth", {
            value: oldWidth,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: oldHeight,
            configurable: true,
        });
    });

    function addShellInsets(target: HTMLElement): void {
        const left = document.createElement("div");
        left.dataset.snapSidebar = "left";
        left.getBoundingClientRect = () =>
            ({
                left: 0,
                right: 100,
                width: 100,
                top: 0,
                bottom: 768,
                height: 768,
                x: 0,
                y: 0,
                toJSON: () => ({}),
            }) as unknown as DOMRect;
        target.appendChild(left);

        const right = document.createElement("div");
        right.dataset.snapSidebar = "right";
        right.getBoundingClientRect = () =>
            ({
                left: 924,
                right: 1024,
                width: 100,
                top: 0,
                bottom: 768,
                height: 768,
                x: 924,
                y: 0,
                toJSON: () => ({}),
            }) as unknown as DOMRect;
        target.appendChild(right);

        const titlebar = document.createElement("div");
        titlebar.id = "wco-titlebar";
        titlebar.getBoundingClientRect = () =>
            ({
                left: 0,
                right: 1024,
                width: 1024,
                top: 0,
                bottom: 33,
                height: 33,
                x: 0,
                y: 0,
                toJSON: () => ({}),
            }) as unknown as DOMRect;
        target.appendChild(titlebar);

        const dock = document.createElement("div");
        dock.className = "minimized-dock dock-bottom";
        dock.getBoundingClientRect = () =>
            ({
                left: 0,
                right: 1024,
                width: 1024,
                top: 718,
                bottom: 768,
                height: 50,
                x: 0,
                y: 718,
                toJSON: () => ({}),
            }) as unknown as DOMRect;
        target.appendChild(dock);
    }

    it.each([
        ["left", 10, 300],
        ["right", 1014, 300],
        ["top", 512, 10],
        ["bottom", 512, 758],
        ["top-left", 10, 10],
        ["top-right", 1014, 10],
        ["bottom-left", 10, 758],
        ["bottom-right", 1014, 758],
    ] as const)(
        "previews and commits %s with non-zero insets and minimums",
        (_zone, clientX, clientY) => {
            const { win } = mountFrame();
            win.minWidth = 700;
            win.minHeight = 500;
            addShellInsets(host!);
            flushSync();

            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 500,
                    clientY: 100,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX,
                    clientY,
                    bubbles: true,
                }),
            );
            flushSync();

            const preview =
                host!.querySelector<HTMLElement>(".snap-preview");
            if (!preview) throw new Error("no snap preview rendered");
            const previewGeometry = {
                x: parseInt(preview.style.left, 10),
                y: parseInt(preview.style.top, 10),
                width: parseInt(preview.style.width, 10),
                height: parseInt(preview.style.height, 10),
            };

            header.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 1,
                    clientX,
                    clientY,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(true);
            expect({
                x: win.x,
                y: win.y,
                width: win.width,
                height: win.height,
            }).toEqual(previewGeometry);
        },
    );
});

describe("FEAT-0738 — tiling regressions", () => {
    const oldWidth = window.innerWidth;
    const oldHeight = window.innerHeight;

    beforeEach(() => {
        Object.defineProperty(window, "innerWidth", {
            value: 1024,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: 768,
            configurable: true,
        });
    });

    afterEach(() => {
        Object.defineProperty(window, "innerWidth", {
            value: oldWidth,
            configurable: true,
        });
        Object.defineProperty(window, "innerHeight", {
            value: oldHeight,
            configurable: true,
        });
    });

    it("does not pin a floating window when pointercancel arrives with a live preview", () => {
        const { win } = mountFrame();
        const header = host!.querySelector<HTMLElement>(".window-header");
        if (!header) throw new Error("the frame rendered no header");

        header.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                clientX: 500,
                clientY: 100,
                bubbles: true,
                cancelable: true,
            }),
        );
        header.dispatchEvent(
            new PointerEvent("pointermove", {
                pointerId: 1,
                clientX: 10,
                clientY: 400,
                bubbles: true,
            }),
        );
        flushSync();
        expect(host!.querySelector(".snap-preview")).not.toBeNull();

        header.dispatchEvent(
            new PointerEvent("pointercancel", {
                pointerId: 1,
                clientX: 10,
                clientY: 400,
                bubbles: true,
            }),
        );
        flushSync();

        expect(win.isPinned).toBe(false);
        expect(host!.querySelector(".snap-preview")).toBeNull();
    });

    it.each([
        "left",
        "right",
        "top",
        "bottom",
        "top-left",
        "top-right",
        "bottom-left",
        "bottom-right",
    ] as const)("renders and removes the pinned-%s class", (zone) => {
        const { win } = mountFrame();
        const frame = host!.querySelector<HTMLElement>(".window-frame");
        if (!frame) throw new Error("the frame rendered no root");

        win.snapToSide(zone);
        flushSync();
        expect(frame.classList.contains(`pinned-${zone}`)).toBe(true);

        win.togglePin();
        flushSync();
        expect(frame.classList.contains(`pinned-${zone}`)).toBe(false);
    });

    it("leaves plain arrows, browser Alt+Arrows and typing targets alone", () => {
        const { win } = mountFrame();
        win.isFocused = true;
        flushSync();

        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowRight",
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.isPinned).toBe(false);

        // On Windows and Linux Alt+ArrowLeft/Right is the browser's
        // back/forward gesture. The page must not consume either key, so the
        // app shortcut needs Shift as well.
        for (const key of ["ArrowLeft", "ArrowRight"]) {
            const event = new KeyboardEvent("keydown", {
                key,
                altKey: true,
                bubbles: true,
                cancelable: true,
            });
            window.dispatchEvent(event);
            flushSync();
            expect(win.isPinned, key).toBe(false);
            expect(event.defaultPrevented, key).toBe(false);
        }

        const input = document.createElement("input");
        host!.appendChild(input);
        input.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowRight",
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.isPinned).toBe(false);
    });

    it("only attaches the keyboard shortcut while the window is focused", () => {
        const { win } = mountFrame();
        win.isFocused = false;
        flushSync();

        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowRight",
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.isPinned).toBe(false);

        win.isFocused = true;
        flushSync();
        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowRight",
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.isPinned).toBe(true);
        expect(win.pinSide).toBe("right");
    });

    it("ignores repeated keydown while the key is held", () => {
        const { win } = mountFrame();
        win.isFocused = true;
        flushSync();

        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowLeft",
                altKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.pinSide).toBe("left");

        window.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "ArrowUp",
                altKey: true,
                shiftKey: true,
                repeat: true,
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.pinSide).toBe("left");
    });

    it("raises the window when a child receives focus", () => {
        const { win } = mountFrame();
        windowManager.open(win);
        win.isFocused = false;
        flushSync();

        const frame = host!.querySelector<HTMLElement>(".window-frame");
        if (!frame) throw new Error("the frame rendered no root");
        frame.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        flushSync();

        expect(win.isFocused).toBe(true);
        windowManager.close(win.id);
    });

    it("re-snaps a detached pinned window when released on another edge", () => {
        const { win } = mountFrame();
        win.snapToSide("left");
        flushSync();

        const header = host!.querySelector<HTMLElement>(".window-header");
        if (!header) throw new Error("the frame rendered no header");

        header.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                clientX: 200,
                clientY: 50,
                bubbles: true,
                cancelable: true,
            }),
        );
        header.dispatchEvent(
            new PointerEvent("pointermove", {
                pointerId: 1,
                clientX: 1000,
                clientY: 50,
                bubbles: true,
            }),
        );
        header.dispatchEvent(
            new PointerEvent("pointerup", {
                pointerId: 1,
                clientX: 1000,
                clientY: 50,
                bubbles: true,
            }),
        );
        flushSync();

        expect(win.isPinned).toBe(true);
        expect(win.pinSide).toBe("right");
        expect(win.x).toBe(512);
    });
});

describe("FEAT-0739 — window-to-window snapping", () => {
    class SnapTargetWindow extends WindowBase {
        constructor() {
            super({
                id: "snap-target",
                title: "Target",
                windowType: "chart",
            });
        }

        get component() {
            return EmptyStub;
        }
    }

    function openTarget(): SnapTargetWindow {
        const target = new SnapTargetWindow();
        windowManager.open(target);
        return target;
    }

    it("aligns the dragged frame to a neighbouring window", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 300;
        win.height = 200;
        const target = openTarget();
        target.x = 200;
        target.y = 150;
        target.width = 300;
        target.height = 200;
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 253,
                    clientY: 173,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(200);
            expect(win.y).toBe(150);

            header.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 1,
                    clientX: 253,
                    clientY: 173,
                    bubbles: true,
                }),
            );
            flushSync();
            expect(win.x).toBe(200);
            expect(win.y).toBe(150);
        } finally {
            windowManager.close(target.id);
        }
    });

    it("ignores modal and minimized windows as targets", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 300;
        win.height = 200;
        const target = openTarget();
        target.x = 200;
        target.y = 150;
        target.width = 300;
        target.height = 200;
        target.isMinimized = true;
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 253,
                    clientY: 173,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(203);
            expect(win.y).toBe(153);
        } finally {
            windowManager.close(target.id);
        }
    });

    it("does not use the dragged window as its own target", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 300;
        win.height = 200;
        windowManager.open(win);
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 156,
                    clientY: 126,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(106);
            expect(win.y).toBe(106);
        } finally {
            windowManager.close(win.id);
        }
    });

    it("uses the dragged width for centre alignment", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 300;
        win.height = 200;
        const target = openTarget();
        target.x = 200;
        target.y = 150;
        target.width = 400;
        target.height = 200;
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 303,
                    clientY: 173,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(250);
            expect(win.y).toBe(150);
        } finally {
            windowManager.close(target.id);
        }
    });

    it("uses the shell insets for the screen-centre candidate", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 400;
        win.height = 200;
        const left = document.createElement("div");
        left.dataset.snapSidebar = "left";
        left.getBoundingClientRect = () =>
            ({
                left: 0,
                right: 100,
                width: 100,
                top: 0,
                bottom: 768,
                height: 768,
                x: 0,
                y: 0,
                toJSON: () => ({}),
            }) as unknown as DOMRect;
        host!.appendChild(left);
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 407,
                    clientY: 320,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe((100 + window.innerWidth - 400) / 2);
        } finally {
            left.remove();
        }
    });

    it.each([
        [111, 100],
        [113, 113],
    ] as const)(
        "uses the 12 px magnet at the frame boundary (%i -> %i)",
        (rawX, expected) => {
            const { win } = mountFrame();
            win.x = 100;
            win.y = 100;
            win.width = 300;
            win.height = 200;
            const target = openTarget();
            target.x = 100;
            target.y = 100;
            target.width = 300;
            target.height = 200;
            flushSync();

            try {
                const header =
                    host!.querySelector<HTMLElement>(".window-header");
                if (!header) throw new Error("the frame rendered no header");

                header.dispatchEvent(
                    new PointerEvent("pointerdown", {
                        pointerId: 1,
                        clientX: 150,
                        clientY: 120,
                        bubbles: true,
                        cancelable: true,
                    }),
                );
                header.dispatchEvent(
                    new PointerEvent("pointermove", {
                        pointerId: 1,
                        clientX: rawX + 50,
                        clientY: 320,
                        bubbles: true,
                    }),
                );
                flushSync();

                expect(win.x).toBe(expected);
            } finally {
                windowManager.close(target.id);
            }
        },
    );

    it("re-snaps a detached pinned window to a neighbour", () => {
        const { win } = mountFrame();
        win.x = 120;
        win.y = 90;
        win.width = 600;
        win.height = 480;
        win.snapToSide("left");
        flushSync();

        const target = openTarget();
        target.x = 200;
        target.y = 150;
        target.width = 300;
        target.height = 200;
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 200,
                    clientY: 50,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 403,
                    clientY: 203,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(200);
            expect(win.y).toBe(150);
        } finally {
            windowManager.close(target.id);
        }
    });

    it("uses a pinned window as a target", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 300;
        win.height = 200;
        const target = openTarget();
        target.snapToSide("left");
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 565,
                    clientY: 320,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(512);
        } finally {
            windowManager.close(target.id);
        }
    });

    it("keeps the live window-snap position on pointercancel", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 300;
        win.height = 200;
        const target = openTarget();
        target.x = 200;
        target.y = 150;
        target.width = 300;
        target.height = 200;
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 253,
                    clientY: 173,
                    bubbles: true,
                }),
            );
            flushSync();
            expect(win.x).toBe(200);
            expect(win.y).toBe(150);

            header.dispatchEvent(
                new PointerEvent("pointercancel", {
                    pointerId: 1,
                    clientX: 253,
                    clientY: 173,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(200);
            expect(win.y).toBe(150);
            expect(win.isPinned).toBe(false);
        } finally {
            windowManager.close(target.id);
        }
    });
});

describe("FEAT-0739 — exclusions and edge priority", () => {
    class AnotherTargetWindow extends WindowBase {
        constructor() {
            super({
                id: "snap-target-modal",
                title: "Modal target",
                windowType: "modal",
            });
        }

        get component() {
            return EmptyStub;
        }
    }

    it("ignores a modal window as a target", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 300;
        win.height = 200;
        const target = new AnotherTargetWindow();
        target.x = 200;
        target.y = 150;
        target.width = 300;
        target.height = 200;
        windowManager.open(target);
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 253,
                    clientY: 173,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(203);
            expect(win.y).toBe(153);
        } finally {
            windowManager.close(target.id);
        }
    });

    it("ignores a dialog window as a target", () => {
        const { win } = mountFrame();
        win.x = 100;
        win.y = 100;
        win.width = 300;
        win.height = 200;
        const target = new AnotherTargetWindow();
        target.windowType = "dialog";
        target.x = 200;
        target.y = 150;
        target.width = 300;
        target.height = 200;
        windowManager.open(target);
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 253,
                    clientY: 173,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.x).toBe(203);
            expect(win.y).toBe(153);
        } finally {
            windowManager.close(target.id);
        }
    });

    it("lets the screen-edge tiler win over a window target", () => {
        const { win } = mountFrame();
        win.x = 100;        win.y = 100;
        win.width = 300;
        win.height = 200;
        const target = new AnotherTargetWindow();
        target.windowType = "chart";
        target.x = -35;
        target.y = 150;
        target.width = 300;
        target.height = 200;
        windowManager.open(target);
        flushSync();

        try {
            const header = host!.querySelector<HTMLElement>(".window-header");
            if (!header) throw new Error("the frame rendered no header");

            header.dispatchEvent(
                new PointerEvent("pointerdown", {
                    pointerId: 1,
                    clientX: 150,
                    clientY: 120,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            header.dispatchEvent(
                new PointerEvent("pointermove", {
                    pointerId: 1,
                    clientX: 10,
                    clientY: 400,
                    bubbles: true,
                }),
            );
            flushSync();
            expect(host!.querySelector(".snap-preview")).not.toBeNull();
            // The target's left edge is 5 px from the raw position; a broken
            // priority branch would align here instead of keeping the raw x.
            expect(win.x).toBe(-40);

            header.dispatchEvent(
                new PointerEvent("pointerup", {
                    pointerId: 1,
                    clientX: 10,
                    clientY: 400,
                    bubbles: true,
                }),
            );
            flushSync();

            expect(win.isPinned).toBe(true);
            expect(win.pinSide).toBe("left");
            expect(win.x).toBe(0);
        } finally {
            windowManager.close(target.id);
        }
    });
});

describe("FEAT-0740 — focus follows mouse", () => {
    class FocusTargetWindow extends WindowBase {
        constructor() {
            super({
                id: "focus-target",
                title: "Focus target",
                windowType: "chart",
            });
        }

        get component() {
            return EmptyStub;
        }
    }

    class FocusModalWindow extends WindowBase {
        constructor() {
            super({
                id: "focus-modal",
                title: "Focus modal",
                windowType: "modal",
            });
        }

        get component() {
            return EmptyStub;
        }
    }

    class FocusDialogWindow extends WindowBase {
        constructor() {
            super({
                id: "focus-dialog",
                title: "Focus dialog",
                windowType: "dialog",
            });
        }

        get component() {
            return EmptyStub;
        }
    }

    const previousSetting = settingsState.focusFollowsMouse;

    beforeEach(() => {
        vi.useFakeTimers();
        settingsState.focusFollowsMouse = true;
        localStorage.clear();
    });

    afterEach(() => {
        settingsState.focusFollowsMouse = previousSetting;
        vi.useRealTimers();
        for (const win of [...windowManager.windows]) {
            windowManager.close(win.id);
        }
    });

    function mountManagedFrame() {
        const { win } = mountFrame();
        windowManager.open(win);
        win.isFocused = false;
        flushSync();
        const frame = host!.querySelector<HTMLElement>(".window-frame");
        if (!frame) throw new Error("the frame rendered no root");
        return { win, frame };
    }

    function hover(frame: HTMLElement, pointerType = "mouse", buttons = 0) {
        frame.dispatchEvent(
            new PointerEvent("pointerenter", {
                pointerType,
                buttons,
                bubbles: false,
                cancelable: true,
            }),
        );
    }

    it("does nothing while the setting is off", () => {
        settingsState.focusFollowsMouse = false;
        const { win, frame } = mountManagedFrame();
        const add = vi.spyOn(window, "addEventListener");

        hover(frame);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
        expect(
            add.mock.calls.some(([type]) => type === "pointerdown"),
        ).toBe(false);
    });

    it("raises and focuses after the hover delay", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame);
        vi.advanceTimersByTime(119);
        flushSync();
        expect(win.isFocused).toBe(false);

        vi.advanceTimersByTime(1);
        flushSync();
        expect(win.isFocused).toBe(true);
        expect(document.activeElement).toBe(frame);
    });

    it("cancels when the pointer leaves before the delay", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame);
        vi.advanceTimersByTime(60);
        frame.dispatchEvent(
            new PointerEvent("pointerleave", {
                pointerType: "mouse",
                bubbles: false,
                cancelable: true,
            }),
        );
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
    });

    it("cancels when the setting is turned off before the delay", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame);
        vi.advanceTimersByTime(60);
        settingsState.focusFollowsMouse = false;
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
    });

    it("cancels the pending hover on pointerdown", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame);
        vi.advanceTimersByTime(60);
        frame.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                pointerType: "mouse",
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(win.isFocused).toBe(true);

        // The immediate click focus is not proof the timer was cancelled:
        // reset the model and advance past the delay to prove it.
        win.isFocused = false;
        vi.advanceTimersByTime(200);
        flushSync();
        expect(win.isFocused).toBe(false);
    });

    it("cancels a pending hover when the press lands elsewhere", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame);
        vi.advanceTimersByTime(60);
        document.body.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                pointerType: "mouse",
                bubbles: true,
                cancelable: true,
            }),
        );
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
    });

    it("ignores touch and pen pointers", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame, "touch");
        hover(frame, "pen");
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
    });

    it("ignores a hover while a mouse button is held", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame, "mouse", 1);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
    });

    it("does not schedule for an already focused window", () => {
        const { win, frame } = mountManagedFrame();
        win.isFocused = true;
        flushSync();

        const input = document.createElement("input");
        host!.appendChild(input);
        input.focus();
        const bringToFront = vi.spyOn(windowManager, "bringToFront");

        hover(frame);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(bringToFront).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(input);
    });

    it("does not schedule for a minimized window", () => {
        const { win, frame } = mountManagedFrame();
        win.isMinimized = true;
        flushSync();
        const bringToFront = vi.spyOn(windowManager, "bringToFront");

        hover(frame);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(bringToFront).not.toHaveBeenCalled();
    });

    it("raises the hovered window above another window", () => {
        const { win, frame } = mountManagedFrame();
        const other = new FocusTargetWindow();
        other.id = "focus-other";
        windowManager.open(other);
        win.isFocused = false;
        flushSync();
        expect(other.zIndex).toBeGreaterThan(win.zIndex);

        hover(frame);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(true);
        expect(win.zIndex).toBeGreaterThan(other.zIndex);
    });

    it("does not raise while a modal is open", () => {
        const { win, frame } = mountManagedFrame();
        const modal = new FocusModalWindow();
        windowManager.open(modal);
        win.isFocused = false;
        flushSync();

        hover(frame);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
    });

    it("does not raise while a dialog is open", () => {
        const { win, frame } = mountManagedFrame();
        const dialog = new FocusDialogWindow();
        windowManager.open(dialog);
        win.isFocused = false;
        flushSync();

        hover(frame);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
    });

    it("re-checks a modal that opens during the hover delay", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame);
        vi.advanceTimersByTime(60);
        windowManager.open(new FocusModalWindow());
        win.isFocused = false;
        flushSync();
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
    });

    it("re-checks a drag that starts during the hover delay", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame);
        vi.advanceTimersByTime(60);
        const blocker = document.createElement("div");
        blocker.className = "window-frame interacting";
        host!.appendChild(blocker);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
        blocker.remove();
    });

    it("removes its global pointerdown probe when the pointer leaves", () => {
        const add = vi.spyOn(window, "addEventListener");
        const remove = vi.spyOn(window, "removeEventListener");
        const { frame } = mountManagedFrame();

        hover(frame);
        const probe = add.mock.calls.find(
            ([type]) => type === "pointerdown",
        );
        expect(probe).toBeTruthy();

        frame.dispatchEvent(
            new PointerEvent("pointerleave", {
                pointerType: "mouse",
                bubbles: false,
            }),
        );

        expect(remove).toHaveBeenCalledWith(
            "pointerdown",
            probe![1],
            true,
        );
    });

    it("does not focus while the document is hidden", () => {
        const { win, frame } = mountManagedFrame();
        const original = document.visibilityState;
        Object.defineProperty(document, "visibilityState", {
            value: "hidden",
            configurable: true,
        });

        try {
            hover(frame);
            vi.advanceTimersByTime(200);
            flushSync();
            expect(win.isFocused).toBe(false);
        } finally {
            Object.defineProperty(document, "visibilityState", {
                value: original,
                configurable: true,
            });
        }
    });

    it("restarts the delay when the pointer re-enters", () => {
        const { win, frame } = mountManagedFrame();

        hover(frame);
        vi.advanceTimersByTime(60);
        hover(frame);
        vi.advanceTimersByTime(60);
        flushSync();
        expect(win.isFocused).toBe(false);

        vi.advanceTimersByTime(60);
        flushSync();
        expect(win.isFocused).toBe(true);
    });

    it("does not raise while another window is being dragged", () => {
        const { win, frame } = mountManagedFrame();
        const blocker = document.createElement("div");
        blocker.className = "window-frame interacting";
        host!.appendChild(blocker);

        hover(frame);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(false);
        blocker.remove();
    });

    it("marks a resizing frame as interacting", () => {
        const { win, frame } = mountManagedFrame();
        win.isResizable = true;
        flushSync();

        const grip = host!.querySelector<HTMLElement>(".resize-grip.se");
        if (!grip) throw new Error("the frame rendered no resize grip");
        grip.dispatchEvent(
            new PointerEvent("pointerdown", {
                pointerId: 1,
                pointerType: "mouse",
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();
        expect(frame.classList.contains("interacting")).toBe(true);
        expect(frame.classList.contains("resizing")).toBe(true);

        grip.dispatchEvent(
            new PointerEvent("pointerup", {
                pointerId: 1,
                pointerType: "mouse",
                bubbles: true,
            }),
        );
        flushSync();
        expect(frame.classList.contains("interacting")).toBe(false);
        expect(frame.classList.contains("resizing")).toBe(false);
    });

    it("raises without sweeping a closeOnBlur window", () => {
        const { win, frame } = mountManagedFrame();
        const transient = new FocusTargetWindow();
        transient.id = "focus-transient";
        transient.closeOnBlur = true;
        windowManager.open(transient);
        win.isFocused = false;
        flushSync();

        hover(frame);
        vi.advanceTimersByTime(200);
        flushSync();

        expect(win.isFocused).toBe(true);
        expect(
            windowManager.windows.some((entry) => entry.id === transient.id),
        ).toBe(true);
    });

    it("clears the hover timer when the frame unmounts", () => {
        const { win, frame } = mountManagedFrame();
        const bringToFront = vi.spyOn(windowManager, "bringToFront");

        hover(frame);
        vi.advanceTimersByTime(60);
        unmount(component as never);
        component = null;
        vi.advanceTimersByTime(200);
        flushSync();

        expect(bringToFront).not.toHaveBeenCalled();
        expect(win.isFocused).toBe(false);
    });
});

describe("FEAT-0742 — keep a window above the others", () => {
    class KeepAboveTargetWindow extends WindowBase {
        constructor() {
            super({
                id: "keep-above-target",
                title: "Keep above target",
                windowType: "chart",
            });
            this.allowMultipleInstances = true;
        }

        get component() {
            return EmptyStub;
        }
    }

    class KeepAboveModalWindow extends WindowBase {
        constructor() {
            super({
                id: "keep-above-modal",
                title: "Keep above modal",
                windowType: "modal",
            });
        }

        get component() {
            return EmptyStub;
        }
    }

    class KeepAboveDialogWindow extends WindowBase {
        constructor() {
            super({
                id: "keep-above-dialog",
                title: "Keep above dialog",
                windowType: "dialog",
            });
        }

        get component() {
            return EmptyStub;
        }
    }

    class KeepAboveSymbolPickerWindow extends WindowBase {
        constructor() {
            super({
                id: "keep-above-symbolpicker",
                title: "Keep above symbol picker",
                windowType: "symbolpicker",
            });
        }

        get component() {
            return EmptyStub;
        }
    }

    afterEach(() => {
        for (const win of [...windowManager.windows]) {
            windowManager.close(win.id);
        }
    });

    function keepAboveButton(): HTMLButtonElement {
        const button = host?.querySelector<HTMLButtonElement>(
            `button[aria-label="${lookup("windows.aria.keepAbove")}"]`,
        );
        if (!button) throw new Error("the frame rendered no keep-above toggle");
        return button;
    }

    function hasKeepAboveButton(): boolean {
        return (
            host?.querySelector(
                `button[aria-label="${lookup("windows.aria.keepAbove")}"]`,
            ) !== null
        );
    }

    it("toggles the flag from the header and raises the window immediately", () => {
        const { win } = mountFrame(new KeepAboveTargetWindow());
        windowManager.open(win);
        flushSync();

        const button = keepAboveButton();
        const label = button.getAttribute("aria-label");
        expect(button.getAttribute("aria-pressed")).toBe("false");
        expect(button.tabIndex).toBe(0);
        expect(button.querySelector("svg")?.getAttribute("fill")).toBe("none");

        button.click();
        flushSync();

        expect(win.isKeepAbove).toBe(true);
        expect(button.getAttribute("aria-pressed")).toBe("true");
        expect(button.getAttribute("aria-label")).toBe(label);
        expect(button.querySelector("svg")?.getAttribute("fill")).toBe(
            "currentColor",
        );
        expect(win.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.windowKeepAbove);
        expect(win.zIndex).toBeLessThan(Z_LAYERS.modal);
    });

    it("re-stacks a window that is already maximized when the flag is turned on", () => {
        const { win } = mountFrame(new KeepAboveTargetWindow());
        windowManager.open(win);
        win.maximize();
        flushSync();

        const frame = host!.querySelector<HTMLElement>(".window-frame");
        if (!frame) throw new Error("the frame rendered no root");
        expect(Number(frame.style.zIndex)).toBeLessThan(
            Z_LAYERS.windowKeepAbove,
        );

        keepAboveButton().click();
        flushSync();

        expect(win.isKeepAbove).toBe(true);
        expect(Number(frame.style.zIndex)).toBeGreaterThanOrEqual(
            Z_LAYERS.windowKeepAbove,
        );
        expect(Number(frame.style.zIndex)).toBeLessThan(Z_LAYERS.modal);
    });

    it("keeps the window above one that is focused later", () => {
        const { win } = mountFrame(new KeepAboveTargetWindow());
        windowManager.open(win);
        flushSync();
        keepAboveButton().click();
        flushSync();

        const other = new PlainWindow();
        other.allowMultipleInstances = true;
        windowManager.open(other);
        flushSync();

        expect(other.isFocused).toBe(true);
        expect(win.zIndex).toBeGreaterThan(other.zIndex);
    });

    it("renders a maximized keep-above window above a floating keep-above window", () => {
        const { win } = mountFrame(new KeepAboveTargetWindow());
        windowManager.open(win);
        win.maximize();
        flushSync();
        keepAboveButton().click();
        flushSync();

        const frame = host!.querySelector<HTMLElement>(".window-frame");
        if (!frame) throw new Error("the frame rendered no root");

        const floating = new KeepAboveTargetWindow();
        floating.id = "keep-above-floating";
        floating.isKeepAbove = true;
        windowManager.open(floating);
        flushSync();

        windowManager.bringToFront(win.id);
        flushSync();

        expect(Number(frame.style.zIndex)).toBeGreaterThan(floating.zIndex);
    });

    it("renders no keep-above toggle for a modal, dialog or symbol picker", () => {
        mountFrame(new KeepAboveModalWindow());
        expect(hasKeepAboveButton()).toBe(false);

        unmount(component as never);
        component = null;
        host?.remove();
        host = null;

        mountFrame(new KeepAboveDialogWindow());
        expect(hasKeepAboveButton()).toBe(false);

        unmount(component as never);
        component = null;
        host?.remove();
        host = null;

        mountFrame(new KeepAboveSymbolPickerWindow());
        expect(hasKeepAboveButton()).toBe(false);
    });

    it("renders no keep-above toggle for a closeOnBlur window", () => {
        const win = new KeepAboveTargetWindow();
        win.closeOnBlur = true;
        mountFrame(win);

        expect(hasKeepAboveButton()).toBe(false);
    });

    it("keeps a maximized modal in the modal band", () => {
        const { win } = mountFrame(new KeepAboveModalWindow());
        windowManager.open(win);
        win.maximize();
        flushSync();

        const frame = host!.querySelector<HTMLElement>(".window-frame");
        if (!frame) throw new Error("the frame rendered no root");

        expect(win.isMaximized).toBe(true);
        expect(Number(frame.style.zIndex)).toBeGreaterThanOrEqual(
            Z_LAYERS.modal,
        );
    });

    it("renders no keep-above toggle while the window is minimized", () => {
        const win = new KeepAboveTargetWindow();
        win.isMinimized = true;
        mountFrame(win);

        expect(hasKeepAboveButton()).toBe(false);
    });
});

/**
 * BUG-0717 — a title with no action must not be announced as one.
 *
 * The base handler is empty, so `headerAction` alone can promise an action the
 * window never implements; the class overrides the handler, which is what the
 * frame has to ask about.
 */
class TitleActionWindow extends WindowBase {
    clicks = 0;

    constructor() {
        super({ title: "Title with action", windowType: "window" });
        this.headerAction = "toggle-mode";
    }

    get component() {
        return EmptyStub;
    }

    onHeaderTitleClick() {
        this.clicks += 1;
    }
}

/** `toggle-mode` without the override: the flag alone, exactly as it can drift. */
class TitleFlagOnlyWindow extends WindowBase {
    constructor() {
        super({ title: "Flag without handler", windowType: "window" });
        this.headerAction = "toggle-mode";
    }

    get component() {
        return EmptyStub;
    }
}

function titleWrapper(): HTMLElement {
    const element = host?.querySelector<HTMLElement>(".title-wrapper");
    if (!element) throw new Error("the frame rendered no title wrapper");
    return element;
}

describe("BUG-0717 — title semantics follow whether the title acts", () => {
    it("renders no button role and no tab stop on a title that does nothing", () => {
        const { win } = mountFrame(new PlainWindow());

        const title = titleWrapper();
        expect(title.getAttribute("role")).toBeNull();
        expect(title.getAttribute("tabindex")).toBeNull();
        expect(title.classList.contains("clickable")).toBe(false);

        // The pointer path reads the same predicate, so a click must not reach
        // the (empty) handler either.
        const handler = vi.spyOn(win, "onHeaderTitleClick");
        tapTitle(title);
        flushSync();
        expect(handler).not.toHaveBeenCalled();
    });

    it("keeps role, tab stop and Enter on a title that acts", () => {
        const { win } = mountFrame(new TitleActionWindow());

        const title = titleWrapper();
        expect(title.getAttribute("role")).toBe("button");
        expect(title.getAttribute("tabindex")).toBe("0");
        expect(title.classList.contains("clickable")).toBe(true);

        title.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
        flushSync();
        expect((win as TitleActionWindow).clicks).toBe(1);

        tapTitle(title);
        flushSync();
        expect((win as TitleActionWindow).clicks).toBe(2);
    });

    it("treats a toggle-mode flag without an override as no action", () => {
        // The registry entry and the class body are two files; the flag alone
        // must not be enough to announce a button.
        mountFrame(new TitleFlagOnlyWindow());

        expect(titleWrapper().getAttribute("role")).toBeNull();
        expect(titleWrapper().getAttribute("tabindex")).toBeNull();
    });
});

/**
 * BUG-0712 — a control at its bound has to say so instead of swallowing the
 * press. `aria-disabled` rather than `disabled`, so the reason stays in the tab
 * order; the click guard is what makes the state honest.
 */
class BoundedChromeWindow extends WindowBase {
    constructor() {
        super({ title: "Bounded chrome", windowType: "window" });
        this.allowZoom = true;
        this.allowFontSize = true;
    }

    get component() {
        return EmptyStub;
    }
}

/**
 * The zoom pair, anchored on the readout only that group carries. Positional
 * indices would rebind silently if another control group were inserted.
 */
function zoomButtons(): HTMLButtonElement[] {
    const readout = host?.querySelector<HTMLElement>(".zoom-text");
    const group = readout?.parentElement;
    if (!group) throw new Error("the frame rendered no zoom control group");
    const buttons = Array.from(group.querySelectorAll("button"));
    expect(buttons).toHaveLength(2);
    return buttons;
}

/** The font pair, anchored on the labels only that group carries. */
function fontButtons(): HTMLButtonElement[] {
    const group = Array.from(
        host?.querySelectorAll<HTMLElement>(
            ".window-controls .control-group",
        ) ?? [],
    ).find((candidate) => candidate.textContent?.includes("A+"));
    if (!group) {
        throw new Error("the frame rendered no font-size control group");
    }
    const buttons = Array.from(group.querySelectorAll("button"));
    expect(buttons).toHaveLength(2);
    return buttons;
}

/** A deliberate title click: pointer down and up inside the 5px/300ms gate. */
function tapTitle(title: HTMLElement) {
    title.dispatchEvent(
        new PointerEvent("pointerdown", {
            bubbles: true,
            clientX: 12,
            clientY: 12,
        }),
    );
    title.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, clientX: 12, clientY: 12 }),
    );
}

describe("BUG-0712 — a chrome control at its bound is unavailable, not silent", () => {
    it("marks zoom-out at the floor and leaves zoom-in available", () => {
        const { win } = mountFrame(new BoundedChromeWindow());
        win.zoomLevel = WINDOW_ZOOM_MIN;
        flushSync();

        const [zoomOut, zoomIn] = zoomButtons();
        expect(zoomOut.getAttribute("aria-disabled")).toBe("true");
        // Keyboard reachability is the point of aria-disabled over disabled.
        expect(zoomOut.disabled).toBe(false);

        // The reason names the bound the clamp actually enforces; the direction
        // that still works keeps its plain label.
        expect(zoomOut.getAttribute("aria-label")).toBe(
            translate("windows.aria.zoomOutLimit", {
                values: { limit: "50%" },
            }),
        );
        expect(zoomIn.hasAttribute("aria-disabled")).toBe(false);
        expect(zoomIn.getAttribute("aria-label")).toBe(
            lookup("windows.aria.zoomIn"),
        );
    });

    it("reaches the floor through the real click path, not only by assignment", () => {
        // Stepping by 0.1 in binary floating point lands on 0.5000000000000001,
        // which is `<= 0.5` false while the header already reads 50 %. The
        // predicate has to judge the displayed value or the bug survives one
        // click past the bound.
        const { win } = mountFrame(new BoundedChromeWindow());
        const readout = host!.querySelector<HTMLElement>(".zoom-text");

        for (let step = 0; step < 5; step += 1) {
            zoomButtons()[0].click();
            flushSync();
        }

        expect(win.zoomLevel).toBeGreaterThan(WINDOW_ZOOM_MIN);
        expect(readout?.textContent?.trim()).toBe("50%");
        expect(zoomButtons()[0].getAttribute("aria-disabled")).toBe("true");
    });

    it("marks zoom-in at the ceiling and leaves zoom-out available", () => {
        const { win } = mountFrame(new BoundedChromeWindow());
        win.zoomLevel = WINDOW_ZOOM_MAX;
        flushSync();

        const [zoomOut, zoomIn] = zoomButtons();
        expect(zoomIn.getAttribute("aria-disabled")).toBe("true");
        expect(zoomIn.getAttribute("aria-label")).toBe(
            translate("windows.aria.zoomInLimit", {
                values: { limit: "200%" },
            }),
        );
        expect(zoomOut.hasAttribute("aria-disabled")).toBe(false);
    });

    it("refuses a press on the control at the floor", () => {
        const { win } = mountFrame(new BoundedChromeWindow());
        win.zoomLevel = WINDOW_ZOOM_MIN;
        flushSync();

        // The clamp keeps zoomLevel at the floor even when the press gets
        // through, so the value cannot prove the refusal. The call can.
        const zoomOut = vi.spyOn(win, "zoomOut");
        zoomButtons()[0].click();
        flushSync();

        expect(zoomOut).not.toHaveBeenCalled();
    });

    it("marks the font controls at both ends", () => {
        const { win } = mountFrame(new BoundedChromeWindow());

        win.setFontSize(WINDOW_FONT_MIN);
        flushSync();
        const [decreaseAtMin, increaseAtMin] = fontButtons();
        expect(decreaseAtMin.getAttribute("aria-disabled")).toBe("true");
        expect(decreaseAtMin.getAttribute("aria-label")).toBe(
            translate("windows.aria.decreaseFontLimit", {
                values: { limit: "8px" },
            }),
        );
        expect(increaseAtMin.hasAttribute("aria-disabled")).toBe(false);
        expect(increaseAtMin.getAttribute("aria-label")).toBe(
            lookup("windows.aria.increaseFont"),
        );

        win.setFontSize(WINDOW_FONT_MAX);
        flushSync();
        const [decreaseAtMax, increaseAtMax] = fontButtons();
        expect(increaseAtMax.getAttribute("aria-disabled")).toBe("true");
        expect(increaseAtMax.getAttribute("aria-label")).toBe(
            translate("windows.aria.increaseFontLimit", {
                values: { limit: "32px" },
            }),
        );
        expect(decreaseAtMax.hasAttribute("aria-disabled")).toBe(false);
    });
});

describe("Lazy view resolution (WindowFrame)", () => {
    class LazyProbeWindow extends WindowBase {
        constructor(windowType: "academy" | "window" = "academy") {
            super({ title: "Lazy Probe", windowType });
        }

        get component() {
            return null;
        }
    }

    afterEach(() => {
        resetWindowViewLoadersForTests();
    });

    it("mounts synchronously from cache without re-invoking the loader", async () => {
        const loader = vi.fn(async () => ({ default: ModalHostContent }));
        resetWindowViewLoadersForTests({ academy: loader });
        await loadWindowView("academy");
        expect(loader).toHaveBeenCalledTimes(1);

        mountFrame(new LazyProbeWindow("academy"));
        expect(host?.textContent).toContain("Open confirm");
        expect(loader).toHaveBeenCalledTimes(1);
    });

    it("ignores late resolution after unmount (cancellation)", async () => {
        let resolveLoad!: (mod: { default: typeof ModalHostContent }) => void;
        const loader = vi.fn(
            () =>
                new Promise<{ default: typeof ModalHostContent }>((resolve) => {
                    resolveLoad = resolve;
                }),
        );
        resetWindowViewLoadersForTests({ academy: loader });

        mountFrame(new LazyProbeWindow("academy"));
        expect(loader).toHaveBeenCalledTimes(1);

        unmount(component as never);
        component = null;
        resolveLoad({ default: ModalHostContent });
        await Promise.resolve();
        await Promise.resolve();
        expect(host?.textContent).not.toContain("Open confirm");
    });

    it("renders cleanly without throwing when loadWindowView resolves to null", async () => {
        resetWindowViewLoadersForTests({});
        const { content } = mountFrame(new LazyProbeWindow("window"));
        await Promise.resolve();
        flushSync();
        expect(content()).not.toBeNull();
        expect(content().querySelector(".content-wrapper")?.children.length).toBe(0);
    });
});
