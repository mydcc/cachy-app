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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

const { appFetch } = vi.hoisted(() => ({ appFetch: vi.fn() }));
vi.mock("../../lib/appAuth", () => ({ appFetch }));
vi.mock("../../stores/settings/accounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/settings/accounts")>()),
  keysForActiveAccount: () => ({ key: "test-key", secret: "test-secret" }),
}));

import PositionHistoryList from "./PositionHistoryList.svelte";

const closed = {
  positionId: "POS-1",
  symbol: "BTCUSDT",
  side: "LONG",
  maxQty: "0.1",
  entryPrice: "50000",
  closePrice: "51000",
  leverage: 10,
  fee: "0.5",
  funding: "n/a",
  realizedPNL: "99.3",
  ctime: 1_700_000_000_000,
  mtime: 1_700_000_100_000,
};
const stop = { id: "TS-1", positionId: "POS-1", slPrice: "49000", status: "SYSTEM_CANCELED", ctime: 1_700_000_010_000 };

describe("BUG-1046 — closed positions in the History tab", () => {
  let mounted: ReturnType<typeof mount> | null = null;
  const find = (id: string) => document.querySelector(`[data-testid="${id}"]`);

  beforeEach(() => {
    appFetch.mockImplementation(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { endTime?: number };
      const data = url === "/api/sync/orders" ? (body.endTime && body.endTime > stop.ctime ? [stop] : []) : [closed];
      return { ok: true, json: async () => ({ data, nextEndTime: data.length ? stop.ctime : null }) };
    });
  });

  afterEach(() => {
    if (mounted) unmount(mounted);
    mounted = null;
    document.body.innerHTML = "";
    appFetch.mockReset();
  });

  const show = async () => {
    mounted = mount(PositionHistoryList, { target: document.body });
    await vi.waitFor(() => expect(find("position-history-row")).not.toBeNull());
  };

  it("shows the net result and leaves an unread funding and price result blank", async () => {
    await show();
    expect(find("position-history-net")!.textContent).toMatch(/\+99[.,]3/);
    (find("position-history-row") as HTMLButtonElement).click();
    flushSync();
    expect(find("position-history-funding")!.textContent).toBe("—");
    expect(find("position-history-price-pnl")!.textContent).toBe("—");
    expect(find("position-history-fee")!.textContent).toMatch(/-0[.,]5/);
  });

  it("opens the lifecycle on a click, keeps it open and closes it on the next", async () => {
    await show();
    const row = find("position-history-row") as HTMLButtonElement;
    expect(find("position-history-lifecycle")).toBeNull();
    row.click();
    flushSync();
    await vi.waitFor(() => expect(find("position-history-stop")).not.toBeNull());
    find("position-history-panel")!.dispatchEvent(new Event("pointerleave"));
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    row.blur();
    flushSync();
    expect(find("position-history-stop")!.textContent).toMatch(/49[.,]?000/);
    expect(find("position-history-stops-incomplete")).toBeNull();
    row.click();
    flushSync();
    expect(find("position-history-lifecycle")).toBeNull();
  });

  it("closes the lifecycle on a refresh instead of leaving it without its TP/SL rows", async () => {
    await show();
    (find("position-history-row") as HTMLButtonElement).click();
    flushSync();
    await vi.waitFor(() => expect(find("position-history-stop")).not.toBeNull());
    (find("position-history-refresh") as HTMLButtonElement).click();
    flushSync();
    expect(find("position-history-lifecycle")).toBeNull();
  });

  it("shows a fee below four decimals as what it is, not as 0", async () => {
    appFetch.mockImplementation(async () => ({ ok: true, json: async () => ({ data: [{ ...closed, fee: "0.00004" }] }) }));
    await show();
    (find("position-history-row") as HTMLButtonElement).click();
    flushSync();
    expect(find("position-history-fee")!.textContent).toMatch(/-0[.,]00004/);
  });

  it("says that the list could not be read instead of showing an empty one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    appFetch.mockImplementation(async () => ({ ok: false, json: async () => ({ error: "apiErrors.generic" }) }));
    mounted = mount(PositionHistoryList, { target: document.body });
    await vi.waitFor(() => expect(find("position-history-failed")).not.toBeNull());
    expect(find("position-history-row")).toBeNull();
  });
});
