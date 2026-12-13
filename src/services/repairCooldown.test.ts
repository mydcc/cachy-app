// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  REPAIR_COOLDOWN_KEY,
  REPAIR_COOLDOWN_MS,
  beginCooldownBatch,
  clearAllRepairCooldowns,
  flushCooldownBatch,
  getRepairCooldownEntry,
  isOnRepairCooldown,
  markRepairCooldown,
} from "./repairCooldown";

describe("FEAT-0957 — repairCooldown cache, legacy migration, future-ts bounds, and batching", () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllRepairCooldowns();
    vi.restoreAllMocks();
  });

  it("migrates legacy numeric timestamps to { ts, reason: 'no-klines' }", () => {
    const now = 1_700_000_000_000;
    localStorage.setItem(
      REPAIR_COOLDOWN_KEY,
      JSON.stringify({ "atr:legacy-1": now - 1000 }),
    );
    expect(getRepairCooldownEntry("atr", "legacy-1", now)).toEqual({
      ts: now - 1000,
      reason: "no-klines",
    });
  });

  it("expires entries older than 24h and rejects future-dated timestamps beyond skew", () => {
    const now = 1_700_000_000_000;
    localStorage.setItem(
      REPAIR_COOLDOWN_KEY,
      JSON.stringify({
        "atr:expired": { ts: now - REPAIR_COOLDOWN_MS - 1, reason: "api-error" },
        "mfe:future": { ts: now + 5 * 60_000, reason: "no-klines" },
        "atr:valid": { ts: now - 5000, reason: "truncated-window" },
      }),
    );

    expect(isOnRepairCooldown("atr", "expired", now)).toBe(false);
    expect(isOnRepairCooldown("mfe", "future", now)).toBe(false);
    expect(getRepairCooldownEntry("atr", "valid", now)).toEqual({
      ts: now - 5000,
      reason: "truncated-window",
    });
  });

  it("tolerates corrupt or non-object JSON payloads in localStorage", () => {
    localStorage.setItem(REPAIR_COOLDOWN_KEY, "[1, 2, 3]");
    expect(getRepairCooldownEntry("atr", "x")).toBeNull();

    localStorage.setItem(REPAIR_COOLDOWN_KEY, "{not-valid-json");
    expect(getRepairCooldownEntry("atr", "x")).toBeNull();
  });

  it("batches multiple cooldown marks into a single localStorage write on flush", () => {
    const setItemSpy = vi.spyOn(localStorage, "setItem");
    setItemSpy.mockClear();
    const now = 1_700_000_000_000;

    beginCooldownBatch();
    markRepairCooldown("atr", "b-1", "no-klines", now);
    markRepairCooldown("atr", "b-2", "api-error", now);
    markRepairCooldown("mfe", "b-3", "truncated-window", now);
    expect(setItemSpy).not.toHaveBeenCalled();

    flushCooldownBatch(now);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(getRepairCooldownEntry("atr", "b-2", now)?.reason).toBe("api-error");
  });
});
