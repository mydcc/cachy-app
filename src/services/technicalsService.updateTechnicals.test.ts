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

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Decimal } from "decimal.js";
import type { IndicatorSettings, Kline } from "./technicalsTypes";

vi.mock("$app/env", () => ({
  browser: true,
  dev: true,
}));

interface WorkerMessage {
  type: string;
  id?: string;
  payload: Record<string, unknown>;
}

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  messages: WorkerMessage[] = [];

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(message: WorkerMessage): void {
    this.messages.push(structuredClone(message));
    queueMicrotask(() => {
      this.onmessage?.({
        data: {
          id: message.id,
          type: "RESULT",
          payload: {
            oscillators: [],
            movingAverages: [],
            summary: { buy: 0, sell: 0, neutral: 0, action: "Neutral" },
          },
        },
      } as MessageEvent);
    });
  }

  terminate(): void {}
}

import { technicalsService } from "./technicalsService";

function kline(): Kline {
  return {
    time: 1_700_000_000_000,
    open: new Decimal(100),
    high: new Decimal(101),
    low: new Decimal(99),
    close: new Decimal(100.5),
    volume: new Decimal(1000),
  };
}

describe("technicalsService.updateTechnicals", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards the indicator settings into the worker UPDATE payload", async () => {
    const settings = {
      historyLimit: 750,
      rsi: { enabled: false, length: 14 },
    } as unknown as IndicatorSettings;

    await technicalsService.updateTechnicals("BTCUSDT", "1h", kline(), settings);

    expect(FakeWorker.instances).toHaveLength(1);
    const updateMessage = FakeWorker.instances[0].messages.find(
      (message) => message.type === "UPDATE",
    );
    expect(updateMessage).toBeDefined();
    expect(updateMessage?.payload.settings).toEqual(settings);
  });
});
