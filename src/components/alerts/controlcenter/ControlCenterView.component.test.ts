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
import { flushSync, mount, unmount } from "svelte";
import en from "../../../locales/locales/en.json";
import ControlCenterView from "./ControlCenterView.svelte";
import { ControlCenterWindow } from "../../../lib/windows/implementations/ControlCenterWindow.svelte";
import { windowManager } from "../../../lib/windows/WindowManager.svelte";
import { alertPanelState } from "../../../stores/alertPanel.svelte";
import { tradeState } from "../../../stores/trade.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { paperState } from "../../../stores/paperTrading.svelte";

const dictionary = en as Record<string, unknown>;

function translate(key: string, options?: { values?: Record<string, unknown> }): string {
    let current: unknown = dictionary;
    for (const part of key.split(".")) {
        if (!current || typeof current !== "object") return key;
        current = (current as Record<string, unknown>)[part];
    }
    if (typeof current !== "string") return key;
    return Object.entries(options?.values ?? {}).reduce(
        (out, [name, value]) => out.replace(`{${name}}`, String(value)),
        current,
    );
}

vi.mock("../../../locales/i18n", async () => {
    const { writable } = await import("svelte/store");
    return { _: writable(translate), locale: writable("en") };
});

describe("FEAT-0749: ControlCenterView", () => {
    let target: HTMLElement;
    let component: ReturnType<typeof mount> | null = null;
    let win: ControlCenterWindow;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        win = new ControlCenterWindow({ title: "Alerts & Bots" });
        win.isFocused = true;
    });

    afterEach(() => {
        if (component) unmount(component);
        component = null;
        target.remove();
        windowManager.close(win.id);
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

    function openGridStartConfirmation(): HTMLDialogElement {
        target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']")[2].click();
        flushSync();
        target.querySelector<HTMLButtonElement>('[id$="-grids"]')!.click();
        flushSync();
        const create = [...target.querySelectorAll("button")].find(
            (element) => element.textContent?.trim() === "Create grid bot",
        );
        if (!create) throw new Error("create grid button missing");
        create.click();
        flushSync();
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

    it("renders the alerts, log and bots tabs", () => {
        render();

        const tabs = target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']");
        expect(tabs).toHaveLength(3);
        expect(tabs[0].textContent).toContain("Alerts");
        expect(tabs[1].textContent).toContain("Log");
        expect(tabs[2].textContent).toContain("Bots");
    });

    it("states every alert in the header, not the filtered count the tab shows", () => {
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

            const tabs = target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']");
            expect(tabs[0].textContent).toContain("(1)");
            expect(target.querySelector('[data-testid="cc-summary"]')?.textContent?.trim()).toBe(
                translate("dashboard.controlCenter.summary", { values: { alerts: 2, bots: 0 } }),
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
    } finally {
      localStorage.removeItem("cachy_rules_v1");
    }
  });

  it("keeps one persistent paper badge in the header across every tab", () => {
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
    });

    it("focuses the alerts tab when it opens", () => {
        render();

        expect(document.activeElement?.id).toMatch(/-alerts$/);
    });

    it("moves between tabs with the arrow keys", () => {
        render();
        const alerts = target.querySelector<HTMLButtonElement>(".cc-tabs [role='tab']")!;

        alerts.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        flushSync();

        const log = tab(document.activeElement!.id);
        expect(log?.getAttribute("aria-selected")).toBe("true");
    });

    it("closes on Escape while focused", () => {
        const close = vi.spyOn(windowManager, "close");
        render();

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

        expect(close).toHaveBeenCalledWith(win.id);
    });

    it("leaves Escape to a real grid start dialog instead of closing the desk", () => {
        const close = vi.spyOn(windowManager, "close");
        localStorage.clear();
        paperState.setEnabled(true);
        try {
            render();
            const dialog = openGridStartConfirmation();
            expect(dialog.open).toBe(true);

            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            expect(dialog.open).toBe(true);
            expect(close).not.toHaveBeenCalled();

            dialog.close();
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            expect(close).toHaveBeenCalledWith(win.id);
        } finally {
            paperState.setEnabled(false);
        }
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

    it("shows the bots panel only while the bots tab is selected", () => {
        render();
        const bots = target.querySelector<HTMLDivElement>(".cc-bots")!;
        expect(bots.hasAttribute("hidden")).toBe(true);

        tab(target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']")[2].id)!.click();
        flushSync();

        expect(bots.hasAttribute("hidden")).toBe(false);
        // The alert/log body keeps its place in the DOM: its counts are
        // derived inside it, and unmounting it would reset the labels.
        expect(target.querySelector(".cc-body > div")?.hasAttribute("hidden")).toBe(true);
    });

    it("moves on from the bots tab to the alerts tab", () => {
        render();
        const tabs = target.querySelectorAll<HTMLButtonElement>(".cc-tabs [role='tab']");
        tabs[2].click();
        flushSync();

        tabs[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        flushSync();

        expect(tabs[0].getAttribute("aria-selected")).toBe("true");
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
        expect(alertPanelState.activeTab).toBe("price");
        expect(alertPanelState.draft.symbol).toBe("ETHUSDT");
    });
});
