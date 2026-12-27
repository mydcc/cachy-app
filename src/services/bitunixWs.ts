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

import { parseMessage } from "./bitunixWs/messageParser";
import { jitteredDelay } from "../utils/backoff";
import { dispatchMessage } from "./bitunixWs/channelDispatch";
import { marketState } from "../stores/market.svelte";
import { accountState } from "../stores/account.svelte";


import { settingsState } from "../stores/settings.svelte";
import { keysForActiveAccount } from "../stores/settings/accounts";
import { CONSTANTS } from "../lib/constants";
import { normalizeSymbol } from "../utils/symbolUtils";
import { getIntervalMs } from "../utils/utils";
import { resetSyntheticCandles } from "../utils/syntheticKlines";
import { connectionManager } from "./connectionManager";


import { logger } from "./logger";

import { safeJsonParse } from "../utils/safeJson";
import { isOversizedFrame } from "./wsFrameGuard";
import CryptoJS from "crypto-js";


export interface TradeData {
  p: string; // price
  v: string; // volume
  s: string; // side
  t: number; // timestamp
}

const WS_PUBLIC_URL =
  CONSTANTS.BITUNIX_WS_PUBLIC_URL || "wss://fapi.bitunix.com/public/";
const WS_PRIVATE_URL =
  CONSTANTS.BITUNIX_WS_PRIVATE_URL || "wss://fapi.bitunix.com/private/";

const PING_INTERVAL = 5000;
const WATCHDOG_TIMEOUT = 20000;
const INITIAL_BACKOFF_DELAY = 1000;
const CONNECTION_TIMEOUT_MS = 10000;

/**
 * FEAT-0879 — listeners told whenever the private stream went down or came
 * back. Order messages sent in between were missed, so a reader that keeps
 * its own book of the venue (a live grid) must read it again.
 */
/**
 * `teardown` — an authenticated private stream just went away; `aborted` —
 * the private socket was torn down before it ever authenticated; `resume` —
 * it is authenticated again. A teardown followed by a resume is one
 * reconnect cycle (FEAT-0967 counts them); listeners that only need
 * "messages may have been missed" ignore the phase and fire as before.
 */
export type PrivateStreamGapPhase = "teardown" | "aborted" | "resume";

const privateStreamGapListeners = new Set<(phase: PrivateStreamGapPhase) => void>();

/** Adds a gap listener; the returned function removes exactly that one. */
export function onPrivateStreamGap(fn: (phase: PrivateStreamGapPhase) => void): () => void {
  privateStreamGapListeners.add(fn);
  return () => {
    privateStreamGapListeners.delete(fn);
  };
}

function announcePrivateStreamGap(phase: PrivateStreamGapPhase): void {
  for (const listener of privateStreamGapListeners) {
    try {
      listener(phase);
    } catch (e) {
      logger.error("network", "[BitunixWS] A private stream gap listener failed", e);
    }
  }
}

const privateLoginRejectedListeners = new Set<(apiKey: string) => void>();

/**
 * BUG-1020 — told when the venue rejects the private login, with the key that
 * login used. The returned function removes the listener.
 */
export function onPrivateLoginRejected(fn: (apiKey: string) => void): () => void {
  privateLoginRejectedListeners.add(fn);
  return () => {
    privateLoginRejectedListeners.delete(fn);
  };
}

function announcePrivateLoginRejected(apiKey: string): void {
  for (const listener of privateLoginRejectedListeners) {
    try {
      listener(apiKey);
    } catch (e) {
      logger.error("network", "[BitunixWS] A private login listener failed", e);
    }
  }
}

export class BitunixWebSocketService {
  // Trade Listeners

  private tradeListeners = new Map<string, Set<(trade: TradeData) => void>>();

  public subscribeTrade(symbol: string, callback: (trade: TradeData) => void): () => void {
    const s = normalizeSymbol(symbol, "bitunix");
    if (!this.tradeListeners.has(s)) {
      this.tradeListeners.set(s, new Set());
      this.subscribe(s, "trade");
    }
    this.tradeListeners.get(s)!.add(callback);
    return () => {
      const listeners = this.tradeListeners.get(s);
      if (listeners) {
        listeners.delete(callback);
        if (listeners.size === 0) {
          this.tradeListeners.delete(s);
          this.unsubscribe(s, "trade");
        }
      }
    };
  }
  public static activeInstance: BitunixWebSocketService | null = null;
  private static instanceCount = 0;
  private instanceId = 0;
  private wsPublic: WebSocket | null = null;
  private wsPrivate: WebSocket | null = null;

  private pingTimerPublic: ReturnType<typeof setInterval> | null = null;
  private pingTimerPrivate: ReturnType<typeof setInterval> | null = null;

  private watchdogTimerPublic: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimerPrivate: ReturnType<typeof setTimeout> | null = null;

  private lastWatchdogResetPublic = 0;
  private lastWatchdogResetPrivate = 0;
  private readonly WATCHDOG_THROTTLE_MS = 100;

  // [HYBRID CHANGE] 
  // We separate 'active' subscriptions (state) from 'pending' (intent).
  // The 'pendingSubscriptions' acts as a buffer that survives re-connects.
  // Updated to Map for reference counting.
  public pendingSubscriptions: Map<string, number> = new Map();
  // [FIX] Initialize syntheticSubs to prevent TS errors and runtime undefined access
  private syntheticSubs: Map<string, number> = new Map();

  private pendingSubscribes: { symbol: string, ch: string }[] = [];
  private pendingUnsubscribes: { symbol: string, ch: string }[] = [];
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private publicMessageQueue: string[] = [];
  private publicMessageTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPublicSendTime = 0;
  private readonly MIN_SEND_INTERVAL = 300; // 300ms delay between messages

  private reconnectTimerPublic: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimerPrivate: ReturnType<typeof setTimeout> | null = null;

  private isReconnectingPublic = false;
  private isReconnectingPrivate = false;

  private globalMonitorInterval: ReturnType<typeof setInterval> | null = null;

  private errorCountPublic = 0;
  private lastErrorTimePublic = 0;
  private errorCountPrivate = 0;
  private lastErrorTimePrivate = 0;
  private readonly ERROR_THRESHOLD = 5;
  private readonly ERROR_WINDOW_MS = 10000;

  private awaitingPongPublic = false;
  private missedPongsPublic = 0;
  private awaitingPongPrivate = false;
  private missedPongsPrivate = 0;

  private lastMessageTimePublic = Date.now();
  private lastMessageTimePrivate = Date.now();

  private lastPingTimePublic = 0;
  private lastPingTimePrivate = 0;

  private connectionTimeoutPublic: ReturnType<typeof setTimeout> | null = null;
  private connectionTimeoutPrivate: ReturnType<typeof setTimeout> | null = null;

  private isAuthenticated = false;
  // Once-per-connection guard (review-swarm #5): a repeated login ack on
  // the same socket must not re-send the subscribe list. Reset by cleanup().
  private privateSubscribed = false;
  private isDestroyed = false;

  // Circuit Breaker for Validation Errors
  private validationErrorCount = 0;
  private lastValidationErrorTime = 0;
  private readonly MAX_VALIDATION_ERRORS = 50; // [HYBRID FIX] Increased from 5 to 50 to prevent cascading reconnects on minor API drifts

  // One warning per socket generation: an upstream that keeps sending
  // oversized frames must not turn the drop into a log flood (BUG-0725).
  private oversizedFrameWarnedPublic = false;
  private oversizedFrameWarnedPrivate = false;
  private readonly VALIDATION_ERROR_WINDOW = 60000; // [HYBRID FIX] Increased window to 1m
  private lastNumericWarning = 0; // Throttle for numeric precision warnings

  /**
   * Warns (throttled) when a field the exchange should send as a string
   * arrives as a number, then normalises it. Two call sites (price and ticker
   * handlers) each defined this inline as `(val: any, fieldName: string) => ...`;
   * named and shared here instead.
   */
  public safeString(val: string | number, symbol: string, fieldName: string): string {
    if (typeof val === 'number') {
      const now = Date.now();
      if (now - this.lastNumericWarning > 60000) {
        logger.warn("network", `[BitunixWS] PRECISION RISK: Received numeric ${fieldName} for ${symbol}. Precision loss possible.`);
        this.lastNumericWarning = now;
      }
      return String(val);
    }
    return val;
  }

  private readonly MAX_PUBLIC_SUBSCRIPTIONS = 50;

  // Backoff State
  private backoffDelay = INITIAL_BACKOFF_DELAY;
  private backoffDelayPrivate = INITIAL_BACKOFF_DELAY;
  private readonly MAX_BACKOFF_DELAY = 30000;
  // BUG-0788: after the reconnect budget is exhausted, keep a slow probe alive
  // so a venue-only outage recovers without a manual reconnect.
  private readonly EXHAUSTED_PROBE_DELAY_MS = 60000;

  // Reconnect budget (BUG-0725, revised by BUG-0788): after 12 consecutive
  // schedules without a successful open, the fast cycle stops and a 60 s probe
  // takes over. The probe makes a single attempt without resetting the budget,
  // so the socket keeps trying at roughly one attempt per minute until an open
  // succeeds (which resets the counter) or the operator calls connect(true).
  private reconnectAttemptsPublic = 0;
  private reconnectAttemptsPrivate = 0;
  private readonly MAX_RECONNECT_ATTEMPTS = 12;

  // Throttling for UI Blocking Updates
  private throttleMap = new Map<string, number>();
  private readonly UPDATE_INTERVAL = 200; // 200ms throttle (5fps)
  private readonly THROTTLE_TTL = 5000;

  private pruneThrottleMap() {
    const now = Date.now();
    for (const [key, timestamp] of this.throttleMap) {
      if (now - timestamp > this.THROTTLE_TTL) {
        this.throttleMap.delete(key);
      }
    }
  }

  private handleOnline = () => {
    if (this.isDestroyed) return;
    this.cleanup("public");
    this.cleanup("private");
    // BUG-0725 review: regaining connectivity is an explicit recovery path, so
    // it must clear the budget. `connectPublic` bypasses the counter check, but
    // without this reset the first failed attempt after `online` would see an
    // exhausted budget and stop again.
    this.reconnectAttemptsPublic = 0;
    this.reconnectAttemptsPrivate = 0;
    marketState.connectionStatus = "connecting";
    this.connectPublic(true);
    this.connectPrivate();
  };

  private handleOffline = () => {
    marketState.connectionStatus = "disconnected";
    marketState.updateTelemetry({ activeConnections: 0 });

    // Notify Manager
    connectionManager.onProviderDisconnected("bitunix");

    this.cleanup("public");
    this.cleanup("private");
  };

  constructor() {
    // Singleton Enforcement: Kill any previous instance (zombie)
    if (
      BitunixWebSocketService.activeInstance &&
      BitunixWebSocketService.activeInstance !== this
    ) {
      logger.warn(
        "governance",
        `[BitunixWS] Zombie instance detected! Destroying #${BitunixWebSocketService.activeInstance.instanceId}`,
      );
      BitunixWebSocketService.activeInstance.destroy();
    }
    BitunixWebSocketService.activeInstance = this;

    this.instanceId = ++BitunixWebSocketService.instanceCount;
    logger.log("governance", `[BitunixWS] Instance #${this.instanceId} Created`);
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
      window.addEventListener("offline", this.handleOffline);

      this.globalMonitorInterval = setInterval(() => {
        if (this.isDestroyed) return;

        const now = Date.now();
        const timeSincePublic = now - this.lastMessageTimePublic;
        const status = marketState.connectionStatus;

        if (now % 10000 < 1000) {
          // [MONITOR] Reduced internal noise.
          // console.log(`[Bitunix Monitor] Status: ${status}, LastMsg: ${now - this.lastMessageTimePublic}ms ago, ActiveProvider: ${settingsState.apiProvider}`);
        }

        if (typeof navigator !== "undefined" && !navigator.onLine) {
          if (status !== "disconnected")
            marketState.connectionStatus = "disconnected";
          return;
        }

        // Maintenance
        this.pruneThrottleMap();

        // Governance: If Bitunix is NOT the active provider, we must NOT touch the global status
        if (settingsState.apiProvider !== "bitunix") {
          this.cleanup("public");
          this.cleanup("private");
          return;
        }

        if (!settingsState.entitlement?.capabilities?.marketData) {
          if (status !== "disconnected") {
            marketState.connectionStatus = "disconnected";
            this.cleanup("public");
            this.cleanup("private");
          }
          return;
        }

        // [HYBRID FIX] Increased tolerance to 15s (3x Ping Interval) to prevent false positives
        if (status === "connected" && timeSincePublic > 15000) {
          marketState.connectionStatus = "reconnecting";
        }

        // Monitor for stale connection, but ONLY if connected.
        // If connecting, the connectionTimeout handles it.
        // Increased to 25s to allow for the 15s reconnection warning window
        if (status === "connected" && timeSincePublic > 25000) {
          marketState.connectionStatus = "disconnected";
          this.cleanup("public");
        }

        // We no longer trigger autonomous reconnections here.
        // The ConnectionManager or handleOffline/handleOnline handle lifecycle.
      }, 5000);
    }
  }

  private shouldThrottle(key: string, commit = true): boolean {
    const now = Date.now();
    // Safety: Prevent map from growing indefinitely if user cycles symbols
    if (this.throttleMap.size > 1000) {
      this.throttleMap.clear();
    }
    const last = this.throttleMap.get(key) || 0;
    const shouldBlock = now - last < this.UPDATE_INTERVAL;
    
    if (shouldBlock) {
      return true;
    }
    if (commit) {
      this.throttleMap.set(key, now);
    }
    return false;
  }

  private commitThrottle(key: string): void {
    this.throttleMap.set(key, Date.now());
  }

  destroy() {
    logger.log("governance", `[BitunixWS] #${this.instanceId} destroy() called.`);
    this.isDestroyed = true;

    if (BitunixWebSocketService.activeInstance === this) {
      BitunixWebSocketService.activeInstance = null;
    }

    // 1. Clear Global Monitor
    if (this.globalMonitorInterval) {
      clearInterval(this.globalMonitorInterval);
      this.globalMonitorInterval = null;
    }

    // 2. Remove Listeners
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
      window.removeEventListener("offline", this.handleOffline);
    }

    // 3. Strict Cleanup
    this.cleanup("public");
    this.cleanup("private");

    // 4. Force clear any lingering timers manually (Redundancy check)
    if (this.reconnectTimerPublic) { clearTimeout(this.reconnectTimerPublic); this.reconnectTimerPublic = null; }
    if (this.reconnectTimerPrivate) { clearTimeout(this.reconnectTimerPrivate); this.reconnectTimerPrivate = null; }
    if (this.batchTimer) { clearTimeout(this.batchTimer); this.batchTimer = null; }
    if (this.publicMessageTimer) { clearTimeout(this.publicMessageTimer); this.publicMessageTimer = null; }
    this.backoffDelay = INITIAL_BACKOFF_DELAY;
    this.backoffDelayPrivate = INITIAL_BACKOFF_DELAY;
    this.reconnectAttemptsPublic = 0;
    this.reconnectAttemptsPrivate = 0;
    this.isReconnectingPublic = false;
    this.isReconnectingPrivate = false;

    // 5. Permanent teardown: drop subscription state only when the service is
    // being destroyed (not on transient reconnect-driven cleanup).
    this.syntheticSubs.clear();
    this.pendingSubscriptions.clear();
    this.pendingSubscribes = [];
    this.pendingUnsubscribes = [];
    this.publicMessageQueue = [];
  }

  connect(force?: boolean) {
    logger.log("governance", `[BitunixWS] #${this.instanceId} connect(force=${force}) - isDestroyed was ${this.isDestroyed}`);
    this.isDestroyed = false;
    // An explicit connect is the operator's way out of an exhausted budget.
    if (force) {
      this.reconnectAttemptsPublic = 0;
      this.reconnectAttemptsPrivate = 0;
    }
    this.connectPublic(force);
    // A still-open socket never fires onopen again, so replay here too — the
    // onopen path only covers freshly opened sockets.
    if (this.wsPublic && this.wsPublic.readyState === WebSocket.OPEN) {
      this.replayTradeSubscriptions();
    }
    this.connectPrivate(force);
  }

  private connectPublic(force = false) {
    if (this.isDestroyed || !settingsState.entitlement.capabilities.marketData) return;

    // HARDENING: Enforce WSS
    if (!WS_PUBLIC_URL.startsWith("wss://")) {
        logger.error("network", "[BitunixWS] Insecure WebSocket URL detected (Public). Aborting connection.");
        return;
    }

    if (!force && typeof navigator !== "undefined" && !navigator.onLine) {
      marketState.connectionStatus = "disconnected";
      return;
    }

    // 1. Precise guard against overlapping connection attempts
    if (this.wsPublic) {
      const state = this.wsPublic.readyState;
      if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) {
        if (!force) return;
        this.cleanup("public"); // Force close if requested
      }
    }

    // ONLY LOG IF WE ACTUALLY PROCEED
    logger.log("governance", `[BitunixWS] #${this.instanceId} connectPublic(force=${force}) - START CONNECTING`);

    marketState.connectionStatus = "connecting";

    try {
      const ws = new WebSocket(WS_PUBLIC_URL);
      this.wsPublic = ws; // Immediate assignment to prevent race

      if (this.connectionTimeoutPublic)
        clearTimeout(this.connectionTimeoutPublic);
      this.connectionTimeoutPublic = setTimeout(() => {
        if (this.isDestroyed) return;
        if (ws.readyState !== WebSocket.OPEN) {
          if (this.wsPublic === ws) {
            this.cleanup("public");
            this.scheduleReconnect("public");
          } else {
            ws.close();
          }
        }
      }, CONNECTION_TIMEOUT_MS);

      ws.onopen = () => {
        logger.log("governance", `[BitunixWS] Socket event: ONOPEN. Instance: ${this.wsPublic === ws ? 'PRIMARY' : 'STALE'}`);
        if (this.connectionTimeoutPublic)
          clearTimeout(this.connectionTimeoutPublic);

        // Guard: Stale Socket Check
        // If 'this.wsPublic' has changed since we started connecting (e.g. by a forced reconnect),
        // this 'ws' instance is now stale and should be discarded to prevent ghost connections.
        if (this.wsPublic !== ws) {
          logger.warn("general", "[BitunixWS] ONOPEN triggered for stale socket. Closing.");
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
          return;
        }

        if (settingsState.enableNetworkLogs) {
          logger.log("network", "Public connection opened");
        }
        marketState.connectionStatus = "connected";
        marketState.updateTelemetry({ activeConnections: (marketState.telemetry.activeConnections || 0) + 1 });

        // [HYBRID FIX] Reset Backoff on successful connection
        this.backoffDelay = INITIAL_BACKOFF_DELAY;
        this.isReconnectingPublic = false;
        this.reconnectAttemptsPublic = 0;
        this.oversizedFrameWarnedPublic = false;

        this.lastMessageTimePublic = Date.now();
        this.startHeartbeat(ws, "public");
        this.resetWatchdog("public", ws);

        // [HYBRID] Flush Buffer on Connect. Must run before notifying
        // ConnectionManager below: it sends whatever subscriptions were
        // already queued while the socket was still CONNECTING. Notifying
        // ConnectionManager afterwards (which triggers MarketWatcher.resync())
        // then only needs to (re-)subscribe channels still missing after this
        // flush, so the two don't both send the same channel moments apart.
        this.flushPendingSubscriptions();

        // Direct trade consumers hold their callbacks in `tradeListeners`,
        // which — unlike `pendingSubscriptions` — survives destroy(). Re-issue
        // their wire subscriptions before the ledger resync below, so a
        // reconnect restores the trade channel the consumers still want.
        this.replayTradeSubscriptions();

        // Notify Manager. Also triggers MarketWatcher.resync(), which
        // restores any subscriptions this instance's own buffer lost across
        // a prior destroy() (pendingSubscriptions is cleared there, but
        // MarketWatcher's own registered interest is not).
        connectionManager.onProviderConnected("bitunix");
      };

      ws.onmessage = (event) => {
        if (this.wsPublic !== ws) return;
        // BUG-0725: reject before the parse, not after. A 100 MB frame must
        // cost one length read, not a JSON allocation on the main thread.
        if (isOversizedFrame(event.data)) {
          if (!this.oversizedFrameWarnedPublic) {
            this.oversizedFrameWarnedPublic = true;
            logger.warn("network", "[BitunixWS] Public: dropped an oversized frame.");
          }
          return;
        }
        // logger.log("general", "[BitunixWS] Message received!");
        const now = Date.now();
        this.lastMessageTimePublic = now;
        if (now - this.lastWatchdogResetPublic > this.WATCHDOG_THROTTLE_MS) {
          this.resetWatchdog("public", ws);
          this.lastWatchdogResetPublic = now;
        }

        try {
          // safeJsonParse already handles high-precision numbers correctly by wrapping large numbers in strings
          // before JSON parsing, thus avoiding the overhead of expensive regex matching on the hot path
          const rawData = typeof event.data === 'string' ? event.data : '';
          const message = safeJsonParse(rawData || event.data);

          this.handleMessage(message, "public");
        } catch (e) {
          this.handleInternalError("public", e);
        }
      };

      ws.onclose = () => {
        if (this.isDestroyed) return;
        if (this.wsPublic === ws) {
          marketState.updateTelemetry({ activeConnections: Math.max(0, (marketState.telemetry.activeConnections || 0) - 1) });
          if (typeof navigator !== "undefined" && !navigator.onLine) {
            marketState.connectionStatus = "disconnected";
            this.cleanup("public");
          } else {
            marketState.connectionStatus = "reconnecting";
            this.cleanup("public");
            this.scheduleReconnect("public");
          }
        }
      };

      // Deliberately silent: onclose fires straight after and drives the
      // reconnect, so logging here would only duplicate it.
      ws.onerror = () => {};
    } catch {
      this.scheduleReconnect("public");
    }
  }

  private connectPrivate(force = false) {
    if (this.isDestroyed) return;

    // HARDENING: Enforce WSS
    if (!WS_PRIVATE_URL.startsWith("wss://")) {
        logger.error("network", "[BitunixWS] Insecure WebSocket URL detected (Private). Aborting connection.");
        return;
    }

    const bitunixKeys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, "bitunix");
    const apiKey = bitunixKeys.key;
    const apiSecret = bitunixKeys.secret;

    if (!apiKey || !apiSecret || !settingsState.entitlement.capabilities.marketData) return;

    if (this.wsPrivate) {
      if (
        this.wsPrivate.readyState === WebSocket.OPEN ||
        this.wsPrivate.readyState === WebSocket.CONNECTING
      ) {
        // `force` was accepted and then ignored here, so connect(force: true)
        // reconnected the public socket and silently left the private one
        // alone — the authenticated stream carrying order and position updates.
        // Same shape as connectPublic: when forced, fall through and rebuild.
        if (!force) return;
      }
      this.cleanup("private");
    }

    try {
      // [HYBRID FIX] Wrap socket creation to catch immediate browser blocks
      const ws = new WebSocket(WS_PRIVATE_URL);
      this.wsPrivate = ws;

      if (this.connectionTimeoutPrivate)
        clearTimeout(this.connectionTimeoutPrivate);
      this.connectionTimeoutPrivate = setTimeout(() => {
        if (this.isDestroyed) return;
        if (ws.readyState !== WebSocket.OPEN) {
          if (this.wsPrivate === ws) {
            this.cleanup("private");
            this.scheduleReconnect("private");
          } else {
            ws.close();
          }
        }
      }, CONNECTION_TIMEOUT_MS);

      ws.onopen = () => {
        if (this.connectionTimeoutPrivate)
          clearTimeout(this.connectionTimeoutPrivate);

        // Guard: Stale Socket Check
        if (this.wsPrivate !== ws) {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
          return;
        }

        if (settingsState.enableNetworkLogs) {
          logger.log("network", "Private connection opened");
        }
        this.isReconnectingPrivate = false;
        this.oversizedFrameWarnedPrivate = false;
        this.lastMessageTimePrivate = Date.now();
        this.startHeartbeat(ws, "private");
        this.resetWatchdog("private", ws);
        this.login(apiKey, apiSecret);
      };

      ws.onmessage = (event) => {
        if (this.wsPrivate !== ws) return;
        // Same cap as the public socket, same reason (BUG-0725).
        if (isOversizedFrame(event.data)) {
          if (!this.oversizedFrameWarnedPrivate) {
            this.oversizedFrameWarnedPrivate = true;
            logger.warn("network", "[BitunixWS] Private: dropped an oversized frame.");
          }
          return;
        }
        const now = Date.now();
        this.lastMessageTimePrivate = now;
        if (now - this.lastWatchdogResetPrivate > this.WATCHDOG_THROTTLE_MS) {
          this.resetWatchdog("private", ws);
          this.lastWatchdogResetPrivate = now;
        }

        try {
          // safeJsonParse already handles high-precision numbers correctly by wrapping large numbers in strings
          // before JSON parsing, thus avoiding the overhead of expensive regex matching on the hot path
          const rawData = typeof event.data === 'string' ? event.data : '';
          const message = safeJsonParse(rawData || event.data);

          this.handleMessage(message, "private");
        } catch (e) {
          this.handleInternalError("private", e);
        }
      };

      ws.onclose = () => this.handlePrivateClose(ws);

      ws.onerror = () => {
          // [HYBRID FIX] Quietly handle connection errors — onclose drives the
          // reconnect. Left silent on purpose; see the public handler.
      };
    } catch (e) {
      // Catch synchronous errors (e.g. invalid URL or browser blocking)
      if (settingsState.enableNetworkLogs) {
          logger.warn("network", "[BitunixWS] Failed to initiate private connection", e);
      }
      this.scheduleReconnect("private");
    }
  }

  private scheduleReconnect(type: "public" | "private") {
    if (this.isDestroyed) return;

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      marketState.connectionStatus = "disconnected";
      return;
    }

    // Budget check before the schedule, not after: the 12th failed attempt
    // must not queue a *backoff* timer. From here the clock belongs to the
    // 60 s probe (BUG-0788).
    const attempts =
      type === "public" ? this.reconnectAttemptsPublic : this.reconnectAttemptsPrivate;
    if (attempts >= this.MAX_RECONNECT_ATTEMPTS) {
      // Only the public socket owns the global market-data status. A revoked
      // private key must not make the banner claim the market stream is down.
      if (type === "public") {
        marketState.connectionStatus = "disconnected";
      }
      // Forced: with `logSettings.network` off by default, a non-forced warn
      // would leave the give-up transition invisible in the console.
      logger.warn(
        "network",
        `[BitunixWS] ${type}: reconnect budget exhausted after ${attempts} attempts; switching to a ${this.EXHAUSTED_PROBE_DELAY_MS / 1000} s probe.`,
        undefined,
        true,
      );
      // BUG-0788: a venue-only outage leaves navigator.onLine true and the
      // `online` event never fires. Do not wait for a manual reconnect.
      this.scheduleExhaustedProbe(type);
      return;
    }

    if (type === "public") {
      if (this.isReconnectingPublic) return;
      this.reconnectAttemptsPublic++;
      this.isReconnectingPublic = true;
      marketState.connectionStatus = "reconnecting";

      // [HYBRID FIX] Exponential Backoff
      const delay = this.backoffDelay;
      this.backoffDelay = Math.min(this.backoffDelay * 1.5, this.MAX_BACKOFF_DELAY);

      const scheduled = jitteredDelay(delay, this.MAX_BACKOFF_DELAY);
      logger.log("network", `[BitunixWS] Scheduling reconnect in ${scheduled}ms (Backoff: ${this.backoffDelay})`);

      if (this.reconnectTimerPublic) clearTimeout(this.reconnectTimerPublic);
      this.reconnectTimerPublic = setTimeout(() => {
        this.isReconnectingPublic = false;
        if (!this.isDestroyed) this.connectPublic();
      }, scheduled);
    } else {
      if (this.isReconnectingPrivate) return;
      this.reconnectAttemptsPrivate++;
      this.isReconnectingPrivate = true;

      const delay = this.backoffDelayPrivate;
      this.backoffDelayPrivate = Math.min(this.backoffDelayPrivate * 1.5, this.MAX_BACKOFF_DELAY);

      const scheduled = jitteredDelay(delay, this.MAX_BACKOFF_DELAY);
      logger.log("network", `[BitunixWS] Scheduling private reconnect in ${scheduled}ms (Backoff: ${this.backoffDelayPrivate})`);

      if (this.reconnectTimerPrivate) clearTimeout(this.reconnectTimerPrivate);
      this.reconnectTimerPrivate = setTimeout(() => {
        this.isReconnectingPrivate = false;
        if (!this.isDestroyed) this.connectPrivate();
      }, scheduled);
    }
  }

  /**
   * BUG-0788: one 60 s probe, re-armed by each later exhaustion.
   *
   * The probe makes a single connection attempt and deliberately does not
   * reset the fast budget: if the attempt fails, the close handler reaches the
   * exhausted branch again and arms the next probe. A successful open resets
   * the counter, which is what ends the probe cycle.
   */
  private scheduleExhaustedProbe(type: "public" | "private") {
    if (this.isDestroyed) return;
    const existing =
      type === "public" ? this.reconnectTimerPublic : this.reconnectTimerPrivate;
    if (existing) clearTimeout(existing);

    const probe = setTimeout(() => {
      // Drop the dead handle first, so "timer === null" keeps meaning "nothing
      // pending" for cleanup() and for readers.
      if (type === "public") this.reconnectTimerPublic = null;
      else this.reconnectTimerPrivate = null;
      if (this.isDestroyed) return;

      try {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          // Still offline: `handleOnline` normally resets and reconnects, but
          // keep the probe alive in case that event never arrives.
          if (type === "public") marketState.connectionStatus = "disconnected";
          logger.log("network", `[BitunixWS] ${type}: probe deferred, browser is offline`);
          this.scheduleExhaustedProbe(type);
          return;
        }

        const before = type === "public" ? this.wsPublic : this.wsPrivate;
        if (type === "public") {
          this.isReconnectingPublic = false;
          this.connectPublic();
        } else {
          this.isReconnectingPrivate = false;
          this.connectPrivate();
        }

        const after = type === "public" ? this.wsPublic : this.wsPrivate;
        const alive =
          after !== null &&
          after !== undefined &&
          (after.readyState === WebSocket.OPEN ||
            after.readyState === WebSocket.CONNECTING);
        if (after === before && !alive) {
          // `connect*` declined to start a socket (entitlement revoked, key
          // missing, insecure endpoint). That is a configuration state, not an
          // outage: say so and stop rather than re-arming forever.
          logger.warn(
            "network",
            `[BitunixWS] ${type}: probe stopped, the connection was not started (entitlement or configuration).`,
            undefined,
            true,
          );
          return;
        }
        if (!alive) {
          // A socket was created; the close handler owns what happens next.
          logger.log("network", `[BitunixWS] ${type}: probe started a connection`);
        }

      } catch (e) {
        // The probe is the last recovery path; it must not die silently.
        logger.error("network", `[BitunixWS] ${type}: probe failed; re-arming`, e);
        this.scheduleExhaustedProbe(type);
      }
    }, this.EXHAUSTED_PROBE_DELAY_MS);

    if (type === "public") this.reconnectTimerPublic = probe;
    else this.reconnectTimerPrivate = probe;
  }

  private startHeartbeat(ws: WebSocket, type: "public" | "private") {
    if (type === "public") {
      if (this.pingTimerPublic) clearInterval(this.pingTimerPublic);
      this.awaitingPongPublic = false;
      this.missedPongsPublic = 0;
    } else {
      if (this.pingTimerPrivate) clearInterval(this.pingTimerPrivate);
      this.awaitingPongPrivate = false;
      this.missedPongsPrivate = 0;
    }

    const timer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        if (type === "public") {
          if (this.awaitingPongPublic) {
            this.missedPongsPublic++;
            if (this.missedPongsPublic >= 3) {
              logger.warn("network", "[WebSocket] Public: Missed too many pongs, reconnecting.");
              this.cleanup(type);
              this.scheduleReconnect(type);
              return;
            }
          }
          this.awaitingPongPublic = true;
        } else {
          if (this.awaitingPongPrivate) {
            this.missedPongsPrivate++;
            if (this.missedPongsPrivate >= 3) {
              logger.warn("network", "[WebSocket] Private: Missed too many pongs, reconnecting.");
              this.cleanup("private");
              this.scheduleReconnect("private");
              return;
            }
          }
          this.awaitingPongPrivate = true;
        }

        const now = Date.now();
        if (type === "public") this.lastPingTimePublic = now;
        else this.lastPingTimePrivate = now;

        const pingPayload = { op: "ping", ping: Math.floor(now / 1000) };
        try {
          ws.send(JSON.stringify(pingPayload));
        } catch (e) {
          logger.warn(
            "network",
            "[WebSocket] Ping send failed, connection may be closed",
            e,
          );
        }
      }
    }, PING_INTERVAL);

    if (type === "public") this.pingTimerPublic = timer;
    else this.pingTimerPrivate = timer;
  }

  private resetWatchdog(type: "public" | "private", ws: WebSocket) {
    if (type === "public") {
      if (this.watchdogTimerPublic) clearTimeout(this.watchdogTimerPublic);
      if (ws !== this.wsPublic) return;

      this.watchdogTimerPublic = setTimeout(() => {
        if (this.wsPublic === ws) {
          marketState.connectionStatus = "reconnecting";
          this.cleanup("public");
          this.scheduleReconnect("public");
        }
      }, WATCHDOG_TIMEOUT);
    } else {
      if (this.watchdogTimerPrivate) clearTimeout(this.watchdogTimerPrivate);
      if (ws !== this.wsPrivate) return;

      this.watchdogTimerPrivate = setTimeout(() => {
        if (this.wsPrivate === ws) {
          this.cleanup("private");
          this.scheduleReconnect("private");
        }
      }, WATCHDOG_TIMEOUT);
    }
  }

  private stopHeartbeat(type: "public" | "private") {
    if (type === "public") {
      if (this.pingTimerPublic) {
        clearInterval(this.pingTimerPublic);
        this.pingTimerPublic = null;
      }
      if (this.watchdogTimerPublic) {
        clearTimeout(this.watchdogTimerPublic);
        this.watchdogTimerPublic = null;
      }
    } else {
      if (this.pingTimerPrivate) {
        clearInterval(this.pingTimerPrivate);
        this.pingTimerPrivate = null;
      }
      if (this.watchdogTimerPrivate) {
        clearTimeout(this.watchdogTimerPrivate);
        this.watchdogTimerPrivate = null;
      }
    }
  }

  private cleanup(type: "public" | "private") {
    this.stopHeartbeat(type);
    if (type === "public") {
      // NOTE: Do NOT clear `pendingSubscriptions` or `syntheticSubs` here.
      // See the comment at line 114: `pendingSubscriptions` is a buffer that
      // MUST survive re-connects so that `flushPendingSubscriptions()` and
      // `resubscribePublic()` can restore channels after any transient
      // cleanup (heartbeat failure, watchdog timeout, close, error threshold,
      // online/offline). Full teardown happens in `destroy()`.

      if (this.connectionTimeoutPublic) {
        clearTimeout(this.connectionTimeoutPublic);
        this.connectionTimeoutPublic = null;
      }
      if (this.reconnectTimerPublic) {
        clearTimeout(this.reconnectTimerPublic);
        this.reconnectTimerPublic = null;
      }
      if (this.batchTimer) {
        clearTimeout(this.batchTimer);
        this.batchTimer = null;
      }
      if (this.publicMessageTimer) {
        clearTimeout(this.publicMessageTimer);
        this.publicMessageTimer = null;
      }
      this.pendingSubscribes = [];
      this.pendingUnsubscribes = [];
      this.publicMessageQueue = [];

      if (this.wsPublic) {
        this.wsPublic.onopen = null;
        this.wsPublic.onmessage = null;
        this.wsPublic.onerror = null;
        this.wsPublic.onclose = null;
        try {
          this.wsPublic.close();
        } catch (e) {
          logger.warn("network", "[WebSocket] Error closing public connection", e);
        }
      }
      this.wsPublic = null;
      this.isReconnectingPublic = false;
    } else {
      if (this.connectionTimeoutPrivate) {
        clearTimeout(this.connectionTimeoutPrivate);
        this.connectionTimeoutPrivate = null;
      }
      if (this.reconnectTimerPrivate) {
        clearTimeout(this.reconnectTimerPrivate);
        this.reconnectTimerPrivate = null;
      }
      if (this.wsPrivate) {
        this.wsPrivate.onopen = null;
        this.wsPrivate.onmessage = null;
        this.wsPrivate.onerror = null;
        this.wsPrivate.onclose = null;
        try {
          this.wsPrivate.close();
        } catch (e) {
          logger.warn("network", "[WebSocket] Error closing private connection", e);
        }
      }
      this.wsPrivate = null;
      this.isReconnectingPrivate = false;
      const hadSession = this.isAuthenticated;
      this.isAuthenticated = false;
      this.privateSubscribed = false;
      this.loginApiKey = "";
      // BUG-0565 / IDEA-0563: single funnel for private teardown (close,
      // heartbeat/watchdog failure, connection timeout, force rebuild) —
      // see the onclose hook above for why this is also needed there.
      accountState.markBalanceUnmeasured();
      announcePrivateStreamGap(hadSession ? "teardown" : "aborted");
    }
  }

  /**
   * The private socket closed. `cleanup` is the one place that clears
   * `isAuthenticated`: clearing it here first would make it announce an
   * authenticated stream's end as "aborted" (FEAT-0967 counts reconnects
   * from "teardown").
   */
  private handlePrivateClose(ws: WebSocket) {
    if (this.isDestroyed) return;
    if (this.wsPrivate !== ws) return;
    // BUG-0565 / IDEA-0563: the authenticated stream is gone, so the
    // live measurement stops being one. The value stays for display;
    // the qualified read stops trusting it until the next wallet push
    // or REST poll re-stamps it.
    accountState.markBalanceUnmeasured();
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      marketState.connectionStatus = "disconnected";
      this.cleanup("private");
    } else {
      this.cleanup("private");
      this.scheduleReconnect("private");
    }
  }

  /** The key the open private socket last sent a login with. */
  private loginApiKey = "";

  private login(apiKey: string, apiSecret: string) {
    try {
      
      if (!this.wsPrivate || this.wsPrivate.readyState !== WebSocket.OPEN)
        return;
      if (!CryptoJS || !CryptoJS.SHA256) return;

      let nonce: string;
      if (
        typeof window !== "undefined" &&
        window.crypto &&
        window.crypto.getRandomValues
      ) {
        const array = new Uint8Array(16);
        window.crypto.getRandomValues(array);
        nonce = Array.from(array, (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
      } else {
        // Intentionally unguarded: exchange signing already requires crypto.subtle /
        // a secure context — see docs/adr/0013-client-side-exchange-signing.md.
        nonce = crypto.randomUUID().replace(/-/g, "");
      }

      const timestamp = Math.floor(Date.now() / 1000);
      const first = CryptoJS.SHA256(nonce + timestamp + apiKey).toString(
        CryptoJS.enc.Hex,
      );
      const sign = CryptoJS.SHA256(first + apiSecret).toString(
        CryptoJS.enc.Hex,
      );

      const payload = {
        op: "login",
        args: [{ apiKey, timestamp, nonce, sign }],
      };
      this.loginApiKey = apiKey;
      this.wsPrivate.send(JSON.stringify(payload));
    } catch (e) {
      // Swarm #6: a failed login send must leave a trace — login() is the
      // sole auth trigger now. The reconnect path re-runs login() on a
      // fresh socket; log so a silent dead stream is diagnosable.
      logger.warn("network", "[BitunixWS] Failed to send private login", e);
    }
  }

  public handleMessage(message: Record<string, unknown>, type: "public" | "private") {
    try {
      if (type === "public") {
        this.awaitingPongPublic = false;
        this.missedPongsPublic = 0;
      } else {
        this.awaitingPongPrivate = false;
        this.missedPongsPrivate = 0;
      }

      const parsed = parseMessage(message, {
        shouldThrottle: (key: string, commit?: boolean) => this.shouldThrottle(key, commit)
      });

      if (parsed.type === "critical_error") {
        const now = Date.now();
        if (now - this.lastValidationErrorTime > this.VALIDATION_ERROR_WINDOW) {
          this.validationErrorCount = 0;
        }
        this.validationErrorCount++;
        this.lastValidationErrorTime = now;

        if (this.validationErrorCount > this.MAX_VALIDATION_ERRORS) {
          logger.error("network", "[WebSocket] Too many CRITICAL validation errors. Forcing reconnect.");
          this.validationErrorCount = 0;
          this.cleanup(type);
          this.scheduleReconnect(type);
        }
        return;
      }

      if (parsed.type === "ignore") return;

      if (parsed.type === "validated") {
        const validatedMessage = parsed.message;
        // BUG-0579: the venue's login reply, observed live 2026-12-13, is
        // {op:"login", data:{nonce, result:true}} — it carries no
        // event/code/msg, so the legacy check below never fired and
        // subscribePrivate() never ran. Fail closed: an op-login reply
        // subscribes only on an explicit result:true.
        const loginData = validatedMessage.data;
        const loginResult =
          loginData && typeof loginData === "object" && !Array.isArray(loginData)
            ? (loginData as Record<string, unknown>).result
            : undefined;
        const isLoginReply = validatedMessage.op === "login" || validatedMessage.event === "login";
        if (isLoginReply) {
          // Swarm #4: a login reply only counts on the private socket —
          // the public socket must never authenticate the private stream.
          if (type !== "private") return;
          const loginSucceeded =
            loginResult === true ||
            (validatedMessage.op !== "login" &&
              (validatedMessage.code === 0 || validatedMessage.code === "0" || validatedMessage.msg === "success"));
          if (loginSucceeded) {
            if (settingsState.enableNetworkLogs) logger.log("network", "Login successful");
            this.isAuthenticated = true;
            this.backoffDelayPrivate = INITIAL_BACKOFF_DELAY;
            this.reconnectAttemptsPrivate = 0;
            this.oversizedFrameWarnedPrivate = false;
            // Swarm #5: once per connection — a repeated ack must not
            // re-send the subscribe list or re-announce the gap.
            if (!this.privateSubscribed) {
              this.subscribePrivate();
              // Back after a gap: what the venue sent meanwhile is unknown here.
              announcePrivateStreamGap("resume");
              // An order that ended meanwhile would stay on the chart (BUG-1035).
              accountState.requestSync("orders");
            }
          } else if (validatedMessage.op === "login" && loginResult !== false) {
            // Swarm #1: an unrecognized reply shape (drift, hiccup) must
            // fail closed on subscribing WITHOUT killing the stream for
            // the session — cleanup first (it clears the reconnect
            // timer), then retry under the existing private backoff.
            // Only an explicit result:false (rejected credentials) is
            // terminal, handled below.
            const dataKeys =
              loginData && typeof loginData === "object" && !Array.isArray(loginData)
                ? Object.keys(loginData as Record<string, unknown>).join(",")
                : "none";
            logger.error(
              "network",
              `[BitunixWS] Private login reply not recognized (not subscribing, retrying): result=${String(loginResult)} keys=${dataKeys}`,
            );
            this.cleanup("private");
            this.scheduleReconnect("private");
          } else {
            logger.error("network", `[BitunixWS] Private login failed: ${validatedMessage.msg || validatedMessage.code || loginResult}`);
            const rejectedKey = this.loginApiKey;
            this.cleanup("private");
            announcePrivateLoginRejected(rejectedKey);
          }
          return;
        }
        if (validatedMessage.op === "ping") return;
        if (validatedMessage.op === "pong" || validatedMessage.pong) {
          const now = Date.now();
          const start = type === "public" ? this.lastPingTimePublic : this.lastPingTimePrivate;
          if (start > 0) {
            const latency = now - start;
            if (latency >= 0 && latency < 10000) marketState.updateTelemetry({ wsLatency: latency });
          }
          return;
        }
      }

      dispatchMessage(parsed, {
        commitThrottle: (key: string) => this.commitThrottle(key),
        safeString: (val: unknown, sym: string, field: string) => this.safeString(val as string | number, sym, field),
        shouldThrottle: (key: string) => this.shouldThrottle(key),
        tradeListeners: this.tradeListeners,
        syntheticSubs: this.syntheticSubs
      });
      
    } catch (err) {
      logger.error("network", "[WebSocket] Message handling error", err);
      logger.error("network", "[WebSocket] Problematic message", JSON.stringify(message).slice(0, 200));
    }
  }

  subscribe(symbol: string, channel: string) {
    if (!symbol) return;
    const normalizedSymbol = normalizeSymbol(symbol, "bitunix");

    // [SYNTHETIC] Dynamic Support
    const resolved = this.resolveTimeframe(channel.replace("kline_", ""));
    let targetChannel = channel;
    
    if (channel.startsWith("kline_") && resolved.isSynthetic) {
        targetChannel = `kline_${resolved.base}`;
    }

    // [FIX] Map internal channel format to Bitunix specific format
    const bitunixChannel = this.getBitunixChannel(targetChannel);
    
    if (import.meta.env.DEV && channel.includes("20m")) {
         logger.log("network", `[BitunixWS] Subscribe Debug. Original: ${channel}, Target: ${targetChannel}, Mapped: ${bitunixChannel}`);
    }

    if (!bitunixChannel) {
        if (channel.startsWith("kline_")) {
             logger.warn("network", `[BitunixWS] Unsupported timeframe/channel: ${channel}. Target: ${targetChannel}. Subscription ignored.`);
        }
        return;
    }

    // [MOVED] Now safe to track synthetic subscription
    if (channel.startsWith("kline_") && resolved.isSynthetic) {
        const synthKey = `${normalizedSymbol}:${channel.replace("kline_", "")}`;

        const count = this.syntheticSubs.get(synthKey) || 0;
        this.syntheticSubs.set(synthKey, count + 1);

        if (import.meta.env.DEV) {
            logger.log("network", `[BitunixWS] Synthetic Subscribe ${channel.replace("kline_", "")} -> ${resolved.base} for ${normalizedSymbol}. Ref: ${count + 1}`);
        }
    }

    const subKey = `${targetChannel}:${normalizedSymbol}`; // Use TARGET channel (5m)

    // Reference Counting Logic
    const currentCount = this.pendingSubscriptions.get(subKey) || 0;
    this.pendingSubscriptions.set(subKey, currentCount + 1);

    // Only subscribe if this is the first requester
    if (currentCount === 0) {
      if (this.wsPublic && this.wsPublic.readyState === WebSocket.OPEN) {
        if (settingsState.enableNetworkLogs) {
          logger.log("network", `Subscribe: ${bitunixChannel}:${normalizedSymbol}`);
        }
        this.queueSubscription(normalizedSymbol, bitunixChannel, "subscribe");
      } else if (!this.wsPublic || this.wsPublic.readyState === WebSocket.CLOSED) {
        this.connectPublic();
      }
    }
  }

  unsubscribe(symbol: string, channel: string) {
    const normalizedSymbol = normalizeSymbol(symbol, "bitunix");

    // [SYNTHETIC] Dynamic Support Cleanup
    const resolved = this.resolveTimeframe(channel.replace("kline_", ""));
    let targetChannel = channel;

    if (channel.startsWith("kline_") && resolved.isSynthetic) {
        targetChannel = `kline_${resolved.base}`;
        const synthKey = `${normalizedSymbol}:${channel.replace("kline_", "")}`;

        const count = this.syntheticSubs.get(synthKey) || 0;
        if (count > 0) {
            const newCount = count - 1;
            if (newCount === 0) {
                this.syntheticSubs.delete(synthKey);
                // Drop the aggregated bucket so a later re-subscription starts
                // from the next incoming base candle instead of stale state.
                resetSyntheticCandles(normalizedSymbol, channel.replace("kline_", ""));
                if (import.meta.env.DEV) {
                    logger.log("network", `[BitunixWS] Synthetic Unsubscribe ${synthKey}. Removed.`);
                }
            } else {
                this.syntheticSubs.set(synthKey, newCount);
            }
        }
    }

    const subKey = `${targetChannel}:${normalizedSymbol}`;

    // [FIX] Map internal channel format to Bitunix specific format
    const bitunixChannel = this.getBitunixChannel(targetChannel);
    if (!bitunixChannel) return;

    // Reference Counting Logic
    const currentCount = this.pendingSubscriptions.get(subKey) || 0;

    if (currentCount > 0) {
      const newCount = currentCount - 1;
      if (newCount === 0) {
        this.pendingSubscriptions.delete(subKey);

        if (this.wsPublic && this.wsPublic.readyState === WebSocket.OPEN) {
          this.queueSubscription(normalizedSymbol, bitunixChannel, "unsubscribe");
        }
      } else {
        this.pendingSubscriptions.set(subKey, newCount);
      }
    }
  }

  // Forcefully remove subscription regardless of ref count (Emergency/Cleanup)
  forceUnsubscribe(symbol: string, channel: string) {
    const normalizedSymbol = normalizeSymbol(symbol, "bitunix");

    // [SYNTHETIC] Force Cleanup
    if (channel.startsWith("kline_")) {
        const resolved = this.resolveTimeframe(channel.replace("kline_", ""));
        let targetChannel = channel;
        if (resolved.isSynthetic) {
            targetChannel = `kline_${resolved.base}`;
            const synthKey = `${normalizedSymbol}:${channel.replace("kline_", "")}`;
            this.syntheticSubs.delete(synthKey);
            resetSyntheticCandles(normalizedSymbol, channel.replace("kline_", ""));
        }
        channel = targetChannel; // update for main removal
    }

    const subKey = `${channel}:${normalizedSymbol}`;

    const bitunixChannel = this.getBitunixChannel(channel);
    if (!bitunixChannel) return;

    this.pendingSubscriptions.delete(subKey);
    if (this.wsPublic && this.wsPublic.readyState === WebSocket.OPEN) {
        this.queueSubscription(normalizedSymbol, bitunixChannel, "unsubscribe");
    }
  }

  // [SYNTHETIC] Helper to resolve best base timeframe
  private resolveTimeframe(tf: string): { base: string, isSynthetic: boolean, intervalMs: number } {
      const natives = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1M"];
      if (natives.includes(tf)) {
          return { base: tf, isSynthetic: false, intervalMs: getIntervalMs(tf) };
      }
      
      const targetMs = getIntervalMs(tf);
      if (targetMs === 0) return { base: tf, isSynthetic: false, intervalMs: 0 }; // Unknown

      // Find largest divisor
      const sorted = natives
          .map(n => ({ tf: n, ms: getIntervalMs(n) }))
          .sort((a, b) => b.ms - a.ms);

      for (const n of sorted) {
          if (n.ms > 0 && targetMs >= n.ms && targetMs % n.ms === 0) {
              return { base: n.tf, isSynthetic: true, intervalMs: targetMs };
          }
      }
      
      // Fallback
      return { base: tf, isSynthetic: false, intervalMs: targetMs };
  }

  // [FIX] Helper to map internal channels to Bitunix wire format
  private getBitunixChannel(internalChannel: string): string | null {
      // Pass through standard channels
      if (["ticker", "trade", "depth_book5", "price"].includes(internalChannel)) {
          return internalChannel;
      }

      // Map Klines
      if (internalChannel.startsWith("kline_")) {
          const tf = internalChannel.replace("kline_", "");
          const map: Record<string, string> = {
              "1m": "market_kline_1min",
              "5m": "market_kline_5min",
              "15m": "market_kline_15min",
              "30m": "market_kline_30min",
              "1h": "market_kline_60min",
              "4h": "market_kline_4h",
              "1d": "market_kline_1day",
              "1w": "market_kline_1week",
              "1M": "market_kline_1month"
          };
          return map[tf] || null;
      }

      return null;
  }


  // [HYBRID] New Flush Method
  private flushPendingSubscriptions() {
    if (!this.wsPublic || this.wsPublic.readyState !== WebSocket.OPEN) return;

    // Iterate over Map keys
    const subs = Array.from(this.pendingSubscriptions.keys());
    if (subs.length === 0) return;

    logger.log("network", `[BitunixWS] Flushing ${subs.length} buffered subscriptions`);

    const args: { symbol: string, ch: string }[] = [];
    subs.forEach(key => {
      const [channel, symbol] = key.split(":");
      const bitunixChannel = this.getBitunixChannel(channel);
      if (bitunixChannel) {
        args.push({ symbol, ch: bitunixChannel });
      }
    });

    if (args.length > 0) {
      this.sendPublicMessage({ op: "subscribe", args });
    }
  }

  private subscribePrivate() {
    if (!this.isAuthenticated || !this.wsPrivate) return;
    if (this.privateSubscribed) return;
    // "tpsl" is its own event, independent of "order": the two legs
    // attach asynchronously and are not reliably echoed on the same
    // "order" push.
    // BUG-0579: both names venue-proven live 2026-12-13 — balance pushes
    // arrive on ch "balance" ("wallet" never matched) and TP/SL pushes
    // on ch "tpsl" ("tp_sl" never matched). The venue also auto-
    // subscribes the private channels after login (pushes observed with
    // no subscribe sent); subscribing explicitly works either way.
    const channels = ["position", "order", "balance", "tpsl"];
    const args = channels.map((ch) => ({ ch }));
    const payload = { op: "subscribe", args: args };
    try {
      this.wsPrivate.send(JSON.stringify(payload));
      this.privateSubscribed = true;
    } catch (e) {
      logger.warn("network", "[WebSocket] Failed to send private subscribe", e);
    }
  }

  private sendSubscribe(ws: WebSocket, symbol: string, channel: string) {
    const payload = { op: "subscribe", args: [{ symbol, ch: channel }] };
    if (ws === this.wsPublic) {
      this.sendPublicMessage(payload);
    } else {
      try {
        ws.send(JSON.stringify(payload));
      } catch (e) {
        logger.warn("network", `[WebSocket] Failed to send subscribe for ${symbol}:${channel}`, e);
      }
    }
  }

  private sendUnsubscribe(ws: WebSocket, symbol: string, channel: string) {
    const payload = { op: "unsubscribe", args: [{ symbol, ch: channel }] };
    if (ws === this.wsPublic) {
      this.sendPublicMessage(payload);
    } else {
      try {
        ws.send(JSON.stringify(payload));
      } catch (e) {
        logger.warn("network", `[WebSocket] Failed to send unsubscribe for ${symbol}:${channel}`, e);
      }
    }
  }

  private resubscribePublic() {
    const args: { symbol: string, ch: string }[] = [];
    this.pendingSubscriptions.forEach((count, subKey) => {
      const [channel, symbol] = subKey.split(":");
      const bitunixChannel = this.getBitunixChannel(channel);
      if (bitunixChannel) {
        args.push({ symbol, ch: bitunixChannel });
      }
    });
    if (args.length > 0) {
      this.sendPublicMessage({ op: "subscribe", args });
    }
  }

  /**
   * Re-issues the wire subscription for every symbol a direct trade consumer
   * still holds a listener for.
   *
   * `destroy()` deliberately clears `pendingSubscriptions` (FEAT-0319: the
   * ledger re-issues everything it owns after `killAll()`), but
   * `tradeListeners` is a consumer registry, not a ledger one, and survives
   * the teardown. Without this replay the callback stays attached while the
   * venue is never told to stream the channel again, so trade data stops until
   * the consumer re-subscribes — which only happens on a symbol change.
   *
   * Reuses `subscribe()` and its presence/ref-count guard, so it is idempotent
   * and can never raise a channel's count above what the consumers asked for.
   */
  private replayTradeSubscriptions() {
    if (this.isDestroyed) return;
    for (const symbol of this.tradeListeners.keys()) {
      if (!this.pendingSubscriptions.has(`trade:${symbol}`)) {
        this.subscribe(symbol, "trade");
      }
    }
  }

  private queueSubscription(symbol: string, ch: string, op: "subscribe" | "unsubscribe") {
    if (op === "subscribe") {
      const unsubIndex = this.pendingUnsubscribes.findIndex(item => item.symbol === symbol && item.ch === ch);
      if (unsubIndex !== -1) {
        this.pendingUnsubscribes.splice(unsubIndex, 1);
      } else {
        const subExists = this.pendingSubscribes.some(item => item.symbol === symbol && item.ch === ch);
        if (!subExists) {
          this.pendingSubscribes.push({ symbol, ch });
        }
      }
    } else {
      const subIndex = this.pendingSubscribes.findIndex(item => item.symbol === symbol && item.ch === ch);
      if (subIndex !== -1) {
        this.pendingSubscribes.splice(subIndex, 1);
      } else {
        const unsubExists = this.pendingUnsubscribes.some(item => item.symbol === symbol && item.ch === ch);
        if (!unsubExists) {
          this.pendingUnsubscribes.push({ symbol, ch });
        }
      }
    }
    this.scheduleBatch();
  }

  private scheduleBatch() {
    if (this.batchTimer) return;
    this.batchTimer = setTimeout(() => {
      this.batchTimer = null;
      this.processBatch();
    }, 50);
  }

  private processBatch() {
    if (this.isDestroyed) return;

    if (this.pendingUnsubscribes.length > 0) {
      const payload = { op: "unsubscribe", args: [...this.pendingUnsubscribes] };
      this.sendPublicMessage(payload);
      this.pendingUnsubscribes = [];
    }

    if (this.pendingSubscribes.length > 0) {
      const payload = { op: "subscribe", args: [...this.pendingSubscribes] };
      this.sendPublicMessage(payload);
      this.pendingSubscribes = [];
    }
  }

  // Only serialised, never read — the honest input type is unknown, not any.
  private sendPublicMessage(payload: unknown) {
    this.publicMessageQueue.push(JSON.stringify(payload));
    this.processPublicMessageQueue();
  }

  private processPublicMessageQueue() {
    if (this.publicMessageTimer) return;
    if (this.publicMessageQueue.length === 0) return;
    if (!this.wsPublic || this.wsPublic.readyState !== WebSocket.OPEN) {
      this.publicMessageQueue = [];
      return;
    }

    const now = Date.now();
    const elapsed = now - this.lastPublicSendTime;
    const waitTime = Math.max(0, this.MIN_SEND_INTERVAL - elapsed);

    if (waitTime === 0) {
      const msg = this.publicMessageQueue.shift();
      if (msg) {
        try {
          this.wsPublic.send(msg);
          this.lastPublicSendTime = Date.now();
        } catch (e) {
          logger.warn("network", "[BitunixWS] Failed to send message from queue", e);
        }
      }
      if (this.publicMessageQueue.length > 0) {
        this.publicMessageTimer = setTimeout(() => {
          this.publicMessageTimer = null;
          this.processPublicMessageQueue();
        }, this.MIN_SEND_INTERVAL);
      }
    } else {
      this.publicMessageTimer = setTimeout(() => {
        this.publicMessageTimer = null;
        this.processPublicMessageQueue();
      }, waitTime);
    }
  }

  private handleInternalError(type: "public" | "private", error: unknown) {
    const now = Date.now();

    if (type === "public") {
      if (now - this.lastErrorTimePublic > this.ERROR_WINDOW_MS) {
        this.errorCountPublic = 0;
      }
      this.errorCountPublic++;
      this.lastErrorTimePublic = now;

      if (this.errorCountPublic >= this.ERROR_THRESHOLD) {
        logger.warn("network", `[WebSocket] Public: Excessive errors (${this.errorCountPublic}), forcing reconnect.`);
        // NOTE: We do not reset the error counter here to ensure that if the new connection
        // fails immediately, we catch it quickly without waiting for another threshold.
        // The counter will only reset if the connection is stable for ERROR_WINDOW_MS.
        this.cleanup("public");
        this.scheduleReconnect("public");
      }
    } else {
      if (now - this.lastErrorTimePrivate > this.ERROR_WINDOW_MS) {
        this.errorCountPrivate = 0;
      }
      this.errorCountPrivate++;
      this.lastErrorTimePrivate = now;

      if (this.errorCountPrivate >= this.ERROR_THRESHOLD) {
        logger.warn("network", `[WebSocket] Private: Excessive errors (${this.errorCountPrivate}), forcing reconnect.`);
        this.cleanup("private");
        this.scheduleReconnect("private");
      }
    }

    logger.warn("network", `[WebSocket] ${type} error handled`, error);
  }
}

export const bitunixWs = new BitunixWebSocketService();

// --- Type Guards for Fast Path ---
// Helper to check for safe primitives (string or number)
const isSafe = (v: unknown): v is string | number => {
  if (typeof v === 'string') return true;
  if (typeof v === 'number') return !isNaN(v) && isFinite(v);
  return false;
};

/** What handleMessage's fast path actually reads off a trade payload. */
interface SafeTradeShape {
  p: string | number;
  v: string | number;
}

export function isTradeData(d: unknown): d is SafeTradeShape {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
  const obj = d as Record<string, unknown>;
  // Bitunix trade format: { p: "price", v: "vol", s: "side", t: ts }
  // OR { lastPrice, volume, side } fallbacks
  
  // Strict Safety Checks
  const p = obj.p ?? obj.lastPrice ?? obj.price;
  const v = obj.v ?? obj.volume ?? obj.amount;
  // Side can be anything truthy usually, but safer to check existence
  // const s = d.s ?? d.side; // Unused but good to know it exists

  if (p === undefined || !isSafe(p)) return false;
  if (v === undefined || !isSafe(v)) return false;

  return true;
}
