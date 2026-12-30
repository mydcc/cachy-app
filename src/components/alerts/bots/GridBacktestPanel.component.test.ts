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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";
import en from "../../../locales/locales/en.json";
import de from "../../../locales/locales/de.json";
import GridBacktestPanel from "./GridBacktestPanel.svelte";
import { resolvePlurals } from "../../../tests/helpers/i18nMessages";
import { makeReactiveProps } from "../../shared/windows/reactiveProps.helper.svelte";
import GridBotEditor from "./GridBotEditor.svelte";
import type { GridDocument } from "../../../lib/rules/types";
import type { GridBacktestReport } from "../../../services/alertEngine/gridBacktestReport";
import type {
    GridBacktestCacheOutcome,
    GridBacktestSource,
} from "../../../services/alertEngine/gridBacktestOnCache";

const D = (v: string | number) => new Decimal(v);

function lookup(bundle: Record<string, unknown>, key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], bundle) as string;
}

function makeTranslator(bundle: Record<string, unknown>) {
    return (key: string, values?: Record<string, unknown>) => {
        const template = resolvePlurals(lookup(bundle, key) ?? key, values);
        return Object.entries(values ?? {}).reduce(
            (text, [name, val]) => text.replaceAll(`{${name}}`, String(val)),
            template,
        );
    };
}

function report(overrides: Partial<GridBacktestReport> = {}): GridBacktestReport {
    return {
        replay: {
            candlesRead: 12,
            candlesAvailable: 12,
            fills: [],
            realisedPnl: D("12.345"),
            unrealisedPnl: D("-3"),
            fees: { maker: D("0.5"), taker: D("0.25") },
            equity: D("8.6"),
            stopped: null,
            trailShifts: 0,
            notModelled: [],
        },
        liquidation: { gate: { verdict: "clear", checks: [] }, reached: [] },
        unmodelled: ["funding", "slippage", "candle-gap"],
        ...overrides,
    };
}

const source: GridBacktestSource = {
    documentHash: "abc123def456",
    venue: "bitunix",
    symbol: "BTCUSDT",
    timeframe: "1h",
    fromMs: Date.UTC(2026, 0, 2, 3, 0),
    toMs: Date.UTC(2026, 0, 9, 4, 0),
    fillModel: 1,
};

const tr = makeTranslator(en as Record<string, unknown>);

describe("GridBacktestPanel — FEAT-0880 report", () => {
    let host: HTMLElement;
    let component: ReturnType<typeof mount> | null = null;

    beforeEach(() => {
        host = document.createElement("div");
        document.body.appendChild(host);
    });

    afterEach(() => {
        if (component) unmount(component);
        component = null;
        host.remove();
    });

    function show(outcome: GridBacktestCacheOutcome | null, busy = false, onrun = vi.fn()) {
        component = mount(GridBacktestPanel, { target: host, props: { outcome, busy, onrun, t: tr } });
        flushSync();
        return onrun;
    }

    const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

    it("offers the run button and renders no report before the first run", () => {
        const onrun = show(null);

        host.querySelector<HTMLButtonElement>('[data-testid="grid-backtest-run"]')!.click();

        expect(onrun).toHaveBeenCalledTimes(1);
        expect(host.querySelector('[data-testid="grid-backtest-summary"]')).toBeNull();
    });

    it("disables the button while a run is under way", () => {
        show(null, true);

        expect(host.querySelector<HTMLButtonElement>('[data-testid="grid-backtest-run"]')!.disabled).toBe(true);
    });

    it("states the replay's numbers, rounded for display only", () => {
        show({ ok: true, report: report(), source });

        const summary = text("grid-backtest-summary")!;
        expect(summary).toContain("12 candles");
        expect(summary).toContain("Realised 12.35");
        expect(summary).toContain("unrealised -3.00");
        expect(summary).toContain("equity 8.60");
    });

    it("says when the replay ran on less history than asked", () => {
        show({ ok: true, report: report(), source, partial: { coveredDays: 12, askedDays: 90, failed: false } });

        expect(text("grid-backtest-partial")).toContain("12");
        expect(text("grid-backtest-partial")).toContain("90");
    });

    it("says nothing about coverage when the whole period was replayed", () => {
        show({ ok: true, report: report(), source });

        expect(text("grid-backtest-partial")).toBeNull();
    });

    it("shows maker and taker fees as their own line", () => {
        show({ ok: true, report: report(), source });

        expect(text("grid-backtest-fees")).toContain("maker 0.50");
        expect(text("grid-backtest-fees")).toContain("taker 0.25");
    });

    it("names the document hash, the data source, the window and the fill model", () => {
        show({ ok: true, report: report(), source });

        const named = text("grid-backtest-source")!;
        expect(named).toContain("abc123def456");
        expect(named).toContain("bitunix BTCUSDT 1h");
        expect(named).toContain("2026-01-02 03:00 UTC");
        expect(named).toContain("2026-01-09 04:00 UTC");
        expect(named).toContain("fill model 1");
        expect(named).toContain("not a forecast");
    });

    it("lists every unmodelled factor by name, never as a zero", () => {
        show({ ok: true, report: report(), source });

        const list = text("grid-backtest-unmodelled")!;
        expect(list).toContain("funding payments");
        expect(list).toContain("slippage");
        expect(list).toContain("a hole in the cached candles");
    });

    it("shows an unmodelled reason it has no wording for instead of dropping it", () => {
        show({ ok: true, report: report({ unmodelled: ["something-new"] }), source });

        expect(text("grid-backtest-unmodelled")).toContain("something-new");
    });

    it("groups candle counts, shifts and prices from 1,000 up (BUG-1074)", () => {
    const base = report();
    show({
      ok: true,
      source,
      report: report({
        replay: {
          ...base.replay,
          candlesRead: 2160,
          candlesAvailable: 2161,
          trailShifts: 1000,
          stopped: { candleIndex: 1500, price: D("65000.5"), level: D("64000"), reached: D("63000") },
        },
        liquidation: {
          gate: { verdict: "clear", checks: [] },
          reached: [{ direction: "long", price: D("61000.25"), candleIndex: 1600 }],
        },
      }),
    });

    expect(text("grid-backtest-summary")).toContain("Read 2,160 of 2,161 candles");
    expect(text("grid-backtest-stop")).toContain("candle 1,500 (price 65,000.5)");
    expect(text("grid-backtest-stop")).toContain("1,000 times");
    expect(text("grid-backtest-reached")).toContain("61,000.25");
    expect(text("grid-backtest-reached")).toContain("candle 1,600");
  });

  it("says where the stop fired", () => {
        show({
            ok: true,
            source,
            report: report({
                replay: { ...report().replay, stopped: { candleIndex: 7, level: D(1), reached: D(1), price: D("38000") } },
            }),
        });

        expect(text("grid-backtest-stop")).toContain("candle 7");
        expect(text("grid-backtest-stop")).toContain("38,000");
    });

    it("raises an alert when a read candle reached a liquidation price", () => {
        show({
            ok: true,
            source,
            report: report({
                liquidation: {
                    gate: { verdict: "clear", checks: [] },
                    reached: [{ direction: "long", price: D("39000"), candleIndex: 3 }],
                },
            }),
        });

        const reached = host.querySelector('[data-testid="grid-backtest-reached"]')!;
        expect(reached.getAttribute("role")).toBe("alert");
        expect(reached.textContent).toContain("39,000");
        expect(reached.textContent).toContain("candle 3");
    });

    it("alerts when the live gate would refuse the grid", () => {
        show({
            ok: true,
            source,
            report: report({
                liquidation: {
                    gate: {
                        verdict: "refused",
                        reason: "liquidation-before-stop",
                        maxSafeLeverage: null,
                        checks: [],
                    },
                    reached: [],
                },
            }),
        });

        expect(text("grid-backtest-liquidation")).toContain("would liquidate this grid before its stop");
    });

    it.each([
        ["no-candles", "no candle history"],
        ["candles-unavailable", "Run the backtest again"],
        ["timeframe-unsupported", "Calendar-month candles"],
        ["leverage-required", "State a leverage first"],
        ["internal-error", "could not run: Unexpected error."],
    ])("refuses %s with its own message", (reason, expected) => {
        show({ ok: false, reason });

        expect(text("grid-backtest-refusal")).toContain(expected);
    });

    it("has every backtest string in both locales", () => {
        const keys = Object.keys(
            (en as { settings: { automation: { grid: Record<string, string> } } }).settings.automation.grid,
        ).filter((k) => k.startsWith("backtest"));
        const deKeys = Object.keys(
            (de as { settings: { automation: { grid: Record<string, string> } } }).settings.automation.grid,
        ).filter((k) => k.startsWith("backtest"));

        expect(keys.length).toBeGreaterThan(20);
        expect(deKeys.sort()).toEqual(keys.sort());
    });
});

describe("GridBotEditor — FEAT-0880 backtest entry", () => {
    let host: HTMLElement;
    let component: ReturnType<typeof mount> | null = null;

    beforeEach(() => {
        host = document.createElement("div");
        document.body.appendChild(host);
    });

    afterEach(() => {
        if (component) unmount(component);
        component = null;
        host.remove();
    });

    const grid: GridDocument = {
        kind: "grid",
        schema_version: 1,
        id: "grid-bt",
        name: "Backtest grid",
        symbol: "BTCUSDT",
        side: "long",
        evaluation_timeframe: "1h",
        lower_price: "40000",
        upper_price: "44000",
        level_count: 4,
        spacing: "arithmetic",
        sizing: { basis: "quote_budget", amount: "4000" },
        stop_out: [
            {
                kind: "compare",
                left: { kind: "price", field: "close" },
                op: "lt",
                right: { kind: "constant", value: "38000" },
                timeframe: "1h",
            },
        ],
        leverage: "2",
        consequence_level: "simulate",
        enabled: true,
        provenance: { source: "human", created_at_ms: 1700000000000 },
    };

    function mountEditor(onbacktest?: (g: GridDocument) => Promise<GridBacktestCacheOutcome>) {
        component = mount(GridBotEditor, {
            target: host,
            props: {
                grid,
                feeRate: D("0.0006"),
                accountEquity: D("10000"),
                t: tr,
                onsave: vi.fn(() => null),
                oncancel: vi.fn(),
                onbacktest,
            },
        });
        flushSync();
    }

    const run = () => host.querySelector<HTMLButtonElement>('[data-testid="grid-backtest-run"]');

    it("offers no backtest where the host gives none", () => {
        mountEditor(undefined);

        expect(host.querySelector('[data-testid="grid-backtest"]')).toBeNull();
    });

    it("hands the assembled draft to the backtest and shows its report", async () => {
        const onbacktest = vi.fn().mockResolvedValue({ ok: true, report: report(), source });
        mountEditor(onbacktest);

        run()!.click();
        await vi.waitFor(() => expect(host.querySelector('[data-testid="grid-backtest-summary"]')).not.toBeNull());

        expect(onbacktest).toHaveBeenCalledTimes(1);
        const draft = onbacktest.mock.calls[0][0] as GridDocument;
        expect(draft.lower_price).toBe("40000");
        expect(draft.leverage).toBe("2");
    });

    it.each(["feeRate", "makerFeeRate"] as const)(
        "hides a report once the %s it was run with changes — BUG-0916",
        async (changed) => {
            const props = makeReactiveProps({
                grid,
                feeRate: D("0.0006"),
                makerFeeRate: D("0.0002"),
                accountEquity: D("10000"),
                t: tr,
                onsave: vi.fn(() => null),
                oncancel: vi.fn(),
                onbacktest: vi.fn().mockResolvedValue({ ok: true, report: report(), source }),
            });
            component = mount(GridBotEditor, { target: host, props });
            flushSync();
            run()!.click();
            await vi.waitFor(() => expect(host.querySelector('[data-testid="grid-backtest-summary"]')).not.toBeNull());

            props[changed] = D("0.0009");
            flushSync();

            expect(host.querySelector('[data-testid="grid-backtest-summary"]')).toBeNull();
        },
    );

    it("hides a report once the grid it was run for is edited", async () => {
        mountEditor(vi.fn().mockResolvedValue({ ok: true, report: report(), source }));
        run()!.click();
        await vi.waitFor(() => expect(host.querySelector('[data-testid="grid-backtest-summary"]')).not.toBeNull());

        const lower = host.querySelector<HTMLInputElement>("#grid-edit-grid-bt-lower")!;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(lower, "39000");
        lower.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        expect(host.querySelector('[data-testid="grid-backtest-summary"]')).toBeNull();
    });

    it("reports a thrown backtest as a refusal, not as a result", async () => {
        mountEditor(vi.fn().mockRejectedValue(new Error("boom")));

        run()!.click();
        await vi.waitFor(() => expect(host.querySelector('[data-testid="grid-backtest-refusal"]')).not.toBeNull());

        expect(host.querySelector('[data-testid="grid-backtest-summary"]')).toBeNull();
    });

    it("names the field of an unreadable number and marks it — BUG-1029", () => {
        const onbacktest = vi.fn();
        mountEditor(onbacktest);
        host.querySelector<HTMLButtonElement>('[data-testid="grid-trend-add"]')!.click();
        flushSync();
        const value = host.querySelector<HTMLInputElement>("#grid-edit-grid-bt-trend-value")!;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(value, ",3");
        value.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        run()!.click();
        flushSync();

        expect(onbacktest).not.toHaveBeenCalled();
        expect(value.getAttribute("aria-invalid")).toBe("true");
        expect(host.textContent).toContain(
            tr("rules.refusal.invalidDecimal", { field: tr("settings.automation.grid.trendFilterTitle") }),
        );
    });

    it.each(["+0.3", "3e-1", "1_000"])("runs with %s, which the core reads", (spelling) => {
        const onbacktest = vi.fn().mockResolvedValue({ ok: true, report: report(), source });
        mountEditor(onbacktest);
        host.querySelector<HTMLButtonElement>('[data-testid="grid-trend-add"]')!.click();
        flushSync();
        const value = host.querySelector<HTMLInputElement>("#grid-edit-grid-bt-trend-value")!;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(value, spelling);
        value.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        run()!.click();
        flushSync();

        expect(onbacktest).toHaveBeenCalledTimes(1);
    });

    it("does not run a draft the editor itself refuses", async () => {
        const onbacktest = vi.fn();
        mountEditor(onbacktest);
        const levels = host.querySelector<HTMLInputElement>("#grid-edit-grid-bt-levels")!;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(levels, "abc");
        levels.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        run()!.click();
        flushSync();

        expect(onbacktest).not.toHaveBeenCalled();
    });
});

describe("GridBacktestPanel — funding estimate (FEAT-0904)", () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
  });

  function line(funding: GridBacktestReport["funding"]): string | undefined {
    component = mount(GridBacktestPanel, {
      target: host,
      props: { outcome: { ok: true, report: report({ funding }), source }, busy: false, onrun: vi.fn(), t: tr },
    });
    flushSync();
    return host.querySelector('[data-testid="grid-backtest-funding"]')?.textContent?.trim();
  }

  it("names what the grid would have paid", () => {
    expect(line({ paid: D("1.234"), settlements: 3 })).toContain("paid 1.2340");
  });

  it("names what it would have received, without a sign to misread", () => {
    expect(line({ paid: D("-1.234"), settlements: 3 })).toContain("received 1.2340");
  });

  it("does not print a small amount as zero", () => {
    expect(line({ paid: D("0.0012"), settlements: 3 })).toContain("paid 0.0012");
  });

  it("counts one settlement in the singular, in both languages", () => {
    for (const [bundle, plural] of [
      [en, "{count, plural, one {{shown} settlement} other {{shown} settlements}}"],
      [de, "{count, plural, one {{shown} Abrechnung} other {{shown} Abrechnungen}}"],
    ] as const) {
      const g = bundle.settings.automation.grid;
      for (const key of ["backtestFundingPaid", "backtestFundingReceived", "backtestFundingNoCost"] as const) {
        expect(g[key]).toContain(plural);
      }
    }
  });

  it("groups a settlement count from 1,000 up in both languages (BUG-1074)", () => {
    expect(line({ paid: D("1.234"), settlements: 1500 })).toContain("1,500 settlements");
  });

  it("renders the singular settlement line, resolved", () => {
    const text = line({ paid: D("1.234"), settlements: 1 });
    expect(text).toContain("1 settlement");
    expect(text).not.toContain("plural");
  });

  it("does not claim on the fees line that funding is not charged", () => {
    for (const bundle of [en, de]) {
      expect(bundle.settings.automation.grid.backtestFees).not.toMatch(/funding/i);
    }
  });

  function costsOnly(): void {
    host.querySelector<HTMLInputElement>('[data-testid="grid-backtest-funding-costs-only"]')!.click();
    flushSync();
  }
  const shown = () => host.querySelector('[data-testid="grid-backtest-funding"]')?.textContent?.trim();

  it("hides what would have been received once only costs are wanted", () => {
    expect(line({ paid: D("-1.234"), settlements: 3 })).toContain("received 1.23");
    costsOnly();
    expect(shown()).toContain("No funding costs estimated");
    expect(shown()).not.toContain("1.23");
  });

  it("keeps naming a cost when only costs are wanted", () => {
    line({ paid: D("1.234"), settlements: 3 });
    costsOnly();
    expect(shown()).toContain("paid 1.23");
  });

  it("offers no switch without a figure", () => {
    line(null);
    expect(host.querySelector('[data-testid="grid-backtest-funding-costs-only"]')).toBeNull();
  });

  it("says that no estimate was possible", () => {
    expect(line(null)).toBe(en.settings.automation.grid.backtestFundingUnknown);
  });

  it("shows no line when none was asked for", () => {
    expect(line(undefined)).toBeUndefined();
  });
});

describe("GridBacktestPanel — what a run could and could not do (BUG-1029, BUG-1032)", () => {
    let host: HTMLElement;
    let component: ReturnType<typeof mount> | null = null;

    beforeEach(() => {
        host = document.createElement("div");
        document.body.appendChild(host);
    });

    afterEach(() => {
        if (component) unmount(component);
        component = null;
        host.remove();
    });

    function show(outcome: GridBacktestCacheOutcome, bundle: Record<string, unknown>): string {
        component = mount(GridBacktestPanel, {
            target: host,
            props: { outcome, busy: false, onrun: vi.fn(), t: makeTranslator(bundle) },
        });
        flushSync();
        return host.textContent ?? "";
    }

    describe.each([
        ["en", en as Record<string, unknown>],
        ["de", de as Record<string, unknown>],
    ])("in %s", (_lang, bundle) => {
        it.each(["rules.refusal.unknownField", "range-anchor-missing", "levels-collapse", "internal-error"])(
            "shows the reason %s as a sentence",
            (reason) => {
                const shown = show({ ok: false, reason }, bundle);

                expect(shown).not.toContain(reason);
                expect(shown).not.toMatch(/botsList\.|rules\.|settings\./);
                expect(shown).not.toContain("{");
            },
        );

        it("names stop and reaching price after a stop-out at the first candle", () => {
            const replay = {
                ...report().replay,
                candlesRead: 1,
                candlesAvailable: 43200,
                stopped: { candleIndex: 0, price: D("67"), level: D("68"), reached: D("66.5") },
            };

            const shown = show({ ok: true, report: report({ replay }), source }, bundle);

            expect(shown).toContain("43,200");
            expect(shown).toContain(
                makeTranslator(bundle)("settings.automation.grid.backtestStoppedAtOnce", {
                    level: "68",
                    reached: "66.5",
                }),
            );
        });
    });
});
