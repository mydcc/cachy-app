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
 * BUG-0598, private half: the authenticated V2 socket.
 *
 * The public half (`bitgetWs.v2.test.ts`) is verifiable without credentials;
 * this half is not — no test here touches the venue. What these cases pin is
 * everything up to the wire: the endpoint, the login frame the service sends
 * on open, the channels it asks for after a login success, and the two traps
 * a private socket has to avoid (the `default` selector must never pass
 * through symbol normalization, and a keyless instance must refuse rather
 * than retry-loop a login endpoint).
 *
 * The login frame shape and the `0` success code are settled facts, not
 * guesses: BUG-0581 verified both against the venue (`14_uta_v3.md`), and the
 * sign input (`timestamp + "GET" + "/user/verify"`) is unchanged from V1.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { BitgetWebSocketService } from "./bitgetWs";
import { normalizeBitgetOrderStatus } from "../utils/exchange/bitgetOrderStatus";
import { accountState } from "../stores/account.svelte";
import { marketState } from "../stores/market.svelte";
import { settingsState } from "../stores/settings.svelte";
import { connectionManager } from "./connectionManager";
import { logger } from "./logger";

const V3_PRIVATE_URL = "wss://ws.bitget.com/v3/ws/private";
const V2_PUBLIC_URL = "wss://ws.bitget.com/v2/ws/public";

class MockWebSocket {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = 1; // OPEN
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  sent: string[] = [];
  close = vi.fn();
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  send = vi.fn((data: string) => { this.sent.push(data); });

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  frames(): Array<{ op?: string, args?: Array<Record<string, unknown>> }> {
    // The keepalive is a bare word, not a JSON frame.
    return this.sent.filter((raw) => raw !== "ping").map((raw) => JSON.parse(raw));
  }
}

global.WebSocket = MockWebSocket as unknown as typeof WebSocket;

type WsInternals = {
  ws: WebSocket | null;
  isAuthenticated: boolean;
  connect(force?: boolean): void;
  handleMessage(message: Record<string, unknown>): void;
  getBitgetChannel(internalChannel: string): string | null;
};

let service: BitgetWebSocketService;
let internals: WsInternals;

function withCredentials() {
  settingsState.apiProvider = "bitget";
  settingsState.entitlement.capabilities.marketData = true;
  settingsState.accounts = [{
    id: "acct-1",
    name: "Bitget",
    exchange: "bitget",
    keys: { key: "k", secret: "s", passphrase: "p" },
  }];
  settingsState.activeAccountId = "acct-1";
}

function openPrivateSocket(): MockWebSocket {
  service = new BitgetWebSocketService({ url: V3_PRIVATE_URL, isPrivate: true });
  internals = service as unknown as WsInternals;
  internals.connect();
  const opened = MockWebSocket.instances[MockWebSocket.instances.length - 1];
  opened.onopen?.();
  return opened;
}

beforeEach(() => {
  accountState.reset();
  marketState.connectionStatus = "disconnected";
  MockWebSocket.instances = [];
});

afterEach(() => {
  service?.destroy();
  vi.restoreAllMocks();
});

describe("Bitget private WebSocket (BUG-0598)", () => {
  describe("endpoint and login", () => {
    it("opens the private endpoint, not the public one", () => {
      withCredentials();

      openPrivateSocket();

      expect(MockWebSocket.instances).toHaveLength(1);
      expect(MockWebSocket.instances[0].url).toBe(V3_PRIVATE_URL);
    });

    it("sends a login frame on open with the venue's sign input", () => {
      withCredentials();

      const opened = openPrivateSocket();
      const login = opened.frames().find((f) => f.op === "login");

      expect(login).toBeDefined();
      expect(login?.args?.[0]).toMatchObject({
        apiKey: "k",
        passphrase: "p",
        timestamp: expect.any(String),
      });
      expect(typeof login?.args?.[0]?.sign).toBe("string");
    });

    type Keys = { key: string; secret: string; passphrase?: string };

    function useKeys(keys: Keys) {
      settingsState.accounts = [{ id: "acct-1", name: "Bitget", exchange: "bitget", keys }];
    }

    function lastSocket(): MockWebSocket {
      return MockWebSocket.instances[MockWebSocket.instances.length - 1];
    }

    function startHandshake(keys: Keys = { key: "k", secret: "s", passphrase: "p" }): MockWebSocket {
      withCredentials();
      useKeys(keys);
      service = new BitgetWebSocketService({ url: V3_PRIVATE_URL, isPrivate: true });
      internals = service as unknown as WsInternals;
      internals.connect();
      const socket = lastSocket();
      socket.readyState = MockWebSocket.CONNECTING;
      return socket;
    }

    function open(socket: MockWebSocket) {
      socket.readyState = MockWebSocket.OPEN;
      socket.onopen?.();
    }

    function logins(socket: MockWebSocket) {
      return socket.frames().filter((f) => f.op === "login").map((f) => f.args?.[0]);
    }

    const changes: Array<[string, Keys]> = [
      ["account", { key: "k2", secret: "s2", passphrase: "p2" }],
      ["secret", { key: "k", secret: "s2", passphrase: "p" }],
      ["passphrase", { key: "k", secret: "s", passphrase: "p2" }],
    ];

    it("still logs in when connect() is called again during the handshake (BUG-1105)", () => {
      const socket = startHandshake();
      internals.connect();
      open(socket);

      expect(logins(socket)).toHaveLength(1);
      expect(MockWebSocket.instances).toHaveLength(1);
      // The secret is gone once the frame is on the wire.
      expect((service as unknown as { pendingKeys: unknown }).pendingKeys).toBeNull();
    });

    it.each(changes)("reconnects at once when connect() sees another %s mid-handshake", (_what, keys) => {
      const stale = startHandshake();
      useKeys(keys);
      internals.connect();

      expect(stale.close).toHaveBeenCalled();
      expect(MockWebSocket.instances).toHaveLength(2);
      open(stale);
      open(lastSocket());
      expect(logins(stale)).toHaveLength(0);
      expect(logins(lastSocket())).toMatchObject([{ apiKey: keys.key, passphrase: keys.passphrase }]);
    });

    it.each(changes)("sends no login with an outdated %s when the socket opens", (_what, keys) => {
      const stale = startHandshake();
      const warn = vi.spyOn(logger, "warn");
      useKeys(keys);
      open(stale);

      expect(logins(stale)).toHaveLength(0);
      expect(stale.close).toHaveBeenCalled();
      expect(MockWebSocket.instances).toHaveLength(2);
      open(lastSocket());
      expect(logins(lastSocket())).toMatchObject([{ apiKey: keys.key, passphrase: keys.passphrase }]);
      expect(warn).toHaveBeenCalledWith("network", expect.stringContaining("credentials changed"));
    });

    it("takes a missing and an empty passphrase for the same", () => {
      const socket = startHandshake({ key: "k", secret: "s", passphrase: "" });
      useKeys({ key: "k", secret: "s" });
      internals.connect();
      open(socket);

      expect(MockWebSocket.instances).toHaveLength(1);
      expect(logins(socket)).toHaveLength(1);
    });

    it("refuses to connect without credentials instead of retry-looping", () => {
      settingsState.apiProvider = "bitget";
      settingsState.entitlement.capabilities.marketData = true;
      settingsState.accounts = [];
      settingsState.activeAccountId = undefined;
      service = new BitgetWebSocketService({ url: V3_PRIVATE_URL, isPrivate: true });
      internals = service as unknown as WsInternals;

      internals.connect();

      // No socket exists, so there is nothing to reconnect — and crucially no
      // timer driving another attempt. A keyless retry loop would hammer the
      // login endpoint while the trader has simply not entered keys yet.
      expect(MockWebSocket.instances).toHaveLength(0);
    });

    it("refuses a non-wss private endpoint before reading credentials", () => {
      withCredentials();
      service = new BitgetWebSocketService({
        url: "ws://insecure.example/ws",
        isPrivate: true,
      });
      internals = service as unknown as WsInternals;

      internals.connect();

      // TLS is the only protection for the login frame, which carries the API
      // key, passphrase and an HMAC.
      expect(MockWebSocket.instances).toHaveLength(0);
    });

    it("keeps the default instance on the public endpoint", () => {
      withCredentials();

      const pub = new BitgetWebSocketService();
      (pub as unknown as WsInternals).connect();

      expect(MockWebSocket.instances).toHaveLength(1);
      expect(MockWebSocket.instances[0].url).toBe(V2_PUBLIC_URL);
      pub.destroy();
    });
  });

  describe("private channels", () => {
    it("accepts the private channels the public socket refuses", () => {
      withCredentials();
      openPrivateSocket();

      for (const channel of ["orders", "positions"]) {
        expect(internals.getBitgetChannel(channel)).toBe(channel);
      }
    });

    it("subscribes both private channels after a login success", () => {
      withCredentials();
      const opened = openPrivateSocket();

      // BUG-0581: the venue answers the login with the number 0.
      internals.handleMessage({ event: "login", code: 0 });

      const subscribes = opened.frames().filter((f) => f.op === "subscribe");
      const topics = subscribes.map((f) => f.args?.[0]?.topic).sort();
      // `account` is not subscribed: its documented payload is keyed by `coin`
      // and carries fields no store reads, so it would be a second silent
      // stream. See PRIVATE_CHANNELS.
      expect(topics).toEqual(["order", "position"]);
      for (const sub of subscribes) {
        // BUG-1019: the UTA socket documents instType "UTA" plus a topic and
        // no per-symbol selector at all.
        expect(sub.args?.[0]?.instType).toBe("UTA");
        expect(sub.args?.[0]?.instId).toBeUndefined();
        expect(sub.args?.[0]?.channel).toBeUndefined();
      }
    });

    it("subscribes the account-wide UTA topic without any symbol selector", () => {
      withCredentials();
      const opened = openPrivateSocket();

      // Pre-login the subscribe is ledger-only; the login handler replays it.
      service.subscribe("whatever-the-caller-passed", "orders");
      expect(service.subscriptions.has("orders:default")).toBe(true);

      internals.handleMessage({ event: "login", code: 0 });

      const frame = opened
        .frames()
        .find((f) => f.op === "subscribe" && f.args?.[0]?.topic === "order");

      // The V3 topic is account-wide: there is no instId selector to send, so
      // nothing the caller passed can leak into the wire frame.
      expect(frame?.args?.[0]).toEqual({ instType: "UTA", topic: "order" });
    });

    it("keeps an independent subscription ledger per socket", () => {
      withCredentials();
      openPrivateSocket();
      const pub = new BitgetWebSocketService();

      service.subscribe("default", "orders");
      (pub as unknown as { subscribe(s: string, c: string): void }).subscribe("BTCUSDT", "ticker");

      expect(service.subscriptions.get("orders:default")).toBe(1);
      expect(pub.subscriptions.get("orders:default")).toBeUndefined();
      expect(pub.subscriptions.get("ticker:BTCUSDT")).toBe(1);
      pub.destroy();
    });

    it("still refuses private channels on the public instance", () => {
      withCredentials();
      const pub = new BitgetWebSocketService();
      const pubInternals = pub as unknown as WsInternals;

      expect(pubInternals.getBitgetChannel("orders")).toBeNull();
      pub.destroy();
    });

    it("does not retain key material after the login frame", () => {
      withCredentials();
      openPrivateSocket();
      type WithKeys = WsInternals & { pendingKeys: unknown };

      // Single use: the frame is on the wire, so the secret must not sit on a
      // live singleton for the socket's lifetime.
      expect((internals as WithKeys).pendingKeys).toBeNull();

      service.destroy();

      // Defensive: teardown must leave nothing behind even if a future change
      // reintroduces retention.
      expect((internals as WithKeys).pendingKeys).toBeNull();
    });
  });

  describe("reconnect and status isolation", () => {
    it("re-authenticates with the current key and replays the ledger once", async () => {
      withCredentials();
      // Before the socket opens, so its supervisor runs on the fake clock.
      vi.useFakeTimers();
      openPrivateSocket();
      internals.handleMessage({ event: "login", code: 0 });
      expect(service.subscriptions.get("orders:default")).toBe(1);

      // Rotate the key while the socket is live: the reconnect must log in
      // with the current credentials, not the ones the dead socket used.
      settingsState.accounts = [{
        id: "acct-1",
        name: "Bitget",
        exchange: "bitget",
        keys: { key: "k2", secret: "s2", passphrase: "p2" },
      }];

      try {
        // A venue-initiated close leaves the socket CLOSED; without this the
        // reconnect's "already open" guard would return early and the test
        // would pass because nothing happened.
        MockWebSocket.instances[0].readyState = MockWebSocket.CLOSED;
        MockWebSocket.instances[0].onclose?.();
        // The dead socket must not keep claiming an authenticated state.
        expect(internals.isAuthenticated).toBe(false);
        await vi.advanceTimersByTimeAsync(2000);

        const reconnected = MockWebSocket.instances[1];
        expect(reconnected.url).toBe(V3_PRIVATE_URL);
        reconnected.onopen?.();

        const login = reconnected.frames().find((f) => f.op === "login");
        expect(login?.args?.[0]).toMatchObject({ apiKey: "k2" });

        // Before the ack, the replay must not race the login. This is the
        // invariant the `resubscribe()` guard exists for, and it used to be
        // asserted by a separate test that could not fail.
        expect(reconnected.frames().filter((f) => f.op === "subscribe")).toHaveLength(0);

        internals.handleMessage({ event: "login", code: 0 });

        // The channels were adopted once, so the reconnect replays each rather
        // than incrementing the count to 2 — a count that would then survive
        // the single unsubscribe a teardown sends.
        for (const channel of ["orders", "positions"]) {
          expect(service.subscriptions.get(`${channel}:default`)).toBe(1);
          const frames = reconnected
            .frames()
            .filter((f) => f.op === "subscribe" && f.args?.[0]?.topic === (channel === "orders" ? "order" : "position"));
          expect(frames).toHaveLength(1);
        }
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });

    it("does not drive global status or the provider lifecycle", async () => {
      withCredentials();
      marketState.connectionStatus = "disconnected";
      const baseActive = marketState.telemetry.activeConnections || 0;
      const onConnected = vi.spyOn(connectionManager, "onProviderConnected");
      const onDisconnected = vi.spyOn(connectionManager, "onProviderDisconnected");
      vi.useFakeTimers();

      const opened = openPrivateSocket();

      // A private `onopen` must not claim the venue is connected: the market
      // feed may still be down. Seeding "disconnected" instead of "connected"
      // makes this catch an onopen write, which the old seed could not.
      expect(marketState.connectionStatus).toBe("disconnected");
      expect(onConnected).not.toHaveBeenCalled();
      expect(marketState.telemetry.activeConnections || 0).toBe(baseActive + 1);

      try {
        opened.readyState = MockWebSocket.CLOSED;
        opened.onclose?.();
        await vi.advanceTimersByTimeAsync(2000);

        // The reconnect really ran; otherwise the status assertion proves
        // nothing about the close path.
        expect(MockWebSocket.instances).toHaveLength(2);
        // Bring the reconnected socket to OPEN, so the forced teardown below
        // has a live, counted socket to clean up.
        MockWebSocket.instances[1].onopen?.();
        expect(marketState.connectionStatus).toBe("disconnected");
        expect(onConnected).not.toHaveBeenCalled();
        expect(onDisconnected).not.toHaveBeenCalled();

        // A forced reconnect tears a live socket down through `cleanup()`,
        // which used to skip the decrement because it detached `onclose`
        // first. Without the paired flag the gauge would now read 2.
        internals.connect(true);
        MockWebSocket.instances[MockWebSocket.instances.length - 1].onopen?.();
        expect(marketState.telemetry.activeConnections || 0).toBe(baseActive + 1);
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });

    it("restores the online listener after destroy and a forced connect", () => {
      withCredentials();
      const cycle = new BitgetWebSocketService({ url: V3_PRIVATE_URL, isPrivate: true });
      const cycleInternals = cycle as unknown as WsInternals;

      cycleInternals.connect();
      cycle.destroy();

      // `destroy()` removes the online/offline listeners. The next connect has
      // to put them back, or a provider switch would leave the socket blind to
      // the network returning.
      cycleInternals.connect();
      const live = cycleInternals.ws;

      window.dispatchEvent(new Event("online"));

      // The assertion is on *this* instance's socket: the module-level
      // singletons also listen, so counting sockets globally would pass even
      // with the listener missing here.
      expect(cycleInternals.ws).not.toBe(live);
      expect(cycleInternals.ws).not.toBeNull();

      cycle.destroy();
    });
  });

  /**
   * BUG-0858: the `orders` channel reports `live` / `partially_filled` /
   * `filled` / `canceled` in lowercase (`07_websocket_private.md`, mismatch
   * table 2). The store closes an order only on its canonical uppercase set,
   * so the adapter has to translate — a verbatim pass-through left every
   * terminal Bitget order in the open-orders book.
   */
  describe("order status vocabulary (BUG-0858)", () => {
    function pushOrder(orderId: string, status: string) {
      internals.handleMessage({
        action: "snapshot",
        arg: { instType: "UTA", topic: "order" },
        data: [{
          category: "usdt-futures",
          orderId,
          symbol: "BTCUSDT",
          orderStatus: status,
          price: "50000",
          qty: "0.01",
          cumExecQty: "0",
          side: "buy",
          orderType: "limit",
        }],
      });
    }

    beforeEach(() => {
      withCredentials();
      openPrivateSocket();
      // Orders are booked only after the venue confirms the login.
      internals.handleMessage({ event: "login", code: "0" });
    });

    afterEach(() => {
      accountState.registerOrderCloseCallback(null);
    });

    it.each(["filled", "canceled", "cancelled"])(
      "removes an open order and fires the close callback on a lowercase %s push",
      (terminal) => {
        const onClose = vi.fn();
        accountState.registerOrderCloseCallback(onClose);
        pushOrder("o-1", "live");
        expect(accountState.openOrders.map((o) => o.orderId)).toEqual(["o-1"]);

        pushOrder("o-1", terminal);

        expect(accountState.openOrders).toHaveLength(0);
        expect(onClose).toHaveBeenCalledTimes(1);
      },
    );

    it("does not insert an order it first hears about as filled", () => {
      pushOrder("o-2", "filled");

      expect(accountState.openOrders).toHaveLength(0);
    });

    it("ignores orders of other categories on the account-wide topic", () => {
      internals.handleMessage({
        action: "snapshot",
        arg: { instType: "UTA", topic: "order" },
        data: [{
          category: "spot",
          orderId: "spot-1",
          symbol: "BTCUSDT",
          orderStatus: "new",
          price: "50000",
          qty: "0.01",
          cumExecQty: "0",
          side: "buy",
          orderType: "limit",
        }],
      });

      expect(accountState.openOrders).toHaveLength(0);
    });

    it("keeps a partially filled order in the book under the canonical status", () => {
      pushOrder("o-3", "partially_filled");

      expect(accountState.openOrders.map((o) => [o.orderId, o.status])).toEqual([
        ["o-3", "PART_FILLED"],
      ]);
    });

    it("uppercases an undocumented status and leaves an absent one absent", () => {
      expect(normalizeBitgetOrderStatus("some_new_state")).toBe("SOME_NEW_STATE");
      expect(normalizeBitgetOrderStatus("FILLED")).toBe("FILLED");
      expect(normalizeBitgetOrderStatus(undefined)).toBeUndefined();
    });

    it.each(["live", "new"])(
      "stores a resting order pushed as %s under the canonical NEW status",
      (resting) => {
        pushOrder("o-4", resting);

        expect(accountState.openOrders.map((o) => o.status)).toEqual(["NEW"]);
      },
    );
  });
});
