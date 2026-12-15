/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, it, expect } from "vitest";
import { parseMessage } from "./messageParser";

const context = { shouldThrottle: () => false };

describe("parseMessage login reply wire frame (BUG-0579)", () => {
  it("passes the literal venue login reply through as validated", () => {
    // Observed live 2026-12-13: {"op":"login","data":{"nonce":…,"result":true}}
    // handleMessage keys authentication on exactly this shape surviving
    // parseMessage — pin it so a schema tightening cannot silently re-kill it.
    const outcome = parseMessage(
      JSON.parse('{"op":"login","data":{"nonce":"abc123","result":true}}'),
      context,
    );

    expect(outcome.type).toBe("validated");
    if (outcome.type === "validated") {
      expect(outcome.message.op).toBe("login");
      expect(outcome.message.data).toMatchObject({ result: true });
    }
  });
});

describe("parseMessage prototype-key guard (BUG-0725)", () => {
  it("rejects a fast-path ticker carrying __proto__ before dispatch", () => {
    const message = JSON.parse(
      '{"ch":"ticker","symbol":"BTCUSDT","data":{"lastPrice":"1","__proto__":{"polluted":true}}}',
    );

    expect(parseMessage(message, context)).toMatchObject({
      type: "ignore",
      reason: "unsafe_json",
    });
  });

  it("still takes the fast path for a clean ticker", () => {
    const message = {
      ch: "ticker",
      symbol: "BTCUSDT",
      data: {
        lastPrice: "1",
        high: "2",
        low: "0.5",
        volume: "10",
        quoteVolume: "20",
      },
    };

    expect(parseMessage(message, context).type).toBe("fast_ticker");
  });
});
