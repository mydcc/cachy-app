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
import { setTpSlWsUpdateHandler } from "./tpslNormalize";
import { accountState } from "../stores/account.svelte";

vi.mock("./logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

type WsInternals = {
  handleMessage: (message: unknown, type: "public" | "private") => void;
  isAuthenticated: boolean;
  isDestroyed: boolean;
  cleanup: (type: "public" | "private") => void;
  login: (apiKey: string, apiSecret: string) => void;
  wsPrivate: WebSocket | null;
  lanes: { private: { stop: () => void; lost: (byVenue?: boolean) => void } };
};

const internals = bitunixWs as unknown as WsInternals;

describe("BitunixWebSocketService private login replies (BUG-0356, BUG-0579)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    internals.cleanup("private");
  });

  afterEach(() => {
    internals.cleanup("private");
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("aborts autonomous reconnection and cleans up socket when login fails", () => {
    internals.wsPrivate = { close: vi.fn(), onclose: null } as unknown as WebSocket;
    const stop = vi.spyOn(internals.lanes.private, "stop");

    internals.handleMessage({ event: "login", code: 401, msg: "Invalid API key" }, "private");

    expect(internals.wsPrivate).toBeNull();
    expect(stop).toHaveBeenCalled();
  });

  it("subscribes to the private channels including balance on the observed op-login reply (BUG-0579)", () => {
    // Live reply observed 2026-12-13 on dev.cachy.app:
    // {op:"login", data:{nonce, result:true}} — no event/code/msg fields.
    const send = vi.fn();
    internals.wsPrivate = { send, close: vi.fn(), onclose: null } as unknown as WebSocket;

    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: true } }, "private");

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

    const stop = vi.spyOn(internals.lanes.private, "stop");

    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: false } }, "private");

    expect(send).not.toHaveBeenCalled();
    expect(internals.wsPrivate).toBeNull();
    expect(stop).toHaveBeenCalled();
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

  it("retries instead of dying when the op-login reply shape is unrecognized (swarm #1)", () => {
    internals.isDestroyed = false;
    const lost = vi.spyOn(internals.lanes.private, "lost");
    const stop = vi.spyOn(internals.lanes.private, "stop");
    const send = vi.fn();
    internals.wsPrivate = { send, close: vi.fn(), onclose: null } as unknown as WebSocket;

    // No result field at all (shape drift): fail closed on subscribing,
    // but do NOT leave the private stream dead for the session.
    internals.handleMessage({ op: "login", data: { nonce: "abc123" } }, "private");

    expect(send).not.toHaveBeenCalled();
    expect(internals.wsPrivate).toBeNull();
    expect(lost).toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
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

  it.each(["tpsl", "tp_sl"])("books a %s frame only after the login (BUG-1104)", (ch) => {
    const book = vi.fn();
    setTpSlWsUpdateHandler(book);
    onTestFinished(() => setTpSlWsUpdateHandler(null));
    const frame = { ch, data: { symbol: "BTCUSDT", orderId: "1" } };

    internals.handleMessage(frame, "private");
    internals.handleMessage(frame, "public");
    expect(book).not.toHaveBeenCalled();

    internals.wsPrivate = { send: vi.fn(), close: vi.fn(), onclose: null } as unknown as WebSocket;
    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: true } }, "private");
    internals.handleMessage(frame, "private");
    expect(book).toHaveBeenCalledTimes(1);
  });

  it.each(["balance", "wallet"])("books a %s frame only after the login (BUG-1104)", (ch) => {
    const book = vi.spyOn(accountState, "updateBalanceFromWs").mockImplementation(() => {});
    const frame = { ch, data: { coin: "USDT", available: "1" } };

    internals.handleMessage(frame, "private");
    internals.handleMessage(frame, "public");
    expect(book).not.toHaveBeenCalled();

    internals.wsPrivate = { send: vi.fn(), close: vi.fn(), onclose: null } as unknown as WebSocket;
    internals.handleMessage({ op: "login", data: { nonce: "abc123", result: true } }, "private");
    internals.handleMessage(frame, "private");
    expect(book).toHaveBeenCalledTimes(1);
  });
});
