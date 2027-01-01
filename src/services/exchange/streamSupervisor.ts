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

import type { WSStatus } from "../../stores/market/types";
import { logger } from "../logger";

/**
 * Keeps one venue socket open and says whether it is alive (ADR-0040).
 *
 * The frames the socket delivers are the only evidence. The browser's idea of
 * being online decides nothing: it stays "online" through most outages.
 * Every venue uses this class; a venue supplies the four verbs of
 * `SupervisedSocket` and reports `opened`, `frame` and `lost`.
 */

/** `live`: data arrives. `quiet`: a gap longer than normal. `dead`: gone. */
export type StreamHealth = "live" | "quiet" | "dead";

/**
 * `market` streams send several frames a second, `account` streams say nothing
 * while nothing happens and are only ever heard through their pings.
 */
export type StreamKind = "market" | "account";

export interface SupervisedSocket {
  /** False while the venue is not the selected one, or not licensed. */
  isWanted(): boolean;
  /** Send the venue's keepalive; its answer arrives as a frame. */
  ping(): void;
  /** Close the socket without forgetting its subscriptions. */
  drop(): void;
  /** Open a new socket, calling `attempt()` if one is actually created. */
  open(): void;
}

export const STREAM_TIMING = {
  tickMs: 250,
  /** VPN and mobile handshakes can take well over 4 s. */
  connectTimeoutMs: 10_000,
  /** Keepalive interval while data flows, for the latency reading. */
  pingEveryMs: 5000,
  pingSpacingMs: 1000,
  /** A connection that lasted this long clears the failure counters. */
  stableAfterMs: 10_000,
  retryMs: 1000,
  /** Both sockets of a venue together stay under 300 attempts in 5 minutes. */
  slowRetryMs: 5000,
  fastRetries: 30,
  /** A venue that keeps closing fresh connections may block the address. */
  rejectionsBeforePause: 5,
  rejectedRetryMs: 30_000,
  /** A socket that has not delivered yet gets longer than an established one. */
  firstFrameMs: 6000,
  market: { pingIdleMs: 500, quietMs: 1500, restartMs: 3000, deadMs: 5000 },
  account: { pingIdleMs: 500, quietMs: 3000, restartMs: 4000, deadMs: 5000 },
} as const;

/** The status the stores carry for a given health. */
export function toStreamStatus(health: StreamHealth, hadData: boolean): WSStatus {
  if (health === "live") return "connected";
  if (health === "dead") return "disconnected";
  return hadData ? "reconnecting" : "connecting";
}

export class StreamSupervisor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private phase: "waiting" | "connecting" | "open" = "waiting";
  /** A frame arrived on the current socket. */
  private fresh = false;
  private lastFrameAt = 0;
  private openedAt = 0;
  private attemptAt = 0;
  private nextAttemptAt = 0;
  private lastPingAt = 0;
  /** Time of the oldest ping no frame has answered yet. */
  private askedAt: number | null = null;
  private failures = 0;
  private rejections = 0;
  private lastOnlineAt = 0;
  private dropped = false;
  private health: StreamHealth | null = null;
  private hadData = false;

  constructor(
    private readonly kind: StreamKind,
    private readonly socket: SupervisedSocket,
    private readonly onHealth: (health: StreamHealth, hadData: boolean) => void,
  ) {}

  /** An explicit connect by the user or the app forgets earlier failures. */
  resetBudget(): void {
    this.failures = 0;
    this.rejections = 0;
  }

  /** While true the supervisor decides when the next socket is opened. */
  get running(): boolean {
    return this.timer !== null;
  }

  /** Idempotent: a venue calls it before every socket it creates. */
  start(): void {
    if (this.timer !== null) return;
    this.resetBudget();
    this.hadData = false;
    const now = Date.now();
    this.phase = "waiting";
    this.fresh = false;
    this.dropped = false;
    this.health = null;
    this.lastFrameAt = now;
    this.nextAttemptAt = now + STREAM_TIMING.retryMs;
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
    }
    this.timer = setInterval(this.tick, STREAM_TIMING.tickMs);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
    }
    this.phase = "waiting";
    this.fresh = false;
    this.health = null;
  }

  /** A new socket was created. */
  attempt(): void {
    this.phase = "connecting";
    this.attemptAt = Date.now();
    this.dropped = false;
    this.fresh = false;
    this.askedAt = null;
    this.report();
  }

  /** The socket is open. Ask at once, so the first frame comes quickly. */
  opened(): void {
    this.phase = "open";
    this.openedAt = Date.now();
    this.askedAt = null;
    this.lastPingAt = 0;
    this.ask(this.openedAt);
  }

  frame(): void {
    const now = Date.now();
    this.lastFrameAt = now;
    this.askedAt = null;
    this.fresh = true;
    this.hadData = true;
    if (this.phase === "open" && now - this.openedAt >= STREAM_TIMING.stableAfterMs) {
      this.failures = 0;
      this.rejections = 0;
    }
    this.report();
  }

  /** The socket is gone. `byVenue` when the other side closed it. */
  lost(byVenue = false): void {
    if (this.phase === "waiting") return;
    const now = Date.now();
    if (this.phase === "open") {
      if (now - this.openedAt >= STREAM_TIMING.stableAfterMs) {
        this.failures = 0;
        this.rejections = 0;
      } else if (byVenue && ++this.rejections === STREAM_TIMING.rejectionsBeforePause) {
        logger.warn("network", "[StreamSupervisor] The venue keeps closing new connections, pausing", undefined, true);
      }
    }
    this.failures++;
    this.phase = "waiting";
    this.fresh = false;
    this.nextAttemptAt = now + this.retryDelay();
    this.report();
  }

  /** BUG-0789: sockets that failed together must not return together. */
  private retryDelay(): number {
    return this.baseDelay() * (0.8 + Math.random() * 0.4);
  }

  private baseDelay(): number {
    if (this.rejections >= STREAM_TIMING.rejectionsBeforePause) {
      return STREAM_TIMING.rejectedRetryMs;
    }
    if (this.failures === 1) return 0;
    return this.failures <= STREAM_TIMING.fastRetries
      ? STREAM_TIMING.retryMs
      : STREAM_TIMING.slowRetryMs;
  }

  private ask(now: number): void {
    this.lastPingAt = now;
    this.askedAt ??= now;
    this.socket.ping();
  }

  private readonly handleOnline = (): void => {
    if (this.phase === "open" && this.fresh) return;
    if (this.rejections >= STREAM_TIMING.rejectionsBeforePause) return;
    // BUG-1106: a flapping network repeats the event; it must not outrun the
    // retry delay.
    const now = Date.now();
    const spacing =
      this.failures > STREAM_TIMING.fastRetries ? STREAM_TIMING.slowRetryMs : STREAM_TIMING.retryMs;
    if (now - this.lastOnlineAt < spacing) return;
    this.lastOnlineAt = now;
    // The attempt given up here counts like any other failed one: a venue's
    // teardown detaches `onclose`, so nothing else would report it and a
    // flapping network would never reach the slow retries.
    this.lost();
    this.socket.drop();
    this.nextAttemptAt = now;
    this.tick();
  };

  private readonly tick = (): void => {
    const now = Date.now();

    if (!this.socket.isWanted()) {
      if (!this.dropped) {
        this.dropped = true;
        this.socket.drop();
        this.phase = "waiting";
        this.fresh = false;
      }
      this.report("dead");
      return;
    }
    this.dropped = false;

    if (this.phase === "open") {
      this.watch(now);
    } else if (this.phase === "connecting") {
      if (now - this.attemptAt >= STREAM_TIMING.connectTimeoutMs) {
        this.lost();
        this.socket.drop();
      }
    } else if (now >= this.nextAttemptAt) {
      this.nextAttemptAt = now + STREAM_TIMING.retryMs;
      // A venue that cannot even build a socket is retried like any other.
      try {
        this.socket.open();
      } catch (error) {
        logger.warn("network", "[StreamSupervisor] Opening a socket failed", error);
        this.attempt();
        this.lost();
      }
    }
    this.report();
  };

  private watch(now: number): void {
    const { pingIdleMs } = STREAM_TIMING[this.kind];
    const restartMs = this.fresh ? STREAM_TIMING[this.kind].restartMs : STREAM_TIMING.firstFrameMs;
    const silent = now - Math.max(this.lastFrameAt, this.openedAt);

    // Silence alone is not enough: a ping must have had its time to come back.
    // A hidden tab runs timers rarely, and killing on the first look would
    // drop a healthy account stream.
    if (
      silent >= restartMs &&
      this.askedAt !== null &&
      now - this.askedAt >= restartMs - 2 * pingIdleMs
    ) {
      this.lost();
      this.socket.drop();
      return;
    }

    const due = silent >= pingIdleMs || now - this.lastPingAt >= STREAM_TIMING.pingEveryMs;
    if (due && now - this.lastPingAt >= STREAM_TIMING.pingSpacingMs) this.ask(now);
  }

  private report(forced?: StreamHealth): void {
    if (this.timer === null) return;
    const { quietMs, deadMs } = STREAM_TIMING[this.kind];
    const silent = Date.now() - this.lastFrameAt;
    const health =
      forced ?? (silent >= deadMs ? "dead" : !this.fresh || silent >= quietMs ? "quiet" : "live");
    if (health === this.health) return;
    this.health = health;
    this.onHealth(health, this.hadData);
  }
}
