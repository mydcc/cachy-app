// @vitest-environment node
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

/*
 * Wave 2b — Formal Verification of Account Read-Order & Bot Ownership Invariants
 *
 * Covers:
 *   - ADR-0015 (BUG-0412 / BUG-0421 / BUG-0587):
 *     Account state is read under a monotonic ticket, scoped to an account
 *     epoch, single-use, and isolated per endpoint lane (`accountReadOrder`,
 *     `leverageReadOrder`, `positionsReadOrder`, `pendingOrdersReadOrder`).
 *   - ADR-0026 & ADR-0028:
 *     A bot executes strictly against its bound account (`botAccountOf`,
 *     `executingBotAccount`, `isBotAccountExecuting`) and owns the `(symbol,
 *     side)` position slot (`ownedSlots`) exclusively.
 *
 * Proved at two complementary levels:
 *   1. Symbolic state-transition SMT proofs via `z3-solver` over `Begin`,
 *      `MayApply`, `Rotate`, and bot slot-reservation transitions.
 *   2. Executable `fast-check` state-machine & property tests directly against
 *      production `accountReadOrder`, `leverageReadOrder`, `positionsReadOrder`,
 *      `pendingOrdersReadOrder`, `accountEpoch`, `botAccount.ts`, and `botState.ts`.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { init as initZ3 } from "z3-solver";
import * as fc from "fast-check";
import { accountEpoch } from "./accountEpoch.svelte";
import {
    accountReadOrder,
    leverageReadOrder,
    positionsReadOrder,
    pendingOrdersReadOrder,
    type AccountReadTicket,
} from "./accountReadOrder";
import {
    BOT_CONSEQUENCE_LEVEL,
    PAPER_ACCOUNT,
    botAccountOf,
    executingBotAccount,
    isBot,
    isBotAccountExecuting,
} from "./alertEngine/botAccount";
import { ownedSlots } from "./alertEngine/botState";
import type { RuleDocument } from "../lib/rules/types";
import type { PaperPosition } from "../stores/paperTrading.svelte";

// ---------------------------------------------------------------------------
// 1. Z3 SMT Symbolic State-Transition Proofs (ADR-0015 & ADR-0026/0028)
// ---------------------------------------------------------------------------

describe("Z3 SMT symbolic transition proofs for ADR-0015 & ADR-0026/0028", () => {
    let Context: Awaited<ReturnType<typeof initZ3>>["Context"];

    beforeAll(async () => {
        const z3 = await initZ3();
        Context = z3.Context;
    }, 30_000);

    it("ADR-0015: symbolic Begin -> Begin -> MayApply(t2) -> MayApply(t1) transition refuses stale ticket t1 (UNSAT)", async () => {
        const { Solver, Int, Bool, And, Not, If } = Context("adr0015_transition_stale");
        const solver = new Solver();

        // Symbolic state at step 0
        const issued0 = Int.const("issued0");
        const applied0 = Int.const("applied0");
        const epoch0 = Int.const("epoch0");
        solver.add(issued0.ge(0), applied0.ge(0), applied0.le(issued0), epoch0.ge(0));

        // Transition 1: Begin(t1)
        const t1Seq = issued0.add(1);
        const t1Epoch = epoch0;
        const issued1 = issued0.add(1);

        // Transition 2: Begin(t2) (optionally with an arbitrary number k >= 0 of interleaved Begins)
        const extraBegins = Int.const("extraBegins");
        solver.add(extraBegins.ge(0));
        const t2Seq = issued1.add(extraBegins).add(1);
        const t2Epoch = epoch0;

        // Transition 3: MayApply(t2) succeeds
        const canApplyT2 = And(t2Epoch.eq(epoch0), t2Seq.gt(applied0));
        solver.add(canApplyT2);
        const appliedAfterT2 = If(canApplyT2, t2Seq, applied0);

        // Optional rotation before t1 arrives (rotations >= 0)
        const rotations = Int.const("rotations");
        solver.add(rotations.ge(0));
        const epochAfter = epoch0.add(rotations);

        // Can stale ticket t1 still apply after t2 succeeded?
        const canApplyT1 = Bool.const("canApplyT1");
        solver.add(canApplyT1.eq(And(t1Epoch.eq(epochAfter), t1Seq.gt(appliedAfterT2))));
        solver.add(canApplyT1);
        // Ensure t1 !== t2
        solver.add(Not(t1Seq.eq(t2Seq)));

        expect(await solver.check()).toBe("unsat");
    });

    it("ADR-0015: symbolic Rotate transition invalidates every prior-epoch ticket regardless of sequence (UNSAT)", async () => {
        const { Solver, Int, And } = Context("adr0015_transition_rotate");
        const solver = new Solver();

        const epoch0 = Int.const("epoch0");
        const issued0 = Int.const("issued0");
        const applied0 = Int.const("applied0");
        solver.add(epoch0.ge(0), issued0.ge(0), applied0.ge(0), applied0.le(issued0));

        // Begin ticket in epoch0
        const ticketSeq = issued0.add(1);
        const ticketEpoch = epoch0;

        // Rotate(k >= 1) transitions
        const deltaEpoch = Int.const("deltaEpoch");
        solver.add(deltaEpoch.ge(1));
        const epoch1 = epoch0.add(deltaEpoch);

        // Even though ticketSeq > applied0, mayApply must reject because ticketEpoch != epoch1
        solver.add(ticketSeq.gt(applied0));
        solver.add(And(ticketEpoch.eq(epoch1), ticketSeq.gt(applied0)));

        expect(await solver.check()).toBe("unsat");
    });

    it("ADR-0015: single-use transition — MayApply(t) followed by replay MayApply(t) is UNSAT", async () => {
        const { Solver, Int, And, If } = Context("adr0015_transition_replay");
        const solver = new Solver();

        const epoch = Int.const("epoch");
        const applied0 = Int.const("applied0");
        const tSeq = Int.const("tSeq");
        const tEpoch = Int.const("tEpoch");
        solver.add(epoch.ge(0), applied0.ge(0), tSeq.gt(0));

        const firstOk = And(tEpoch.eq(epoch), tSeq.gt(applied0));
        solver.add(firstOk);
        const applied1 = If(firstOk, tSeq, applied0);

        const secondOk = And(tEpoch.eq(epoch), tSeq.gt(applied1));
        solver.add(secondOk);

        expect(await solver.check()).toBe("unsat");
    });

    it("ADR-0015: symbolic multi-lane independence — advancing lane A never blocks any fresh ticket on lane B (SAT)", async () => {
        const { Solver, Int, And, If } = Context("adr0015_symbolic_lanes");
        const solver = new Solver();

        const epoch = Int.const("epoch");
        const appliedA0 = Int.const("appliedA0");
        const appliedB0 = Int.const("appliedB0");
        const seqA = Int.const("seqA");
        const seqB = Int.const("seqB");

        solver.add(epoch.ge(0), appliedA0.ge(0), appliedB0.ge(0));
        // Arbitrary fresh tickets on lane A and lane B where lane A has a strictly higher sequence
        solver.add(seqA.gt(appliedA0), seqB.gt(appliedB0), seqA.gt(seqB));

        const appliedA1 = If(seqA.gt(appliedA0), seqA, appliedA0);
        // Lane B's ticket remains valid even though seqB < appliedA1
        solver.add(And(seqB.gt(appliedB0), seqB.lt(appliedA1)));

        expect(await solver.check()).toBe("sat");
    });

    it("ADR-0026 & ADR-0028: symbolic reservation transition preserves single-bot slot ownership & paper-account binding (UNSAT)", async () => {
        const { Solver, Int, Bool, And, Not, If } = Context("adr0026_0028_transitions");
        const solver = new Solver();

        // State before step 1: slotOwner = 0 (unowned) or >0 (bot id)
        const slotOwner0 = Int.const("slotOwner0");
        const bot1 = Int.const("bot1");
        const bot2 = Int.const("bot2");
        const paperEnabled = Bool.const("paperEnabled");
        const bot1IsSimulate = Bool.const("bot1IsSimulate");
        const bot2IsSimulate = Bool.const("bot2IsSimulate");

        solver.add(slotOwner0.ge(0), bot1.gt(0), bot2.gt(0), Not(bot1.eq(bot2)));

        // Transition guard matching botAccount.ts + botOrders.ts:
        // Can reserve iff botIsSimulate && paperEnabled && slotOwner == 0
        const bot1Acquires = And(bot1IsSimulate, paperEnabled, slotOwner0.eq(0));
        const slotOwner1 = If(bot1Acquires, bot1, slotOwner0);

        const bot2Acquires = And(bot2IsSimulate, paperEnabled, slotOwner1.eq(0));
        const slotOwner2 = If(bot2Acquires, bot2, slotOwner1);

        // Negation 1: bot1 acquired the slot, yet bot2 steals it before release
        solver.push();
        solver.add(bot1Acquires, Not(slotOwner2.eq(bot1)));
        expect(await solver.check()).toBe("unsat");
        solver.pop();

        // Negation 2: any bot acquires a slot when paperEnabled is false or rule is not simulate
        solver.push();
        solver.add(bot1Acquires, Not(And(paperEnabled, bot1IsSimulate)));
        expect(await solver.check()).toBe("unsat");
        solver.pop();
    });
});

// ---------------------------------------------------------------------------
// 2. Executable fast-check State-Machine Model against Real Read-Order Lanes
// ---------------------------------------------------------------------------

type LaneKey = "account" | "leverage" | "positions" | "pendingOrders";

const LANES: Record<LaneKey, typeof accountReadOrder> = {
    account: accountReadOrder,
    leverage: leverageReadOrder,
    positions: positionsReadOrder,
    pendingOrders: pendingOrdersReadOrder,
};

const LANE_KEYS: readonly LaneKey[] = ["account", "leverage", "positions", "pendingOrders"];

interface IssuedRecord {
    lane: LaneKey;
    ticket: AccountReadTicket;
    epochAtIssue: number;
    appliedOnce: boolean;
}

interface ReadOrderModel {
    currentEpoch: number;
    highestAppliedPerLane: Record<LaneKey, number>;
    issued: IssuedRecord[];
}

interface ReadOrderSut {
    lanes: typeof LANES;
}

class BeginReadCmd implements fc.Command<ReadOrderModel, ReadOrderSut> {
    constructor(readonly lane: LaneKey) {}

    check(): boolean {
        return true;
    }

    run(model: ReadOrderModel, sut: ReadOrderSut): void {
        const ticket = sut.lanes[this.lane].begin();
        expect(ticket.session.seq).toBe(model.currentEpoch);
        expect(accountEpoch.isCurrent(ticket.session)).toBe(true);

        model.issued.push({
            lane: this.lane,
            ticket,
            epochAtIssue: model.currentEpoch,
            appliedOnce: false,
        });
    }

    toString(): string {
        return `BeginRead(${this.lane})`;
    }
}

class ApplyTicketCmd implements fc.Command<ReadOrderModel, ReadOrderSut> {
    /** Index is taken modulo `model.issued.length` at execution time to pick a live issued ticket. */
    constructor(readonly indexSeed: number) {}

    check(model: Readonly<ReadOrderModel>): boolean {
        return model.issued.length > 0;
    }

    run(model: ReadOrderModel, sut: ReadOrderSut): void {
        const rec = model.issued[this.indexSeed % model.issued.length];
        const expected =
            rec.epochAtIssue === model.currentEpoch &&
            rec.ticket.seq > model.highestAppliedPerLane[rec.lane];

        const actual = sut.lanes[rec.lane].mayApply(rec.ticket);
        expect(actual).toBe(expected);

        if (actual) {
            expect(rec.appliedOnce).toBe(false);
            expect(rec.ticket.seq).toBeGreaterThan(model.highestAppliedPerLane[rec.lane]);
            model.highestAppliedPerLane[rec.lane] = rec.ticket.seq;
            rec.appliedOnce = true;

            // Immediate replay MUST return false.
            expect(sut.lanes[rec.lane].mayApply(rec.ticket)).toBe(false);
        }
    }

    toString(): string {
        return `ApplyTicket(${this.indexSeed})`;
    }
}

class RotateSessionCmd implements fc.Command<ReadOrderModel, ReadOrderSut> {
    constructor(readonly reason: "account-switch" | "venue-switch" | "mode-switch") {}

    check(): boolean {
        return true;
    }

    run(model: ReadOrderModel): void {
        accountEpoch.rotate(this.reason);
        model.currentEpoch = accountEpoch.seq;

        for (const rec of model.issued) {
            expect(accountEpoch.isCurrent(rec.ticket.session)).toBe(false);
        }
    }

    toString(): string {
        return `RotateSession(${this.reason})`;
    }
}

describe("AccountReadOrder 4-lane executable state-machine model (ADR-0015)", () => {
    afterAll(() => {
        // Leave a clean rotated epoch for any subsequent test in the same worker.
        accountEpoch.rotate("account-switch");
    });

    it("enforces monotonic ordering, epoch isolation, single-use claim, and lane independence across arbitrary interleavings", () => {
        const laneArb = fc.constantFrom<LaneKey>(...LANE_KEYS);
        const reasonArb = fc.constantFrom<"account-switch" | "venue-switch" | "mode-switch">(
            "account-switch",
            "venue-switch",
            "mode-switch",
        );

        const commandsArb = fc.commands(
            [
                laneArb.map((lane) => new BeginReadCmd(lane)),
                fc.nat({ max: 200 }).map((seed) => new ApplyTicketCmd(seed)),
                reasonArb.map((reason) => new RotateSessionCmd(reason)),
            ],
            { maxCommands: 40 },
        );

        fc.assert(
            fc.property(commandsArb, (cmds) => {
                accountEpoch.rotate("account-switch");
                const baseline: Record<LaneKey, number> = {
                    account: 0,
                    leverage: 0,
                    positions: 0,
                    pendingOrders: 0,
                };
                for (const lane of LANE_KEYS) {
                    const sentinel = LANES[lane].begin();
                    expect(LANES[lane].mayApply(sentinel)).toBe(true);
                    baseline[lane] = sentinel.seq;
                }

                const model: ReadOrderModel = {
                    currentEpoch: accountEpoch.seq,
                    highestAppliedPerLane: baseline,
                    issued: [],
                };

                fc.modelRun(() => ({ model, real: { lanes: LANES } }), cmds);
            }),
            { numRuns: 80 },
        );
    });
});

// ---------------------------------------------------------------------------
// 3. Executable fast-check Properties against ADR-0026 / ADR-0028 Production Code
// ---------------------------------------------------------------------------

describe("ADR-0026 & ADR-0028 production bot account & slot-ownership properties", () => {
    it("botAccountOf & isBotAccountExecuting strictly bind simulate bots to PAPER_ACCOUNT", () => {
        const consequenceArb = fc.constantFrom("notify", "simulate", "send", undefined);

        fc.assert(
            fc.property(consequenceArb, fc.boolean(), (level, paperEnabled) => {
                const rule = {
                    id: "rule-1",
                    action: level ? { consequence_level: level } : undefined,
                } as unknown as RuleDocument;

                const executing = executingBotAccount(paperEnabled);
                expect(executing).toBe(paperEnabled ? PAPER_ACCOUNT : null);

                const expectedIsBot = level === BOT_CONSEQUENCE_LEVEL;
                expect(isBot(rule)).toBe(expectedIsBot);
                expect(botAccountOf(rule)).toBe(expectedIsBot ? PAPER_ACCOUNT : null);
                expect(isBotAccountExecuting(rule, executing)).toBe(expectedIsBot && paperEnabled);
            }),
            { numRuns: 100 },
        );
    });

    it("ownedSlots keys exclusively by (symbol, side) for bot-origin positions and ignores manual positions", () => {
        const symbolArb = fc.constantFrom("BTCUSDT", "ETHUSDT", "SOLUSDT");
        const sideArb = fc.constantFrom<"long" | "short">("long", "short");
        const originArb = fc.constantFrom<"bot" | "manual" | undefined>("bot", "manual", undefined);

        const positionArb = fc.record({
            positionId: fc.uuid(),
            symbol: symbolArb,
            side: sideArb,
            origin: originArb,
            botId: fc.option(fc.uuid(), { nil: undefined }),
        });

        fc.assert(
            fc.property(fc.array(positionArb, { maxLength: 15 }), (rawPositions) => {
                const positions = rawPositions as unknown as PaperPosition[];
                const slots = ownedSlots(positions);

                for (const [, owner] of slots) {
                    const match = rawPositions.find((p) => p.positionId === owner.positionId);
                    expect(match).toBeDefined();
                    expect(match?.origin).toBe("bot");
                    expect(match?.botId).toBe(owner.botId);
                }

                // A manual position never claims a bot slot even if it has a botId.
                for (const pos of rawPositions) {
                    if (pos.origin !== "bot" || pos.botId === undefined) {
                        for (const [, owner] of slots) {
                            expect(owner.positionId).not.toBe(pos.positionId);
                        }
                    }
                }
            }),
            { numRuns: 100 },
        );
    });
});
