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
 *
 * BUG-0474: schema validation sits in front of the lenient parsers. A batch
 * mixing a valid action with an invalid one must apply the valid action and
 * drop the invalid one with a warning — on both the regex path and the
 * tool-call buffer path — so garbage never reaches `executeAction`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/appAuth", () => ({
  appFetch: vi.fn(),
}));

import { appFetch } from "../lib/appAuth";
import { app } from "../services/app";
import { aiState } from "./ai.svelte";
import { settingsState } from "./settings.svelte";
import { tradeState } from "./trade.svelte";
import { AI_ALLOWED_ACTIONS_DEFAULT } from "../lib/ai/actionPolicy";

function streamResponse(content: string): Response {
  const encoder = new TextEncoder();
  const payload =
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n` +
    `data: [DONE]\n\n`;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function actionBatch(actions: unknown[]): string {
  return `Here is the plan.\n\`\`\`json\n${JSON.stringify(actions)}\n\`\`\``;
}

describe("AI action schema validation (BUG-0474)", () => {
  beforeEach(() => {
    vi.mocked(appFetch).mockReset();
    aiState.messages = [];
    aiState.pendingActions = new Map();
    aiState.error = null;

    tradeState.symbol = "";
    settingsState.showTechnicals = false;
    settingsState.enableCmcContext = false;
    settingsState.enableNewsAnalysis = false;
    settingsState.aiConfirmActions = false;
    settingsState.aiAllowedActions = [
      ...AI_ALLOWED_ACTIONS_DEFAULT,
      "setLeverage",
    ];
    settingsState.userProviders = [
      {
        id: "test-provider",
        label: "Test",
        flavor: "openai-chat",
        baseUrl: "https://example.test/v1",
        model: "test-model",
        apiKey: "sk-test",
        allowServerRelay: true,
      },
    ];
    settingsState.activeProviderId = "test-provider";
    settingsState.aiProvider = "openai";
  });

  it("drops setLeverage with a non-numeric value instead of queueing it", async () => {
    const before = tradeState.leverage;
    vi.mocked(appFetch).mockResolvedValue(
      streamResponse(actionBatch([{ action: "setLeverage", value: "high" }])),
    );

    await aiState.sendMessage("set leverage high");

    // Nothing to confirm: the invalid action never reaches the queue …
    expect(aiState.pendingActions.size).toBe(0);
    // … and confirming nothing keeps the leverage untouched (today the
    // "high" string would queue and confirm into "0" via parseAiValue).
    expect(tradeState.leverage).toBe(before);
    expect(
      aiState.messages.some(
        (message) =>
          message.role === "system" &&
          message.content.includes("setLeverage"),
      ),
    ).toBe(true);
  });

  it("refuses an ambiguous price visibly instead of guessing it (BUG-1067)", async () => {
    tradeState.entryPrice = "100";
    vi.mocked(appFetch).mockResolvedValue(
      streamResponse(actionBatch([{ action: "setEntryPrice", value: "65,000" }])),
    );

    await aiState.sendMessage("set entry");

    expect(aiState.pendingActions.size).toBe(0);
    expect(tradeState.entryPrice).toBe("100");
    expect(
      aiState.messages.some(
        (message) =>
          message.role === "system" && message.content.includes("setEntryPrice"),
      ),
    ).toBe(true);
  });

  it("reports an action it could not apply as not executed", () => {
    const execute = (action: unknown) =>
      (aiState as unknown as { executeAction(a: unknown, c: boolean): boolean })
        .executeAction(action, false);

    expect(execute({ action: "setTakeProfit", index: 99, value: 1 })).toBe(false);
    tradeState.isPositionSizeLocked = true;
    try {
      expect(execute({ action: "setRisk", value: 1 })).toBe(false);
    } finally {
      tradeState.isPositionSizeLocked = false;
    }
  });

  const targetsSnapshot = () => JSON.stringify(tradeState.targets);
  const run = (action: unknown) =>
    (aiState as unknown as { executeAction(a: unknown, c: boolean): boolean })
      .executeAction(action, false);
  const threeTargets = () => {
    tradeState.targets = [
      { price: "110", percent: "40", isLocked: false },
      { price: "120", percent: "30", isLocked: false },
      { price: "130", percent: "20", isLocked: false },
    ];
  };

  it("removes no take-profit and redistributes nothing for TP1 or an unknown index", () => {
    threeTargets();
    const before = targetsSnapshot();

    expect(run({ action: "removeTakeProfit", index: 0 })).toBe(false);
    expect(run({ action: "removeTakeProfit", index: 99 })).toBe(false);
    expect(targetsSnapshot()).toBe(before);
  });

  it("writes neither field of a take-profit when one is unreadable", () => {
    threeTargets();
    const before = targetsSnapshot();

    expect(run({ action: "setTakeProfit", index: 1, value: "125", percent: "1,250" })).toBe(false);
    expect(run({ action: "addTakeProfit", value: "65,000" })).toBe(false);
    expect(targetsSnapshot()).toBe(before);
  });

  it("applies nothing from a confirmed batch when one action cannot be applied", async () => {
    settingsState.aiConfirmActions = true;
    settingsState.aiAllowedActions = [...AI_ALLOWED_ACTIONS_DEFAULT, "setRisk"];
    tradeState.entryPrice = "100";
    tradeState.stopLossPrice = "90";
    vi.mocked(appFetch).mockResolvedValue(
      streamResponse(
        actionBatch([
          { action: "setEntryPrice", value: "200" },
          { action: "setRisk", value: "2" },
        ]),
      ),
    );
    await aiState.sendMessage("new setup");
    const [id] = [...aiState.pendingActions.keys()];

    tradeState.isPositionSizeLocked = true;
    try {
      aiState.confirmAction(id);
    } finally {
      tradeState.isPositionSizeLocked = false;
    }

    expect(tradeState.entryPrice).toBe("100");
    expect(aiState.pendingActions.size).toBe(0);
    expect(
      aiState.messages.some(
        (message) => message.role === "system" && message.content.includes("setRisk"),
      ),
    ).toBe(true);
  });

  it("restores the lock and recalculates after taking a batch back", async () => {
    settingsState.aiAllowedActions = [
      ...AI_ALLOWED_ACTIONS_DEFAULT,
      "setRisk",
      "removeTakeProfit",
    ];
    tradeState.targets = [
      { price: "110", percent: "40", isLocked: false },
      { price: "120", percent: "30", isLocked: false },
      { price: "130", percent: "30", isLocked: false },
    ];
    vi.mocked(appFetch).mockResolvedValue(
      streamResponse(
        actionBatch([
          { action: "setRisk", value: "2" },
          { action: "removeTakeProfit", index: 2 },
        ]),
      ),
    );
    await aiState.sendMessage("new setup");
    const [id] = [...aiState.pendingActions.keys()];

    const rowsAtCalculation: number[] = [];
    const lockAtCalculation: boolean[] = [];
    tradeState.isPositionSizeLocked = true;
    // Stands in for a failed sizing, which drops the lock on the half batch.
    const calculate = vi.spyOn(app, "calculateAndDisplay").mockImplementation(() => {
      lockAtCalculation.push(tradeState.isPositionSizeLocked);
      tradeState.isPositionSizeLocked = false;
      rowsAtCalculation.push(tradeState.targets.length);
    });
    try {
      aiState.confirmAction(id);
      expect(rowsAtCalculation[0]).toBe(2);
      expect(rowsAtCalculation.at(-1)).toBe(3);
      expect(lockAtCalculation.at(-1)).toBe(true);
    } finally {
      calculate.mockRestore();
      tradeState.isPositionSizeLocked = false;
    }
  });

  it("applies the valid action when a batch mixes valid and invalid", async () => {
    vi.mocked(appFetch).mockResolvedValue(
      streamResponse(
        actionBatch([
          { action: "setNotes", value: "watch the wick" },
          { action: "setLeverage", value: "high" },
        ]),
      ),
    );

    await aiState.sendMessage("mixed batch");

    expect(tradeState.tradeNotes).toBe("watch the wick");
    expect(aiState.pendingActions.size).toBe(0);
    expect(tradeState.leverage).not.toBe("0");
  });

  it("drops a hostile setSymbol before it can reach tradeState", async () => {
    // setSymbol is permission-blocked today, but the validator must refuse
    // the shape on its own so a future catalog change cannot replay it.
    const { validateAiAction } = await import("../lib/ai/actionValidation");
    expect(
      validateAiAction({ action: "setSymbol", value: "../../etc/passwd" }),
    ).toBeNull();

    vi.mocked(appFetch).mockResolvedValue(
      streamResponse(
        actionBatch([{ action: "setSymbol", value: "../../etc/passwd" }]),
      ),
    );

    await aiState.sendMessage("switch symbol");

    expect(tradeState.symbol).toBe("");
    expect(aiState.pendingActions.size).toBe(0);
  });
});
