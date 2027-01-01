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

/**
 * FEAT-0879 review #1 — a live grid's book must be read again whenever the
 * private stream was down: the order messages it carried in between are
 * gone. The stream says so when it is torn down and when it logs in again.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { bitunixWs, onPrivateStreamGap } from "./bitunixWs";
import { accountState } from "../stores/account.svelte";

vi.mock("./logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

type WsInternals = {
  handleMessage: (message: unknown, type: "public" | "private") => void;
  cleanup: (type: "public" | "private") => void;
  handlePrivateClose: (ws: WebSocket) => void;
  wsPrivate: WebSocket | null;
  lanes: { private: { lost: (byVenue?: boolean) => void } };
};

const internals = bitunixWs as unknown as WsInternals;

describe("the private stream names its gaps", () => {
  let unsubscribe: (() => void) | null = null;

  afterEach(() => {
    unsubscribe?.();
    unsubscribe = null;
    internals.cleanup("private");
    accountState.registerSyncCallback(null);
  });

  it("tells a listener when the private stream is torn down", () => {
    const gap = vi.fn();
    unsubscribe = onPrivateStreamGap(gap);
    internals.wsPrivate = { close: vi.fn() } as unknown as WebSocket;

    internals.cleanup("private");

    expect(gap).toHaveBeenCalledTimes(1);
    // FEAT-0967: no session had authenticated, so nothing was lost.
    expect(gap).toHaveBeenCalledWith("aborted");
  });

  it("names no gap when there was neither a socket nor a session", () => {
    const gap = vi.fn();
    unsubscribe = onPrivateStreamGap(gap);

    internals.cleanup("private");

    expect(gap).not.toHaveBeenCalled();
  });

  it("names a teardown of an authenticated stream as such", () => {
    const gap = vi.fn();
    unsubscribe = onPrivateStreamGap(gap);
    internals.handleMessage({ event: "login", code: 0, msg: "success" }, "private");
    gap.mockClear();

    internals.cleanup("private");

    expect(gap).toHaveBeenCalledWith("teardown");
  });

  it("names the close of an authenticated socket a teardown, not an abort", () => {
    const gap = vi.fn();
    unsubscribe = onPrivateStreamGap(gap);
    const socket = { close: vi.fn() } as unknown as WebSocket;
    internals.wsPrivate = socket;
    internals.handleMessage({ event: "login", code: 0, msg: "success" }, "private");
    gap.mockClear();

    const lost = vi.spyOn(internals.lanes.private, "lost");
    internals.handlePrivateClose(socket);

    // Reconnects at once, not only when the silence is noticed.
    expect(lost).toHaveBeenCalledWith(true);
    expect(gap).toHaveBeenCalledTimes(1);
    expect(gap).toHaveBeenCalledWith("teardown");
  });

  it("ignores the close of a socket that is no longer the private one", () => {
    const gap = vi.fn();
    unsubscribe = onPrivateStreamGap(gap);
    internals.wsPrivate = { close: vi.fn() } as unknown as WebSocket;

    internals.handlePrivateClose({} as WebSocket);

    expect(gap).not.toHaveBeenCalled();
  });

  it("tells a listener when the private stream logged in again", () => {
    const gap = vi.fn();
    unsubscribe = onPrivateStreamGap(gap);

    internals.handleMessage({ event: "login", code: 0, msg: "success" }, "private");

    expect(gap).toHaveBeenCalledWith("resume");
  });

  it("has the open orders read again after logging in (BUG-1035)", () => {
    const sync = vi.fn();
    accountState.registerSyncCallback(sync);

    internals.handleMessage({ event: "login", code: 0, msg: "success" }, "private");

    expect(sync.mock.calls).toEqual([["orders"]]);
  });

  it("tells nobody once the listener unsubscribed, and survives a throwing one", () => {
    const gap = vi.fn();
    const failing = onPrivateStreamGap(() => {
      throw new Error("listener broke");
    });
    onPrivateStreamGap(gap)();
    internals.wsPrivate = { close: vi.fn() } as unknown as WebSocket;

    expect(() => internals.cleanup("private")).not.toThrow();
    expect(gap).not.toHaveBeenCalled();
    failing();
  });
});
