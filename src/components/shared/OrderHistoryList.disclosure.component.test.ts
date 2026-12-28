// @vitest-environment happy-dom
/** BUG-1046 — the history details panel can be reached and used. */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import en from "../../locales/locales/en.json";
import type { NormalizedOrder } from "../../types/exchange";

function lookup(key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
}

vi.mock("../../locales/i18n", async () => {
    const { readable: r } = await import("svelte/store");
    const translate = (key: string, options?: { values?: Record<string, string | number> }) => {
        const text = lookup(key) ?? key;
        if (!options?.values) return text;
        return Object.entries(options.values).reduce(
            (acc, [name, value]) => acc.split(`{${name}}`).join(String(value)),
            text
        );
    };
    return { _: r(translate), locale: r("en"), setLocale: vi.fn() };
});

import OrderHistoryList from "./OrderHistoryList.svelte";

const ORDER: NormalizedOrder = {
    id: "o-1",
    orderId: "o-1",
    clientId: "c-1",
    symbol: "BTCUSDT",
    type: "LIMIT",
    side: "BUY",
    price: "50000",
    amount: "0.02",
    filled: "0",
    status: "NEW",
    time: 1758710400000,
    mtime: 1758710400000,
    leverage: "5",
    marginMode: "cross",
    positionMode: "oneway",
    reduceOnly: false,
    fee: "0.01",
    realizedPNL: "0",
    tpPrice: "51000",
    tpStopType: "last",
    tpOrderType: "market",
    slPrice: "49000",
    slStopType: "last",
    slOrderType: "market",
    avgPrice: "50000",
};

let host: HTMLElement;
let component: Record<string, unknown>;

beforeEach(() => {
    vi.useFakeTimers();
    host = document.body.appendChild(document.createElement("div"));
    component = mount(OrderHistoryList, {
        target: host,
        props: { orders: [ORDER, { ...ORDER, id: "o-2", orderId: "o-2" }] },
    });
    flushSync();
});

afterEach(() => {
    unmount(component as never);
    host.remove();
    vi.useRealTimers();
});

const triggers = () => [...host.querySelectorAll<HTMLElement>('[aria-haspopup="dialog"]')];
const panels = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
const send = (node: HTMLElement, type: string) => {
    node.dispatchEvent(new PointerEvent(type, { bubbles: type === "click" }));
    flushSync();
};
const wait = () => {
    vi.advanceTimersByTime(1000);
    flushSync();
};

describe("BUG-1046 — history order details", () => {
    it("stays open while the pointer moves into it, and Details can be opened", () => {
        const [trigger] = triggers();
        send(trigger, "pointerenter");
        send(trigger, "pointerleave");
        send(panels()[0], "pointerenter");
        wait();
        const more = panels()[0].querySelector<HTMLButtonElement>("button[aria-controls]")!;
        send(more, "click");
        expect(more.getAttribute("aria-expanded")).toBe("true");
        send(panels()[0], "pointerleave");
        wait();
        expect(panels()).toHaveLength(0);
    });

    it("stays after a click until it is clicked again", () => {
        const [trigger] = triggers();
        send(trigger, "pointerenter");
        send(trigger, "click");
        send(trigger, "pointerleave");
        wait();
        expect(panels()).toHaveLength(1);
        send(trigger, "click");
        expect(panels()).toHaveLength(0);
    });

    it("shows one panel at a time", () => {
        const [first, second] = triggers();
        send(first, "click");
        send(second, "pointerenter");
        expect(panels()).toHaveLength(1);
        expect(first.getAttribute("aria-expanded")).toBe("false");
    });

    it("stays pinned when the focus moves on", () => {
        const [trigger] = triggers();
        send(trigger, "click");
        trigger.dispatchEvent(new FocusEvent("blur", { relatedTarget: document.body }));
        flushSync();
        expect(panels()).toHaveLength(1);
    });

    it("does not pull the focus out of another field on Escape", () => {
        const field = document.body.appendChild(document.createElement("input"));
        send(triggers()[0], "pointerenter");
        field.focus();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        flushSync();
        expect(panels()).toHaveLength(0);
        expect(document.activeElement).toBe(field);
        field.remove();
    });
});
