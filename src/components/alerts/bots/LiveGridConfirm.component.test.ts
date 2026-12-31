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

import { Decimal } from "decimal.js";
import { flushSync, mount, unmount } from "svelte";
import { get, type Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "../../../locales/locales/en.json";
import type { GridDocument } from "../../../lib/rules/types";
import type { LiveGridLimits } from "../../../services/alertEngine/liveGridReadiness";

vi.mock("../../../services/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), log: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../../locales/i18n", async () => {
  const { readable, writable } = await import("svelte/store");
  const translate = (key: string, options?: { values?: Record<string, unknown> }) => {
    let value: unknown = en;
    for (const part of key.split(".")) value = (value as Record<string, unknown>)?.[part];
    if (typeof value !== "string") return key;
    return Object.entries(options?.values ?? {}).reduce(
      (text, [name, replacement]) => text.replaceAll(`{${name}}`, String(replacement)),
      value,
    );
  };
  return { _: writable(translate), locale: readable("en") };
});

import { accountEpoch } from "../../../services/accountEpoch.svelte";
import { accountState } from "../../../stores/account.svelte";
import { riskState } from "../../../stores/riskLimits.svelte";
import LiveGridConfirm from "./LiveGridConfirm.svelte";

const grid = {
  kind: "grid",
  schema_version: 1,
  id: "grid-paper",
  name: "BTC range",
  symbol: "BTCUSDT",
  side: "long",
  evaluation_timeframe: "1h",
  lower_price: "40000",
  upper_price: "44000",
  level_count: 4,
  spacing: "arithmetic",
  sizing: { basis: "quote_budget", amount: "4000" },
  leverage: "10",
  stop_out: [
    {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "lt",
      right: { kind: "constant", value: "38000" },
      timeframe: "1h",
    },
  ],
  consequence_level: "simulate",
  enabled: true,
  provenance: { source: "human", created_at_ms: 1 },
} as GridDocument;

const limits: LiveGridLimits = {
  enabled: true,
  maxLeverage: new Decimal("20"),
  maxDailyLossUsdt: new Decimal("300"),
  autoEngageDailyLossUsdt: new Decimal("250"),
  maxLiveGridBudgetUsdt: new Decimal("5000"),
  maxLiveGridsTotalBudgetUsdt: null,
};

describe("LiveGridConfirm — ADR-0031 decision 11", () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    accountState.reset();
    riskState.releaseKillSwitch({ confirmed: true });
    host.remove();
  });

  function render(onrun = vi.fn(async (): Promise<{ ok: true } | { ok: false; reason: string }> => ({ ok: true }))) {
    const onclose = vi.fn();
    component = mount(LiveGridConfirm, {
      target: host,
      props: { grid, accountName: "Main account", limits, onrun, onclose },
    });
    flushSync();
    return { onrun, onclose };
  }

  const click = (id: string) => {
    host.querySelector<HTMLButtonElement>(`button[id^="${id}-"]`)!.click();
    flushSync();
  };
  const fact = (id: string) => host.querySelector(`[data-testid="live-fact-${id}"]`)?.textContent?.trim();

  it("names the account, the budget, the venue stop and every limit in force", () => {
    render();

    expect(fact("account")).toBe("Main account");
    expect(fact("budget")).toBe("4,000 USDT");
    expect(fact("venueStop")).toBe("38,000");
    expect(fact("maxLeverage")).toBe("20x");
    expect(fact("maxDailyLossUsdt")).toBe("300 USDT");
    expect(fact("autoEngageDailyLossUsdt")).toBe("250 USDT");
    expect(fact("maxLiveGridBudgetUsdt")).toBe("5,000 USDT");
    expect(fact("maxLiveGridsTotalBudgetUsdt")).toBe(en.botsList.grid.runLive.unset);
  });

  const alertText = () => host.querySelector('[role="alert"]')?.textContent?.trim();
  const attempt = (reason: string, count = 1) => `Attempt ${count}: ${reason}`;

  it.each([
    ["HEDGE", en.botsList.grid.runLive.positionModeHedge, undefined],
    ["ONE_WAY", en.botsList.grid.runLive.positionModeOneWay, en.botsList.grid.refusal.liveHedgeModeRequired],
    [undefined, en.botsList.grid.runLive.positionModeUnknown, undefined],
  ])("BUG-1033: names the hedge mode requirement before a press, account in %s", (mode, text, notice) => {
    if (mode !== undefined) accountState.setPositionMode(mode);
    const { onrun } = render();

    expect(fact("positionMode")).toBe(text);
    expect(alertText()).toBe(notice);
    expect(onrun).not.toHaveBeenCalled();
  });

  it("BUG-1057: shows a mode as not read yet once it is too old for a start", async () => {
    vi.useFakeTimers();
    try {
      accountState.setPositionMode("ONE_WAY");
      render();
      expect(fact("positionMode")).toBe(en.botsList.grid.runLive.positionModeOneWay);

      await vi.advanceTimersByTimeAsync(62_000);
      flushSync();

      expect(fact("positionMode")).toBe(en.botsList.grid.runLive.positionModeUnknown);
      expect(alertText()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("BUG-1057: shows a mode read with an earlier API key as not read yet", () => {
    accountState.setPositionMode("HEDGE");
    accountEpoch.rotate();
    render();

    expect(fact("positionMode")).toBe(en.botsList.grid.runLive.positionModeUnknown);
  });

  it("BUG-1033: follows the account's mode while open, and a refusal takes the notice's place", async () => {
    accountState.setPositionMode("ONE_WAY");
    render(vi.fn(async () => ({ ok: false as const, reason: "book-unreadable" })));
    click("live-grid-run");
    await vi.waitFor(() => expect(alertText()).toBe(attempt(en.botsList.grid.refusal.liveBookUnreadable)));
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);

    accountState.setPositionMode("HEDGE");
    flushSync();

    expect(fact("positionMode")).toBe(en.botsList.grid.runLive.positionModeHedge);
    // Only the mode's own refusal is settled by the mode.
    expect(alertText()).toBe(attempt(en.botsList.grid.refusal.liveBookUnreadable));
  });

  const refusesHedge = () => vi.fn(async () => ({ ok: false as const, reason: "live-hedge-mode-required" }));
  const settled = () =>
    vi.waitFor(() =>
      expect(host.querySelector('button[id^="live-grid-run-"]')!.getAttribute("aria-busy")).not.toBe("true"),
    );

  it("BUG-1033: drops the hedge refusal once the account is in hedge mode", async () => {
    accountState.setPositionMode("ONE_WAY");
    render(refusesHedge());
    click("live-grid-run");
    await settled();
    expect(alertText()).toBe(attempt(en.botsList.grid.refusal.liveHedgeModeRequired));

    accountState.setPositionMode("HEDGE");
    flushSync();

    expect(alertText()).toBeUndefined();
  });

  it("BUG-1033: keeps the hedge refusal while the mode is only unknown", async () => {
    accountState.setPositionMode("ONE_WAY");
    render(refusesHedge());
    click("live-grid-run");
    await settled();

    accountState.reset();
    flushSync();

    expect(fact("positionMode")).toBe(en.botsList.grid.runLive.positionModeUnknown);
    expect(alertText()).toBe(attempt(en.botsList.grid.refusal.liveHedgeModeRequired));
  });

  it("BUG-1033: still shows a hedge refusal that contradicts the mode it knows", async () => {
    accountState.setPositionMode("HEDGE");
    render(refusesHedge());
    click("live-grid-run");
    await settled();

    expect(alertText()).toBe(attempt(en.botsList.grid.refusal.liveHedgeModeRequired));
  });

  it("BUG-1033: announces a refusal again when it repeats the notice", async () => {
    accountState.setPositionMode("ONE_WAY");
    render(refusesHedge());
    const notice = host.querySelector('[role="alert"]');
    click("live-grid-run");
    await settled();

    expect(alertText()).toBe(attempt(en.botsList.grid.refusal.liveHedgeModeRequired));
    expect(host.querySelector('[role="alert"]')).not.toBe(notice);
  });

  const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((node) => node.textContent?.trim());
  const refusesKilled = () =>
    vi.fn(async () => ({
      ok: false as const,
      reason: "Order refused: killSwitch (killSwitch)",
      refusal: { reason: "orderGate.killSwitch", field: "killSwitch", values: {} },
    }));

  it("BUG-1034: warns before the press while the kill switch is on, and only then", () => {
    render();
    expect(alerts()).toEqual([]);

    riskState.engageKillSwitch();
    flushSync();
    expect(alerts()).toEqual([en.botsList.grid.runLive.killSwitchOn]);

    riskState.releaseKillSwitch({ confirmed: true });
    flushSync();
    expect(alerts()).toEqual([]);
  });

  it("BUG-1034: names the kill switch once after a refused start, until it is released", async () => {
    riskState.engageKillSwitch();
    render(refusesKilled());
    click("live-grid-run");
    await settled();
    expect(alerts()).toEqual([attempt(en.orderGate.killSwitch)]);

    riskState.releaseKillSwitch({ confirmed: true });
    flushSync();
    expect(alerts()).toEqual([]);
  });

  it("BUG-1034: still shows a kill-switch refusal that contradicts the switch it knows", async () => {
    render(refusesKilled());
    click("live-grid-run");
    await settled();

    expect(alerts()).toEqual([attempt(en.orderGate.killSwitch)]);
  });

  it("BUG-1034: settles a kill-switch refusal once a switch engaged after it is released", async () => {
    render(refusesKilled());
    click("live-grid-run");
    await settled();

    riskState.engageKillSwitch();
    flushSync();
    riskState.releaseKillSwitch({ confirmed: true });
    flushSync();

    expect(alerts()).toEqual([]);
  });

  it("BUG-1034: arming warns about the orders the start condition would send", () => {
    riskState.engageKillSwitch();
    component = mount(LiveGridConfirm, {
      target: host,
      props: { mode: "arm", grid, accountName: "Main account", limits, onrun: vi.fn(), onclose: vi.fn() },
    });
    flushSync();

    expect(alerts()).toEqual([en.botsList.grid.runLive.killSwitchOnArm]);
  });

  it("BUG-1034: says that a start which threw failed", async () => {
    render(vi.fn(async () => Promise.reject(new Error("offline"))));
    click("live-grid-run");
    await settled();

    expect(alerts()).toEqual([attempt(en.settings.automation.grid.startFailed)]);
  });

  it("BUG-1034: says a refusal in the language chosen afterwards", async () => {
    render(refusesKilled());
    click("live-grid-run");
    await settled();
    const before = alerts();

    const { _ } = await import("../../../locales/i18n");
    const language = _ as unknown as Writable<(key: string) => string>;
    const english = get(language);
    language.set((key: string) => `switched ${key}`);
    flushSync();

    try {
      expect(alerts()).not.toEqual(before);
      expect(alerts()[0]).toMatch(/^switched /);
    } finally {
      language.set(english);
    }
  });

  it("BUG-1034: shows the kill switch beside another refusal", async () => {
    riskState.engageKillSwitch();
    render(vi.fn(async () => ({ ok: false as const, reason: "book-unreadable" })));
    click("live-grid-run");
    await settled();

    expect(alerts()).toEqual([en.botsList.grid.runLive.killSwitchOn, attempt(en.botsList.grid.refusal.liveBookUnreadable)]);
  });

  it("starts nothing until confirmed, and nothing at all when cancelled", () => {
    const { onrun, onclose } = render();
    expect(onrun).not.toHaveBeenCalled();

    click("live-grid-cancel");

    expect(onrun).not.toHaveBeenCalled();
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it("closes once the confirmed start succeeded", async () => {
    const { onrun, onclose } = render();

    click("live-grid-run");

    expect(onrun).toHaveBeenCalledWith(undefined);
    await vi.waitFor(() => expect(onclose).toHaveBeenCalledTimes(1));
  });

  it("FEAT-0982: stays reachable while running, says it is busy and refuses a second press", async () => {
    let finish: (result: { ok: true }) => void = () => {};
    const { onrun, onclose } = render(vi.fn(() => new Promise<{ ok: true }>((resolve) => (finish = resolve))));
    const run = host.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!;
    run.focus();
    click("live-grid-run");

    expect(run.disabled).toBe(false);
    expect(run.getAttribute("aria-disabled")).toBe("true");
    expect(run.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(run);
    click("live-grid-run");
    expect(onrun).toHaveBeenCalledTimes(1);

    finish({ ok: true });
    await vi.waitFor(() => expect(onclose).toHaveBeenCalledTimes(1));
  });

  it("stays open with the refusal's reason", async () => {
    const { onclose } = render(vi.fn(async () => ({ ok: false as const, reason: "account_unavailable" })));

    click("live-grid-run");

    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy());
    expect(onclose).not.toHaveBeenCalled();
  });

  it("asks again, naming the risk, before accepting an unchecked liquidation", async () => {
    const onrun = vi
      .fn<() => Promise<{ ok: true } | { ok: false; reason: string }>>()
      .mockResolvedValueOnce({ ok: false, reason: "liquidation-unconfirmed:tiers-unknown" })
      .mockResolvedValue({ ok: true });
    render(onrun);

    click("live-grid-run");
    await vi.waitFor(() => expect(host.querySelector('[data-testid="live-grid-risks"]')).not.toBeNull());
    flushSync();
    click("live-grid-run");

    expect(onrun).toHaveBeenLastCalledWith({ confirmLiquidationRisk: true, acceptedRisks: ["tiers-unknown"] });
  });

  it("maps a failed Run live to the live refusal, not the paper one — BUG-0910", async () => {
    const onrun = vi.fn(async () => ({ ok: false as const, reason: "book-unreadable" }));
    const onclose = vi.fn();
    component = mount(LiveGridConfirm, {
      target: host,
      props: { grid, accountName: "Main account", limits, onrun, onclose },
    });
    flushSync();

    click("live-grid-run");

    await vi.waitFor(() =>
      expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBe(attempt(en.botsList.grid.refusal.liveBookUnreadable)),
    );
  });

  it("carries a risk offer accepted on the row into the first confirm — FEAT-0876", async () => {
    const initialOffer = {
      keys: ["botsList.grid.risk.tiersUnknown" as const],
      risks: ["tiers-unknown" as const],
      action: "start" as const,
      status: "armed",
    };
    const onrun = vi.fn(async () => ({ ok: true as const }));
    component = mount(LiveGridConfirm, {
      target: host,
      props: { mode: "start", grid, accountName: "Main account", limits, initialOffer, onrun, onclose: vi.fn() },
    });
    flushSync();

    expect(host.querySelector('[data-testid="live-grid-risks"]')).not.toBeNull();
    click("live-grid-run");

    expect(onrun).toHaveBeenCalledWith({
      confirmLiquidationRisk: true,
      acceptedRisks: ["tiers-unknown"],
    });
  });
});

describe("LiveGridConfirm — BUG-1064 every press is answered", () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    accountState.reset();
    host.remove();
  });

  it.each(["runLive", "start", "arm", "resume"] as const)(
    "answers each %s press in one-way mode with a new numbered alert",
    async (mode) => {
      accountState.setPositionMode("ONE_WAY");
      const onrun = vi.fn(async () => ({ ok: false as const, reason: "live-hedge-mode-required" }));
      component = mount(LiveGridConfirm, {
        target: host,
        props: { mode, grid, accountName: "Main account", limits, onrun, onclose: vi.fn() },
      });
      flushSync();
      const alert = () => host.querySelector('[role="alert"]');
      const notice = alert()?.textContent?.trim();
      const press = () => {
        host.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!.click();
        flushSync();
      };

      press();
      await vi.waitFor(() => expect(alert()?.textContent?.trim()).toBe(`Attempt 1: ${notice}`));
      const first = alert();
      press();
      await vi.waitFor(() => expect(alert()?.textContent?.trim()).toBe(`Attempt 2: ${notice}`));
      expect(alert()).not.toBe(first);
    },
  );

  it("says the mode is not known when it was not, and starts once hedge mode is read", async () => {
    const onrun = vi
      .fn<() => Promise<{ ok: true } | { ok: false; reason: string }>>()
      .mockResolvedValueOnce({ ok: false, reason: "live-hedge-mode-required" })
      .mockResolvedValue({ ok: true });
    const onclose = vi.fn();
    component = mount(LiveGridConfirm, {
      target: host,
      props: { grid, accountName: "Main account", limits, onrun, onclose },
    });
    flushSync();
    const press = () => {
      host.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!.click();
      flushSync();
    };

    press();
    await vi.waitFor(() =>
      expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
        `Attempt 1: ${en.botsList.grid.runLive.hedgeModeUnknown}`,
      ),
    );
    accountState.setPositionMode("HEDGE");
    flushSync();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    press();
    await vi.waitFor(() => expect(onclose).toHaveBeenCalledOnce());
  });
});
