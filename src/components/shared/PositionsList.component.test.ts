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

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Decimal } from "decimal.js";
import en from "../../locales/locales/en.json";
import de from "../../locales/locales/de.json";
import type { OMSPosition } from "../../services/omsTypes";

const settings = vi.hoisted(() => ({
    positionViewMode: "detailed" as "detailed" | "focus",
    pnlViewMode: "value" as "value" | "percent" | "bar",
}));
vi.mock("../../stores/settings.svelte", () => ({ settingsState: settings }));

const tpSlStale = vi.hoisted(() => ({ value: false }));
vi.mock("../../stores/tpsl.svelte", () => ({
    tpSlState: {
        isStale: () => tpSlStale.value,
        hasPlansFor: vi.fn(() => false),
        ordersFor: vi.fn(() => []),
    },
}));

function lookup(key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
}

const uiLocale = vi.hoisted(() => ({ store: null as unknown as { set(value: string): void } }));

vi.mock("../../locales/i18n", async () => {
    const { readable: r, writable: w } = await import("svelte/store");
    const locale = w("en");
    uiLocale.store = locale;
    return {
        _: r((key: string, options?: { values?: Record<string, unknown> }) => {
            const template = lookup(key) ?? key;
            if (!options?.values) return template;
            return Object.entries(options.values).reduce(
                (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
                template,
            );
        }),
        locale,
        setLocale: vi.fn(),
    };
});

import PositionsList from "./PositionsList.svelte";
import { tpSlState } from "../../stores/tpsl.svelte";
import { marketState } from "../../stores/market.svelte";
import PositionsListLateRowProbe from "../../tests/helpers/PositionsListLateRowProbe.svelte";

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

beforeEach(() => {
    uiLocale.store.set("en");
    vi.clearAllMocks();
    settings.positionViewMode = "detailed";
    settings.pnlViewMode = "value";
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
});

async function settle(rounds = 4) {
    for (let i = 0; i < rounds; i++) {
        flushSync();
        await Promise.resolve();
    }
    flushSync();
}

/*
 * FEAT-0023 — a control the venue cannot take is absent, not broken.
 *
 * The capability model (FEAT-0017) exists so the UI never offers an action the
 * venue will refuse: a form the trader fills in and submits, and only then
 * fails, is the expensive direction. Add-to-position already worked that way
 * (the `{#if onadd}` below, with the rule written next to it); the TP/SL
 * button beside it did not, which is why both are pinned here together — the
 * rule is worth less than the habit of applying it.
 *
 * The sidebar half of this (the capability flag reaching `ontpSl`) is tested
 * in `PositionsSidebar.live-position.component.test.ts`.
 */
describe("FEAT-0023 — unsupported actions are absent, not broken", () => {
    const SAMPLE: OMSPosition = {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.5"),
        entryPrice: new Decimal("64000"),
        markPrice: new Decimal("65000"),
        unrealizedPnl: new Decimal("500"),
        leverage: new Decimal("10"),
        marginMode: "cross",
    };

    const tpSlButton = () => host.querySelector<HTMLButtonElement>('[data-track-id="btn-tp-sl"]');
    const addButton = () => host.querySelector<HTMLButtonElement>('[data-track-id="btn-add-to-position"]');
    const flashCloseButton = () =>
        host.querySelector<HTMLButtonElement>('[data-track-id="btn-flash-close"]');

    it("offers no TP/SL button when the caller has no way to place one", async () => {
        // The venue declares `tpSlStandalone: false`; the sidebar then passes
        // no handler, and the row must show nothing at all.
        component = mount(PositionsList, {
            target: host,
            props: { positions: [SAMPLE] },
        }) as never;
        await settle();

        // Stated here rather than left to the next test: a null button proves
        // nothing unless the row really rendered, and the neighbouring test is
        // a different mount.
        expect(tpSlButton()).toBeNull();
        expect(flashCloseButton()).not.toBeNull();
    });

    it("paints the row close action with the gated danger button pair", async () => {
        component = mount(PositionsList, {
            target: host,
            props: { positions: [SAMPLE] },
        }) as never;
        await settle();

        const closeButton = host.querySelector<HTMLButtonElement>(
            '[data-track-id="btn-close-position"]',
        );
        expect(closeButton).not.toBeNull();
        const className = closeButton!.className;
        expect(className).toContain("bg-[var(--btn-danger-bg)]");
        expect(className).toContain("text-[var(--btn-danger-text)]");
        expect(className).toContain("hover:bg-[var(--btn-danger-hover-bg)]");
        expect(className).not.toContain("--danger-color");
        expect(className).not.toContain("bg-opacity-");
    });

    it("opens the TP/SL dialog when the handler is wired", async () => {
        const ontpSl = vi.fn();
        component = mount(PositionsList, {
            target: host,
            props: { positions: [SAMPLE], ontpSl },
        }) as never;
        await settle();

        const button = tpSlButton();
        expect(button).not.toBeNull();
        button!.click();
        flushSync();

        expect(ontpSl).toHaveBeenCalledTimes(1);
        expect(ontpSl).toHaveBeenCalledWith(SAMPLE);
    });

    it("applies the same rule to add-to-position", async () => {
        // Already implemented (FEAT-0334). Pinned here so the two controls
        // cannot drift apart again — a guard that only covers the newer one
        // is how the gap opened in the first place.
        component = mount(PositionsList, {
            target: host,
            props: { positions: [SAMPLE] },
        }) as never;
        await settle();
        expect(addButton()).toBeNull();

        // Unmount before the second mount. afterEach only tears down the last
        // assigned tree, so without this the first component stays live and
        // addButton() is a query across two trees — the exact shape that made
        // the ClosePositionModal selector match nothing and pass anyway.
        unmount(component as never);
        component = null;

        const onadd = vi.fn();
        component = mount(PositionsList, {
            target: host,
            props: { positions: [SAMPLE], onadd },
        }) as never;
        await settle();

        const button = addButton();
        expect(button).not.toBeNull();
        button!.click();
        flushSync();

        expect(onadd).toHaveBeenCalledWith(SAMPLE);
    });
});

describe("BUG-0211 — Position details rendered inline without hover delay", () => {
    const SAMPLE_POSITION: OMSPosition = {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.5"),
        entryPrice: new Decimal("64000"),
        markPrice: new Decimal("65000"),
        unrealizedPnl: new Decimal("500"),
        leverage: new Decimal("10"),
        marginMode: "cross",
        liquidationPrice: new Decimal("58000"),
        margin: new Decimal("3200"),
        marginRate: new Decimal("0.025"),
        realizedPnl: new Decimal("25"),
    };

    it("renders margin mode, liquidation price, size and prices directly in the card", async () => {
        component = mount(PositionsList, {
            target: host,
            props: { positions: [SAMPLE_POSITION] },
        }) as never;
        await settle();

        const text = host.textContent || "";

        // Symbol, side/leverage, margin mode badge
        expect(text).toContain("BTCUSDT");
        expect(text).toContain("10x");
        expect(text).toContain("cross");

        // Financial details visible inline without hovering
        expect(text).toContain("0.5"); // size
        expect(text).toContain("64,000"); // entry
        expect(text).toContain("65,000"); // mark
        expect(text).toContain("3,200"); // margin
        expect(text).toContain("58,000"); // liquidation price
        expect(text).toContain("2.5%"); // margin rate
        expect(text).toContain("+25"); // realized pnl
    });

    // FEAT-0998 slice 4 - a German trader must not read 64.000 as 64.
    it("writes the card's figures with German separators", async () => {
        uiLocale.store.set("de");
        component = mount(PositionsList, {
            target: host,
            props: { positions: [{ ...SAMPLE_POSITION, markPrice: new Decimal("65000.5") }] },
        }) as never;
        await settle();

        const text = host.textContent || "";
        expect(text).toContain("64.000"); // entry
        expect(text).toContain("65.000,5"); // mark
        expect(text).toContain("3.200"); // margin
        expect(text).toContain("58.000"); // liquidation price
        expect(text).toContain("2,5%"); // margin rate
    });

    it("displays '-' when liquidation price is missing or zero", async () => {
        const posWithoutLiq: OMSPosition = {
            ...SAMPLE_POSITION,
            liquidationPrice: undefined,
        };

        component = mount(PositionsList, {
            target: host,
            props: { positions: [posWithoutLiq] },
        }) as never;
        await settle();

        const text = host.textContent || "";
        expect(text).toContain("Liq.:");
        expect(text).toContain("-");
    });
});

describe("BUG-0512 — a PnL priced off a stale price wears the badge", () => {
    const STALE_POSITION: OMSPosition = {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.5"),
        entryPrice: new Decimal("64000"),
        markPrice: new Decimal("65000"),
        unrealizedPnl: new Decimal("500"),
        leverage: new Decimal("10"),
        marginMode: "cross",
        margin: new Decimal("3200"),
        priceStale: true,
    };

    const FRESH_POSITION: OMSPosition = {
        ...STALE_POSITION,
        priceStale: false,
    };

    it("shows the STALE badge next to a stale-priced PnL", async () => {
        component = mount(PositionsList, {
            target: host,
            props: { positions: [STALE_POSITION] },
        }) as never;
        await settle();

        const badge = host.querySelector('[data-track-id="stale-price-badge"]');
        expect(badge).not.toBeNull();
        expect(badge?.textContent).toContain("Stale");
        // The number stays visible — labelled, never silently live.
        expect(host.textContent).toContain("500");
    });

    it("shows no badge for a freshly priced PnL", async () => {
        component = mount(PositionsList, {
            target: host,
            props: { positions: [FRESH_POSITION] },
        }) as never;
        await settle();

        expect(host.querySelector('[data-track-id="stale-price-badge"]')).toBeNull();
        expect(host.textContent).toContain("500");
    });

    it("shows honestly unpriced instead of any number when stale display is off", async () => {
        const unpriced: OMSPosition = { ...STALE_POSITION, priceStale: false, unpriced: true };
        component = mount(PositionsList, {
            target: host,
            props: { positions: [unpriced] },
        }) as never;
        await settle();

        expect(host.querySelector('[data-track-id="unpriced-pnl"]')).not.toBeNull();
        expect(host.querySelector('[data-track-id="stale-price-badge"]')).toBeNull();
    });
});

/*
 * FEAT-0808 — ownership is visible in both directions.
 *
 * The badge on a position row names the bot that opened it and links back
 * to the Bots tab; a manual position carries none because the book stamped
 * no owner for it. The sidebar computes the ownership map; these cases pin
 * what the list does with it, the same way the capability tests above pin
 * what the list does with a handler's absence.
 */
describe("FEAT-0808 — a bot-opened position carries a badge back to the Bots tab", () => {
    const OWNED: OMSPosition = {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.5"),
        entryPrice: new Decimal("64000"),
        markPrice: new Decimal("65000"),
        unrealizedPnl: new Decimal("500"),
        leverage: new Decimal("10"),
        marginMode: "cross",
        positionId: "paper-pos-1",
    };

    it("renders the owning bot's name as a link to the Bots tab", async () => {
        const onshowbot = vi.fn();
        component = mount(PositionsList, {
            target: host,
            props: {
                positions: [OWNED],
                botOwners: new Map([["paper-pos-1", { botId: "bot-1", name: "Breakout bot" }]]),
                onshowbot,
            },
        }) as never;
        await settle();

        const badge = host.querySelector<HTMLButtonElement>('[data-testid="bot-owner-badge"]');
        expect(badge).not.toBeNull();
        expect(badge!.textContent).toContain("Breakout bot");
        badge!.click();
        flushSync();
        expect(onshowbot).toHaveBeenCalledTimes(1);
    });

    it("carries no badge on a manual position", async () => {
        component = mount(PositionsList, {
            target: host,
            props: {
                positions: [OWNED],
                botOwners: new Map(),
                onshowbot: vi.fn(),
            },
        }) as never;
        await settle();

        expect(host.querySelector('[data-testid="bot-owner-badge"]')).toBeNull();
    });

    it("falls back to the generic Bot label when the bot was deleted", async () => {
        component = mount(PositionsList, {
            target: host,
            props: {
                positions: [OWNED],
                botOwners: new Map([["paper-pos-1", { botId: "bot-gone", name: null }]]),
                onshowbot: vi.fn(),
            },
        }) as never;
        await settle();

        const badge = host.querySelector<HTMLButtonElement>('[data-testid="bot-owner-badge"]');
        expect(badge).not.toBeNull();
        expect(badge!.textContent?.trim()).toBe(lookup("positionsList.botOwner"));
    });

    it("shows no badge when nothing links back to a Bots tab", async () => {
        component = mount(PositionsList, {
            target: host,
            props: {
                positions: [OWNED],
                botOwners: new Map([["paper-pos-1", { botId: "bot-1", name: "Breakout bot" }]]),
            },
        }) as never;
        await settle();

        // A dead control is worse than a missing one — the badge's whole
        // purpose is the way back, so it follows the handler's absence.
        expect(host.querySelector('[data-testid="bot-owner-badge"]')).toBeNull();
    });

    it("keeps the badge in focus view too", async () => {
        settings.positionViewMode = "focus";
        component = mount(PositionsList, {
            target: host,
            props: {
                positions: [OWNED],
                botOwners: new Map([["paper-pos-1", { botId: "bot-1", name: "Breakout bot" }]]),
                onshowbot: vi.fn(),
            },
        }) as never;
        await settle();

        expect(host.querySelector('[data-testid="bot-owner-badge"]')?.textContent).toContain(
            "Breakout bot",
        );
        settings.positionViewMode = "detailed";
    });

    it("anchors and highlights the row a bot's link resolved to", async () => {
        component = mount(PositionsList, {
            target: host,
            props: {
                positions: [OWNED],
                highlightPositionId: "paper-pos-1",
            },
        }) as never;
        await settle();

        const row = host.querySelector<HTMLElement>('[data-position-id="paper-pos-1"]');
        expect(row).not.toBeNull();
        // Token-exact on purpose: the row always carries
        // `hover:border-[var(--accent-ink)]`, so a substring match would
        // pass even with the highlight broken.
        expect(row!.className.split(/\s+/)).toContain("border-[var(--accent-ink)]");
    });

    it("scrolls a late-arriving highlighted row into view", async () => {
        // The link can resolve before the rows do (a tab switch landing
        // ahead of the paper hydration). An effect that depends only on the
        // highlight id ran once against an empty list and never re-runs, so
        // the row arrives off-screen and unscrolled — the reading the effect
        // exists to prevent.
        // happy-dom implements scrollIntoView on HTMLElement.prototype (a
        // real browser puts it on Element's) — spy where this environment
        // actually defines it, or the call runs and the spy never fires.
        const scrollIntoView = vi
            .spyOn(HTMLElement.prototype, "scrollIntoView")
            .mockImplementation(() => {});
        try {
            const probe = mount(PositionsListLateRowProbe, { target: host }) as {
                arriveLate: (next: OMSPosition[]) => void;
            };
            component = probe as never;
            await settle();
            expect(scrollIntoView).not.toHaveBeenCalled();

            probe.arriveLate([OWNED]);
            await settle();

            expect(scrollIntoView).toHaveBeenCalledTimes(1);
            // The call's receiver, not its argument: the effect calls
            // `row.scrollIntoView({ block: "nearest" })`.
            const scrolled = scrollIntoView.mock.instances[0] as HTMLElement;
            expect(scrolled.getAttribute("data-position-id")).toBe("paper-pos-1");
        } finally {
            scrollIntoView.mockRestore();
        }
    });
});

describe("BUG-0941 — a position whose plans could not be read says so", () => {
    const SAMPLE_POSITION: OMSPosition = {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.5"),
        entryPrice: new Decimal("64000"),
        markPrice: new Decimal("65000"),
        unrealizedPnl: new Decimal("500"),
        leverage: new Decimal("10"),
        marginMode: "cross",
        liquidationPrice: new Decimal("58000"),
        margin: new Decimal("3200"),
        marginRate: new Decimal("0.025"),
        realizedPnl: new Decimal("25"),
    };
    it("shows the stale note on the card, and only then", async () => {
        const mountCard = async () => {
            component = mount(PositionsList, {
                target: host,
                props: { positions: [SAMPLE_POSITION] },
            }) as never;
            await settle();
        };
        await mountCard();
        expect(host.textContent).not.toContain("may be out of date");
        unmount(component as never);
        component = null;
        host.innerHTML = "";

        tpSlStale.value = true;
        try {
            await mountCard();
            expect(host.textContent).toContain("TP/SL levels for BTCUSDT may be out of date");
        } finally {
            tpSlStale.value = false;
        }
    });
});

describe("BUG-1058 — the card names the level that fires first", () => {
    const position: OMSPosition = {
        positionId: "p1",
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("1"),
        entryPrice: new Decimal("100"),
        markPrice: new Decimal("110"),
        unrealizedPnl: new Decimal("10"),
        leverage: new Decimal("5"),
        marginMode: "cross",
    };
    const level = (orderId: string, planType: "PROFIT" | "LOSS", triggerPrice: string, workingType = "MARK_PRICE") => ({
        orderId,
        symbol: "BTCUSDT",
        planType,
        triggerPrice,
        workingType,
        positionId: "p1",
        status: "NEW",
    });
    const levels = [
        level("sl-far", "LOSS", "60"),
        level("sl-near", "LOSS", "90"),
        level("tp-far", "PROFIT", "140"),
        level("tp-near", "PROFIT", "120"),
        level("tp-mid", "PROFIT", "130"),
    ];

    function price(data: Record<string, unknown>) {
        marketState.data["BTCUSDT"] = data as never;
    }

    async function card(side: "long" | "short", held = levels) {
        vi.mocked(tpSlState.ordersFor).mockReturnValue(held as never);
        component = mount(PositionsList, { target: host, props: { positions: [{ ...position, side }] } }) as never;
        await settle();
        return host.textContent!.replace(/\s+/g, " ");
    }

    const fresh = (mark: string, last = mark) => ({
        markPrice: new Decimal(mark),
        markPriceUpdatedAt: Date.now(),
        lastPrice: new Decimal(last),
        lastPriceUpdatedAt: Date.now(),
    });

    afterEach(() => {
        vi.mocked(tpSlState.ordersFor).mockReturnValue([]);
        delete marketState.data["BTCUSDT"];
    });

    it("names the nearest stop and take-profit of a long, and how many more", async () => {
        price(fresh("100"));

        const text = await card("long");

        expect(text).toContain("SL 90 +1 more");
        expect(text).toContain("TP 120 +2 more");
    });

    it("names the nearest of each for a short", async () => {
        price(fresh("100"));
        const held = [
            level("a", "LOSS", "140"),
            level("b", "LOSS", "110"),
            level("c", "PROFIT", "60"),
            level("d", "PROFIT", "90"),
        ];

        const text = await card("short", held);

        expect(text).toContain("SL 110 +1 more");
        expect(text).toContain("TP 90 +1 more");
    });

    it("measures each level against its own trigger price", async () => {
        price(fresh("91", "100"));

        const text = await card("long", [level("mark", "LOSS", "90"), level("last", "LOSS", "92", "LAST_PRICE")]);

        expect(text).toContain("SL 90 +1 more");
    });

    it("claims no first level without a price", async () => {
        const text = await card("long");

        expect(text).toContain("SL 2 levels");
        expect(text).toContain("TP 3 levels");
        expect(text).not.toContain("SL 90");
    });

    it("has the German texts", () => {
        expect(de.positionsList.tpslMore).toBe("+{count} weitere");
        expect(de.positionsList.tpslLevels).toBe("{count} Stufen");
    });
});
