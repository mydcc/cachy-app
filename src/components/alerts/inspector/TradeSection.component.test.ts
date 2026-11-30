// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
 * FEAT-0844 — section ③ on an alert, through the DOM.
 *
 * The press reads the store, not the form, so the cases that matter are the
 * ones where the two differ: a draft never stored, a stored alert edited on
 * screen, a drawing alert whose line a bot would lose. Each must say so
 * instead of promoting something the trader is not looking at.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../../locales/locales/en.json";
import TradeSection from "./TradeSection.svelte";
import { alertPanelState } from "../../../stores/alertPanel.svelte";
import { alertState } from "../../../stores/alerts.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { draftFingerprint } from "../../../lib/alerts/draftFingerprint";
import { RuleRefusedError } from "../../../lib/rules/ruleSchema";
import { AlertNotFoundError } from "../../../services/alertEngine/promoteAlert";
import type { RuleDocument } from "../../../lib/rules/types";

const promoteSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../services/alertEngine/promoteAlert", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../services/alertEngine/promoteAlert")>();
  return { ...actual, promoteAlertToBot: (...args: unknown[]) => promoteSpy(...args) };
});

const openDeskSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/alerts/openAutomationDesk", () => ({ openAutomationDesk: openDeskSpy }));

vi.mock("../../../services/logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const dictionary = en as Record<string, unknown>;

function lookup(path: string, values?: Record<string, unknown>): string {
  let current: unknown = dictionary;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object") return path;
    current = (current as Record<string, unknown>)[part];
  }
  if (typeof current !== "string") return path;
  return Object.entries(values ?? {}).reduce(
    (text, [k, v]) => text.replace(`{${k}}`, String(v)),
    current,
  );
}

vi.mock("../../../locales/i18n", async () => {
  const { writable } = await import("svelte/store");
  return {
    _: writable((key: string, options?: { values?: Record<string, unknown> }) =>
      lookup(key, options?.values),
    ),
    locale: writable("en"),
  };
});

const trade = en.dashboard.alerts.inspector.trade;

describe("FEAT-0844: the Trade section turns the open alert into a bot", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    alertPanelState.reset("BTCUSDT");
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
  });

  function render(): HTMLElement {
    component = mount(TradeSection, { target });
    flushSync();
    return target;
  }

  /** The draft as the alert just stored under `id`, as a load or an arm leaves it. */
  function storeDraftAs(id: string): void {
    alertPanelState.draft.id = id;
    alertPanelState.storedAs = {
      id,
      fingerprint: draftFingerprint(JSON.parse(JSON.stringify(alertPanelState.draft)) as RuleDocument),
    };
  }

  function byTestId<T extends HTMLElement = HTMLElement>(el: HTMLElement, id: string): T {
    const found = el.querySelector<T>(`[data-testid="${id}"]`);
    if (!found) throw new Error(`no [data-testid="${id}"]`);
    return found;
  }

  function type(input: HTMLInputElement, value: string): void {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  }

  it("asks a draft that was never stored to be armed first, and offers no order", () => {
    const el = render();

    expect(byTestId(el, "trade-blocked").dataset.block).toBe("new");
    expect(byTestId(el, "trade-blocked").textContent?.trim()).toBe(trade.blockedNew);
    expect(el.querySelector('[data-testid="trade-promote"]')).toBeNull();
  });

  it("refuses an alert edited on screen, which would be promoted as last armed", () => {
    storeDraftAs("alert-1");
    const el = render();
    expect(el.querySelector('[data-testid="trade-promote"]')).not.toBeNull();

    alertPanelState.draft.name = "changed on screen";
    flushSync();

    expect(byTestId(el, "trade-blocked").dataset.block).toBe("edited");
    expect(el.querySelector('[data-testid="trade-promote"]')).toBeNull();
  });

  it("accepts a changed id and provenance, which an arm press moves on without changing the rule", () => {
    storeDraftAs("alert-1");
    alertPanelState.draft.provenance = { source: "human", created_at_ms: 99 };
    const el = render();

    expect(el.querySelector('[data-testid="trade-blocked"]')).toBeNull();
  });

  it("offers nothing on a drawing alert, whose line a bot would lose", () => {
    storeDraftAs("alert-1");
    alertPanelState.drawingDraft = { id: "drawing-1", symbol: "BTCUSDT" };
    const el = render();

    expect(byTestId(el, "trade-blocked").dataset.block).toBe("drawing");
    expect(el.querySelector('[data-testid="trade-promote"]')).toBeNull();
  });

  it("requires a stop before it writes anything", () => {
    storeDraftAs("alert-1");
    const el = render();

    byTestId(el, "trade-promote").click();
    flushSync();

    expect(promoteSpy).not.toHaveBeenCalled();
    expect(byTestId(el, "trade-refusal").textContent?.trim()).toBe(
      en.settings.automation.stopRequired,
    );
    expect(el.querySelector("#trade-stop")?.getAttribute("aria-invalid")).toBe("true");
  });

  it("promotes the stored alert with the order on screen, then says it is done", () => {
    storeDraftAs("alert-1");
    promoteSpy.mockReturnValue({ bot: { name: "Breakout", symbol: "BTCUSDT" }, rules: [] });
    const toast = vi.spyOn(uiState, "showToast");
    const version = alertState.rulesVersion;
    const el = render();

    byTestId(el, "trade-side").querySelector<HTMLButtonElement>('[data-value="sell"]')!.click();
    const basis = byTestId(el, "trade-order").querySelector<HTMLSelectElement>("#trade-size-basis")!;
    basis.value = "percent_risk";
    basis.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    type(el.querySelector<HTMLInputElement>("#trade-size")!, " 0.5 ");
    type(el.querySelector<HTMLInputElement>("#trade-stop")!, "2");
    byTestId(el, "trade-promote").click();
    flushSync();

    expect(promoteSpy).toHaveBeenCalledTimes(1);
    expect(promoteSpy).toHaveBeenCalledWith("alert-1", {
      side: "sell",
      size_basis: "percent_risk",
      size: "0.5",
      stop: { basis: "percent_of_entry", distance: "2" },
    });
    expect(alertState.rulesVersion).toBe(version + 1);
    expect(toast).toHaveBeenCalledWith(
      lookup("settings.automation.promoted", { name: "Breakout" }),
      "success",
    );
    // A second press would write a second bot.
    expect(byTestId(el, "trade-done").textContent?.trim()).toBe(trade.promotedBody);
    expect(el.querySelector('[data-testid="trade-promote"]')).toBeNull();
    toast.mockRestore();
  });

  it("names the field the core refused", () => {
    storeDraftAs("alert-1");
    promoteSpy.mockImplementation(() => {
      throw new RuleRefusedError([
        {
          code: "size_out_of_range",
          field: "action.order.size",
          i18n_key: "rules.refusal.unknownField",
          detail: "size too large",
        },
      ]);
    });
    const el = render();
    type(el.querySelector<HTMLInputElement>("#trade-stop")!, "2");

    byTestId(el, "trade-promote").click();
    flushSync();

    expect(byTestId(el, "trade-refusal").textContent).toContain("action.order.size");
    expect(el.querySelector("#trade-size")?.getAttribute("aria-invalid")).toBe("true");
    expect(el.querySelector('[data-testid="trade-done"]')).toBeNull();
  });

  it("says the alert is gone when it was deleted in the meantime", () => {
    storeDraftAs("alert-1");
    promoteSpy.mockImplementation(() => {
      throw new AlertNotFoundError("alert-1");
    });
    const el = render();
    type(el.querySelector<HTMLInputElement>("#trade-stop")!, "2");

    byTestId(el, "trade-promote").click();
    flushSync();

    expect(byTestId(el, "trade-refusal").textContent?.trim()).toBe(
      en.dashboard.alerts.panel.alertNotFound,
    );
  });

  it("still leads to the Automation desk in every state", () => {
    const el = render();

    byTestId(el, "open-desk").click();

    expect(openDeskSpy).toHaveBeenCalledTimes(1);
  });
});
