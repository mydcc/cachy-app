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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BOT_PAPER_ONLY_MESSAGE_KEY,
  orderGate,
  registerActualPositionMode,
  registerConfirmationCheck,
  registerKillSwitch,
  registerLiveGridAdmission,
  registerLiveGridHold,
  registerRiskLimitCheck,
  type OrderIntent,
} from "./orderGate";

// BUG-1005: the fixtures close a HEDGE position; the gate checks that claim.
beforeEach(() => registerActualPositionMode(() => "HEDGE"));
afterEach(() => registerActualPositionMode(null));

function gridIntent(overrides: Partial<OrderIntent> = {}): OrderIntent {
  return {
    kind: "grid",
    endpoint: "/api/orders",
    origin: "bot",
    attribution: {
      botId: "grid-1",
      ruleId: "grid-1",
      strategyHash: "ab".repeat(32),
    },
    payload: {
      type: "place-order",
      symbol: "BTCUSDT",
      side: "BUY",
      orderType: "LIMIT",
      qty: "0.01",
      price: "40000",
      reduceOnly: false,
      tradeSide: "OPEN",
      clientId: "grid:grid-1:s0:open",
      effect: "GTC",
    },
    displayed: {
      provider: "bitunix",
      accountFingerprint: "fp-paper",
      paperMode: true,
      symbol: "BTCUSDT",
      side: "BUY",
      entryPrice: new Decimal("40000"),
      gridQuantity: new Decimal("0.01"),
      availableMargin: new Decimal("1000"),
      stepSize: new Decimal("0.01"),
      minTradeVolume: new Decimal("0.01"),
      maxLimitOrderVolume: new Decimal("100"),
      leverage: new Decimal("1"),
    },
    ...overrides,
  };
}

describe("orderGate — grid intents (FEAT-0819)", () => {
  beforeEach(() => {
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    registerConfirmationCheck(null);
  });

  it("approves a valid paper bot grid opening intent", () => {
    const verdict = orderGate.verify(gridIntent());
    expect(verdict.approved).toBe(true);
    expect(verdict.checked).toContain("qty");
    expect(verdict.checked).toContain("availableMargin");
  });

  it("refuses grid intents that are not paper + bot origin", () => {
    const manual = gridIntent({ origin: "manual" });
    expect(orderGate.verify(manual)).toMatchObject({
      approved: false,
      refusal: { field: "mode", messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
    });

    const liveBase = gridIntent();
    const live = {
      ...liveBase,
      displayed: { ...liveBase.displayed, paperMode: false },
    };
    expect(orderGate.verify(live)).toMatchObject({
      approved: false,
      refusal: { field: "mode", messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
    });
  });

  it("refuses mismatched gridQuantity or unmeasured availableMargin", () => {
    const base = gridIntent();
    const qtyMismatch = orderGate.verify({
      ...base,
      displayed: { ...base.displayed, gridQuantity: new Decimal("0.02") },
    });
    expect(qtyMismatch.approved).toBe(false);
    expect(qtyMismatch.refusal?.field).toBe("qty");

    const noMargin = orderGate.verify({
      ...base,
      displayed: { ...base.displayed, availableMargin: undefined },
    });
    expect(noMargin).toMatchObject({
      approved: false,
      refusal: {
        field: "availableMargin",
        messageKey: "orderGate.availableMarginUnmeasured",
      },
    });
  });

  it("refuses when required margin exceeds availableMargin", () => {
    const base = gridIntent();
    const lowBalance = orderGate.verify({
      ...base,
      displayed: { ...base.displayed, availableMargin: new Decimal("100") },
    });
    expect(lowBalance).toMatchObject({
      approved: false,
      refusal: { field: "availableMargin", messageKey: "orderGate.insufficientMargin" },
    });
  });

  it("forwards cumulative pendingGridNotional and respects kill switch + risk check hooks", () => {
    registerKillSwitch(() => true);
    expect(orderGate.verify(gridIntent())).toMatchObject({
      approved: false,
      refusal: { field: "killSwitch" },
    });

    registerKillSwitch(null);
    let seenPending: Decimal | undefined;
    registerRiskLimitCheck((intent) => {
      seenPending = intent.displayed.pendingGridNotional;
      return {
        field: "maxPositionSize",
        reason: "riskLimit",
        messageKey: "orderGate.riskLimit",
        values: { field: "maxPositionSize" },
      };
    });

    const base = gridIntent();
    const res = orderGate.verify({
      ...base,
      displayed: { ...base.displayed, pendingGridNotional: new Decimal("1600") },
    });
    expect(res.approved).toBe(false);
    expect(res.refusal?.field).toBe("maxPositionSize");
    expect(seenPending?.toString()).toBe("1600");
  });
});

describe("orderGate — a live grid intent (FEAT-0879, ADR-0031 decision 4)", () => {
  const live = (overrides: Partial<OrderIntent> = {}): OrderIntent => {
    const base = gridIntent(overrides);
    return {
      ...base,
      displayed: { ...base.displayed, paperMode: false, accountId: "acc-1", accountStateAt: Date.now() },
    };
  };

  beforeEach(() => {
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    registerConfirmationCheck(null);
    registerLiveGridAdmission(null);
  });

  it("refuses a live grid intent while no admission is registered", () => {
    expect(orderGate.verify(live())).toMatchObject({
      approved: false,
      refusal: { field: "mode", messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
    });
  });

  it("approves a bot grid or reduce intent outside paper that the admission names", () => {
    const seen: OrderIntent[] = [];
    registerLiveGridAdmission((intent) => {
      seen.push(intent);
      return true;
    });

    expect(orderGate.verify(live())).toMatchObject({ approved: true });
    const close = live();
    expect(
      orderGate.verify({
        ...close,
        kind: "reduce",
        payload: {
          ...close.payload,
          reduceOnly: false,
          tradeSide: "CLOSE",
          positionId: "pos-1",
          positionMode: "HEDGE",
          clientId: "grid:grid-1:s0:close",
        },
        displayed: {
          ...close.displayed,
          positionId: "pos-1",
          positionAmount: new Decimal("0.01"),
        },
      }),
    ).toMatchObject({ approved: true });
    expect(seen.map((i) => i.attribution?.botId)).toEqual(["grid-1", "grid-1"]);
  });

  it("refuses what the admission refuses", () => {
    registerLiveGridAdmission(() => false);

    expect(orderGate.verify(live())).toMatchObject({
      approved: false,
      refusal: { messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
    });
  });

  it("admits nothing but a bot's grid or reduce intent", () => {
    registerLiveGridAdmission(() => true);

    const paperOnly = { approved: false, refusal: { messageKey: BOT_PAPER_ONLY_MESSAGE_KEY } };
    // A rule bot's entry stays paper-only: the admission is for live grids.
    expect(orderGate.verify(live({ kind: "open" }))).toMatchObject(paperOnly);
    // A manual grid intent is never a grid's.
    expect(orderGate.verify(live({ origin: "manual" }))).toMatchObject(paperOnly);
  });

  it("still runs every other check on an admitted intent", () => {
    registerLiveGridAdmission(() => true);
    registerKillSwitch(() => true);

    expect(orderGate.verify(live())).toMatchObject({
      approved: false,
      refusal: { field: "killSwitch" },
    });
  });
});

describe("orderGate — a side a live grid holds (FEAT-0879)", () => {
  beforeEach(() => {
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    registerConfirmationCheck(null);
    registerLiveGridHold(() => true);
  });
  afterEach(() => registerLiveGridHold(null));

  const manual = (kind: "open" | "add", paperMode: boolean) => {
    const base = gridIntent();
    return gridIntent({
      kind,
      origin: undefined,
      attribution: undefined,
      displayed: { ...base.displayed, paperMode },
    });
  };

  it("refuses a manual open and add outside paper, and says why", () => {
    for (const kind of ["open", "add"] as const) {
      const verdict = orderGate.verify(manual(kind, false));

      expect(verdict.approved).toBe(false);
      if (!verdict.approved) expect(verdict.refusal.messageKey).toBe("orderGate.liveGridHoldsSide");
    }
  });

  it("leaves paper orders to the paper book's own slot rule", () => {
    const verdict = orderGate.verify(manual("open", true));

    if (!verdict.approved) expect(verdict.refusal.messageKey).not.toBe("orderGate.liveGridHoldsSide");
  });

  it("never holds a close or a cancel", () => {
    for (const kind of ["reduce", "cancel"] as const) {
      const verdict = orderGate.verify({ ...manual("open", false), kind });

      if (!verdict.approved) expect(verdict.refusal.messageKey).not.toBe("orderGate.liveGridHoldsSide");
    }
  });
});
