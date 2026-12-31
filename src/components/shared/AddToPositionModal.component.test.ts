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
 * BUG-0347 — a live `position` prop must not re-seed the add quantity.
 *
 * This modal seeds a default from `ctx`, and `ctx` embeds the live mark price:
 * making `position` live means `ctx` changes on every tick. The seed must key
 * on the *quantity it produces*, not on `ctx`'s object identity, or a price
 * tick would wipe an in-progress add.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Decimal } from "decimal.js";
import en from "../../locales/locales/en.json";

function lookup(key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
}

vi.mock("../../locales/i18n", async () => {
    const { readable: r } = await import("svelte/store");
    return {
        _: r((key: string) => lookup(key) ?? key),
        locale: r("en"),
        setLocale: vi.fn(),
    };
});

vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({ trading: { addToPosition: vi.fn(async () => ({ success: true })) } }),
}));

vi.mock("../../stores/market.svelte", () => ({
    marketState: { symbolMeta: { BTCUSDT: { symbol: "BTCUSDT", basePrecision: 1 } } },
}));

vi.mock("./ModalFrame.svelte", async () => ({
    default: (await import("../../tests/helpers/PassthroughModalFrame.svelte")).default,
}));

const restingStopPrice = vi.hoisted(() => vi.fn((): unknown => null));
vi.mock("../../stores/tpsl.svelte", () => ({
    tpSlState: {
        restingStopPrice,
        ensureFresh: vi.fn(async () => {}),
    },
}));

vi.mock("../../stores/trade.svelte", () => ({
    tradeState: { accountSize: "10000" },
}));

import AddToPositionLiveWrapper from "../../tests/helpers/AddToPositionLiveWrapper.svelte";
import type { OMSPosition } from "../../services/omsTypes";

const POSITION: OMSPosition = {
    positionId: "p1",
    symbol: "BTCUSDT",
    side: "long",
    amount: new Decimal(4),
    entryPrice: new Decimal(100),
    unrealizedPnl: new Decimal(0),
    leverage: new Decimal(10),
    marginMode: "isolated",
    markPrice: new Decimal(100),
};

type Wrapper = { refresh: (next: OMSPosition) => void };

let host: HTMLElement;
let component: Wrapper | null = null;

function settle() {
    flushSync();
}

function quantityInput(): HTMLInputElement {
    const input = host.querySelector<HTMLInputElement>("#add-position-qty");
    if (!input) throw new Error("quantity input not rendered");
    return input;
}

function typeQuantity(value: string) {
    const input = quantityInput();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    input.dispatchEvent(new Event("blur", { bubbles: true }));
    flushSync();
}

function pressEscape() {
    quantityInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
}

/** The submit button is the last one; cancel comes first. */
function submitButton(): HTMLButtonElement {
    const buttons = host.querySelectorAll("button");
    if (buttons.length === 0) throw new Error("no buttons rendered");
    return buttons[buttons.length - 1] as HTMLButtonElement;
}

beforeEach(() => {
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component as never);
    component = null;
    host.remove();
});

describe("BUG-0347 — AddToPositionModal keeps an edited quantity on price ticks", () => {
    it("seeds a quarter of the size on open", () => {
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();
        expect(quantityInput().value).toBe("1");
    });

    it("does not reset an edited quantity when only the mark price changes", () => {
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();

        typeQuantity("3");
        expect(quantityInput().value).toBe("3");

        component?.refresh({ ...POSITION, markPrice: new Decimal(999) });
        settle();

        expect(quantityInput().value).toBe("3");
    });

    it("re-seeds when the position size actually changes", () => {
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();

        typeQuantity("3");
        expect(quantityInput().value).toBe("3");

        component?.refresh({ ...POSITION, amount: new Decimal(8) });
        settle();

        expect(quantityInput().value).toBe("2");
    });
});

describe("BUG-0510 — AddToPositionModal states the risk under the resting stop", () => {
    it("shows the resulting risk beside the entry when a stop is known", () => {
        // 4 @ 100 plus the seeded 1 @ 100 → 5 @ 100, stop at 90:
        // risk 50, 0.5 % of the 10 000 account.
        restingStopPrice.mockReturnValue(new Decimal(90));
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();

        expect(host.textContent).toContain("Risk under stop");
        expect(host.textContent).toContain("50 (0.5%)");
    });

    it("groups size, entry, shift and risk from 1,000 up (BUG-1074)", () => {
        // 4000 @ 40000 plus the seeded 1000 @ 50000 → 5000 @ 42000, stop at 39000.
        restingStopPrice.mockReturnValue(new Decimal(39000));
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: {
                initialPosition: {
                    ...POSITION,
                    amount: new Decimal(4000),
                    entryPrice: new Decimal(40000),
                    markPrice: new Decimal(50000),
                },
            },
        }) as never;
        settle();

        expect(host.textContent).toContain("5,000");
        expect(host.textContent).toContain("42,000");
        expect(host.textContent).toContain("(+2,000)");
        expect(host.textContent).toContain("15,000,000 (150,000%)");
    });

    it("states plainly when no stop is attached", () => {
        restingStopPrice.mockReturnValue(null);
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();

        expect(host.textContent).toContain("No stop attached");
        expect(host.textContent).not.toContain("Risk under stop");
    });
});

describe("BUG-0512 — AddToPositionModal discloses a non-live preview price", () => {
    it("shows no badge on a fresh mark", () => {
        restingStopPrice.mockReturnValue(null);
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();

        expect(host.textContent).not.toContain(lookup("positionsList.stalePriceBadge"));
    });

    it("badges a stale-priced preview", () => {
        restingStopPrice.mockReturnValue(null);
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: { ...POSITION, priceStale: true } },
        }) as never;
        settle();

        expect(host.textContent).toContain(lookup("positionsList.stalePriceBadge"));
    });

    it("badges an unpriced preview whose mark is recovered from the snapshot", () => {
        restingStopPrice.mockReturnValue(null);
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: {
                initialPosition: { ...POSITION, markPrice: undefined, unpriced: true },
            },
        }) as never;
        settle();

        expect(host.textContent).toContain(lookup("positionsList.stalePriceBadge"));
    });
});

describe("BUG-0561 — invalid add drafts stay visible and block submission", () => {
    it("keeps an invalid draft visible and disables submission", () => {
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();

        typeQuantity("-2");

        expect(quantityInput().value).toBe("-2");
        expect(host.textContent).toContain(lookup("positionsList.quantityMustBePositive"));
        expect(submitButton().disabled).toBe(true);
    });

    it("re-enables submission once the draft is corrected", () => {
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();

        typeQuantity("-2");
        expect(submitButton().disabled).toBe(true);

        typeQuantity("2");

        expect(submitButton().disabled).toBe(false);
        expect(host.textContent).not.toContain(lookup("positionsList.quantityMustBePositive"));
    });

    it("restores the seeded quantity on explicit revert (Escape)", () => {
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();
        expect(quantityInput().value).toBe("1");

        typeQuantity("abc");
        expect(quantityInput().value).toBe("abc");
        expect(submitButton().disabled).toBe(true);

        pressEscape();

        expect(quantityInput().value).toBe("1");
        expect(submitButton().disabled).toBe(false);
        expect(host.textContent).not.toContain(lookup("positionsList.invalidQuantity"));
    });

    it("reports the rounded committed amount after a valid commit", () => {
        component = mount(AddToPositionLiveWrapper, {
            target: host,
            props: { initialPosition: POSITION },
        }) as never;
        settle();

        // Step 0.1 rounds the typed 0.75 down; the field shows what commits.
        typeQuantity("0.75");

        expect(quantityInput().value).toBe("0.7");
        expect(submitButton().disabled).toBe(false);
    });
});
