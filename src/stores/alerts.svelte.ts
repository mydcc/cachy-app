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

import { get } from "svelte/store";

import { browser } from "$app/env";
import { _ } from "../locales/i18n";
import { Decimal } from "decimal.js";
import type { GridEditorContext } from "../services/alertEngine/editGrid";
import {
    backtestGridOnCache,
    type GridBacktestCacheOutcome,
    GRID_BACKTEST_CANDLES_UNAVAILABLE,
    GRID_BACKTEST_NO_CANDLES,
} from "../services/alertEngine/gridBacktestOnCache";
import { loadFundingSettlements } from "../lib/calculators/gridFundingEstimate";
import {
    GRID_BACKTEST_DEFAULT_DAYS,
    loadGridCandles,
    type GridCandleSource,
} from "../services/alertEngine/gridCandleLoader";
import { timeframeDurationMs } from "../utils/chartDisplay";
import { migrateAlertsToRuleDocuments } from "../services/alertEngine/migrateAlertsToRules";
import {
    clearBotClosing,
    clearBotSubmissions,
    notifyBotClosing,
    notifyBotSubmissions,
} from "../services/alertEngine/botSubmissionBus";
import {
    exitActionAnchorFor,
    recordExitActionAnchor,
} from "../services/alertEngine/ruleStateStore";
import { botEntryActivity, recordBotEntry } from "../services/alertEngine/ruleStateStore";
import { recordBotGuard } from "../services/alertEngine/botGuardStore";
import {
    reconcileStoredRules,
    type OrphanReconciliation,
} from "../services/alertEngine/reconcileOrphanedRules";
import { reconcileStoredDrawingRules, type DrawingReconciliation } from "../services/alertEngine/reconcileDrawingRules";
import {
    renderConditionSentence,
    type SentenceTranslator,
} from "../lib/rules/ruleSentence";
import {
    reportLegacyMigrationState,
    type LegacyMigrationReport,
} from "../services/alertEngine/verifyLegacyMigration";
import { runLegacyHandoff } from "../services/alertEngine/legacyHandoff";
import { ruleSchema } from "../lib/rules/ruleSchema";
import { disarmRule } from "../services/alertEngine/armRule";
import { recordFiring, recordSuppression } from "../services/alertEngine/shadowLedger";
import { recordRuleFiring } from "../services/alertEngine/ruleStateStore";
import { notificationService } from "../services/notificationService.svelte";
import { alertNotificationKey } from "../lib/notificationPolicy";
import { channelSelection } from "../lib/alerts/effectiveChannels";
import type {
    AwaitingEntrySignal,
    FiringSink,
    OwnedBotPosition,
    SeriesGap,
    SignalDiscardReason,
    SuppressionSink,
    UnevaluableRule,
} from "../services/alertEngine/ruleEvaluationLoop";
import { ruleEvaluationLoop } from "../services/alertEngine/ruleEvaluationLoop";
import {
    readGridStates,
    readGrids,
    subscribeGridStore,
} from "../services/alertEngine/gridStore";
import { isGridWatchingMarket, reservedGridSlots } from "../services/alertEngine/gridState";
import { setGridBookChangeListener } from "../services/alertEngine/gridBookBus";
import {
    gridRuntime,
    type GridActionResult,
    type GridStartOptions,
    type GridRuntimeEnvironment,
} from "../services/alertEngine/gridRuntime";
import { slotKey } from "../services/alertEngine/botState";
import { normalizeSymbol } from "../utils/symbolUtils";
import { safeTfToMs } from "../utils/timeUtils";
import { isBot, readBots, setBotEnabled } from "../services/alertEngine/botStore";
import { executingBotAccount } from "../services/alertEngine/botAccount";
import { submitBotExit, type BotExitEnvironment, type BotExitRefusal, type BotCloseParams } from "../services/alertEngine/botExits";
import type { AccountSnapshot, RuleDocument } from "../lib/rules/types";
import type { PaperPosition } from "./paperTrading.svelte";
import { logger } from "../services/logger";
import { legacyHashAliases } from "../lib/alerts/ruleLineage";
import { toastService } from "../services/toastService.svelte";
import { paperState } from "./paperTrading.svelte";
import { marketState } from "./market.svelte";
import { liveFeeRate } from "./liveFeeRates";
import { paperFedLeverage } from "../services/paperExchange";
import { settingsState } from "./settings.svelte";
import type { TranslationKey } from "../locales/schema";
import type { BotOrderEnvironment, BotOrderRefusal } from "../services/alertEngine/botOrders";


/**
 * Whether the evaluation engine is actually running.
 *
 * `failed` is the state that matters: rules are still stored, but nothing
 * evaluates them, so an armed alarm cannot fire. That has to be visible in
 * the UI — a stored alarm that silently never fires is BUG-0382.
 */
export type AlertEngineStatus = "idle" | "ready" | "failed";

/**
 * FEAT-0399: what is left of this store once `cachy_alerts_v1` is gone.
 *
 * It no longer holds alerts. The rule set lives in `cachy_rules_v1` and is
 * read straight from storage by the loop that evaluates it and the panel that
 * lists it, so a second in-memory copy here would be a third version of the
 * truth. What remains is the state the UI cannot derive from storage: whether
 * the engine is up, what startup found, and a counter the list can depend on.
 */
class AlertsManager {
    engineStatus = $state<AlertEngineStatus>("idle");

    /**
     * Bumped by every path that writes `cachy_rules_v1`, so a list derived
     * from the rule store re-reads it.
     *
     * localStorage is not reactive and the rule set is deliberately not
     * mirrored into a rune (see the class comment). A counter is the smallest
     * thing that closes that gap without creating a second copy to keep in
     * step.
     */
    rulesVersion = $state(0);

    /**
     * BUG-0838 — legacy → current hash of every stored bot, so the journal
     * counts a trade recorded before decimals were normalised under its
     * strategy's current version.
     *
     * Re-read on every rule write and when the engine comes up: the journal
     * loads synchronously, the core does not, and a set read before the core
     * would stay empty. Empty while the core is not loaded.
     */
    botHashAliases = $derived.by((): ReadonlyMap<string, string> => {
        void this.rulesVersion;
        void this.engineStatus;
        if (!ruleSchema.isReady()) return new Map();
        let bots: RuleDocument[];
        try {
            bots = readBots();
        } catch (e) {
            logger.warn("alerts", "[alerts] rule store unreadable; journal keeps recorded hashes", e);
            return new Map();
        }
        return legacyHashAliases(
            bots,
            (rule) => ruleSchema.contentHash(rule),
            (rule) => ruleSchema.legacyContentHash(rule),
        );
    });

    /**
     * Bumped by every announcement, so the firing log re-reads its ledger.
     *
     * Separate from `rulesVersion` on purpose: a firing writes
     * `cachy_shadow_firings_v1` and, for a repeating rule, changes no rule at
     * all. Without this the Log tab would stay frozen on a rule that is still
     * announcing, which is exactly the case FEAT-0747 opens the log for.
     */
    firingsVersion = $state(0);

    /**
     * What the FEAT-0387 cutover did to migrated rules at startup, or `null`
     * before it ran. Held as state rather than only logged: `withheld` is the
     * half a trader has to act on, and a report nobody can surface is the
     * "report" half of suspend-and-report missing.
     */
    orphanReport = $state<OrphanReconciliation | null>(null);

    /**
     * What the FEAT-0029 reconciliation did to drawing-anchored rules at
     * startup, or `null` before it ran. Held as state for the same reason as
     * `orphanReport` above: a disabled rule the panel cannot explain is the
     * "report" half of suspend-and-report missing, and FEAT-0029's acceptance
     * criteria require the reason to reach the panel.
     */
    drawingReport = $state<DrawingReconciliation | null>(null);

    /**
     * FEAT-0399's per-device proof that retiring the legacy alert path lost
     * nothing, or `null` when this device never had a legacy store to check.
     *
     * The acceptance criterion this satisfies asks for every `cachy_alerts_v1`
     * entry to be accounted for "not merely assumed" — and the only place
     * that can be established is the device holding the data (Class A, no
     * telemetry, ADR-0001). Held as state for the same reason `orphanReport`
     * is: a finding nobody can see is not a finding.
     */
    legacyMigrationReport = $state<LegacyMigrationReport | null>(null);

    /**
     * BUG-0485 — the rules this session found inert, for the Manage tab.
     *
     * The reactive mirror of the loop's record, written only by the
     * subscriber below and never read back by the engine: the loop's own map
     * stays the source of truth. A rule that cannot fire belongs next to the
     * rule, not in a separate report — which is why this is a list the rows
     * read, not another banner.
     */
    unevaluableReport = $state<UnevaluableRule[]>([]);

    /**
     * FEAT-0823 — rule ids with an entry signal waiting for its
     * confirmation candle, with the anchor that produced the signal.
     *
     * The reactive mirror of the loop's per-series awaiting report, written
     * only by the `onAwaiting` port below. In-memory by design, like the
     * unevaluable report beside it: the wait is derived from candles the
     * loop re-reads, a reload re-derives it at the next close, and a
     * persisted copy would only be a second truth to keep honest.
     */
    awaitingReport = $state<AwaitingEntrySignal[]>([]);

    /**
     * Candle gaps the loop found for series an armed rule watches.
     *
     * The reactive mirror of `ruleEvaluationLoop.seriesGaps()`, written only by
     * the subscriber below and refreshed on every change to that record — a new
     * gap, a forgotten series, a reset. One entry per series until it is
     * evicted: a missing candle means that close was never evaluated, which is
     * exactly what a trader needs to know before trusting a silent alarm. This
     * replaces the flush-cadence toast that used to report a "gap" caused by a
     * throttled background tab.
     */
    seriesGapReport = $state<SeriesGap[]>([]);

    /**
     * FEAT-0822 — bumped by every guard-log write, so the rows that render
     * the newest guard event re-read the ledger. The same counter-per-
     * localStorage pattern the two above established: the guard log is
     * deliberately not mirrored into a rune, and this is the smallest thing
     * that closes the gap.
     */
    guardsVersion = $state(0);

    /**
     * FEAT-0819 — bumped by every write to `cachy_grids_v1` or `cachy_grid_state_v1`,
     * so `botsState.gridStates` re-reads the local grid store cleanly.
     */
    gridsVersion = $state(0);
}

export const alertState = new AlertsManager();

/**
 * FEAT-0387 cutover — what happens when a *rule* fires.
 *
 * Deliberately the same three steps the legacy handler above performs, in the
 * same order: notify, record, disarm. A trader must not be able to tell which
 * engine served an alarm, and any difference here would be a behaviour change
 * smuggled in with an infrastructure swap.
 *
 * Lives in this module rather than in the loop's wiring because it needs the
 * store and the toast service; keeping it here leaves `ruleLoopWiring` free of
 * a dependency on `alertState`, which would otherwise be a cycle.
 */
/**
 * Whether this announcement was the rule's last one — FEAT-0440.
 *
 * Only `once` retires a rule. `every_time` and `once_per_candle_close` stay
 * armed and are held back by the core instead, which answers `already_fired`
 * for a candle whose slot is spent; that check needs `RuleState`, which is why
 * this ships with the state store and not before it.
 *
 * An absent `frequency` is `once`, matching both the schema default and the
 * legacy engine every migrated rule came from — an infrastructure swap must not
 * turn a one-shot alarm into a repeating one.
 */
export function isSpentAfterFiring(rule: RuleDocument): boolean {
    return (rule.frequency ?? "once") === "once";
}

/**
 * The threshold of a rule that really is a price against a number — BUG-0481.
 *
 * `ruleThresholdOf` answers for any condition carrying `right.value`, which
 * was written for FEAT-0388's migration where every document was exactly that
 * shape. It is too generous for a message: "RSI(14) crosses above 70" carries
 * the constant 70 on its right, and reading that as a price announced
 * "BTCUSDT reached 70" about a level that is not a price at all.
 *
 * So this asks the narrower question the message needs, and everything it
 * declines — indicators, patterns, combos, windows — is described by its own
 * sentence instead of by an empty price slot.
 */
function priceThresholdOf(rule: RuleDocument): string | undefined {
    const condition = rule.conditions;
    if (!condition || condition.kind !== "compare") return undefined;
    if (condition.left?.kind !== "price" || condition.right?.kind !== "constant") return undefined;

    const value = condition.right.value;
    return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * The condition clause, or the trader's own name for the rule if rendering it
 * fails.
 *
 * `renderConditionSentence` is documented never to throw and is tested for it.
 * The guard is here anyway because of where this now sits: `firingMessage`
 * runs before `notificationService.notify`, so a throw here is an alarm the
 * trader never hears — the one failure this engine exists to rule out. A terse
 * message is a bad outcome; silence is a different kind.
 */
function firedConditionText(
    rule: RuleDocument,
    t: (key: string, options?: Record<string, unknown>) => string,
): string {
    // `SentenceTranslator` takes the values directly; `svelte-i18n`'s `$_`
    // wants them under a `values` key. The same one-line adapter
    // `AlertPanelView.svelte` builds — without it every nested fragment of the
    // sentence renders as its bare i18n key.
    const translate: SentenceTranslator = (key, values) => t(key, { values: values ?? {} });

    try {
        return renderConditionSentence(rule, translate);
    } catch (e) {
        logger.error("alerts", `[Alerts] Rendering the fired condition failed for ${rule.id}`, e);
        return rule.name;
    }
}

/**
 * The line a trader reads, with their own note on the end — FEAT-0393 AC 6.
 *
 * The note is Class A and stays on the device: this renders into a local toast
 * and a browser notification the user's own browser draws, neither of which
 * leaves the machine. It is appended rather than substituted because the
 * symbol and price are what makes the message scannable at a glance, and the
 * note is what makes it actionable two weeks later.
 */
export function firingMessage(rule: RuleDocument): string {
    const t = get(_) as (key: string, options?: Record<string, unknown>) => string;

    // A price rule keeps the line traders already recognise. Everything else
    // is announced with the clause the panel armed it from, so an indicator
    // alarm names its indicator and its level instead of a blank.
    const price = priceThresholdOf(rule);
    let message: string;
    if (price !== undefined) {
        message =
            t("dashboard.alerts.priceReached", { values: { symbol: rule.symbol, price } }) ||
            `${rule.symbol} reached ${price}`;
    } else {
        const condition = firedConditionText(rule, t);
        message =
            t("dashboard.alerts.ruleTriggered", { values: { symbol: rule.symbol, condition } }) ||
            `${rule.symbol} — ${condition}`;
    }

    // FEAT-0477 — an intrabar rule fired on a candle that had not closed, so
    // the value it fired on is provisional and can be gone by the close.
    //
    // The caveat rides on the notification and not only on the arming screen,
    // because the two are read at different moments: the trader armed this
    // hours ago and is reading the alarm now, with a decision in front of them.
    // "This might revert" is only actionable while there is still a candle to
    // wait for, which is exactly here.
    if (rule.evaluation_mode === "intrabar") {
        message =
            t("dashboard.alerts.firedIntrabar", { values: { message } }) ||
            `${message} (provisional)`;
    }

    const note = rule.note?.trim();
    if (!note) return message;

    return t("dashboard.alerts.firedWithNote", { values: { message, note } }) || `${message} — ${note}`;
}

/**
 * FEAT-0387 cutover, FEAT-0440 sink — what happens when a *rule* fires.
 *
 * The same four steps in the same order every time: announce, count, record,
 * and retire only if the frequency is spent. A trader must not be able to tell
 * which engine served an alarm, so the ordering matches the legacy handler
 * above; what is new is that retiring is now a decision rather than a
 * certainty.
 *
 * Counting happens before the disarm and after the announcement. Before the
 * disarm because `isSpentAfterFiring` is about the *rule*, not about whether a
 * write succeeded; after the announcement because a storage quota error must
 * never be the reason a trader did not hear their alarm.
 *
 * Lives in this module rather than in the loop's wiring because it needs the
 * store; keeping it here leaves `ruleLoopWiring` free of a dependency on
 * `alertState`, which would otherwise be a cycle.
 */
/**
 * The ports `botOrders` needs, assembled here because a service may not import
 * a store — `eslint.architecture.boundaries.js`, and the boundary is the reason
 * the module takes an environment at all.
 *
 * `paperState.balance` is the simulated equity a bot sizes against. There is
 * deliberately no live equivalent: this item stops at `simulate`, and a bot
 * that could read the funded account would be one line away from sizing against
 * it.
 *
 * Exported for the store-side test that covers `hasOpenPosition` — the port
 * whose whole correctness rests on which book it reads, and which no test
 * reached while this stayed private.
 */
export function botOrderEnvironment(
    closeAt: BotOrderEnvironment["closeAt"],
    livePrice: BotOrderEnvironment["livePrice"],
): BotOrderEnvironment {
    return {
        paperEnabled: () => paperState.enabled,
        equity: () => paperState.balance,
        exchange: () => settingsState.apiProvider,
        closeAt,
        livePrice,
        quotePrecision: (symbol) => {
            const venue = settingsState.apiProvider === "bitget" ? "bitget" : "bitunix";
            const cached = () => marketState.activeSymbolMeta(symbol)?.quotePrecision;
            // BUG-0961: the cached entry may belong to the other venue.
            if (!marketState.shouldFetchMeta(normalizeSymbol(symbol, venue), venue)) return cached();
            return (async () => {
                try {
                    const { tradeService } = await import("../services/tradeService");
                    await tradeService.fetchTradingPairInfo(symbol);
                } catch (e) {
                    logger.warn("alerts", `[BotOrders] Failed to fetch pair metadata for ${symbol}`, e);
                }
                return cached();
            })();
        },
        // FEAT-0488 — the open-position guard asks the bot's own account's
        // book. FEAT-0825 / ADR-0028 removed the live arm this used to carry:
        // a bot's account is the paper account (`botAccount.ts`), so a guard
        // reading the *active* exchange account's positions was a bot guard
        // reading another account's book. It was unreachable — the lane
        // refuses with `paper-trading-off` first — and an unreachable branch
        // that reads the wrong account is a wrong answer waiting to become
        // reachable. FEAT-0035 adds the exchange book through the binding,
        // not through "whatever is on screen"; when it does, normalize the
        // symbol on both sides (`lib/calculators/tpsl.ts`).
        //
        // Why the paper book rather than `accountState` in paper mode:
        // `accountState.positions` is *hydrated from* the simulator
        // (`paperAccountFeed.positions()` reads `paperState.positions`), but
        // only on a refresh tick, while `paperState` is written synchronously
        // the moment an entry fills (`paperExchange.ts::applyEntry`). A reader
        // pointed at the hydrated copy would miss the first entry in the tick
        // before it lands — which is the same one-tick window the in-flight
        // guard closes for a single rule.
        hasOpenPosition: (symbol, side) => {
            const normSym = symbol.trim().toUpperCase();
            if (
                paperState.positions.some(
                    (p) => p.symbol.trim().toUpperCase() === normSym && p.side === side,
                )
            ) {
                return true;
            }
            // FEAT-0819 — single-entry bots must also honour `(symbol, side)`
            // slots reserved by active, paused, or stopping grids (ADR-0027).
            try {
                const reserved = reservedGridSlots(
                    readGrids(),
                    readGridStates(),
                    paperState.orders,
                    paperState.positions,
                );
                return reserved.has(slotKey(normSym, side));
            } catch {
                // Fail closed when the grid store cannot be read so a single-entry
                // bot cannot collide with an unreadable grid's `(symbol, side)`.
                return true;
            }
        },
        // FEAT-0822 — the guard ports: the stores this wiring already owns,
        // handed to the lane so it stays testable and store-free. The
        // ownership read is the same degraded one the exits use: an
        // unreadable book answers "no owned rows" only after warning once.
        entryActivityOf: (botId) => botEntryActivity(botId),
        recordEntry: (botId) => recordBotEntry(botId),
        ownedPositionsOf: (botId) =>
            // FEAT-0822 review — the order lane's cap reads are fail-closed:
            // a book the app cannot read refuses the entry outright
            // (`book-unreadable`) rather than answering "no owned rows",
            // which would unbind the position and budget caps exactly when
            // the trader cannot check them. The exit window keeps its own
            // degraded answer over the same store.
            paperState.bookUnreadable ? null : ownedBotPositions(botId),
        restingOrders: () => paperState.orders,
        recordGuard: (botId, reason, anchorMs) => {
            recordBotGuard(botId, reason, anchorMs);
            alertState.guardsVersion += 1;
        },
        // Imported at the moment an order is actually placed, not at startup.
        // `orderPlacementService` pulls the TP/SL stores and the trade service
        // in behind it, and the alert engine starts on every session —
        // including the overwhelming majority that never arm a bot. Deferring
        // it keeps the order path out of that startup entirely.
        //
        // The account store itself is no longer part of that argument: this
        // module imports it directly for `hasOpenPosition` above, and it was
        // already in the eager graph on `develop` by other paths.
        place: async (plan) => {
            const { orderPlacementService } = await import("../services/orderPlacementService");
            return orderPlacementService.placeEntryGroup(plan);
        },
    };
}

/**
 * What a trader sees when a bot fires and places nothing.
 *
 * A toast rather than only a log, and named per reason, because the two common
 * ones are both things the trader can fix in one click — switch paper trading
 * on, or give the bot a stop. A bot sitting armed and silently doing nothing is
 * the failure this whole engine exists to avoid, and it is worse for a bot than
 * for an alert: an alert that does not fire is quiet, a bot that does not fire
 * looks like a strategy that found no setup.
 *
 * `withBotOrders` already limits this to once per rule and reason.
 *
 * Typed `TranslationKey`, not `string`: a `Record<…, string>` plus a cast at
 * the call site accepts a key that no locale file defines, and the failure
 * surfaces as a toast reading `settings.automation.orderRefusedTypo` to a
 * trader whose bot just did nothing. Adding a member to `BotOrderRefusal` now
 * fails the build here until both locales carry its message.
 */
const BOT_REFUSAL_KEYS: Record<BotOrderRefusal, TranslationKey> = {
    "paper-trading-off": "settings.automation.orderRefusedPaperOff",
    "no-order": "settings.automation.orderRefusedOther",
    "reduce-only-unsupported": "settings.automation.orderRefusedReduceOnly",
    "no-stop": "settings.automation.orderRefusedNoStop",
    "no-entry-price": "settings.automation.orderRefusedOther",
    "no-live-price": "settings.automation.orderRefusedNoLivePrice",
    "stale-anchor-price": "settings.automation.orderRefusedStaleAnchor",
    "no-equity": "settings.automation.orderRefusedOther",
    "size-not-positive": "settings.automation.orderRefusedOther",
    "no-price-precision": "settings.automation.orderRefusedNoPricePrecision",
    "stop-inside-tick": "settings.automation.orderRefusedStopInsideTick",
    // The caps cannot bind over a book the app cannot read — fail-closed,
    // with its own word so the trader is not sent looking for a stop or a
    // price that was never the problem.
    "book-unreadable": "settings.automation.orderRefusedBookUnreadable",
    "level-not-supported": "settings.automation.orderRefusedLevelNotSupported",
    // FEAT-0488 — both of these are limits rather than faults. A bot that says
    // nothing about why it stopped is the failure this channel exists to avoid,
    // and neither reason is one the trader can see from the rule itself.
    "submission-in-flight": "settings.automation.orderRefusedInFlight",
    "position-already-open": "settings.automation.orderRefusedPositionOpen",
    // FEAT-0822 — the guard refusals: the race the reservation closes, the
    // policy the document states, and the limits it set on itself. Every one
    // is a bound the trader wrote (or the platform's floor), not a fault to
    // fix, and the row's `limit reached` chip is the quiet half of the same
    // message.
    "slot-reserved": "settings.automation.orderRefusedSlotReserved",
    "policy-once": "settings.automation.orderRefusedPolicyOnce",
    "limit-entries-day": "settings.automation.orderRefusedLimitEntriesDay",
    "limit-positions": "settings.automation.orderRefusedLimitPositions",
    "limit-risk": "settings.automation.orderRefusedLimitRisk",
    "limit-budget": "settings.automation.orderRefusedLimitBudget",
};

export function reportBotOrderRefusal(
    firing: { rule: RuleDocument },
    refusal: BotOrderRefusal,
): void {
    logger.warn("alerts", `bot ${firing.rule.id} fired but submitted nothing: ${refusal}`);
    toastService.error(
        get(_)(BOT_REFUSAL_KEYS[refusal], {
            values: { name: firing.rule.name },
        }),
    );
}

// ---------------------------------------------------------------------------
// FEAT-0810 — the exit half of the same wiring.
// ---------------------------------------------------------------------------

/**
 * Why a bot's exit did not close, as a toast key. The same convention as
 * `BOT_REFUSAL_KEYS`: every refusal the exit path can produce has one key,
 * a trader reads one line, and the log carries the id.
 */
const BOT_EXIT_REFUSAL_KEYS: Record<Exclude<BotExitRefusal, "position-gone">, TranslationKey> = {
    "paper-trading-off": "settings.automation.exitRefusedPaperOff",
    "no-exits": "settings.automation.exitRefusedOther",
    "level-not-supported": "settings.automation.exitRefusedLevelNotSupported",
    "size-not-positive": "settings.automation.exitRefusedOther",
    "close-in-flight": "settings.automation.exitRefusedInFlight",
    "close-refused": "settings.automation.exitRefusedCloseRefused",
};

/**
 * The exit path's refusal channel: one toast per rule per reason (the sink
 * already keeps it to once), naming the bot the way the entry path does.
 *
 * `position-gone` is deliberately NOT toasted: a stop-out and a manual
 * close are the two honest ways a position disappears, and botExits
 * documents that case as the story's quiet end — a trader who just closed
 * by hand does not need the app telling them the bot noticed. It stays in
 * the log (the warn below), once per rule and reason, so the moment is
 * still diagnosable.
 */
export function reportBotExitRefusal(
    firing: { rule: RuleDocument },
    refusal: BotExitRefusal,
): void {
    logger.warn("alerts", `bot ${firing.rule.id} exited but closed nothing: ${refusal}`);
    if (refusal === "position-gone") return;
    toastService.error(
        get(_)(BOT_EXIT_REFUSAL_KEYS[refusal], {
            values: { name: firing.rule.name },
        }),
    );
}

/**
 * The account snapshot scoped to one owned position — ADR-0026 decisions 2
 * and 5: inside exits, account conditions speak about the position the bot
 * owns, not the account aggregate.
 *
 * Every figure is Decimal end to end; the snapshot crosses to the core as
 * decimal strings, the language the whole money boundary speaks. The mark
 * price mirrors `paperAccountFeed`'s resolution (mark first, last price
 * second, the entry as the quiet fallback when the feed has nothing), and
 * `unrealised_pnl_percent` keeps FEAT-0303's documented base: a percentage
 * of the position's margin, not percent-from-entry.
 */
export function exitAccountSnapshot(position: PaperPosition): AccountSnapshot {
    const data = marketState.data[position.symbol];
    const mark = data?.markPrice ?? data?.lastPrice;
    const statedEntry = new Decimal(position.entryPrice);
    const markPrice = mark instanceof Decimal && mark.gt(0) ? mark : statedEntry;

    const amount = new Decimal(position.amount);
    // BUG-1037: an entry the venue has not named yet reads 0. Taken as a price,
    // it shows a short a loss of its whole value, and a PnL stop would act on it.
    const entry = statedEntry.gt(0) ? statedEntry : markPrice;
    const leverage = new Decimal(position.leverage);
    const notional = amount.times(entry);
    const margin = leverage.gt(0) ? notional.div(leverage) : notional;
    const unrealised =
        position.side === "long"
            ? markPrice.minus(entry).times(amount)
            : entry.minus(markPrice).times(amount);
    const percent = margin.gt(0) ? unrealised.div(margin).times(100) : new Decimal(0);

    return {
        position_size: (position.side === "long" ? amount : amount.neg()).toString(),
        unrealised_pnl: unrealised.toString(),
        unrealised_pnl_percent: percent.toString(),
        exposure: notional.toString(),
        available_balance: paperState.balance.toString(),
    };
}

/**
 * The book rows a rule owns — the loop's exit window reads the book directly.
 * The row's own symbol rides along: ownership is per market, and the window
 * skips rows whose symbol is no longer the rule's (FEAT-0810's cross-ownership
 * guard).
 */
let warnedBookUnreadable = false;
function ownedBotPositions(ruleId: string): OwnedBotPosition[] {
    // An unreadable book must not read as "the bot owns nothing": that
    // would promise protection over inputs the app cannot see. The
    // projection already surfaces `degraded.book` to the trader (FEAT-0807);
    // this says the same thing once in the log, and the window honestly
    // evaluates nothing rather than quietly deciding.
    if (paperState.bookUnreadable) {
        if (!warnedBookUnreadable) {
            warnedBookUnreadable = true;
            logger.warn(
                "alerts",
                "[BotExits] paper book unreadable — owned positions unknown, exit window degraded",
            );
        }
        return [];
    }
    return paperState.positions
        .filter((p) => p.origin === "bot" && p.botId === ruleId)
        .map((p) => ({
            symbol: p.symbol,
            positionId: p.positionId,
            side: p.side,
            entryPrice: p.entryPrice,
            amount: p.amount,
            // The durable half of exit idempotency: the ledger the reload
            // re-reads instead of closing twice.
            lastExitActionAnchorMs: exitActionAnchorFor(ruleId, p.positionId),
        }));
}

/** One owned row, re-read wherever the book must get the last word. */
function ownedBotPositionRow(ruleId: string, positionId: string): PaperPosition | undefined {
    return paperState.positions.find(
        (p) => p.origin === "bot" && p.botId === ruleId && p.positionId === positionId,
    );
}

/** The position-scoped snapshot, for the loop's exit window. */
function accountForOwnedPosition(ruleId: string, positionId: string): AccountSnapshot | undefined {
    const position = ownedBotPositionRow(ruleId, positionId);
    return position === undefined ? undefined : exitAccountSnapshot(position);
}

/**
 * The exit sink's store reads, assembled where store access lives — the same
 * division `botOrderEnvironment` established. The close port is passed in
 * because the trade service is loaded only when the engine arms, beside the
 * order path, for the same reason: a session with no bot never pays for it.
 */
export function botExitEnvironment(
    close: (params: BotCloseParams) => Promise<unknown>,
): BotExitEnvironment {
    return {
        paperEnabled: () => paperState.enabled,
        close,
        // Re-read at exit time, never from the firing: the book is the owner
        // of record, and a manual close or a stop-out between evaluation and
        // here must end the exit, not fire a close at a position that is gone.
        // The anchor fact is deliberately null here — the sink does not decide
        // idempotency; the loop's ledger already did before it fired.
        ownedPosition: (ruleId, positionId) => {
            const position = ownedBotPositionRow(ruleId, positionId);
            if (position === undefined) return undefined;
            return {
                // The row's market, same as the owned-positions reader: the
                // close lane names what it closes, never the rule's symbol.
                symbol: position.symbol,
                positionId: position.positionId,
                side: position.side,
                entryPrice: position.entryPrice,
                amount: position.amount,
                lastExitActionAnchorMs: null,
            };
        },
        // FEAT-0812 — the journal learns that this exit was the bot's. Loaded
        // lazily for the same reason the close port is passed in: a session
        // with no bot never pays for the paper journal module. A failure here
        // must not turn a completed close into a crash on the market path —
        // the trade happened; this is the report of it.
        recordBotExit: (positionId) => {
            void import("../services/paperJournalService")
                .then(({ paperJournalService }) => {
                    paperJournalService.recordBotExit(positionId);
                })
                .catch((e: unknown) => {
                    logger.error(
                        "alerts",
                        `[BotExits] Could not record the bot's exit for ${positionId}`,
                        e,
                    );
                });
        },
    };
}

/**
 * FEAT-0822 — the kill switch, per bot and fleet.
 *
 * Two operations, deliberately not one. Stopping entries is the same
 * `enabled: false` the pause writes — one mechanism, no second truth to
 * drift — and the exits keep protecting while it is off, exactly the
 * paused semantics FEAT-0810 established. Closing what a bot owns rides
 * the same single-close lane its exits take: the gate, `reduceOnly`,
 * attribution and the journal are that lane's guarantees, not something
 * this rebuilds, and a kill switch that opened a second close path would
 * be a privilege the gate has never seen.
 *
 * The close variant closes ONLY rows the bot owns — a manual position on
 * the same market is another trader decision this never makes — and
 * reports each row that refused rather than stopping at the first: a kill
 * switch that halted halfway would leave the fleet half-closed with no
 * sign of what remains.
 */
export async function closeBotOwnedPositions(
    botId: string,
): Promise<{ closed: number; refused: string[] }> {
    const bot = readBots().find((r) => r.id === botId);
    if (!bot) return { closed: 0, refused: [] };

    const { tradeService } = await import("../services/tradeService");
    const env = botExitEnvironment((params) => tradeService.closePosition(params));
    const owned = ownedBotPositions(botId);

    let closed = 0;
    const refused: string[] = [];
    for (const row of owned) {
        const refusal = await submitBotExit(
            {
                rule: bot,
                symbol: row.symbol,
                positionId: row.positionId,
                close: "all",
                exitIndex: null,
                anchorMs: Date.now(),
            },
            env,
        );
        if (refusal === null) closed += 1;
        else refused.push(refusal);
    }
    // A refusal the trader never hears is a position they believe is gone
    // while it is still owned: each refused close reports through the exit
    // lane's own channel, once per reason, naming the bot. The kill's
    // caller still gets the full {closed, refused} answer for its own
    // accounting and tests.
    for (const refusal of refused) {
        reportBotExitRefusal({ rule: bot }, refusal as BotExitRefusal);
    }
    return { closed, refused };
}

/**
 * FEAT-0822 — the fleet-wide entry stop: every bot, the same one-field
 * write the per-bot pause makes. Returns how many bots it stopped, so the
 * caller can say so rather than imply a fleet it did not find.
 */
export function stopAllBots(): number {
    // The rule store's unreadable blob is a routine degradation — the
    // Manage tab renders its refusal rather than dying, and Stop-all must
    // not become an unhandled rejection on top of it. Nothing can be
    // listed, so nothing was stopped.
    let bots: RuleDocument[];
    try {
        bots = readBots();
    } catch (e) {
        logger.warn("alerts", "[StopAllBots] rule store unreadable — nothing stopped", e);
        return 0;
    }
    let stopped = 0;
    for (const bot of bots) {
        if (typeof bot.id !== "string") continue;
        if (bot.enabled !== false) {
            setBotEnabled(bot.id, false);
            stopped += 1;
        }
    }
    // The count is said rather than implied: a button that stops three of
    // five bots and reports nothing leaves the two it found disabled
    // looking like an oversight.
    if (stopped > 0) {
        toastService.success(
            get(_)("settings.automation.stopAllDone", { values: { count: stopped } }),
        );
    }
    return stopped;
}

const DAY_MS = 86_400_000;
/** Candles the editor wants for an ATR suggestion and a range estimate. */
const EDITOR_CANDLES = 300;

/**
 * Where grid candles come from: the device cache first, then the venue.
 * Loaded on use: the storage service opens IndexedDB when it is constructed,
 * and the exchange registry pulls in both venue clients.
 */
const gridCandleSource: GridCandleSource = {
    async read(venue, symbol, timeframe) {
        return (await import("../services/storageService")).storageService.getKlines(venue, symbol, timeframe);
    },
    async write(venue, symbol, timeframe, klines) {
        await (await import("../services/storageService")).storageService.saveKlines(venue, symbol, timeframe, klines);
    },
    async fetch(venue, symbol, timeframe, limit, endMs) {
        const { getExchangeAdapter } = await import("../services/exchange/registry");
        return getExchangeAdapter(venue).marketData.fetchKlines(symbol, timeframe, limit, undefined, endMs, "normal", 30_000);
    },
};

/**
 * FEAT-0850 — what the grid editor's host reads, wired here once so the host
 * itself imports no store. See `GridEditorContext`.
 */
export const gridEditorContext: GridEditorContext = {
    feeRate(live) {
        return live ? liveFeeRate("taker") : paperState.numeric("takerFeeBps").div(10_000);
    },
    makerFeeRate(live) {
        return live ? liveFeeRate("maker") : paperState.numeric("makerFeeBps").div(10_000);
    },
    get equity() {
        return paperState.balance;
    },
    leverageFor(symbol) {
        return paperFedLeverage(normalizeSymbol(symbol, settingsState.apiProvider || "bitunix"));
    },
    tiersFor(symbol) {
        return marketState.positionTiers[normalizeSymbol(symbol, settingsState.apiProvider || "bitunix")];
    },
    get paperEnabled() {
        return paperState.enabled;
    },
    book(live) {
        if (live) {
            return gridRuntime.liveEditBook() ?? { executingAccount: null, positions: [], orders: [], bookUnreadable: true };
        }
        return {
            executingAccount: executingBotAccount(paperState.enabled),
            positions: paperState.positions,
            orders: paperState.orders,
            bookUnreadable: paperState.bookUnreadable,
        };
    },
    candlesFor(symbol, timeframe) {
        const key = normalizeSymbol(symbol, settingsState.apiProvider || "bitunix");
        const klines = marketState.data[key]?.klines?.[timeframe] ?? [];
        return klines.map((k) => ({
            open_time_ms: k.time,
            open: String(k.open),
            high: String(k.high),
            low: String(k.low),
            close: String(k.close),
            volume: String(k.volume ?? "0"),
        }));
    },
    stepsFor(symbol) {
        const key = normalizeSymbol(symbol, settingsState.apiProvider || "bitunix");
        const meta = marketState.symbolMeta?.[key];
        return {
            priceStep:
                meta?.quotePrecision !== undefined
                    ? new Decimal(10).pow(-meta.quotePrecision)
                    : undefined,
            quantityStep:
                meta?.basePrecision !== undefined
                    ? new Decimal(10).pow(-meta.basePrecision)
                    : undefined,
        };
    },
    symbols() {
        return [...new Set([...settingsState.favoriteSymbols, ...Object.keys(marketState.data)])].sort();
    },
    backtest(grid, options) {
        const venue = settingsState.apiProvider || "bitunix";
        const symbol = normalizeSymbol(grid.symbol, venue);
        const windowMs = options?.windowMs ?? GRID_BACKTEST_DEFAULT_DAYS * DAY_MS;
        let fetchFailed = false;
        let shorter = false;
        let coveredFromMs: number | null = null;
        const asOfMs = Date.now();
        return backtestGridOnCache(
            grid,
            {
                venue,
                symbol,
                steps: gridEditorContext.stepsFor(symbol),
                makerFeeRate: gridEditorContext.makerFeeRate(grid.consequence_level === "send"),
                takerFeeRate: gridEditorContext.feeRate(grid.consequence_level === "send"),
                tiers: marketState.positionTiers[symbol],
                asOfMs: Date.now(),
                // FEAT-0904: only Bitunix serves a rate history here.
                funding:
                    venue === "bitunix"
                        ? async (fromMs, toMs) => {
                              const { getExchangeAdapter } = await import("../services/exchange/registry");
                              const { account } = getExchangeAdapter(venue);
                              return loadFundingSettlements(
                                  fromMs,
                                  toMs,
                                  (endTime) => account.fetchFundingRateHistory(symbol, 200, "normal", endTime),
                                  options?.signal,
                              );
                          }
                        : undefined,
            },
            async (v, s, tf) => {
                const loaded = await loadGridCandles(
                    {
                        venue: v,
                        symbol: s,
                        timeframe: tf,
                        windowMs,
                        nowMs: Date.now(),
                        signal: options?.signal,
                        onProgress: options?.onProgress,
                    },
                    gridCandleSource,
                );
                fetchFailed = loaded.fetchFailed;
                shorter = loaded.shorterThanAsked;
                coveredFromMs = loaded.coveredFromMs;
                return loaded.klines;
            },
        ).then((outcome): GridBacktestCacheOutcome => {
            // Too few candles because the venue was unreachable is a retry, not "no such market".
            if (!outcome.ok) {
                return outcome.reason === GRID_BACKTEST_NO_CANDLES && fetchFailed
                    ? { ok: false, reason: GRID_BACKTEST_CANDLES_UNAVAILABLE }
                    : outcome;
            }
            // A 90-day result built on 12 days must say so.
            if (!shorter && !fetchFailed) return outcome;
            const coveredDays = coveredFromMs === null ? 0 : Math.max(0, Math.floor((asOfMs - coveredFromMs) / DAY_MS));
            return { ...outcome, partial: { coveredDays, askedDays: Math.round(windowMs / DAY_MS), failed: fetchFailed } };
        });
    },
    async loadCandles(symbol, timeframe, options) {
        const venue = settingsState.apiProvider || "bitunix";
        const candleMs = timeframeDurationMs(timeframe);
        if (candleMs === null) return { candles: [], failed: false };
        const loaded = await loadGridCandles(
            {
                venue,
                symbol: normalizeSymbol(symbol, venue),
                timeframe,
                windowMs: options?.windowMs ?? EDITOR_CANDLES * candleMs,
                nowMs: Date.now(),
                signal: options?.signal,
                onProgress: options?.onProgress,
            },
            gridCandleSource,
        );
        return {
            candles: loaded.klines.map((k) => ({
                open_time_ms: k.time,
                open: k.open.toString(),
                high: k.high.toString(),
                low: k.low.toString(),
                close: k.close.toString(),
                volume: k.volume.toString(),
            })),
            failed: loaded.fetchFailed,
        };
    },
    start(gridId, options) {
        return startGridBot(gridId, options);
    },
    changed() {
        alertState.gridsVersion += 1;
    },
};

/** FEAT-0820 — store-level grid lifecycle controls wired through `gridRuntime`. */
export async function startGridBot(
    gridId: string,
    options?: GridStartOptions,
): Promise<GridActionResult> {
    try {
        return await gridRuntime.startGrid(gridId, options);
    } catch (e) {
        logger.error("alerts", `[GridBot] startGridBot(${gridId}) failed`, e);
        return { ok: false, reason: "internal-error" };
    }
}

/** FEAT-0851 — return a grid waiting for its start trigger to `armed`. */
export async function disarmGridBot(gridId: string): Promise<GridActionResult> {
    try {
        return await gridRuntime.disarmGrid(gridId);
    } catch (e) {
        logger.error("alerts", `[GridBot] disarmGridBot(${gridId}) failed`, e);
        return { ok: false, reason: "internal-error" };
    }
}

export async function pauseGridBot(gridId: string): Promise<GridActionResult> {
    try {
        return await gridRuntime.pauseGrid(gridId);
    } catch (e) {
        logger.error("alerts", `[GridBot] pauseGridBot(${gridId}) failed`, e);
        return { ok: false, reason: "internal-error" };
    }
}

export async function resumeGridBot(
    gridId: string,
    options: GridStartOptions = {},
): Promise<GridActionResult> {
    try {
        return await gridRuntime.resumeGrid(gridId, options);
    } catch (e) {
        logger.error("alerts", `[GridBot] resumeGridBot(${gridId}) failed`, e);
        return { ok: false, reason: "internal-error" };
    }
}

export async function stopGridBot(gridId: string): Promise<GridActionResult> {
    try {
        return await gridRuntime.stopGrid(gridId, "manual");
    } catch (e) {
        logger.error("alerts", `[GridBot] stopGridBot(${gridId}) failed`, e);
        return { ok: false, reason: "internal-error" };
    }
}

/**
 * BUG-0750 — the rule's channel vocabulary is snake_case, delivery's is
 * kebab-case, and this is the only place the two meet.
 *
 * A `Map` rather than an object literal for a reason: `{...}["toString"]` is a
 * function inherited from `Object.prototype`, which would survive the
 * `undefined` filter and become an authoritative "selection" matching no
 * channel — the silent alarm this mapping exists to prevent.
 *
 * Anything the core would not have written is dropped rather than forwarded,
 * and a rule left with no readable method means "no opinion".
 */
function ruleChannels(rule: RuleDocument): ReturnType<typeof channelSelection> {
    // `readRuleStore` casts parsed JSON without validating its fields, so this
    // can hold anything a hand edit or an older schema left behind. A non-array
    // must mean "no opinion" rather than throw: a throw here lands in the sink's
    // catch and skips the firing bookkeeping, leaving a `once` rule armed and
    // re-throwing on every candle.
    const methods: readonly unknown[] = Array.isArray(rule.trigger_methods)
        ? rule.trigger_methods
        : [];

    return channelSelection(methods);
}

export const notifyingRuleSink: FiringSink = ({ rule, verdict, anchorMs }) => {
    try {
        // Keyed per candle, not per rule: the service's 60s duplicate window is
        // exactly one 1m candle, and swallowing an `every_time` rule's second
        // announcement would mute an alarm the trader explicitly asked to hear
        // on every touch. See `alertNotificationKey`.
        const channels = ruleChannels(rule);
        notificationService.notify({
            category: "alert-fired",
            eventId: alertNotificationKey(rule.id, anchorMs),
            message: firingMessage(rule),
            tone: "success",
            localChannels: channels.local,
            externalChannels: channels.external,
        });

        recordRuleFiring(rule.id, anchorMs);

        recordFiring({
            source: "rule",
            recordedAtMs: Date.now(),
            symbol: rule.symbol,
            id: rule.id,
            timeframe: rule.trigger_timeframe,
            anchorMs,
            verdict: verdict.verdict,
        });
        alertState.firingsVersion += 1;

        if (!isSpentAfterFiring(rule)) return;

        // One shot: an alarm that fired is done until the trader re-arms it.
        // FEAT-0399 removed the second half of this — the legacy alert behind
        // the rule also had to be flagged inactive, or the migration re-armed
        // the rule from it on the next start. The migration no longer reads
        // back from that store, so the rule is now the only thing to disarm.
        try {
            disarmRule(rule.id);
            alertState.rulesVersion += 1;
        } catch (e) {
            // The alarm fired and was announced; only the disarm is missing.
            // The rule therefore stays armed and fires again on the next
            // candle close — a repeated order for an order bot — so the
            // failure is shown, not merely logged.
            logger.error(
                "alerts",
                `[Cutover] One-shot rule ${rule.id} could not be disarmed and may fire again`,
                e,
            );
            toastService.error(get(_)("dashboard.alerts.panel.storeWriteFailed"));
        }
    } catch (e) {
        logger.error("alerts", `[Cutover] Handling a rule firing failed for ${rule.id}`, e);
    }
};


/**
 * `live` notifies the trader; `shadow` records verdicts to the ledger and
 * notifies nobody.
 *
 * Before FEAT-0399 this flag also had to reach the coverage decision, because
 * arming `ledgerSink` while computing real coverage would strip an alert from
 * the legacy engine for an observer that never tells the trader — the "neither
 * engine" gap the cutover existed to rule out. With one engine left the flag
 * only picks a sink.
 */
export type AlertEngineMode = "live" | "shadow";


/**
 * The disarm for the loop this module armed, or `null` while nothing is armed
 * — FEAT-0406.
 *
 * Module-scope for the same reason the timer above is: the loop outlives every
 * component, and a second `initAlertEngine()` has to be able to stop the *first*
 * run's loop. Without this, a re-init whose core failed to load would leave the
 * previous run's loop evaluating and notifying while the coverage it was
 * balanced against had just been recomputed as empty — both engines serving
 * the same alert.
 */
let disarmRuleLoop: (() => void) | null = null;

/** BUG-0485 — the mirror subscription below is registered once (see `initAlertEngine`). */
let unevaluableSubscribed = false;

/** The gap mirror is registered once for the same reason as the one above. */
let seriesGapSubscribed = false;

/** FEAT-0819 — grid store change counter is registered once across re-inits. */
let gridStoreSubscribed = false;

export interface GridMarketWatcherPort {
    register: (symbol: string, channel: string, requirement?: "chart" | "stateless") => void;
    unregister: (symbol: string, channel: string, requirement?: "chart" | "stateless") => void;
}

let activeGridWatcher: GridMarketWatcherPort | null = null;
/** FEAT-0879 — the live grid's wiring while the runtime is up; torn down with it. */
let liveGridTeardown: (() => void) | null = null;
let heldGridSubscriptions: Array<{ symbol: string; channel: string }> = [];
let unsubscribeMarkCandlesListener: (() => void) | null = null;

export function syncGridMarketSubscriptions(watcher: GridMarketWatcherPort | null): void {
    const desiredMap = new Map<string, { symbol: string; channel: string }>();
    if (watcher !== null && ruleSchema.isReady()) {
        try {
            const states = readGridStates();
            for (const grid of readGrids()) {
                // Paper grids watch the market while paper executes; a live
                // grid (FEAT-0879) watches it while paper does not.
                if (!paperState.enabled && grid.consequence_level !== "send") continue;
                // FEAT-0851 — a waiting grid reads its start trigger on each close.
                if (!isGridWatchingMarket(states[grid.id]?.status)) continue;
                desiredMap.set(`${grid.symbol}|price`, {
                    symbol: grid.symbol,
                    channel: "price",
                });
                let timeframes: string[];
                try {
                    timeframes = ruleSchema.gridTimeframes(grid);
                } catch {
                    timeframes = grid.evaluation_timeframe ? [grid.evaluation_timeframe] : [];
                }
                for (const tf of timeframes) {
                    const channel = `kline_${tf}`;
                    desiredMap.set(`${grid.symbol}|${channel}`, {
                        symbol: grid.symbol,
                        channel,
                    });
                }
            }
        } catch {
            // Preserve existing subscriptions on transient storage error; teardown still clears when watcher is null.
            return;
        }
    }

    const active = watcher ?? activeGridWatcher;
    const nextHeld: Array<{ symbol: string; channel: string }> = [];
    for (const prev of heldGridSubscriptions) {
        const key = `${prev.symbol}|${prev.channel}`;
        if (!desiredMap.has(key)) {
            active?.unregister(prev.symbol, prev.channel, "stateless");
        } else {
            nextHeld.push(prev);
        }
    }

    const heldKeys = new Set(nextHeld.map((entry) => `${entry.symbol}|${entry.channel}`));
    if (watcher !== null) {
        for (const [key, item] of desiredMap) {
            if (!heldKeys.has(key)) {
                watcher.register(item.symbol, item.channel, "stateless");
                nextHeld.push(item);
            }
        }
    }
    heldGridSubscriptions = nextHeld;
}

export interface GridRuntimeDependencies {
    tradeService: typeof import("../services/tradeService").tradeService;
    paperExchange: typeof import("../services/paperExchange").paperExchange;
    paperTradingService: typeof import("../services/paperTradingService").paperTradingService;
    externalFeedStore: typeof import("../services/alertEngine/externalFeedStore").externalFeedStore;
    readCandles: (symbol: string, timeframe: string) => import("../lib/rules/types").EvaluationCandle[];
    readMarkCandles: (symbol: string, timeframe: string) => import("../lib/rules/types").EvaluationCandle[];
    ensureMarkCandles?: (
        symbol: string,
        timeframe: string,
        requiredOpenMs?: number,
    ) => Promise<void> | undefined;
    onDroppedTrendFilter?: (dropped: {
        ruleId: string;
        name: string;
        symbol: string;
        feeds: string[];
    }) => void;
    syncSubscriptions?: () => void;
}

export function gridRuntimeEnvironment(
    deps: GridRuntimeDependencies,
): GridRuntimeEnvironment {
    return {
        paperEnabled: () => paperState.enabled,
        allowManualGridAdds: () => paperState.config.allowManualAddsToGridPositions,
        bookUnreadable: () => paperState.bookUnreadable,
        availableBalance: () => paperState.balance,
        feeRate: () => paperState.numeric("takerFeeBps").div(10_000),
        symbolSteps: (symbol) => {
            const venue = settingsState.apiProvider === "bitget" ? "bitget" : "bitunix";
            const meta = marketState.symbolMeta?.[normalizeSymbol(symbol, venue)];
            // BUG-0961: an entry from the other venue is not this venue's
            // step. Treat it as unknown, so a live grid refuses to start
            // (SYMBOL_STEPS_UNKNOWN) instead of rounding its ladder to a tick
            // the active venue never agreed to.
            const current = meta?.venue === venue ? meta : undefined;
            return {
                priceStep:
                    current?.quotePrecision !== undefined
                        ? new Decimal(10).pow(-current.quotePrecision)
                        : undefined,
                quantityStep:
                    current?.basePrecision !== undefined
                        ? new Decimal(10).pow(-current.basePrecision)
                        : undefined,
                minQuantity: current?.minTradeVolume
                    ? new Decimal(current.minTradeVolume)
                    : undefined,
            };
        },
        positions: () => paperState.positions,
        orders: () => paperState.orders,
        fills: () => paperState.fills,
        referencePrice: (symbol) => deps.paperExchange.referencePrice(symbol),
        // FEAT-0873 — the stop reads the mark price, but a feed that carries
        // only a last price must still be able to stop a grid: this mirrors
        // `exitAccountSnapshot`, which values a position the same way.
        markPrice: (symbol) => {
            const data = marketState.data[symbol.trim().toUpperCase()];
            const mark = data?.markPrice ?? data?.lastPrice;
            return mark instanceof Decimal && mark.isFinite() && mark.gt(0) ? mark : null;
        },
        // FEAT-0874 — what the liquidation gate reads: the same leverage and
        // tiers the editor's estimate uses (`gridEditorContext`).
        positionTiers: (symbol) =>
            marketState.positionTiers[normalizeSymbol(symbol, settingsState.apiProvider || "bitunix")],
        ensurePositionTiers: async (symbol) => {
            const key = normalizeSymbol(symbol, settingsState.apiProvider || "bitunix");
            if (marketState.positionTiers[key]?.length) return;
            await deps.tradeService.fetchPositionTiers(key);
        },
        placeGridOrder: (params) => deps.tradeService.placeGridOrder(params),
        cancelOrdersOwnedBy: (botId) => deps.paperExchange.cancelOrdersOwnedBy(botId),
        cancelOpeningOrdersOwnedBy: (botId) =>
            deps.paperExchange.cancelOpeningOrdersOwnedBy(botId),
        closePosition: (params) => deps.tradeService.closePosition(params),
        recordBotExit: (positionId) => {
            void import("../services/paperJournalService")
                .then(({ paperJournalService }) => {
                    paperJournalService.recordBotExit(positionId);
                })
                .catch((e: unknown) => {
                    logger.error(
                        "alerts",
                        `[GridRuntime] Could not record grid exit for ${positionId}`,
                        e,
                    );
                });
        },
        readCandles: deps.readCandles,
        /**
         * FEAT-0851 — the anchor of a manual relative start is fetched, because
         * `readCandles` serves a series that only a subscription fills and an
         * `armed` grid holds none. Three candles are enough to have the bucket
         * that just closed, and the forming one is dropped here so the core
         * never anchors on a live price (ADR-0027 point 12).
         */
        fetchClosedClose: async (symbol, timeframe) => {
            const key = normalizeSymbol(symbol, settingsState.apiProvider || "bitunix");
            try {
                // Loaded here, not at the top of the store: the registry pulls the
                // whole exchange surface, and importing it eagerly reorders module
                // initialisation in a way the journal's lazy repair path trips over.
                const { activeExchange } = await import("../services/exchange/registry");
                const stepMs = safeTfToMs(timeframe);
                const nowMs = Date.now();
                const candles = await activeExchange().marketData.fetchKlines(
                    key,
                    timeframe,
                    3,
                    undefined,
                    nowMs,
                );
                const closed = candles
                    .filter((candle) => candle.time + stepMs <= nowMs)
                    .sort((left, right) => left.time - right.time);
                return closed.at(-1)?.close.toString();
            } catch (e) {
                logger.warn(
                    "alerts",
                    `[GridRuntime] Closed candle for ${key}:${timeframe} could not be fetched`,
                    e,
                );
                return undefined;
            }
        },
        readMarkCandles: deps.readMarkCandles,
        ensureMarkCandles: deps.ensureMarkCandles,
        readFeeds: (symbol) => deps.externalFeedStore.readFeeds(symbol),
        onDroppedTrendFilter: deps.onDroppedTrendFilter,
        ensureSymbolMeta: async (symbol) => {
            const venue = settingsState.apiProvider === "bitget" ? "bitget" : "bitunix";
            const key = normalizeSymbol(symbol, venue);
            // BUG-0961: the key is venue-independent, so the cached entry may
            // belong to the other venue; ask the store whether a read is due.
            if (!marketState.shouldFetchMeta(key, venue)) return;
            try {
                await deps.tradeService.fetchTradingPairInfo(symbol);
            } catch (e) {
                logger.warn(
                    "alerts",
                    `[GridRuntime] Failed to fetch pair metadata for ${symbol}`,
                    e,
                );
            }
        },
        accountSnapshot: (_grid, position) =>
            position !== undefined
                ? exitAccountSnapshot(position)
                : {
                      position_size: "0",
                      unrealised_pnl: "0",
                      unrealised_pnl_percent: "0",
                      exposure: "0",
                      available_balance: paperState.balance.toString(),
                  },
        syncBook: () => deps.paperTradingService.syncToStores(),
        syncSubscriptions: deps.syncSubscriptions,
    };
}

/**
 * Stops the rule path — FEAT-0406.
 *
 * FEAT-0399 removed the timer this also used to stop: coverage existed to
 * keep exactly one of two engines serving each alert, and re-syncing it had
 * nothing left to decide once the legacy engine was gone.
 *
 * Cleared before it is called so a disarm that throws cannot leave a stale
 * disposer behind to be called a second time.
 */
function disarmRuleEngine(): void {
    const disarm = disarmRuleLoop;
    disarmRuleLoop = null;
    disarm?.();
    unsubscribeMarkCandlesListener?.();
    unsubscribeMarkCandlesListener = null;
    syncGridMarketSubscriptions(null);
    activeGridWatcher = null;
    setGridBookChangeListener(null);
    const teardownLiveGrid = liveGridTeardown;
    liveGridTeardown = null;
    teardownLiveGrid?.();
    gridRuntime.configure(null);
}

/**
 * Brings the rule evaluation engine up at client startup.
 *
 * FEAT-0399 removed the other half of this function. Until then it also loaded
 * the legacy `AlertEngineWasm`, computed which alerts the rule engine covered,
 * and handed the rest to that engine — the cutover machinery that kept exactly
 * one of two engines serving each alarm. With one engine left, coverage has
 * nothing to decide and the re-sync it drove has nothing to re-sync.
 *
 * Client-only: the rule core is fetched over HTTP, which does not exist during
 * SSR.
 *
 * On failure this reports to the user itself — `engineStatus: "failed"`, which
 * the panel renders — rather than leaving each caller to remember. Rules that
 * are stored but never evaluated must not fail silently.
 *
 * Rolling the cutover back to a measurement-only run is still one argument:
 * `initAlertEngine("shadow")` arms `ledgerSink`, which records verdicts and
 * notifies nobody.
 */
/**
 * FEAT-0807 — the generation of the sink currently allowed to write the
 * projection's "submitting" snapshot. Every init retires the previous sink,
 * and a submission of a retired sink that settles later must not overwrite
 * the new one's snapshot: the observer checks the generation before
 * writing, so only the sink this init armed is heard.
 */
let botsSinkGeneration = 0;

/**
 * FEAT-0823 — the per-series awaiting slices, keyed `symbol|timeframe`. The
 * loop reports the complete fresh slice for one series on every close that
 * has a confirmation vocabulary; this map is how one series' report becomes
 * the flattened `awaitingReport` without every other series' waits moving.
 */
const awaitingBySeries = new Map<string, AwaitingEntrySignal[]>();

/**
 * FEAT-0823 review — the rules version the mirror was last pruned against.
 * Pruning is lazy on purpose: the report arrives per close, but a deleted or
 * edited rule changes nothing until the rules version moves, and a parse per
 * close would tax the hot path for a check that only matters on writes.
 */
let awaitingPrunedRulesVersion = -1;

/**
 * FEAT-0823 — the `onAwaiting` port: replace this series' slice, then
 * republish. An empty slice deletes the key, so a series whose last wait
 * consumed or purged stops answering — the report never carries a wait the
 * loop no longer holds.
 *
 * The republish prunes stale rule ids against the rule store (guarded: an
 * unreadable store prunes nothing this round): a series that stops closing
 * entirely — the trader removed the bot because they stopped watching the
 * market — would otherwise keep promising a wait forever, and a rule id
 * reused later would inherit it. The loop purges its own memos on the next
 * close of a live series; this is the half for series that never close
 * again.
 */
export function reportAwaitingSlice(
    symbol: string,
    timeframe: string,
    slice: AwaitingEntrySignal[],
): void {
    const key = `${symbol}|${timeframe}`;
    if (slice.length === 0) awaitingBySeries.delete(key);
    else awaitingBySeries.set(key, slice);
    if (alertState.rulesVersion !== awaitingPrunedRulesVersion) {
        awaitingPrunedRulesVersion = alertState.rulesVersion;
        try {
            const stillConfirming = new Set(
                readBots()
                    .filter((rule) => rule.entry_trigger === "confirmation")
                    .map((rule) => rule.id),
            );
            for (const [seriesKey, entries] of awaitingBySeries) {
                const kept = entries.filter((entry) => stillConfirming.has(entry.ruleId));
                if (kept.length === entries.length) continue;
                if (kept.length === 0) awaitingBySeries.delete(seriesKey);
                else awaitingBySeries.set(seriesKey, kept);
            }
        } catch {
            // An unreadable rule store prunes nothing: the projection
            // degrades on its own, and a wrong prune would drop live waits.
        }
    }
    alertState.awaitingReport = [...awaitingBySeries.values()].flat();
}

/**
 * FEAT-0823 — the `onSignalDiscarded` port: a discarded signal lands in the
 * guard ledger, the same channel every other "why did my bot not act?" is
 * answered through (FEAT-0822), and the version bump is what makes the rows
 * that render it re-read. No toast: a signal the market refused is a fact of
 * the strategy's own words, and the row's guard line says it in place —
 * toasting every counter-candle of a live signal would be the per-candle
 * flood the guard log exists to prevent.
 */
function recordConfirmationDiscard(
    ruleId: string,
    anchorMs: number,
    reason: SignalDiscardReason,
): void {
    recordBotGuard(ruleId, reason, anchorMs);
    alertState.guardsVersion += 1;
}

/**
 * FEAT-0814 — a trigger that held but was vetoed: one log entry per rule and
 * candle, and for a bot the guard line "not traded: veto" so it does not read
 * as a strategy that found no setup. Live mode only, like every consequence;
 * no toast, for the same per-candle reason as a confirmation discard.
 */
export const vetoSuppressionSink: SuppressionSink = ({ rule, anchorMs, feeds }) => {
    const write = recordSuppression({
        id: rule.id,
        symbol: rule.symbol,
        timeframe: rule.trigger_timeframe,
        anchorMs,
        ...(rule.veto ? { veto: rule.veto } : {}),
        // FEAT-0816 — what the feeds said, for a veto that reads one. Left off
        // entirely otherwise, so a record for a price veto keeps the shape it
        // had before feeds existed.
        ...(feeds && feeds.length > 0 ? { feeds } : {}),
    });
    // A duplicate is this candle again: everything below already happened.
    // A failed write is not -- the bot's guard line is then the only trace
    // of the veto, so it is written regardless.
    if (write === "duplicate") return;
    if (write === "written") alertState.firingsVersion += 1;
    if (!isBot(rule)) return;
    recordBotGuard(rule.id, "vetoed", anchorMs);
    alertState.guardsVersion += 1;
};

export async function initAlertEngine(mode: AlertEngineMode = "live"): Promise<void> {
    if (!browser) return;

    // BUG-0485: mirror the loop's inert record into the state above, so the
    // Manage tab renders it next to the rule. Guarded to one subscription:
    // every re-init would otherwise add another identical listener, and the
    // loop — deliberately store-free — has no way to know the store came back.
    if (!unevaluableSubscribed) {
        unevaluableSubscribed = true;
        ruleEvaluationLoop.subscribeUnevaluable((rules) => {
            alertState.unevaluableReport = rules;
        });
        alertState.unevaluableReport = ruleEvaluationLoop.unevaluableRules();
    }

    // The candle-gap mirror. Same one-subscription guard, same reason: the loop
    // is store-free and cannot know the store came back.
    if (!seriesGapSubscribed) {
        seriesGapSubscribed = true;
        ruleEvaluationLoop.subscribeSeriesGaps((gaps) => {
            alertState.seriesGapReport = gaps;
        });
        alertState.seriesGapReport = ruleEvaluationLoop.seriesGaps();
    }

    if (!gridStoreSubscribed) {
        gridStoreSubscribed = true;
        subscribeGridStore(() => {
            alertState.gridsVersion += 1;
            if (activeGridWatcher !== null) {
                syncGridMarketSubscriptions(activeGridWatcher);
            }
        });
    }

    // FEAT-0388: one-shot, best-effort — migrateAlertsToRuleDocuments()
    // never throws, so a migration hiccup cannot block the engine below.
    // FEAT-0399 left this in place deliberately: the startup path below is
    // the only remaining consumer of `cachy_alerts_v1` (migration plus its
    // verify/reconcile/handoff helpers), and deleting it would strand every
    // trader who has legacy alerts and has not started the app since they
    // were written.
    await migrateAlertsToRuleDocuments();

    // FEAT-0387 cutover: ordered after the migration, never before. The
    // migration is what records new origins; reconciling first would judge a
    // rule set the migration has not finished writing and could suspend a
    // rule whose alert is about to be re-linked.
    alertState.orphanReport = reconcileStoredRules();

    // FEAT-0399: the per-device proof that AC 3 asks for — every legacy entry
    // accounted for in the migration ledger, checked rather than assumed.
    alertState.legacyMigrationReport = reportLegacyMigrationState();

    // FEAT-0399: hand back any alarm the old cutover parked on the legacy
    // engine. That engine is gone, so a rule left disabled by it is evaluated
    // by nothing at all (BUG-0382). Once per device; see `runLegacyHandoff`.
    if (runLegacyHandoff() !== null) alertState.rulesVersion += 1;

    // FEAT-0029: and the rules whose *drawing* is gone. Ordered after the
    // orphan pass for the same reason that one is ordered after the
    // migration — each reads the rule set the previous one has finished
    // writing, and judging a half-written set is how a rule gets disabled for
    // a reason that was about to stop being true.
    const drawingReport = reconcileStoredDrawingRules();
    alertState.drawingReport = drawingReport;
    if (drawingReport.suspended.length > 0) {
        logger.warn(
            "alerts",
            `[FEAT-0029] ${drawingReport.suspended.length} alert(s) disabled: their drawing is gone`,
        );
    }
    if (drawingReport.withheld.length > 0) {
        // Withheld is a decision, not a non-event: these rules are still armed
        // on a level nobody can see, because the drawing store could not be
        // read and absence proved nothing.
        logger.warn(
            "alerts",
            `[FEAT-0029] ${drawingReport.withheld.length} drawing alert(s) left armed — drawing store unreadable`,
        );
    }

    // The rule evaluator's own core. A failure here is caught and logged
    // rather than thrown: it decides `ready` below, and the trader is told
    // through `engineStatus` instead of through an unhandled rejection.
    try {
        await ruleSchema.load();
        logger.log("alerts", "[RuleSchema] core loaded, schema v" + ruleSchema.schemaVersion());
    } catch (e) {
        logger.error("alerts", "[RuleSchema] core failed to load — no rule can be evaluated", e);
    }

    // Imported once, here, rather than at module scope: the wiring — and the
    // market store it reads — stays out of the import graph on the path this
    // function returns early from.
    const wiring = await import("../services/alertEngine/ruleLoopWiring");
    const {
        ledgerSink,
        startRuleEvaluationLoop,
    } = wiring;
    const readClosedCandles = wiring.readClosedCandles ?? (() => []);
    const readMarkCandles = wiring.readMarkCandles ?? (() => []);

    // FEAT-0406: one read, and every later tick re-decides from its own.
    const ready = ruleSchema.isReady();

    // Cleared before the arming decision, not inside it: a second
    // `initAlertEngine()` whose schema failed to load this time must not leave
    // the previous run's loop evaluating and notifying.
    disarmRuleEngine();
    // FEAT-0807 — the retired sink's observer is stale from here on; the
    // sink this init may arm captures the new generation.
    botsSinkGeneration++;

    if (!ready) {
        // A rule the panel armed is now evaluated by nothing at all. That is
        // BUG-0382 exactly, and it must not stay silent behind "ready".
        alertState.engineStatus = "failed";
        // FEAT-0807 — no new sink will observe the guard, so the projection
        // must not keep whatever the last one left.
        clearBotSubmissions();
        // FEAT-0810 — same truth for the closing half.
        clearBotClosing();
        return;
    }

    alertState.engineStatus = "ready";
    const botsGeneration = botsSinkGeneration;
    let closeAt: typeof import("../services/alertEngine/botOrders").closeAtAnchor | undefined;
    let livePrice: typeof import("../services/alertEngine/botOrders").livePriceAt | undefined;
    let closeWithTradeService: ((params: BotCloseParams) => Promise<unknown>) | undefined;
    if (mode !== "live") {
        clearBotSubmissions();
        // An exit is a consequence like an entry; shadow mode arms neither.
        clearBotClosing();
        // FEAT-0823 — and a shadow run reports no waits: the loop may still
        // hold memos for its own dedupe, but the report this init would
        // leave behind would promise entries a shadow run never makes.
        awaitingBySeries.clear();
        alertState.awaitingReport = [];
    }

    if (mode === "live") {
        // Bots ride the same sink the alerts do, so they load only in live mode
        // rather than pulling the trade stack into shadow/failed runs.
        const { closeAtAnchor, livePriceAt } = await import("../services/alertEngine/botOrders");
        const { externalFeedStore } = await import("../services/alertEngine/externalFeedStore");
        const { paperExchange } = await import("../services/paperExchange");
        const { paperTradingService } = await import("../services/paperTradingService");
        const { tradeService } = await import("../services/tradeService");
        const marketWatcher =
            typeof window !== "undefined"
                ? (await import("../services/marketWatcher")).marketWatcher
                : null;
        closeAt = closeAtAnchor;
        livePrice = livePriceAt;
        closeWithTradeService = (params) => tradeService.closePosition(params);
        activeGridWatcher = marketWatcher;

        const paperGridEnvironment = gridRuntimeEnvironment({
            tradeService,
            paperExchange,
            paperTradingService,
            externalFeedStore,
            readCandles: readClosedCandles,
            readMarkCandles,
            ensureMarkCandles: wiring.ensureMarkCandles,
            onDroppedTrendFilter: wiring.droppedVetoSink,
            syncSubscriptions: () => syncGridMarketSubscriptions(activeGridWatcher),
        });
        // FEAT-0879 (ADR-0031): the live grid wraps the paper environment. It
        // reads the paper book unchanged while paper executes, and acts only
        // in the one tab holding the live lock, for the active account.
        const { omsService, subscribeOrderTransitions, subscribePositionPushes } = await import("../services/omsService");
        const { mountLiveGrid } = await import("./liveGridMount");
        const { onPrivateStreamGap } = await import("../services/bitunixWs");
        // Two overlapping inits both disarmed before either mounted: the one
        // mounting last must not leave the other's listener and admission behind.
        liveGridTeardown?.();
        const liveGrid = mountLiveGrid({
            base: paperGridEnvironment,
            tradeService,
            oms: {
                positions: () => omsService.getPositions(),
                subscribe: subscribeOrderTransitions,
                subscribePositionPushes,
                updatePosition: (position) => omsService.updatePosition(position),
                removePosition: (symbol, side) => omsService.removePosition(symbol, side),
            },
            subscribeGaps: onPrivateStreamGap,
        });
        liveGridTeardown = liveGrid.teardown;
        gridRuntime.configure(liveGrid.env);
        unsubscribeMarkCandlesListener =
            wiring.subscribeMarkCandles?.((symbol, timeframe) => {
                void gridRuntime.notifyMarkCandlesUpdated(symbol, timeframe);
            }) ?? null;
        setGridBookChangeListener(() => {
            syncGridMarketSubscriptions(activeGridWatcher);
            gridRuntime.notifyBookChanged();
        });
        syncGridMarketSubscriptions(activeGridWatcher);
        void gridRuntime.reconcileAllGrids();
    }

    const { withBotOrders } =
        mode === "live"
            ? await import("../services/alertEngine/botOrders")
            : { withBotOrders: undefined };
    const { withBotExits } =
        mode === "live"
            ? await import("../services/alertEngine/botExits")
            : { withBotExits: undefined };

    disarmRuleLoop = startRuleEvaluationLoop(
        mode === "live" && withBotOrders && closeAt && livePrice
            ? withBotOrders(
                  notifyingRuleSink,
                  botOrderEnvironment(closeAt, livePrice),
                  reportBotOrderRefusal,
                  (ids) => {
                      if (botsGeneration !== botsSinkGeneration) return;
                      notifyBotSubmissions(ids);
                  },
              )
            : ledgerSink,
        // FEAT-0406: a core that stops being ready mid-session must stop the
        // loop, or it keeps evaluating against an evaluator that is no longer
        // there. With the legacy engine gone there is nothing to hand the
        // alarms back to, so saying so is the whole job.
        mode === "live"
            ? () => {
                  if (!ruleSchema.isReady()) {
                      disarmRuleEngine();
                      alertState.engineStatus = "failed";
                  }
              }
            : undefined,
        // FEAT-0810 — the exit window rides the same loop, live mode only:
        // the readers it needs (book rows, the position-scoped snapshot, the
        // durable action ledger) are store reads assembled here, where store
        // access lives, and the sink closes through the same single-close
        // lane a manual close takes. Shadow mode gets no exit ports at all —
        // the window then evaluates nothing and fires nothing, which is the
        // measurement shape shadow mode exists for.
        mode === "live" && withBotExits && closeWithTradeService
            ? {
                  ownedPositions: ownedBotPositions,
                  accountForPosition: accountForOwnedPosition,
                  recordExitAction: recordExitActionAnchor,
                  onExitFiring: withBotExits(
                      botExitEnvironment(closeWithTradeService),
                      reportBotExitRefusal,
                      (ids) => {
                          if (botsGeneration !== botsSinkGeneration) return;
                          notifyBotClosing(ids);
                      },
                  ),
              }
            : undefined,
        // FEAT-0823 — the confirmation ports, live mode only: the report is
        // a store's derived mirror (no generation guard needed — the report
        // rides the close pass synchronously, and a disarmed loop evaluates
        // nothing), and the discards land in the same guard ledger every
        // other refusal records through.
        mode === "live"
            ? {
                  onAwaiting: reportAwaitingSlice,
                  onSignalDiscarded: recordConfirmationDiscard,
              }
            : undefined,
        // FEAT-0814 — vetoed triggers are logged in live mode only; a shadow
        // run measures the evaluator and leaves no trace in the trader's log.
        mode === "live" ? vetoSuppressionSink : undefined,
        // FEAT-0819 — evaluate each closed candle oldest-first across backfill batches.
        mode === "live"
            ? (symbol, timeframe, anchorMs) => {
                  if (!ruleSchema.isReady()) return;
                  void gridRuntime.onGridCandleClose(symbol, timeframe, anchorMs);
              }
            : undefined,
    );
}
