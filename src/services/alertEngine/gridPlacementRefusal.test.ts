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

/** BUG-1034 — what a failed placement leaves behind for the trader to read. */

import { describe, expect, it } from "vitest";

import { OrderRefusedError } from "../orderGate";
import { PaperExchangeError } from "../paperExchange";
import { BitunixApiError } from "../trade/tradeErrors";
import { placementRefusalOf, readPlacementRefusal, ruleRefusalOf } from "./gridPlacementRefusal";

describe("placementRefusalOf", () => {
  it("keeps the gate's refusal with its field and values", () => {
    const refusal = {
      field: "maxPositionSize",
      reason: "riskLimit" as const,
      messageKey: "orderGate.riskLimit",
      values: { field: "maxPositionSize", limit: "100", actual: "250" },
    };
    expect(placementRefusalOf(new OrderRefusedError(refusal))).toEqual({
      reason: "orderGate.riskLimit",
      field: "maxPositionSize",
      values: { field: "maxPositionSize", limit: "100", actual: "250" },
    });
  });

  it("keeps the values of a paper refusal", () => {
    const e = new PaperExchangeError("X", "orderGate.stepSize", { actual: "1", step: "2" });
    expect(placementRefusalOf(e)).toEqual({
      reason: "orderGate.stepSize",
      values: { actual: "1", step: "2" },
    });
  });

  it.each(["reconcile-pending", "live-not-ready:limit-unset:maxLeverage", "apiErrors.invalidAmount"])(
    "keeps the code %s",
    (code) => {
      expect(placementRefusalOf(new Error(code))).toEqual({ reason: code });
    },
  );

  it("quotes the venue, on one line and capped", () => {
    const e = new BitunixApiError(20003, "apiErrors.generic", `Insufficient\n balance ${"x ".repeat(200)}`);
    const { reason, detail } = placementRefusalOf(e);
    expect(reason).toBe("order-unconfirmed");
    expect(detail).toMatch(/^Insufficient balance x x/);
    expect(detail!.length).toBeLessThanOrEqual(200);
  });

  it("names the venue's code when it sent no text", () => {
    expect(placementRefusalOf(new BitunixApiError(20003, "apiErrors.generic"))).toEqual({
      reason: "order-unconfirmed",
      detail: "API Error (20003)",
    });
  });

  it("quotes a venue text that looks like one of our codes", () => {
    expect(placementRefusalOf(new BitunixApiError(1, "apiErrors.generic", "reconcile-pending"))).toEqual({
      reason: "order-unconfirmed",
      detail: "reconcile-pending",
    });
  });

  it("does not pass a placeholder on as the reason", () => {
    expect(placementRefusalOf(new BitunixApiError(-1, "apiErrors.generic"))).toEqual({ reason: "order-unconfirmed" });
  });

  it.each([
    "Invalid API key Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lz was rejected",
    "Invalid api key 89b8d0f6-1234-4abc-9def-0123456789ab for account",
  ])("does not quote a venue text that may name a key: %s", (text) => {
    expect(placementRefusalOf(new BitunixApiError(1, "apiErrors.generic", text))).toEqual({
      reason: "order-unconfirmed",
    });
  });

  it("answers for an error it cannot read, as the pass goes on after it", () => {
    const e = Object.defineProperty(new Error("x"), "refusal", {
      get: () => {
        throw new Error("unreadable");
      },
    });
    expect(placementRefusalOf(e)).toEqual({ reason: "order-unconfirmed" });
  });

  it("never keeps a secret an error carries", () => {
    const secret = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    expect(JSON.stringify(placementRefusalOf(new Error(`apiKey=${secret} was rejected`)))).not.toContain(secret);
  });

  it("quotes venue text up to 23 joined characters and no token from 24", () => {
    const quoted = (token: string) => placementRefusalOf(new Error(`rejected ${token} now`)).detail;
    expect(quoted("a".repeat(23))).toContain("a".repeat(23));
    expect(quoted("a".repeat(24))).toBeUndefined();
  });

  it("names the field of the rule whose sentence is shown, the first", () => {
    const translationKey = "rules.refusal.invalidDecimal";
    expect(ruleRefusalOf({ translationKey, refusals: [{ field: "range.lower" }, { field: "range.upper" }] })).toEqual({
      reason: translationKey,
      refusal: { reason: translationKey, values: { field: "range.lower" } },
    });
  });

  it.each([undefined, "", new Error("")])("still says that something failed for %s", (e) => {
    expect(placementRefusalOf(e).reason.length).toBeGreaterThan(0);
  });
});

describe("readPlacementRefusal", () => {
  it("reads back what was stored", () => {
    const stored = { reason: "orderGate.riskLimit", field: "x", values: { limit: "1" }, detail: "d" };
    expect(readPlacementRefusal(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });

  it.each([null, "x", [], {}, { reason: "" }, { reason: 5 }])("drops %j", (raw) => {
    expect(readPlacementRefusal(raw)).toBeUndefined();
  });

  it("drops the parts that are not text", () => {
    expect(readPlacementRefusal({ reason: "r", field: 1, values: { a: 1, b: "2" }, detail: {} })).toEqual({
      reason: "r",
      values: { b: "2" },
    });
  });
});
