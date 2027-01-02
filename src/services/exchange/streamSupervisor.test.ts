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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { logger } from "../logger";
import { StreamSupervisor, type StreamHealth, type StreamKind } from "./streamSupervisor";

function setup(kind: StreamKind = "market") {
  const seen: StreamHealth[] = [];
  const socket = {
    wanted: true,
    pings: 0,
    drops: 0,
    opens: [] as number[],
    isWanted: () => socket.wanted,
    ping: () => {
      socket.pings++;
    },
    drop: () => {
      socket.drops++;
    },
    open: () => {
      socket.opens.push(Date.now());
      supervisor.attempt();
    },
  };
  const supervisor = new StreamSupervisor(kind, socket, (health) => seen.push(health));
  return { socket, supervisor, health: () => seen.at(-1) };
}

function connect(supervisor: StreamSupervisor) {
  supervisor.start();
  supervisor.attempt();
  supervisor.opened();
  supervisor.frame();
}

function stream(supervisor: StreamSupervisor, ms: number) {
  for (let t = 0; t < ms; t += 200) {
    vi.advanceTimersByTime(200);
    supervisor.frame();
  }
}

describe("StreamSupervisor", () => {
  const live: StreamSupervisor[] = [];
  const make = (kind?: StreamKind) => {
    const made = setup(kind);
    live.push(made.supervisor);
    return made;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    // The midpoint of the jitter: delays are exactly their nominal value.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    live.splice(0).forEach((supervisor) => supervisor.stop());
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is live with the first frame, not with the open socket", () => {
    const { supervisor, health } = make();
    supervisor.start();
    supervisor.attempt();
    supervisor.opened();
    expect(health()).toBe("quiet");
    supervisor.frame();
    expect(health()).toBe("live");
  });

  it("turns quiet after 1.5 s without data, dead after 5 s, live with the next frame", () => {
    const { supervisor, health } = make();
    connect(supervisor);
    vi.advanceTimersByTime(1250);
    expect(health()).toBe("live");
    vi.advanceTimersByTime(500);
    expect(health()).toBe("quiet");
    vi.advanceTimersByTime(3500);
    expect(health()).toBe("dead");
    supervisor.frame();
    expect(health()).toBe("live");
  });

  it("asks nothing of a socket that keeps sending, apart from the latency ping", () => {
    const { socket, supervisor } = make();
    connect(supervisor);
    const before = socket.pings;
    stream(supervisor, 20_000);
    expect(socket.pings - before).toBeLessThanOrEqual(4);
    expect(socket.drops).toBe(0);
  });

  it("pings a silent socket and replaces it after 3 s without an answer", () => {
    const { socket, supervisor } = make();
    connect(supervisor);
    const before = socket.pings;
    vi.advanceTimersByTime(1000);
    expect(socket.pings).toBeGreaterThan(before);
    vi.advanceTimersByTime(1500);
    expect(socket.drops).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(socket.drops).toBe(1);
    expect(socket.opens).toHaveLength(1);
  });

  it("keeps a socket whose pings are answered, even without any data", () => {
    const { socket, supervisor, health } = make("account");
    connect(supervisor);
    socket.ping = () => {
      setTimeout(() => supervisor.frame(), 300);
    };
    vi.advanceTimersByTime(60_000);
    expect(socket.drops).toBe(0);
    expect(health()).toBe("live");
  });

  it("does not take the browser's word for the network", () => {
    vi.stubGlobal("navigator", { onLine: false });
    const { socket, supervisor, health } = make();
    connect(supervisor);
    stream(supervisor, 2000);
    expect(health()).toBe("live");
    vi.advanceTimersByTime(4000);
    expect(socket.opens.length).toBeGreaterThan(0);
  });

  it("is quiet at once when the socket closes, and reopens at once", () => {
    const { socket, supervisor, health } = make();
    connect(supervisor);
    stream(supervisor, 11_000);
    supervisor.lost(true);
    expect(health()).toBe("quiet");
    vi.advanceTimersByTime(250);
    expect(socket.opens).toHaveLength(1);
  });

  it("retries every second, later every 5 s, and never gives up", () => {
    const { socket, supervisor } = make();
    socket.open = () => {
      socket.opens.push(Date.now());
      supervisor.attempt();
      supervisor.lost(true);
    };
    supervisor.start();
    vi.advanceTimersByTime(20_000);
    expect(socket.opens.length).toBeGreaterThanOrEqual(19);
    vi.advanceTimersByTime(600_000);
    const [previous, last] = socket.opens.slice(-2);
    expect(last - previous).toBe(5000);
    expect(Date.now() - last).toBeLessThanOrEqual(5000);
  });

  it("abandons an attempt that hangs for 10 s", () => {
    const { socket, supervisor } = make();
    supervisor.start();
    supervisor.attempt();
    vi.advanceTimersByTime(9750);
    expect(socket.drops).toBe(0);
    vi.advanceTimersByTime(500);
    expect(socket.drops).toBe(1);
    vi.advanceTimersByTime(250);
    expect(socket.opens).toHaveLength(1);
  });

  it("pauses when the venue keeps dropping fresh connections", () => {
    const { socket, supervisor } = make();
    socket.open = () => {
      socket.opens.push(Date.now());
      supervisor.attempt();
      supervisor.opened();
      supervisor.frame();
      supervisor.lost(true);
    };
    supervisor.start();
    vi.advanceTimersByTime(20_000);
    expect(socket.opens).toHaveLength(5);
    vi.advanceTimersByTime(30_000);
    expect(socket.opens).toHaveLength(6);
  });

  it("retries at once when the browser says the network is back", () => {
    vi.stubGlobal("window", new EventTarget());
    const { socket, supervisor } = make();
    supervisor.start();
    supervisor.attempt();
    window.dispatchEvent(new Event("online"));
    expect(socket.opens).toHaveLength(1);
  });

  it("opens no further socket for online events within the retry delay (BUG-1106)", () => {
    vi.stubGlobal("window", new EventTarget());
    const { socket, supervisor } = make();
    supervisor.start();
    supervisor.attempt();
    window.dispatchEvent(new Event("online"));
    expect(socket.opens).toHaveLength(1);

    vi.advanceTimersByTime(500);
    window.dispatchEvent(new Event("online"));
    expect(socket.opens).toHaveLength(1);

    vi.advanceTimersByTime(500);
    window.dispatchEvent(new Event("online"));
    expect(socket.opens).toHaveLength(2);
  });

  it("spaces online events by the slow delay once retries are slow (BUG-1106)", () => {
    vi.stubGlobal("window", new EventTarget());
    const { socket, supervisor } = make();
    supervisor.start();
    for (let i = 0; i < 31; i++) {
      supervisor.attempt();
      supervisor.lost();
    }
    window.dispatchEvent(new Event("online"));
    const opens = socket.opens.length;

    vi.advanceTimersByTime(2000);
    window.dispatchEvent(new Event("online"));
    expect(socket.opens).toHaveLength(opens);

    vi.advanceTimersByTime(3000);
    window.dispatchEvent(new Event("online"));
    expect(socket.opens).toHaveLength(opens + 1);
  });

  it("counts an attempt dropped by an online event as a failure (BUG-1106)", () => {
    vi.stubGlobal("window", new EventTarget());
    const { socket, supervisor } = make();
    supervisor.start();
    for (let i = 0; i < 31; i++) {
      supervisor.attempt();
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(1000);
    }
    supervisor.attempt();
    const opens = socket.opens.length;

    // Slow retries by now: 3 s after the last accepted event is too early.
    vi.advanceTimersByTime(2000);
    window.dispatchEvent(new Event("online"));
    expect(socket.opens).toHaveLength(opens);
  });

  it("drops a socket nobody wants and does not reopen it", () => {
    const { socket, supervisor, health } = make();
    connect(supervisor);
    socket.wanted = false;
    vi.advanceTimersByTime(10_000);
    expect(socket.drops).toBe(1);
    expect(socket.opens).toHaveLength(0);
    expect(health()).toBe("dead");
  });

  it("spreads the retry delay by ±20% (BUG-0789)", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { socket, supervisor } = make();
    connect(supervisor);
    supervisor.lost();
    // Between two ticks, so 800 ms and 1000 ms end on different ones.
    vi.advanceTimersByTime(350);
    supervisor.lost();
    const opens = socket.opens.length;

    // 0.8 × 1 s: the next attempt comes at the tick after 800 ms.
    vi.advanceTimersByTime(750);
    expect(socket.opens).toHaveLength(opens);
    vi.advanceTimersByTime(150);
    expect(socket.opens).toHaveLength(opens + 1);
  });

  it("keeps retrying when opening a socket throws", () => {
    const { socket, supervisor } = make();
    let calls = 0;
    socket.open = () => {
      calls++;
      throw new TypeError("no socket");
    };
    connect(supervisor);
    supervisor.lost();

    vi.advanceTimersByTime(60_000);

    // Thirty tries a second apart, then one every three.
    expect(calls).toBeGreaterThanOrEqual(35);
    expect(calls).toBeLessThanOrEqual(45);
  });

  it("keeps its failure count when start() is called for a new socket", () => {
    const { socket, supervisor } = make();
    connect(supervisor);
    supervisor.lost();
    // The second attempt is on its way.
    vi.advanceTimersByTime(1000);
    supervisor.start();
    supervisor.lost();
    vi.advanceTimersByTime(1000);
    const opens = socket.opens.length;
    supervisor.lost();

    // A forgotten failure would retry at once.
    vi.advanceTimersByTime(500);

    expect(socket.opens).toHaveLength(opens);
  });

  it("gives a silent private socket 4 s before replacing it", () => {
    const { socket, supervisor } = make("account");
    connect(supervisor);
    vi.advanceTimersByTime(3750);
    expect(socket.drops).toBe(0);
    vi.advanceTimersByTime(750);
    expect(socket.drops).toBe(1);
  });

  it("gives a socket that has not delivered yet 6 s", () => {
    const { socket, supervisor } = make();
    supervisor.start();
    supervisor.attempt();
    supervisor.opened();
    vi.advanceTimersByTime(5750);
    expect(socket.drops).toBe(0);
    vi.advanceTimersByTime(500);
    expect(socket.drops).toBe(1);
  });

  const failTimes = (
    socket: ReturnType<typeof setup>["socket"],
    supervisor: StreamSupervisor,
    times: number,
  ) => {
    supervisor.start();
    for (let i = 0; i < times; i++) {
      supervisor.attempt();
      supervisor.lost();
    }
    return socket.opens.length;
  };

  it("keeps the slow cadence when the browser reports online", () => {
    vi.stubGlobal("window", new EventTarget());
    const { socket, supervisor } = make();
    failTimes(socket, supervisor, 31);
    window.dispatchEvent(new Event("online"));
    const opens = socket.opens.length;
    supervisor.lost();
    vi.advanceTimersByTime(2000);
    expect(socket.opens).toHaveLength(opens);
  });

  it("forgets failures on an explicit reconnect", () => {
    const { socket, supervisor } = make();
    const opens = failTimes(socket, supervisor, 31);
    supervisor.resetBudget();
    supervisor.attempt();
    supervisor.lost();
    vi.advanceTimersByTime(250);
    expect(socket.opens).toHaveLength(opens + 1);
  });

  it("forgets failures after a stable connection", () => {
    const { socket, supervisor } = make();
    failTimes(socket, supervisor, 31);
    supervisor.attempt();
    supervisor.opened();
    stream(supervisor, 11_000);
    const opens = socket.opens.length;
    supervisor.lost();
    vi.advanceTimersByTime(250);
    expect(socket.opens).toHaveLength(opens + 1);
  });

  it("logs once when it starts to pause", () => {
    const warn = vi.spyOn(logger, "warn");
    const { supervisor } = make();
    supervisor.start();
    for (let i = 0; i < 7; i++) {
      supervisor.attempt();
      supervisor.opened();
      supervisor.frame();
      supervisor.lost(true);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    // Forced: network logging is off by default.
    expect(warn).toHaveBeenCalledWith("network", expect.any(String), undefined, true);
  });

  it("watches again after stop and start", () => {
    const { socket, supervisor } = make();
    connect(supervisor);
    supervisor.stop();
    vi.advanceTimersByTime(10_000);
    expect(socket.drops).toBe(0);
    connect(supervisor);
    vi.advanceTimersByTime(3500);
    expect(socket.drops).toBe(1);
  });

  it("asks before it kills when the browser slowed the timers down", () => {
    const { socket, supervisor } = make();
    connect(supervisor);
    // A hidden tab: a minute passes, then a single tick runs.
    vi.setSystemTime(Date.now() + 60_000);
    vi.advanceTimersByTime(250);
    expect(socket.drops).toBe(0);
    vi.advanceTimersByTime(2500);
    expect(socket.drops).toBe(1);
  });
});
