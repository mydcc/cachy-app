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

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import { bitunixWs, onPrivateLoginRejected } from "./bitunixWs";
import { logger } from "./logger";

vi.mock("./logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

type WsInternals = {
  scheduleReconnect: (type: "public" | "private") => void;
  backoffDelayPrivate: number;
  MAX_BACKOFF_DELAY: number;
  reconnectTimerPrivate: ReturnType<typeof setTimeout> | null;
  isReconnectingPrivate: boolean;
  handleMessage: (message: unknown, type: "public" | "private") => void;
  isAuthenticated: boolean;
  isDestroyed: boolean;
  cleanup: (type: "public" | "private") => void;
  destroy: () => void;
  login: (apiKey: string, apiSecret: string) => void;
  wsPrivate: WebSocket | null;
};

const internals = bitunixWs as unknown as WsInternals;

describe("BitunixWebSocketService private reconnect backoff (BUG-0356)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // BUG-0789 adds ±20% jitter. Pin Math.random to its midpoint so the factor
    // is exactly 1.0 (0.8 + 0.5 × 0.4) and the timer advances below still
    // describe the backoff curve rather than a random draw.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    internals.cleanup("private");
    internals.backoffDelayPrivate = 1000;
    // Independent of whatever the previous test left behind.
    internals.reconnectAttemptsPrivate = 0;
    internals.isReconnectingPrivate = false;
  });

  afterEach(() => {
    internals.cleanup("private");
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("scales backoff delay exponentially up to MAX_BACKOFF_DELAY on consecutive failures", () => {
    expect(internals.backoffDelayPrivate).toBe(1000);

    // Reconnect attempt 1
    internals.scheduleReconnect("private");
    expect(internals.backoffDelayPrivate).toBe(1500);

    // Fast-forward timer to complete reconnect cycle
    vi.advanceTimersByTime(1000);
    expect(internals.isReconnectingPrivate).toBe(false);

    // Reconnect attempt 2
    internals.scheduleReconnect("private");
    expect(internals.backoffDelayPrivate).toBe(2250);

    vi.advanceTimersByTime(1500);

    // Reconnect attempt 3
    internals.scheduleReconnect("private");
    expect(internals.backoffDelayPrivate).toBe(3375);

    // Multiple attempts scale up and cap at MAX_BACKOFF_DELAY (30000ms)
    for (let i = 0; i < 15; i++) {
      vi.advanceTimersByTime(internals.backoffDelayPrivate);
      internals.scheduleReconnect("private");
    }
    expect(internals.backoffDelayPrivate).toBe(internals.MAX_BACKOFF_DELAY);
  });

  it("jitters the reconnect delay without changing the backoff curve (BUG-0789)", () => {
    // Lowest draw: factor 0.8, so a 1000 ms delay fires at 800 ms. Without the
    // jitter the timer sits at 1000 and the 800 ms assertion fails.
    vi.spyOn(Math, "random").mockReturnValue(0);
    internals.backoffDelayPrivate = 1000;

    internals.scheduleReconnect("private");

    // The curve is untouched: only the scheduled wait is jittered.
    expect(internals.backoffDelayPrivate).toBe(1500);

    vi.advanceTimersByTime(799);
    expect(internals.isReconnectingPrivate).toBe(true);
    vi.advanceTimersByTime(1);
    expect(internals.isReconnectingPrivate).toBe(false);
  });

  it("resets backoffDelayPrivate to 1000ms upon successful login", () => {
    internals.backoffDelayPrivate = 22500;

    internals.handleMessage({ event: "login", code: 0, msg: "success" }, "private");

    expect(internals.backoffDelayPrivate).toBe(1000);
  });

  it("clears reconnectTimerPrivate and resets backoff on destroy()", () => {
    internals.scheduleReconnect("private");
    expect(internals.reconnectTimerPrivate).not.toBeNull();

    internals.destroy();

    expect(internals.reconnectTimerPrivate).toBeNull();
    expect(internals.backoffDelayPrivate).toBe(1000);
  });

  it("aborts autonomous reconnection and cleans up socket when login fails", () => {
    internals.wsPrivate = { close: vi.fn(), onclose: null } as unknown as WebSocket;

    internals.handleMessage({ event: "login", code: 401, msg: "Invalid API key" }, "private");

    expect(internals.wsPrivate).toBeNull();
    expect(internals.reconnectTimerPrivate).toBeNull();
  });

  it("subscribes to the private channels including balance on the observed op-login reply (BUG-0579)", () => {
    // Live reply observed 2026-12-13 on dev.cachy.app:
    // {op:"login", data:{nonce, result:true}} — no event/code/msg fields.
    internals.backoffDelayPrivate = 22500;
    const send = vi.fn();
    internals.wsPrivate = { send, close: vi.fn(), onclose: null } as unknown as WebSocket;

    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: true } }, "private");

    expect(internals.backoffDelayPrivate).toBe(1000);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(send.mock.calls[0][0] as string);
    expect(payload.op).toBe("subscribe");
    const channels = payload.args.map((a: { ch: string }) => a.ch);
    expect(channels).toEqual(expect.arrayContaining(["position", "order", "balance", "tpsl"]));
    expect(channels).not.toContain("wallet");
    expect(channels).not.toContain("tp_sl");
  });

  it("does not subscribe and cleans up when the op-login reply reports result:false (BUG-0579)", () => {
    const send = vi.fn();
    internals.wsPrivate = { send, close: vi.fn(), onclose: null } as unknown as WebSocket;

    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: false } }, "private");

    expect(send).not.toHaveBeenCalled();
    expect(internals.wsPrivate).toBeNull();
    expect(internals.reconnectTimerPrivate).toBeNull();
  });

  it("tells its listeners which key the venue rejected, and only then (BUG-1020)", () => {
    const rejected = vi.fn();
    const stop = onPrivateLoginRejected(rejected);
    onTestFinished(stop);
    const socket = () => ({ send: vi.fn(), close: vi.fn(), onclose: null, readyState: 1 }) as unknown as WebSocket;
    const reply = (data: Record<string, unknown>) => {
      internals.isDestroyed = false;
      internals.wsPrivate = socket();
      internals.login("the-key", "the-secret");
      internals.handleMessage({ op: "login", data }, "private");
    };

    reply({ nonce: "abc123", result: true });
    reply({ nonce: "abc123" });
    expect(rejected).not.toHaveBeenCalled();

    // Live reply to an unknown key, observed 2026-12-27.
    reply({ nonce: "abc123", result: false, msg: "invalid params，Authorize: Token invalid" });
    expect(rejected.mock.calls).toEqual([["the-key"]]);
    expect((bitunixWs as unknown as { loginApiKey: string }).loginApiKey).toBe("");

    stop();
    reply({ nonce: "abc123", result: false });
    expect(rejected).toHaveBeenCalledTimes(1);
  });

  it("retries under backoff instead of dying when the op-login reply shape is unrecognized (swarm #1)", () => {
    // The destroy() test above leaves the singleton flagged destroyed;
    // scheduleReconnect() rightly refuses while destroyed.
    internals.isDestroyed = false;
    const send = vi.fn();
    internals.wsPrivate = { send, close: vi.fn(), onclose: null } as unknown as WebSocket;

    // No result field at all (shape drift): fail closed on subscribing,
    // but do NOT leave the private stream dead for the session.
    internals.handleMessage({ op: "login", data: { nonce: "abc123" } }, "private");

    expect(send).not.toHaveBeenCalled();
    expect(internals.wsPrivate).toBeNull();
    expect(internals.reconnectTimerPrivate).not.toBeNull();
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      "network",
      expect.stringContaining("not recognized"),
    );
  });

  it("does not authenticate on a login reply arriving on the public socket (swarm #4)", () => {
    const send = vi.fn();
    internals.wsPrivate = { send, close: vi.fn(), onclose: null } as unknown as WebSocket;
    internals.isAuthenticated = false;

    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: true } }, "public");

    expect(internals.isAuthenticated).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("subscribes only once when the login ack repeats on the same connection (swarm #5)", () => {
    const send = vi.fn();
    internals.wsPrivate = { send, close: vi.fn(), onclose: null } as unknown as WebSocket;
    internals.cleanup("private");
    internals.wsPrivate = { send, close: vi.fn(), onclose: null } as unknown as WebSocket;

    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: true } }, "private");
    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: true } }, "private");

    expect(send).toHaveBeenCalledTimes(1);
  });
});
