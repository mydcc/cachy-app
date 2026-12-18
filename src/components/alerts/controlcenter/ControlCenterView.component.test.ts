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

/**
 * FEAT-0749 — the control center window, exercised through the DOM.
 *
 * The keyboard contract is the point here: Escape must close the focused desk
 * and nothing else, and opening must put the trader inside it rather than on
 * `<body>`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPaperLeverageFeed } from "../../../services/paperExchange";
import { Decimal } from "decimal.js";
import { flushSync, mount, tick, unmount } from "svelte";
import en from "../../../locales/locales/en.json";
import { resolvePlurals } from "../../../tests/helpers/i18nMessages";
import ControlCenterView from "./ControlCenterView.svelte";
import { ControlCenterWindow } from "../../../lib/windows/implementations/ControlCenterWindow.svelte";
import { modalState } from "../../../stores/modal.svelte";
import { windowManager } from "../../../lib/windows/WindowManager.svelte";
import { alertPanelState } from "../../../stores/alertPanel.svelte";
import { tradeState } from "../../../stores/trade.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { paperState } from "../../../stores/paperTrading.svelte";
import { alertState } from "../../../stores/alerts.svelte";
import { clearShadowLedger, recordFiring } from "../../../services/alertEngine/shadowLedger";

const dictionary = en as Record<string, unknown>;

function translate(key: string, options?: { values?: Record<string, unknown> }): string {
    let current: unknown = dictionary;
    for (const part of key.split(".")) {
        if (!current || typeof current !== "object") return key;
        current = (current as Record<string, unknown>)[part];
    }
    if (typeof current !== "string") return key;
    const resolved = resolvePlurals(current, options?.values);
    return Object.entries(options?.values ?? {}).reduce(
        (out, [name, value]) => out.replace(`{${name}}`, String(value)),
        resolved,
    );
}

vi.mock("../../../locales/i18n", async () => {
    const { writable } = await import("svelte/store");
    return { _: writable(translate), locale: writable("en") };
});

// FEAT-0876: the grid editor prefills a grid's own leverage from the account's;
// the app always has one, so the tests feed one too.
beforeEach(() => setPaperLeverageFeed(() => new Decimal(10)));
afterEach(() => setPaperLeverageFeed(() => null));

describe("FEAT-0749: ControlCenterView", () => {
    let target: HTMLElement;
    let component: ReturnType<typeof mount> | null = null;
    let win: ControlCenterWindow;

    beforeEach(() => {
        target = document.createElement("div");
        // As in production, a focusable window frame sits above the desk.
        target.className = "window-frame";
        target.tabIndex = -1;
        document.body.appendChild(target);
        win = new ControlCenterWindow({ title: "Alerts & Bots" });
        expect(win.component).toBeNull();
        win.isFocused = true;
        // FEAT-0848: the store's host is process-wide, and a pane left open by
        // another test would mount the inspector into this one.
        alertPanelState.takeComposerHost();
        alertPanelState.reset("BTCUSDT");
        uiState.showAlertsModal = false;
    });

    afterEach(() => {
        if (component) unmount(component);
        component = null;
        target.remove();
        windowManager.close(win.id);
        alertPanelState.takeComposerHost();
        uiState.showAlertsModal = false;
        vi.restoreAllMocks();
    });

    function render(withWindow: boolean = true) {
        component = mount(ControlCenterView, {
            target,
            props: withWindow ? { window: win } : {},
        });
        flushSync();
        return target;
    }

    function tab(id: string): HTMLButtonElement | null {
        return target.querySelector<HTMLButtonElement>(`#${id}`);
    }

    function setInput(id: string, value: string): void {
        const input = target.querySelector<HTMLInputElement>(`#${id}`);
        if (!input) throw new Error(`missing #${id}`);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    }

    /** FEAT-0853 — the desk's create opens the grid in its own inspector pane. */
    async function openGridStartConfirmation(): Promise<HTMLDialogElement> {
        target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']")[2].click();
        flushSync();
        target.querySelector<HTMLButtonElement>('[id$="-grids"]')!.click();
        flushSync();
        const create = [...target.querySelectorAll("button")].find(
            (element) => element.textContent?.trim() === "Create grid bot",
        );
        if (!create) throw new Error("create grid button missing");
        create.click();
        await vi.waitFor(() => {
            flushSync();
            if (!target.querySelector("#grid-create-name")) throw new Error("grid editor not mounted yet");
        });
        setInput("grid-create-name", "Escape grid");
        setInput("grid-create-lower", "40000");
        setInput("grid-create-upper", "44000");
        setInput("grid-create-levels", "4");
        setInput("grid-create-budget", "4000");
        setInput("grid-create-stopout-0-value", "38000");
        const dialog = target.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]');
        if (!dialog) throw new Error("start confirmation missing");
        if (typeof dialog.showModal !== "function") {
            Object.defineProperty(dialog, "showModal", {
                configurable: true,
                value: () => dialog.setAttribute("open", ""),
            });
        }
        if (typeof dialog.close !== "function") {
            Object.defineProperty(dialog, "close", {
                configurable: true,
                value: () => dialog.removeAttribute("open"),
            });
        }
        target.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!.click();
        flushSync();
        return dialog;
    }

    function filters(): HTMLButtonElement[] {
        return [...target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']")];
    }

    function section(testId: string): HTMLElement {
        const el = target.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
        if (!el) throw new Error(`missing ${testId}`);
        return el;
    }

    it("filters one list by All, Alarms, Bots and Grids", () => {
        render();

        expect(filters().map((f) => f.firstChild?.textContent?.trim())).toEqual([
            translate("dashboard.controlCenter.filterAll"),
            translate("dashboard.controlCenter.filterAlarms"),
            translate("dashboard.controlCenter.filterBots"),
            translate("dashboard.controlCenter.filterGrids"),
        ]);
        // The log is no longer a tab.
        expect(filters().some((f) => f.textContent?.includes("Log"))).toBe(false);
    });

    it("counts every stored alarm on its filter, not the rows a search leaves", () => {
        const notify = (id: string, symbol: string) => ({
            schema_version: 2,
            id,
            name: id,
            symbol,
            trigger_timeframe: "1h",
            enabled: true,
            conditions: {
                kind: "compare",
                left: { kind: "price", field: "close" },
                op: "gte",
                right: { kind: "constant", value: "70000" },
                timeframe: "1h",
            },
            action: { consequence_level: "notify" },
            provenance: { source: "human", created_at_ms: 1 },
        });
        localStorage.setItem(
            "cachy_rules_v1",
            JSON.stringify([notify("a", "BTCUSDT"), notify("b", "ETHUSDT")]),
        );
        try {
            render();
            const search = target.querySelector<HTMLInputElement>('input[type="search"]');
            expect(search, "no search field to filter with").not.toBeNull();
            search!.value = "ETH";
            search!.dispatchEvent(new Event("input", { bubbles: true }));
            flushSync();

            expect(target.querySelector('[data-testid="cc-filter-alarms"] .cc-count')?.textContent).toBe("2");
            expect(target.querySelector('[data-testid="cc-summary"]')?.textContent?.trim()).toBe(
                translate("dashboard.controlCenter.summary", { values: { alerts: 2, bots: 0 } }),
            );
        } finally {
            localStorage.removeItem("cachy_rules_v1");
        }
    });

    it("counts only armed alarms in the header summary (FEAT-0980)", () => {
        const notify = (id: string, enabled: boolean) => ({
            schema_version: 2,
            id,
            name: id,
            symbol: "BTCUSDT",
            trigger_timeframe: "1h",
            enabled,
            conditions: {
                kind: "compare",
                left: { kind: "price", field: "close" },
                op: "gte",
                right: { kind: "constant", value: "70000" },
                timeframe: "1h",
            },
            action: { consequence_level: "notify" },
            provenance: { source: "human", created_at_ms: 1 },
        });
        localStorage.setItem("cachy_rules_v1", JSON.stringify([notify("armed", true), notify("paused", false)]));
        try {
            render();
            expect(target.querySelector('[data-testid="cc-filter-alarms"] .cc-count')?.textContent).toBe("2");
            expect(target.querySelector('[data-testid="cc-summary"]')?.textContent?.trim()).toBe(
                translate("dashboard.controlCenter.summary", { values: { alerts: 1, bots: 0 } }),
            );
        } finally {
            localStorage.removeItem("cachy_rules_v1");
        }
    });

    it("puts no empty tab stop between the tabs and the first control", () => {
        render();
        expect(target.querySelector('[role="tabpanel"]')?.hasAttribute("tabindex")).toBe(false);
    });

    it("counts an armed paper bot in the header", () => {
    paperState.setEnabled(true);
    localStorage.setItem(
      "cachy_rules_v1",
      JSON.stringify([
        {
          schema_version: 2,
          id: "bot-active",
          name: "Active bot",
          symbol: "BTCUSDT",
          trigger_timeframe: "1h",
          enabled: true,
          conditions: {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gte",
            right: { kind: "constant", value: "70000" },
            timeframe: "1h",
          },
          action: {
            consequence_level: "simulate",
            order: {
              side: "buy",
              size_basis: "percent_of_equity",
              size: "1",
              stop: { basis: "percent_of_entry", distance: "2" },
            },
          },
          provenance: { source: "human", created_at_ms: 1 },
        },
      ]),
    );
    try {
      render();
      expect(target.querySelector('[data-testid="cc-summary"]')?.textContent?.trim()).toBe(
        translate("dashboard.controlCenter.summary", { values: { alerts: 0, bots: 1 } }),
      );
    } finally {
      localStorage.removeItem("cachy_rules_v1");
      paperState.setEnabled(false);
    }
  });

  it("does not present an unreadable rule store as zero alerts and bots", () => {
    localStorage.setItem("cachy_rules_v1", "{not-json");
    try {
      render();
      expect(target.querySelector('[data-testid="cc-summary"]')?.textContent?.trim()).toBe(
        translate("dashboard.controlCenter.summaryUnavailable"),
      );
      // Unknown is not zero: neither the filters nor the section count may
      // claim an empty store.
      expect(filters().map((f) => f.querySelector(".cc-count")?.textContent?.trim())).toEqual([
        "–",
        "–",
        "–",
        "–",
      ]);
      expect(target.querySelector('[data-testid="cc-alarms"] .cc-count')?.textContent).toBe("–");
    } finally {
      localStorage.removeItem("cachy_rules_v1");
    }
  });

  it("BUG-0975 — warns about a failed engine without an open inspector", () => {
    const before = alertState.engineStatus;
    alertState.engineStatus = "failed";
    try {
      render();

      expect(target.querySelector('[data-testid="cc-engine-warning"]')?.textContent?.trim()).toBe(
        translate("dashboard.alerts.engineUnavailableHint"),
      );
    } finally {
      alertState.engineStatus = before;
    }
  });

  it("BUG-0975 — says Live in the header while paper trading is off", () => {
    paperState.setEnabled(false);
    try {
      render();

      expect(target.querySelector('[data-testid="cc-mode"]')?.textContent?.trim()).toBe("Live");
      // FEAT-0980 — the live badge carries the filled danger style, not the paper outline.
      expect(target.querySelector('[data-testid="cc-mode"]')?.classList.contains("cc-live-badge")).toBe(true);
    } finally {
      paperState.setEnabled(true);
    }
  });

  it("keeps one persistent paper badge in the header across every tab", () => {
        paperState.setEnabled(true);
        try {
            render();

            const tabs = target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']");
            for (const tabButton of tabs) {
                tabButton.click();
                flushSync();
                const badges = target.querySelectorAll(".cc-paper-badge");
                expect(badges).toHaveLength(1);
                expect(badges[0].textContent).toContain("Paper");
                expect(badges[0].closest("[hidden]")).toBeNull();
            }
            expect(target.querySelector('[data-testid="bots-simulate-only"]')).toBeNull();
        } finally {
            paperState.setEnabled(false);
        }
    });

    it("does not call the desk paper while paper trading is off — BUG-0915", () => {
        paperState.setEnabled(false);
        render();

        expect(target.querySelector(".cc-title-row h1")).not.toBeNull();
        expect(target.querySelector(".cc-paper-badge")).toBeNull();
    });

    it("focuses the All filter when it opens", () => {
        render();

        expect(document.activeElement?.id).toMatch(/-all$/);
    });

    it("moves between tabs with the arrow keys", () => {
        render();
        const alerts = target.querySelector<HTMLButtonElement>(".cc-tabs [role='tab']")!;

        alerts.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        flushSync();

        const next = tab(document.activeElement!.id);
        expect(next?.getAttribute("aria-selected")).toBe("true");
    });

    it("closes on Escape while focused", () => {
        const close = vi.spyOn(windowManager, "close");
        render();

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

        expect(close).toHaveBeenCalledWith(win.id);
    });

    it("leaves Escape to a real grid start dialog instead of closing the desk", async () => {
        const close = vi.spyOn(windowManager, "close");
        localStorage.clear();
        paperState.setEnabled(true);
        try {
            render();
            const dialog = await openGridStartConfirmation();
            expect(dialog.open).toBe(true);

            const underDialog = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
            window.dispatchEvent(underDialog);
            // The desk steps back entirely: neither it nor its inspector takes the key.
            expect(underDialog.defaultPrevented, "the desk handled Escape under a dialog").toBe(false);
            expect(dialog.open).toBe(true);
            expect(close).not.toHaveBeenCalled();
            expect(alertPanelState.host).toBe("desk");

            // FEAT-0853: the grid is open in the desk's inspector, so with the
            // dialog gone Escape goes there first, innermost, not to the desk.
            // The typed grid is unsaved, so the pane asks first (BUG-0877).
            dialog.close();
            const confirm = vi.spyOn(modalState, "show").mockResolvedValue(true);
            const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
            window.dispatchEvent(escape);
            expect(escape.defaultPrevented).toBe(true);
            await vi.waitFor(() => expect(alertPanelState.host).toBe("composer"));
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(close).not.toHaveBeenCalled();
        } finally {
            paperState.setEnabled(false);
        }
    });

    it("moves focus into an already open inspector when a new grid starts there — FEAT-0853", async () => {
        localStorage.clear();
        render();
        target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']")[2].click();
        flushSync();
        target.querySelector<HTMLButtonElement>('[id$="-grids"]')!.click();
        flushSync();
        alertPanelState.startSignal("BTCUSDT");
        alertPanelState.takeDeskHost();
        flushSync();
        await tick();
        const create = [...target.querySelectorAll<HTMLButtonElement>("button")].find(
            (element) => element.textContent?.trim() === "Create grid bot",
        )!;
        create.focus();

        create.click();
        await vi.waitFor(() => {
            flushSync();
            expect(document.activeElement).toBe(target.querySelector('[data-testid="cc-inspector"]'));
        });
    });

    it("still closes on Escape when the engine does not support :popover-open", () => {
        const close = vi.spyOn(windowManager, "close");
        const original = document.querySelector.bind(document);
        vi.spyOn(document, "querySelector").mockImplementation((selector: string) => {
            if (selector === ":popover-open") throw new SyntaxError("unsupported selector");
            return original(selector);
        });
        render();

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

        expect(close).toHaveBeenCalledWith(win.id);
    });

    it("leaves Escape to the app when another window is focused", () => {
        const close = vi.spyOn(windowManager, "close");
        win.isFocused = false;
        render();

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

        expect(close).not.toHaveBeenCalled();
    });

    it("shows alarms, signal bots and grids at once under All", () => {
        render();

        expect(section("cc-alarms").hasAttribute("hidden")).toBe(false);
        expect(section("cc-bots").hasAttribute("hidden")).toBe(false);
        expect(section("bots-signal-section").hasAttribute("hidden")).toBe(false);
        expect(section("bots-grid-section").hasAttribute("hidden")).toBe(false);
    });

    it("shows one section per filter, and keeps the others mounted", () => {
        render();
        const [, alarms, bots, grids] = filters();

        alarms.click();
        flushSync();
        expect(section("cc-alarms").hasAttribute("hidden")).toBe(false);
        expect(section("cc-bots").hasAttribute("hidden")).toBe(true);

        bots.click();
        flushSync();
        expect(section("cc-alarms").hasAttribute("hidden")).toBe(true);
        expect(section("bots-signal-section").hasAttribute("hidden")).toBe(false);
        expect(section("bots-grid-section").hasAttribute("hidden")).toBe(true);

        grids.click();
        flushSync();
        expect(section("bots-signal-section").hasAttribute("hidden")).toBe(true);
        expect(section("bots-grid-section").hasAttribute("hidden")).toBe(false);
        // Hidden, not unmounted: the counts are derived inside each section.
        expect(target.querySelector('[data-testid="cc-alarms"]')).not.toBeNull();
    });

    it("wraps from the last filter to the first with the arrow keys", () => {
        render();
        const all = filters();
        all[3].click();
        flushSync();

        all[3].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        flushSync();

        expect(all[0].getAttribute("aria-selected")).toBe("true");
        expect(document.activeElement).toBe(all[0]);
    });

    describe("the log drawer", () => {
        function toggle(): HTMLButtonElement {
            return target.querySelector<HTMLButtonElement>('[data-testid="cc-log-toggle"]')!;
        }

        it("FEAT-0991: counts the firings since the log was last open on its button", () => {
            clearShadowLedger();
            try {
                render();
                expect(target.querySelector('[data-testid="cc-log-unread"]')).toBeNull();
                expect(toggle().hasAttribute("aria-label")).toBe(false);

                recordFiring({ source: "rule", recordedAtMs: Date.now() + 60_000, symbol: "BTCUSDT", id: "rule-1" });
                alertState.firingsVersion += 1;
                flushSync();

                expect(target.querySelector('[data-testid="cc-log-unread"]')?.textContent?.trim()).toBe("1");
                expect(toggle().getAttribute("aria-label")).toContain(translate("dashboard.controlCenter.logToggle"));

                toggle().click();
                flushSync();
                expect(target.querySelector('[data-testid="cc-log-unread"]')).toBeNull();
            } finally {
                clearShadowLedger();
            }
        });

        it("opens beside the list and closes from its toggle", () => {
            render();
            expect(target.querySelector('[data-testid="cc-log"]')).toBeNull();
            expect(toggle().getAttribute("aria-expanded")).toBe("false");

            toggle().click();
            flushSync();

            const drawer = target.querySelector<HTMLElement>('[data-testid="cc-log"]');
            expect(drawer).not.toBeNull();
            expect(toggle().getAttribute("aria-expanded")).toBe("true");
            expect(toggle().getAttribute("aria-controls")).toBe(drawer!.id);
            // The list stays on screen beside it.
            expect(section("cc-alarms").hasAttribute("hidden")).toBe(false);

            toggle().click();
            flushSync();
            expect(target.querySelector('[data-testid="cc-log"]')).toBeNull();
        });

        it("closes from its own close button and gives focus back to the toggle", async () => {
            render();
            toggle().click();
            flushSync();

            target
                .querySelector<HTMLButtonElement>(
                    `[aria-label="${translate("dashboard.controlCenter.logClose")}"]`,
                )!
                .click();
            flushSync();

            expect(target.querySelector('[data-testid="cc-log"]')).toBeNull();
            await vi.waitFor(() => expect(document.activeElement).toBe(toggle()));
        });

        it("closes before the desk does on Escape", () => {
            const close = vi.spyOn(windowManager, "close");
            render();
            toggle().click();
            flushSync();

            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            flushSync();

            expect(target.querySelector('[data-testid="cc-log"]')).toBeNull();
            expect(close).not.toHaveBeenCalled();

            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            expect(close).toHaveBeenCalledWith(win.id);
        });

        it("shows the store banners once, in the list, not again in the drawer", () => {
            alertState.seriesGapReport = [{ symbol: "BTCUSDT", timeframe: "1h", missingCandles: 3 }] as never;
            try {
                render();
                toggle().click();
                flushSync();

                const banners = target.querySelectorAll(".engine-info");
                expect(banners).toHaveLength(1);
                expect(banners[0].closest('[data-testid="cc-log"]')).toBeNull();
            } finally {
                alertState.seriesGapReport = [];
            }
        });
    });

    it("FEAT-1000: offers New alert once on an empty desk, in the header", () => {
        localStorage.removeItem("cachy_rules_v1");
        render();

        expect(target.querySelector(".empty-state")).not.toBeNull();
        const offers = [...target.querySelectorAll("button")].filter(
            (element) => element.textContent?.trim() === "New alert",
        );
        expect(offers).toHaveLength(1);
        expect(offers[0].classList.contains("cc-new")).toBe(true);
    });

    it("opens the Super-Alert builder for a new alert on the current market", () => {
        const toggle = vi.spyOn(uiState, "toggleAlertsModal").mockImplementation(() => {});
        tradeState.symbol = "ETHUSDT";
        render();

        const newAlert = [...target.querySelectorAll("button")].find(
            (element) => element.textContent?.trim() === "New alert",
        );
        expect(newAlert).toBeDefined();
        newAlert!.click();

        expect(toggle).toHaveBeenCalledWith(true);
        expect(alertPanelState.mode).toBe("build");
        expect(alertPanelState.draft.symbol).toBe("ETHUSDT");
    });

    describe("the inspector beside the list — FEAT-0848", () => {
        function alarm(id: string, name: string): Record<string, unknown> {
            return {
                schema_version: 2,
                id,
                name,
                symbol: "BTCUSDT",
                trigger_timeframe: "1h",
                enabled: true,
                conditions: {
                    kind: "compare",
                    left: { kind: "price", field: "close" },
                    op: "gte",
                    right: { kind: "constant", value: "70000" },
                    timeframe: "1h",
                },
                action: { consequence_level: "notify" },
                provenance: { source: "human", created_at_ms: 1 },
            };
        }

        function pane(): HTMLElement | null {
            return target.querySelector<HTMLElement>('[data-testid="cc-inspector"]');
        }

        function selectAlarm(id: string): void {
            const select = target.querySelector<HTMLButtonElement>(`[data-testid="alert-select-${id}"]`);
            if (!select) throw new Error(`missing select button for ${id}`);
            select.click();
            flushSync();
        }

        it("shows the selected alarm beside the list, on the same draft", () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            try {
                render();
                expect(pane()).toBeNull();

                selectAlarm("a");

                expect(pane()).not.toBeNull();
                // The same component the composer mounts, not a second form.
                expect(pane()!.querySelector('[data-testid="inspector-head"]')).not.toBeNull();
                expect(pane()!.querySelector<HTMLInputElement>(".name-input")?.value).toBe("Breakout");
                // The row says it is the one on show.
                expect(
                    target.querySelector('[data-testid="alert-row-a"]')?.getAttribute("aria-current"),
                ).toBe("true");
                expect(alertPanelState.host).toBe("desk");
                expect(alertPanelState.openId).toBe("a");
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("offers the GridBot explainer in the inspector header on a grid only", () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            const open = vi.spyOn(uiState, "toggleGridbotModal").mockResolvedValue(undefined);
            try {
                render();
                selectAlarm("a");
                const help = () =>
                    pane()!.querySelector<HTMLButtonElement>('[data-testid="cc-inspector-gridbot-help"]');
                expect(help(), "an alarm shows the grid explainer").toBeNull();

                alertPanelState.gridMode = true;
                flushSync();

                expect(help(), "a grid in the inspector has no explainer button").not.toBeNull();
                help()!.click();
                expect(open).toHaveBeenCalledWith(true);
            } finally {
                alertPanelState.gridMode = false;
                open.mockRestore();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("never shows the pane while the composer holds the draft", () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            try {
                render();
                selectAlarm("a");
                expect(pane()).not.toBeNull();

                const newAlert = [...target.querySelectorAll("button")].find(
                    (element) => element.textContent?.trim() === "New alert",
                );
                newAlert!.click();
                flushSync();

                // One host: the composer took the draft, the pane is gone.
                expect(pane()).toBeNull();
                expect(alertPanelState.host).toBe("composer");
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("closes from its own button and puts focus back on the row", async () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            try {
                render();
                selectAlarm("a");

                const close = target.querySelector<HTMLButtonElement>('[data-testid="cc-inspector-close"]');
                expect(close).not.toBeNull();
                close!.click();
                flushSync();

                expect(pane()).toBeNull();
                expect(alertPanelState.host).toBe("composer");
                await vi.waitFor(() =>
                    expect(document.activeElement).toBe(
                        target.querySelector('[data-testid="alert-select-a"]'),
                    ),
                );
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("ends the selection when the desk itself closes", () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            try {
                render();
                selectAlarm("a");

                unmount(component!);
                component = null;

                expect(alertPanelState.host).toBe("composer");
                expect(alertPanelState.openId).toBeNull();
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        // BUG-0877: closing the pane dropped what the trader had typed.
        it.each([
            ["its close button", () => target.querySelector<HTMLButtonElement>('[data-testid="cc-inspector-close"]')!.click()],
            ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))],
        ])("asks before %s drops an unsaved draft", async (_label, closePane) => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            const confirm = vi.spyOn(modalState, "show").mockResolvedValue(false);
            try {
                render();
                selectAlarm("a");
                const name = pane()!.querySelector<HTMLInputElement>(".name-input")!;
                name.value = "Edited";
                name.dispatchEvent(new Event("input", { bubbles: true }));
                flushSync();

                closePane();
                await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
                await tick();
                expect(pane(), "the declined question closed the pane").not.toBeNull();
                expect(alertPanelState.draft.name).toBe("Edited");
                expect(document.activeElement).toBe(pane());

                confirm.mockResolvedValue(true);
                closePane();
                await vi.waitFor(() => expect(pane()).toBeNull());
                expect(alertPanelState.openId).toBeNull();
            } finally {
                confirm.mockRestore();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        // BUG-0935: "New alert" replaced what the trader had typed.
        it("asks before New alert replaces an unsaved draft — BUG-0935", async () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            const confirm = vi.spyOn(modalState, "show").mockResolvedValue(false);
            try {
                render();
                selectAlarm("a");
                alertPanelState.draft.name = "Edited";
                const newAlert = target.querySelector<HTMLButtonElement>(".cc-new")!;

                newAlert.focus();
                newAlert.click();
                await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
                await vi.waitFor(() => expect(document.activeElement).toBe(pane()));
                expect(alertPanelState.host).toBe("desk");
                expect(alertPanelState.draft.name).toBe("Edited");

                confirm.mockResolvedValue(true);
                newAlert.click();
                await vi.waitFor(() => expect(pane()).toBeNull());
                expect(alertPanelState.openId).toBeNull();
                expect(alertPanelState.draft.name).not.toBe("Edited");
            } finally {
                confirm.mockRestore();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("asks once when New alert is pressed twice — BUG-0935", async () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            let answer: (value: boolean) => void = () => {};
            const confirm = vi
                .spyOn(modalState, "show")
                .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
            try {
                render();
                selectAlarm("a");
                alertPanelState.draft.name = "Edited";
                const newAlert = target.querySelector<HTMLButtonElement>(".cc-new")!;

                newAlert.click();
                newAlert.click();
                expect(confirm).toHaveBeenCalledTimes(1);

                answer(false);
                await tick();
                expect(alertPanelState.draft.name).toBe("Edited");
            } finally {
                confirm.mockRestore();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("opens the composer without asking over an untouched draft — BUG-0935", () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            const confirm = vi.spyOn(modalState, "show").mockResolvedValue(true);
            const toggle = vi.spyOn(uiState, "toggleAlertsModal");
            try {
                render();
                selectAlarm("a");

                target.querySelector<HTMLButtonElement>(".cc-new")!.click();
                flushSync();

                expect(confirm).not.toHaveBeenCalled();
                expect(toggle).toHaveBeenCalledWith(true);
                expect(alertPanelState.host).toBe("composer");
                expect(pane()).toBeNull();
            } finally {
                confirm.mockRestore();
                toggle.mockRestore();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        // Not every engine empties a search field by itself.
        it("clears a filled search field on Escape and keeps the pane — BUG-0933", async () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            try {
                render();
                selectAlarm("a");
                const search = target.querySelector<HTMLInputElement>('input[type="search"]')!;
                search.value = "Bre";
                search.dispatchEvent(new Event("input", { bubbles: true }));
                flushSync();
                const escape = () =>
                    search.dispatchEvent(
                        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
                    );

                escape();
                await tick();
                expect(search.value).toBe("");
                expect(pane()).not.toBeNull();

                // Empty, the press belongs to the desk again.
                escape();
                await vi.waitFor(() => expect(pane()).toBeNull());
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        // BUG-0933: these presses already have an owner.
        it.each([
            ["ends an IME composition", { isComposing: true }, ".name-input"],
            ["repeats a held key", { repeat: true }, ".name-input"],
        ])("keeps the pane when Escape %s — BUG-0933", async (_label, init, selector) => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            try {
                render();
                selectAlarm("a");
                const field = target.querySelector<HTMLInputElement>(selector)!;
                field.value = "Bre";
                const event = new KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                    cancelable: true,
                    ...init,
                });

                field.dispatchEvent(event);
                await tick();

                expect(pane()).not.toBeNull();
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        // BUG-0933: `WindowContainer` stops keydown, so inside a window the
        // key never reaches `window`.
        it("closes the pane on Escape from a focused field inside a window — BUG-0933", async () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            const wrapper = document.body.appendChild(document.createElement("div"));
            wrapper.addEventListener("keydown", (event) => event.stopPropagation());
            wrapper.appendChild(target);
            try {
                render();
                selectAlarm("a");
                const name = pane()!.querySelector<HTMLInputElement>(".name-input")!;
                name.focus();

                name.dispatchEvent(
                    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
                );

                await vi.waitFor(() => expect(pane()).toBeNull());
            } finally {
                document.body.appendChild(target);
                wrapper.remove();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        // BUG-0937: a click on the header or an empty area leaves the focus on
        // the frame, above the desk's own root.
        it("handles Escape with the focus on the window frame, one thing per press — BUG-0937", async () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            const close = vi.spyOn(windowManager, "close");
            // `WindowContainer` stops keydown above the frame.
            const wrapper = document.body.appendChild(document.createElement("div"));
            wrapper.addEventListener("keydown", (event) => event.stopPropagation());
            wrapper.appendChild(target);
            try {
                render();
                selectAlarm("a");
                target.focus();
                const escape = () =>
                    target.dispatchEvent(
                        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
                    );

                escape();
                await vi.waitFor(() => expect(pane()).toBeNull());
                expect(close).not.toHaveBeenCalled();

                escape();
                expect(close).toHaveBeenCalledTimes(1);
                expect(close).toHaveBeenCalledWith(win.id);

                unmount(component!);
                component = null;
                close.mockClear();
                escape();
                expect(close).not.toHaveBeenCalled();
            } finally {
                document.body.appendChild(target);
                wrapper.remove();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("does not close another rule on a late answer — BUG-0877", async () => {
            localStorage.setItem(
                "cachy_rules_v1",
                JSON.stringify([alarm("a", "Breakout"), alarm("b", "Dip")]),
            );
            let answer: (value: boolean) => void = () => {};
            const confirm = vi
                .spyOn(modalState, "show")
                .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
            try {
                render();
                selectAlarm("a");
                alertPanelState.draft.name = "Edited";
                target.querySelector<HTMLButtonElement>('[data-testid="cc-inspector-close"]')!.click();
                // Another rule takes the pane while the question is up.
                alertPanelState.loadForEdit("b");
                flushSync();

                answer(true);
                await tick();

                expect(pane()).not.toBeNull();
                expect(alertPanelState.openId).toBe("b");
            } finally {
                confirm.mockRestore();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("closes an untouched draft without asking — BUG-0877", () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            const confirm = vi.spyOn(modalState, "show");
            try {
                render();
                selectAlarm("a");
                target.querySelector<HTMLButtonElement>('[data-testid="cc-inspector-close"]')!.click();
                flushSync();

                expect(confirm).not.toHaveBeenCalled();
                expect(pane()).toBeNull();
            } finally {
                confirm.mockRestore();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("switches rows without asking when nothing was edited", async () => {
            localStorage.setItem(
                "cachy_rules_v1",
                JSON.stringify([alarm("a", "Breakout"), alarm("b", "Dip")]),
            );
            const confirm = vi.spyOn(modalState, "show");
            try {
                render();
                selectAlarm("a");
                // The mounted sections must not count as the trader's input.
                await new Promise((resolve) => setTimeout(resolve, 20));
                selectAlarm("b");

                expect(confirm).not.toHaveBeenCalled();
                expect(alertPanelState.openId).toBe("b");
            } finally {
                confirm.mockRestore();
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("moves focus to the filter when the open row's section is hidden", async () => {
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            try {
                render();
                selectAlarm("a");
                const section = target.querySelector<HTMLElement>('[data-testid="cc-alarms"]')!;
                section.hidden = true;

                const close = target.querySelector<HTMLButtonElement>('[data-testid="cc-inspector-close"]')!;
                close.focus();
                expect(document.activeElement).toBe(close);
                close.click();
                flushSync();

                await vi.waitFor(() =>
                    expect(document.activeElement?.id).toMatch(/^cc-filter-/),
                );
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("searches every section from one bar and counts what it hides", () => {
            const type = (value: string) => {
                const search = target.querySelector<HTMLInputElement>(".manage-filters input[type='search']")!;
                search.value = value;
                search.dispatchEvent(new Event("input", { bubbles: true }));
                flushSync();
            };
            localStorage.setItem(
                "cachy_rules_v1",
                JSON.stringify([alarm("a", "Breakout"), alarm("b", "Retest")]),
            );
            alertState.rulesVersion += 1;
            try {
                render();
                type("retest");

                expect(target.querySelectorAll(".alert-item")).toHaveLength(1);
                expect(target.querySelector('[data-testid="cc-alarms-count"]')?.textContent?.trim()).toBe("1 of 2");
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });

        it("closes the filter panel on Escape and keeps the desk", () => {
            const closeWindow = vi.spyOn(windowManager, "close");
            render();
            const toggle = target.querySelector<HTMLButtonElement>('[data-testid="desk-filter-toggle"]')!;
            toggle.click();
            flushSync();
            const panel = target.querySelector<HTMLElement>('[data-testid="desk-filter-panel"]');
            expect(panel).not.toBeNull();

            panel!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            flushSync();

            expect(target.querySelector('[data-testid="desk-filter-panel"]')).toBeNull();
            expect(document.activeElement).toBe(toggle);
            expect(closeWindow).not.toHaveBeenCalled();
        });

        it("shows the log or the inspector, never both", async () => {
            const closeWindow = vi.spyOn(windowManager, "close");
            localStorage.setItem("cachy_rules_v1", JSON.stringify([alarm("a", "Breakout")]));
            const log = () => target.querySelector('[data-testid="cc-log"]');
            try {
                render();
                selectAlarm("a");
                target.querySelector<HTMLButtonElement>('[data-testid="cc-log-toggle"]')!.click();
                await vi.waitFor(() => expect(log()).not.toBeNull());
                expect(pane()).toBeNull();

                selectAlarm("a");
                await vi.waitFor(() => expect(pane()).not.toBeNull());
                expect(log()).toBeNull();

                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
                await vi.waitFor(() => expect(pane()).toBeNull());
                expect(closeWindow).not.toHaveBeenCalled();
            } finally {
                localStorage.removeItem("cachy_rules_v1");
            }
        });
    });
});
