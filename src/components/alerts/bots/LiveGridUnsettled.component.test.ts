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

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "../../../locales/locales/en.json";
import { publishUnsettledGridOrders, setGridOrderSettler } from "../../../services/alertEngine/gridBookBus";

vi.mock("../../../services/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), log: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../../locales/i18n", async () => {
  const { readable } = await import("svelte/store");
  const translate = (key: string, options?: { values?: Record<string, unknown> }) => {
    let value: unknown = en;
    for (const part of key.split(".")) value = (value as Record<string, unknown>)?.[part];
    if (typeof value !== "string") return key;
    return Object.entries(options?.values ?? {}).reduce(
      (text, [name, replacement]) => text.replaceAll(`{${name}}`, String(replacement)),
      value,
    );
  };
  return { _: readable(translate), locale: readable("en") };
});

import LiveGridUnsettled from "./LiveGridUnsettled.svelte";

const order = { orderId: "v-17", gridId: "g-1", symbol: "BTCUSDT", leg: "open" as const, qty: "0.01" };

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

const buttons = () => Array.from(host.querySelectorAll("button"));
const click = (label: string) => {
  buttons().find((b) => b.textContent?.trim() === label)!.click();
  flushSync();
};
const text = en.botsList.grid.unsettled;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  component = mount(LiveGridUnsettled, { target: host, props: { gridName: () => "BTC range" } });
  flushSync();
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  host.remove();
  publishUnsettledGridOrders([]);
  setGridOrderSettler(null);
});

describe("BUG-0883 — the order that halts a live grid", () => {
  it("shows nothing while no order is unsettled", () => {
    expect(host.textContent?.trim()).toBe("");
  });

  it("names the grid, the symbol and the venue's order id", () => {
    publishUnsettledGridOrders([order]);
    flushSync();

    for (const part of ["BTC range", "BTCUSDT", "v-17", "0.01"]) expect(host.textContent).toContain(part);
  });

  it("settles only after the confirmation", async () => {
    const settle = vi.fn(async () => true);
    setGridOrderSettler(settle);
    publishUnsettledGridOrders([order]);
    flushSync();

    click(text.action);
    expect(settle).not.toHaveBeenCalled();
    // FEAT-0991 — cancel comes before the settling action.
    const labels = [...host.querySelectorAll("button")].map((button) => button.textContent?.trim());
    expect(labels.indexOf(en.common.cancel)).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf(en.common.cancel)).toBeLessThan(labels.indexOf(text.execute));
    click(text.execute);

    await vi.waitFor(() => expect(settle).toHaveBeenCalledWith("v-17"));
  });

  it("FEAT-0982: takes focus into the question and gives it back on cancel", () => {
    publishUnsettledGridOrders([order]);
    flushSync();

    click(text.action);
    expect(document.activeElement?.textContent).toContain(text.confirm);
    click(en.common.cancel);

    expect(document.activeElement?.textContent?.trim()).toBe(text.action);
  });

  it("FEAT-0982: keeps focus on the list's region when settling removes the question", async () => {
    const region = document.createElement("section");
    document.body.appendChild(region);
    const own = mount(LiveGridUnsettled, { target: region, props: { gridName: () => "BTC range" } });
    setGridOrderSettler(vi.fn(async () => true));
    publishUnsettledGridOrders([order]);
    flushSync();

    [...region.querySelectorAll("button")].find((b) => b.textContent?.trim() === text.action)!.click();
    flushSync();
    const execute = [...region.querySelectorAll("button")].find((b) => b.textContent?.trim() === text.execute)!;
    execute.focus();
    execute.click();
    flushSync();
    await Promise.resolve();

    expect(document.activeElement).toBe(region);
    // The settled order may leave the list only later; focus must not go with it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    publishUnsettledGridOrders([]);
    flushSync();
    expect(document.activeElement).toBe(region);
    unmount(own);
    region.remove();
  });

  it("sends nothing when the trader backs out", () => {
    const settle = vi.fn(async () => true);
    setGridOrderSettler(settle);
    publishUnsettledGridOrders([order]);
    flushSync();

    click(text.action);
    click(en.common.cancel);

    expect(settle).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain(text.confirm);
  });

  it.each([
    ["is not settled", async () => false],
    ["fails", async () => Promise.reject(new Error("boom"))],
  ])("says so when the order %s", async (_case, settle) => {
    setGridOrderSettler(settle);
    publishUnsettledGridOrders([order]);
    flushSync();

    click(text.action);
    click(text.execute);

    await vi.waitFor(() => expect(host.textContent).toContain(text.failed));
    // FEAT-0982 review — focus is back on the asking button, not the container.
    expect(document.activeElement).toBe(buttons().find((b) => b.textContent?.trim() === text.action));
  });

  it("FEAT-0982: asks inside the order's one alert, not in a second one", () => {
    publishUnsettledGridOrders([order]);
    flushSync();
    click(text.action);

    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it("FEAT-0982: hands focus to the next order's button after settling one", async () => {
    const next = { ...order, orderId: "v-18" };
    setGridOrderSettler(
      vi.fn(async () => {
        publishUnsettledGridOrders([next]);
        return true;
      }),
    );
    publishUnsettledGridOrders([order, next]);
    flushSync();

    click(text.action);
    click(text.execute);

    await vi.waitFor(() => expect(document.activeElement?.id).toMatch(/^unsettled-action-.*-v-18$/));
  });

  it("FEAT-0982: skips the settled order's own button while it is still listed", async () => {
    const next = { ...order, orderId: "v-18" };
    setGridOrderSettler(vi.fn(async () => true));
    publishUnsettledGridOrders([order, next]);
    flushSync();

    click(text.action);
    click(text.execute);
    await vi.waitFor(() => expect(document.activeElement?.id).toMatch(/^unsettled-action-.*-v-18$/));
    publishUnsettledGridOrders([next]);
    flushSync();

    expect(document.activeElement?.id).toMatch(/^unsettled-action-.*-v-18$/);
  });

  it("FEAT-0982: goes on from a settled order in the middle, not back to the first", async () => {
    const [second, third] = ["v-18", "v-19"].map((orderId) => ({ ...order, orderId }));
    setGridOrderSettler(vi.fn(async () => true));
    publishUnsettledGridOrders([order, second, third]);
    flushSync();

    buttons().filter((b) => b.textContent?.trim() === text.action)[1].click();
    flushSync();
    click(text.execute);

    await vi.waitFor(() => expect(document.activeElement?.id).toMatch(/^unsettled-action-.*-v-19$/));
  });

  it("FEAT-0982: leaves focus where the trader moved it while settling", async () => {
    let finish: (done: boolean) => void = () => {};
    setGridOrderSettler(vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve))));
    publishUnsettledGridOrders([order]);
    flushSync();
    const elsewhere = document.createElement("input");
    document.body.appendChild(elsewhere);

    click(text.action);
    click(text.execute);
    elsewhere.focus();
    finish(false);

    await vi.waitFor(() => expect(host.textContent).toContain(text.failed));
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});
