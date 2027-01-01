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

/*
 * FEAT-0254 through the modal: the price the slider put on screen is the
 * price that reaches `modifyTpSlOrder`.
 *
 * `TpSlPriceInput.component.test.ts` proves the component emits the right
 * `Decimal`. This proves the modal does not lose or re-derive it on the way
 * to the transport — the same displayed-state discipline FEAT-0011 applies at
 * the gate, checked one layer earlier.
 *
 * It also covers the fallback: a plan whose position is no longer open has no
 * entry price or size to compute against, and must degrade to the plain
 * trigger-price field rather than render a slider over assumed numbers.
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
        _: r((key: string, options?: { values?: Record<string, unknown> }) => {
            const template = lookup(key);
            if (template === undefined) return key;
            if (!options?.values) return template;
            return template.replace(/\{(\w+)\}/g, (_, k) =>
                String(options.values?.[k] ?? `{${k}}`),
            );
        }),
        locale: r("en"),
        setLocale: vi.fn(),
    };
});

/** The transport the modal ultimately calls. */
const modifyTpSlOrder = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const exchangeControl = vi.hoisted(() => ({ id: "bitget" as "bitunix" | "bitget" }));
vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({ id: exchangeControl.id, trading: { modifyTpSlOrder } }),
}));

const paperControl = vi.hoisted(() => ({ enabled: false }));
vi.mock("../../stores/paperTrading.svelte", () => ({
    paperState: {
        get enabled() {
            return paperControl.enabled;
        },
    },
}));

/** Entry 100, 10x, 2 contracts long — the fixture the other two tests use. */
const positions = vi.hoisted(() => ({
    current: [] as Array<Record<string, unknown>>,
}));
vi.mock("../../stores/account.svelte", () => ({
    accountState: {
        get positions() {
            return positions.current;
        },
    },
}));

vi.mock("../../stores/market.svelte", () => ({
    marketState: {
        data: {},
        symbolMeta: { BTCUSDT: { symbol: "BTCUSDT", quotePrecision: 2 } },
    },
}));

/*
 * `ModalFrame` renders nothing where it is declared — it hands its `children`
 * snippet to the WindowManager, and `WindowContainer` renders it elsewhere.
 * Mounting this modal without the window stack therefore produces an empty
 * container, and every "is it absent?" assertion passes for the wrong reason.
 * The stub invokes the snippet in place. See the helper's own comment.
 */
vi.mock("./ModalFrame.svelte", async () => ({
    default: (await import("../../tests/helpers/PassthroughModalFrame.svelte")).default,
}));

import TpSlEditModal from "./TpSlEditModal.svelte";
import { marketState } from "../../stores/market.svelte";
import { confirmationPolicyStore } from "../../stores/confirmationPolicy.svelte";
import { logger } from "../../services/logger";
import { BitunixApiError } from "../../services/trade/tradeErrors";
import { normalizeTpSlRow } from "../../services/tpslNormalize";

const OPEN_POSITION = {
    positionId: "p-1",
    symbol: "BTCUSDT",
    side: "long",
    size: new Decimal(2),
    entryPrice: new Decimal(100),
    leverage: new Decimal(10),
};

const PLAN = {
    orderId: "plan-1",
    symbol: "BTCUSDT",
    planType: "PROFIT" as const,
    triggerPrice: "110",
    status: "NEW",
};

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

beforeEach(() => {
    vi.clearAllMocks();
    exchangeControl.id = "bitget";
    paperControl.enabled = false;
    // The live price levels are judged against (BUG-0881).
    (marketState as unknown as { data: unknown }).data = { BTCUSDT: { markPrice: new Decimal(100), markPriceUpdatedAt: Date.now(), lastPrice: new Decimal(100), lastPriceUpdatedAt: Date.now() } };
    positions.current = [];
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host?.remove();
});

function settle() {
    flushSync();
}

function render(order: Record<string, unknown> = PLAN) {
    component = mount(TpSlEditModal, {
        target: host,
        props: { order, onclose: vi.fn(), onsuccess: vi.fn() },
    }) as never;
    settle();
}

const slider = () => host.querySelector<HTMLInputElement>('input[type="range"]');
const plainTriggerField = () => host.querySelector<HTMLInputElement>('input[name="tpslTriggerPrice"]');

function saveButton(): HTMLButtonElement {
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>("button"));
    const match = buttons.find((b) => b.textContent?.trim() === lookup("common.save"));
    expect(match, `no save button in:\n${host.innerHTML}`).toBeTruthy();
    return match!;
}

async function settleAsync(rounds = 8) {
    for (let i = 0; i < rounds; i++) {
        flushSync();
        await Promise.resolve();
    }
    flushSync();
}

describe("FEAT-0254 — the modal submits what the slider showed", () => {
    it("renders the slider when the plan's position is open", () => {
        positions.current = [OPEN_POSITION];
        render();
        expect(slider()).not.toBeNull();
    });

    it("sends the slider's price, not the price the modal opened with", async () => {
        positions.current = [OPEN_POSITION];
        render();

        const range = slider()!;
        range.value = "60"; // +30% ROI at 10x → +3% → 103
        range.dispatchEvent(new Event("input", { bubbles: true }));
        settle();

        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        const sent = modifyTpSlOrder.mock.calls[0][0] as unknown as Record<string, string>;
        expect(sent.triggerPrice).toBe("103");
        expect(sent.orderId).toBe("plan-1");
        expect(sent.planType).toBe("PROFIT");
    });

    it("still sends the untouched price when nothing is dragged", async () => {
        positions.current = [OPEN_POSITION];
        render();

        saveButton().click();
        await settleAsync();

        const sent = modifyTpSlOrder.mock.calls[0][0] as unknown as Record<string, string>;
        expect(sent.triggerPrice).toBe("110");
    });
});

describe("FEAT-0254 — degrading when the position is gone", () => {
    it("falls back to the plain trigger field rather than guessing a context", () => {
        positions.current = []; // plan outlived its position
        render();

        expect(slider()).toBeNull();
        expect(plainTriggerField()).not.toBeNull();
        expect(plainTriggerField()!.value).toBe("110");
    });

    it("still saves through the plain field", async () => {
        positions.current = [];
        render();

        const field = plainTriggerField()!;
        field.value = "120";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        settle();

        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        const sent = modifyTpSlOrder.mock.calls[0][0] as unknown as Record<string, string>;
        expect(sent.triggerPrice).toBe("120");
    });

    it("does not offer the slider for a position whose size collapsed to zero", () => {
        positions.current = [{ ...OPEN_POSITION, size: new Decimal(0) }];
        render();
        expect(slider()).toBeNull();
    });
});

describe("BUG-0553 — the plan edits against its own position id", () => {
    const SHORT_POSITION = {
        positionId: "p-2",
        symbol: "BTCUSDT",
        side: "short",
        size: new Decimal(2),
        entryPrice: new Decimal(100),
        leverage: new Decimal(10),
    };

    it("derives context from the scoped position when both hedge sides are open", () => {
        positions.current = [OPEN_POSITION, SHORT_POSITION];
        render({ ...PLAN, positionId: "p-2" });
        expect(slider()).not.toBeNull();
    });

    it("fails closed to plain price entry for a legacy plan when both sides are open", () => {
        positions.current = [OPEN_POSITION, SHORT_POSITION];
        render({ ...PLAN });

        expect(slider()).toBeNull();
        expect(plainTriggerField()).not.toBeNull();
        expect(plainTriggerField()!.value).toBe("110");
    });

    it("keeps the legacy single-position context working", () => {
        positions.current = [OPEN_POSITION];
        render({ ...PLAN });
        expect(slider()).not.toBeNull();
    });
});

/*
 * BUG-0666 — the edit modal obeyed no confirmation policy.
 *
 * Saving sent the modify straight through `modifyTpSlOrder` with no dialog
 * and no timestamp, so with the `modify-order` toggle on the edit path
 * stayed silent while the drag path (BUG-0663) asked. The policy store is
 * the real one — the toggle a user flips has to be the thing under test.
 */
describe("BUG-0666 — saving the edit modal obeys the modify-order policy", () => {
    beforeEach(() => {
        positions.current = [OPEN_POSITION];
    });

    afterEach(() => {
        confirmationPolicyStore.reset();
    });

    function dialogButton(label: string): HTMLButtonElement | null {
        return (
            [...host.querySelectorAll<HTMLButtonElement>("button")].find(
                (b) => b.textContent?.trim() === label,
            ) ?? null
        );
    }

    it("asks before sending when the policy requires it", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        render();
        saveButton().click();
        await settleAsync();

        // The dispatch is asserted absent first: a test that only checks the
        // dialog rendered would pass even if the mutation went out behind it.
        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).not.toBeNull();
    });

    it("sends the modify with the confirmation timestamp once confirmed", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        render();
        saveButton().click();
        await settleAsync();

        dialogButton(lookup("settings.confirmations.dialog.confirm"))?.click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        const [sent] = modifyTpSlOrder.mock.calls[0];
        expect(sent).toEqual(
            expect.objectContaining({
                orderId: "plan-1",
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "110",
            }),
        );
        // The gate refuses without this, so absence must fail loudly here.
        expect((sent as Record<string, unknown>).confirmedAt).toEqual(expect.any(Number));
    });

    it("sends nothing and stays on the form when the dialog is cancelled", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        render();
        saveButton().click();
        await settleAsync();

        // The edit form has its own Cancel button with the same label, and
        // the dialog renders after it — so the dialog's is the last match.
        const cancels = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
            (b) => b.textContent?.trim() === lookup("settings.confirmations.dialog.cancel"),
        );
        expect(cancels.length).toBe(2);
        cancels[cancels.length - 1].click();
        await settleAsync();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        // Still editing: the form survived the cancelled confirm.
        expect(saveButton()).not.toBeNull();
    });

    it("dispatches the Save-time numbers, not what was typed behind the dialog", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        render();
        saveButton().click();
        await settleAsync();

        // The form stays open behind the dialog. Anything typed now never
        // passed validation — the confirm must send the frozen snapshot.
        const range = slider()!;
        range.value = "60"; // would move the price to 103
        range.dispatchEvent(new Event("input", { bubbles: true }));
        settle();

        dialogButton(lookup("settings.confirmations.dialog.confirm"))?.click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        const [sent] = modifyTpSlOrder.mock.calls[0];
        expect((sent as Record<string, unknown>).triggerPrice).toBe("110");
    });

    it("sends straight through when the policy is off", async () => {
        confirmationPolicyStore.setRequired("modify-order", false);
        render();
        saveButton().click();
        await settleAsync();

        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).toBeNull();
        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        const [sent] = modifyTpSlOrder.mock.calls[0] as unknown as [Record<string, unknown>];
        expect("confirmedAt" in sent).toBe(false);
    });

    it("validates first with the policy on: an invalid price shows the error, never the dialog", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        // A stop above the entry of a long is not a stop — validation must
        // refuse before any snapshot exists to confirm.
        render({ ...PLAN, planType: "LOSS", triggerPrice: "110" });
        saveButton().click();
        await settleAsync();

        // Static template words only: this suite's i18n mock does not
        // interpolate values, so the assertion cannot name the price.
        expect(host.textContent).toContain("would trigger immediately");
        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).toBeNull();
    });

    it("sends a break-even stop above entry and below the market (BUG-0881)", async () => {
        confirmationPolicyStore.setRequired("modify-order", false);
        marketState.data["BTCUSDT"].markPrice = new Decimal(110);
        render({ ...PLAN, planType: "LOSS", triggerPrice: "105" });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                planType: "LOSS",
                triggerPrice: "105",
                context: expect.objectContaining({ referencePrice: new Decimal(110) }),
            }),
        );
    });

    it("shows the dialog facts from the snapshot: symbol, level, and resized qty", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        render({ ...PLAN, qty: "0.5" });
        saveButton().click();
        await settleAsync();

        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).not.toBeNull();
        const text = host.textContent ?? "";
        expect(text).toContain("BTCUSDT");
        expect(text).toContain(lookup("orderGate.fields.takeProfit"));
        expect(text).toContain("110");
        // The qty travels on the confirmation — so the dialog states it.
        expect(text).toContain(lookup("orderGate.fields.qty"));
        expect(text).toContain("0.5");
    });

    it("shows the stop-loss label for a LOSS plan", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        render({ ...PLAN, planType: "LOSS", triggerPrice: "90" });
        saveButton().click();
        await settleAsync();

        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).not.toBeNull();
        expect(host.textContent).toContain(lookup("orderGate.fields.stopLoss"));
    });

    it("one snapshot is one attempt: a failed confirm leaves retry to a fresh Save", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        modifyTpSlOrder.mockRejectedValueOnce(new Error("boom"));
        render();
        saveButton().click();
        await settleAsync();
        dialogButton(lookup("settings.confirmations.dialog.confirm"))?.click();
        await settleAsync();

        // Failed: error on the form, dialog closed, snapshot consumed.
        expect(host.textContent).toContain("boom");
        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).toBeNull();

        // Retry is a fresh Save with a fresh snapshot — not a second confirm
        // of the consumed one.
        saveButton().click();
        await settleAsync();
        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).not.toBeNull();
        dialogButton(lookup("settings.confirmations.dialog.confirm"))?.click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(2);
    });
});

describe("BUG-0983 — synthetic leg id refusal and unified venue error formatting", () => {
    let warnSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        positions.current = [OPEN_POSITION];
        exchangeControl.id = "bitunix";
        paperControl.enabled = false;
        confirmationPolicyStore.reset();
        warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
        warnSpy.mockRestore();
        confirmationPolicyStore.reset();
    });

    function dialogButton(label: string): HTMLButtonElement | null {
        return (
            [...host.querySelectorAll<HTMLButtonElement>("button")].find(
                (b) => b.textContent?.trim() === label,
            ) ?? null
        );
    }

    it("refuses unresolvable synthetic leg ids locally before confirmation or venue call (SL and TP)", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);

        // SL leg with non-numeric synthetic id and no sourceOrderId
        render({
            orderId: "abc-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).toBeNull();
        expect(host.querySelector("[role='alert']")?.textContent).toContain("Cannot update SL");
        const slError = host.textContent ?? "";
        expect(slError).toContain("Cannot update SL: order reference is unavailable.");
        expect(slError).not.toContain("{field}");
        expect(slError).not.toContain("from chart");
        expect(warnSpy).toHaveBeenCalledWith("api", "TP/SL edit update refused locally", {
            orderId: "abc-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            reason: "unresolvable-synthetic-leg-id",
        });

        // Unmount and verify TP leg refusal interpolates "TP"
        if (component) unmount(component);
        component = null;
        render({
            orderId: "abc-tp",
            symbol: "BTCUSDT",
            planType: "PROFIT",
            triggerPrice: "110",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(dialogButton(lookup("settings.confirmations.dialog.confirm"))).toBeNull();
        const tpError = host.textContent ?? "";
        expect(tpError).toContain("Cannot update TP: order reference is unavailable.");
        expect(tpError).not.toContain("{field}");
        expect(tpError).not.toContain("from chart");
    });

    it("refuses wrong-leg synthetic ids and non-numeric live Bitunix ids while allowing paper mode ids", async () => {
        // Wrong-leg suffix on SL plan
        render({
            orderId: "9001-tp",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(host.textContent ?? "").toContain("Cannot update SL: order reference is unavailable.");

        // Non-numeric stale paper id on live Bitunix is refused
        if (component) unmount(component);
        component = null;
        render({
            orderId: "paper-tpsl-3",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(host.textContent ?? "").toContain("Cannot update SL: order reference is unavailable.");

        // Same plain paper id succeeds in paper mode
        if (component) unmount(component);
        component = null;
        paperControl.enabled = true;
        render({
            orderId: "paper-tpsl-3",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "paper-tpsl-3",
                planType: "LOSS",
            }),
        );
    });

    it("falls back through id and planId when orderId is empty and refuses when all ids are empty", async () => {
        // 1. orderId empty -> id fallback strips synthetic suffix
        render({
            orderId: "",
            id: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                planType: "LOSS",
            }),
        );

        // 2. orderId and id empty -> planId fallback strips synthetic suffix
        modifyTpSlOrder.mockClear();
        if (component) unmount(component);
        component = null;
        render({
            orderId: "",
            planId: "9002-tp",
            symbol: "BTCUSDT",
            planType: "PROFIT",
            triggerPrice: "110",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9002",
                planType: "PROFIT",
            }),
        );

        // 3. All candidate ids empty -> local refusal with empty-order-id reason
        modifyTpSlOrder.mockClear();
        warnSpy.mockClear();
        if (component) unmount(component);
        component = null;
        render({
            orderId: "",
            id: "",
            planId: "",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(host.textContent ?? "").toContain("Cannot update SL: order reference is unavailable.");
        expect(warnSpy).toHaveBeenCalledWith("api", "TP/SL edit update refused locally", {
            orderId: "",
            symbol: "BTCUSDT",
            planType: "LOSS",
            reason: "empty-order-id",
        });
    });

    it("re-validates the resolved order id at dispatch time if venue or paper mode changes before confirm", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        paperControl.enabled = true;

        render({
            orderId: "paper-tpsl-3",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        const confirmBtn = dialogButton(lookup("settings.confirmations.dialog.confirm"));
        expect(confirmBtn).not.toBeNull();
        expect(modifyTpSlOrder).not.toHaveBeenCalled();

        // Switch from paper mode to live Bitunix while the confirmation dialog is open
        paperControl.enabled = false;
        exchangeControl.id = "bitunix";
        warnSpy.mockClear();

        confirmBtn!.click();
        await settleAsync();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(host.textContent ?? "").toContain("Cannot update SL: order reference is unavailable.");
        expect(warnSpy).toHaveBeenCalledWith("api", "TP/SL edit dispatch refused locally", {
            orderId: "paper-tpsl-3",
            symbol: "BTCUSDT",
            planType: "LOSS",
            reason: "non-numeric-live-order-id",
        });
    });

    it("preserves sourceOrderId precedence and numeric stripLegSuffix fallback on happy paths", async () => {
        // 1. sourceOrderId wins over synthetic orderId
        render({
            orderId: "9001-sl",
            sourceOrderId: "9001",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                planType: "LOSS",
            }),
        );

        // 2. Numeric leg id without sourceOrderId strips -sl -> "9001"
        modifyTpSlOrder.mockClear();
        if (component) unmount(component);
        component = null;
        render({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                planType: "LOSS",
            }),
        );
    });

    it("surfaces API Error (10002) for code-only BitunixApiError and localized apiErrors.generic for sentinel -1", async () => {
        const generic = lookup("apiErrors.generic");
        render({
            orderId: "9001-sl",
            sourceOrderId: "9001",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });

        modifyTpSlOrder.mockRejectedValueOnce(new BitunixApiError("10002", "apiErrors.generic"));
        saveButton().click();
        await settleAsync();

        const errorEl = () => host.querySelector<HTMLElement>(".text-xs.text-\\[var\\(--danger-ink\\)\\]");
        expect(errorEl()?.textContent?.trim()).toBe("API Error (10002)");
        expect(host.textContent ?? "").not.toContain("apiErrors.generic");

        modifyTpSlOrder.mockRejectedValueOnce(new BitunixApiError(-1, "apiErrors.generic"));
        saveButton().click();
        await settleAsync();

        expect(errorEl()?.textContent?.trim()).toBe(generic);
        expect(host.textContent ?? "").not.toContain("apiErrors.generic");
    });

    it("handles apiErrors.invalidResponse, Unknown API Error fallback, and whole-output sensitive-token masking", async () => {
        const generic = lookup("apiErrors.generic");
        const invalidResp = lookup("apiErrors.invalidResponse");
        const modifyFailed = lookup("errors.modifyFailed");
        const hex = "deadbeef0123456789abcdef01234567";
        const errorEl = () => host.querySelector<HTMLElement>(".text-xs.text-\\[var\\(--danger-ink\\)\\]");

        render({
            orderId: "9001-sl",
            sourceOrderId: "9001",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
        });

        // 1. apiErrors.invalidResponse with HTTP status vs sentinel -1
        modifyTpSlOrder.mockRejectedValueOnce(new BitunixApiError(502, "apiErrors.invalidResponse"));
        saveButton().click();
        await settleAsync();
        expect(errorEl()?.textContent?.trim()).toBe("API Error (502)");

        modifyTpSlOrder.mockRejectedValueOnce(new BitunixApiError(-1, "apiErrors.invalidResponse"));
        saveButton().click();
        await settleAsync();
        expect(errorEl()?.textContent?.trim()).toBe(invalidResp);

        // 2. Sentinel "Unknown API Error" -> localized errors.modifyFailed
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError(-1, "apiErrors.generic", "Unknown API Error"),
        );
        saveButton().click();
        await settleAsync();
        expect(errorEl()?.textContent?.trim()).toBe(modifyFailed);

        // 3. Sensitive tokens (SIGNING_*, Bearer, >=32-char hex) masked to exact localized apiErrors.generic
        for (const [sensitiveMsg, leaked] of [
            ["Prefix SIGNING_ERR_401 suffix", "SIGNING_ERR_401"],
            ["Upstream Bearer secret.jwt.token rejected", "secret.jwt.token"],
            [`Digest ${hex} invalid`, hex],
        ] as const) {
            modifyTpSlOrder.mockRejectedValueOnce(
                new BitunixApiError(500, "apiErrors.generic", sensitiveMsg),
            );
            saveButton().click();
            await settleAsync();
            expect(errorEl()?.textContent?.trim()).toBe(generic);
            expect(errorEl()?.textContent ?? "").not.toContain(leaked);
        }

        // 4. Overlong venue message is capped at 200 chars with trailing ellipsis
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError(10002, "apiErrors.generic", "X".repeat(250)),
        );
        saveButton().click();
        await settleAsync();
        expect(errorEl()?.textContent?.trim()).toBe(`${"X".repeat(199)}…`);
    });
});

/*
 * BUG-1002 — one leg per dialog. `normalizeTpSlRow` splits a bracket row into
 * two legs; the dialog must open on the one it was given and save only that.
 */
describe("BUG-1002 — the modal edits exactly the leg it was opened for", () => {
    const [TP_LEG, SL_LEG] = normalizeTpSlRow({
        id: "123",
        positionId: "p-1",
        symbol: "BTCUSDT",
        tpPrice: "110",
        tpQty: "2",
        slPrice: "95",
        slQty: "1",
    });
    const triggerField = (kind: "TP" | "SL") =>
        host.querySelector<HTMLInputElement>(`input[name="tpslTrigger${kind}"]`);

    it.each([
        ["TP", TP_LEG, "110", "SL"],
        ["SL", SL_LEG, "95", "TP"],
    ] as const)("opens the %s leg on its own resting trigger", (kind, leg, trigger, other) => {
        positions.current = [OPEN_POSITION];
        render(leg);

        expect(triggerField(kind)?.value).toBe(trigger);
        expect(triggerField(other)).toBeNull();
    });

    it.each([
        ["TP", TP_LEG, "112", { planType: "PROFIT", triggerPrice: "112", qty: "2" }],
        ["SL", SL_LEG, "96", { planType: "LOSS", triggerPrice: "96", qty: "1" }],
    ] as const)("saves only the edited %s leg", async (kind, leg, typed, expected) => {
        positions.current = [OPEN_POSITION];
        render(leg);

        const input = triggerField(kind)!;
        input.value = typed;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("blur", { bubbles: true }));
        settle();
        saveButton().click();
        await settleAsync();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        const sent = (modifyTpSlOrder.mock.calls as unknown as [Record<string, unknown>][])[0][0];
        expect(sent).toMatchObject({ orderId: "123", ...expected });
        // Nothing in the request names the other leg's resting level.
        expect(JSON.stringify(sent)).not.toContain(kind === "TP" ? '"95"' : '"110"');
    });
});

describe("BUG-1040 — a plan for the whole position that names a quantity", () => {
    it.each([
        ["position", undefined],
        ["partial", "2"],
    ])("a %s plan is saved with the quantity %s", async (scopeGuess, qty) => {
        render({ ...PLAN, qty: "2", scopeGuess });
        const input = plainTriggerField()!;
        input.value = "120";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        settle();
        saveButton().click();
        await settleAsync();

        const sent = (modifyTpSlOrder.mock.calls as unknown as [{ qty?: string }][])[0][0];
        expect(sent.qty).toBe(qty);
    });
});
