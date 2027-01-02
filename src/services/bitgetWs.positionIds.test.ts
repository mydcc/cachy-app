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
 * BUG-1108 — Bitget's REST rows carry no positionId, so a push has to find the
 * row it belongs to by pair and side.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { BitgetWebSocketService } from "./bitgetWs";
import { accountState } from "../stores/account.svelte";

const rest = (side: string, size: string) => ({
  symbol: "BTCUSDT",
  side,
  size,
  entryPrice: "100",
});
const pushed = (posSide: string, size: string) => ({
  symbol: "BTCUSDT",
  posSide,
  size,
});
const rows = () =>
  accountState.positions.map((p) => `${p.side}:${p.size.toString()}`).sort();

let service: BitgetWebSocketService;
const sync = vi.fn();

function snapshot(...data: object[]) {
  (service as unknown as { handleMessage(m: unknown): void }).handleMessage({
    action: "snapshot",
    arg: { instType: "UTA", topic: "position" },
    data,
  });
}

beforeEach(() => {
  accountState.reset();
  sync.mockClear();
  accountState.registerSyncCallback(sync);
  service = new BitgetWebSocketService({
    url: "wss://ws.bitget.com/v3/ws/private",
    isPrivate: true,
  });
  // BUG-1104: account frames count only after the venue confirms the login.
  (service as unknown as { handleMessage(m: unknown): void }).handleMessage({
    event: "login",
    code: 0,
  });
  sync.mockClear();
});

afterEach(() => {
  accountState.registerSyncCallback(null);
  service.destroy();
});

describe("Bitget position pushes after a REST read", () => {
  it("updates the row instead of adding a second one", () => {
    accountState.hydratePositions([rest("LONG", "2")], "live");

    snapshot(pushed("long", "3"));

    expect(rows()).toEqual(["long:3"]);
  });

  it("keeps the long and the short side of one pair apart", () => {
    accountState.hydratePositions([rest("LONG", "2"), rest("SHORT", "5")], "live");

    snapshot(pushed("long", "3"), pushed("short", "4"));

    expect(rows()).toEqual(["long:3", "short:4"]);
  });

  it("removes the row a zero size names", () => {
    accountState.hydratePositions([rest("LONG", "2")], "live");

    snapshot(pushed("long", "0"));

    expect(rows()).toEqual([]);
  });

  it("asks for a read, once, when a snapshot no longer lists a position", () => {
    accountState.hydratePositions([rest("LONG", "2"), rest("SHORT", "5")], "live");

    snapshot(pushed("short", "5"));
    snapshot(pushed("short", "5"));

    expect(sync).toHaveBeenCalledTimes(1);
    // The read decides; absence alone removes nothing.
    expect(rows()).toEqual(["long:2", "short:5"]);
  });

  it("asks for a read when a snapshot lists no position at all", () => {
    accountState.hydratePositions([rest("LONG", "2")], "live");

    snapshot();

    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing while every position is listed", () => {
    accountState.hydratePositions([rest("LONG", "2")], "live");

    snapshot(pushed("long", "2"));

    expect(sync).not.toHaveBeenCalled();
  });

  it("books nothing from a push that names no side, and asks for a read", () => {
    accountState.hydratePositions([rest("LONG", "2")], "live");

    snapshot({ symbol: "BTCUSDT", size: "9" });

    expect(rows()).toEqual(["long:2"]);
    expect(sync).toHaveBeenCalled();
  });

  it("asks for a read when an update closes a position without naming its side", () => {
    accountState.hydratePositions([rest("LONG", "2")], "live");

    (service as unknown as { handleMessage(m: unknown): void }).handleMessage({
      action: "update",
      arg: { instType: "UTA", topic: "position" },
      data: [{ symbol: "BTCUSDT", size: "0" }],
    });

    expect(rows()).toEqual(["long:2"]);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("asks again when the position stays unlisted, but not at once", () => {
    vi.useFakeTimers();
    try {
      accountState.hydratePositions([rest("LONG", "2")], "live");

      snapshot();
      vi.advanceTimersByTime(4_000);
      snapshot();
      expect(sync).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      snapshot();
      expect(sync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for nothing while the paper book is shown", () => {
    accountState.hydratePositions([rest("LONG", "2")], "paper");

    snapshot();

    expect(sync).not.toHaveBeenCalled();
  });

  it("removes the row an ended position names, even without a size", () => {
    accountState.hydratePositions([rest("LONG", "2")], "live");

    (service as unknown as { handleMessage(m: unknown): void }).handleMessage({
      action: "update",
      arg: { instType: "UTA", topic: "position" },
      data: [{ symbol: "BTCUSDT", posSide: "long", positionStatus: "ended" }],
    });

    expect(rows()).toEqual([]);
  });

  it("gives two rows of the same pair and side distinct ids", () => {
    accountState.hydratePositions([rest("LONG", "2"), rest("LONG", "1")], "live");

    expect(new Set(accountState.positions.map((p) => p.positionId)).size).toBe(2);
  });
});
