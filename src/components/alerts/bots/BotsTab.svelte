<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<!--
  FEAT-0749 — the bots half of the control center, moved out of the former
  Automation settings tab (FEAT-0396; the tab was removed in FEAT-0821).

  The move is one of surface, not of system: a bot is still a `RuleDocument` at
  `consequence_level: "simulate"`, created by promoting an alert rather than
  built from scratch. What changes is where it lives — beside the alerts that
  produce it, not in a settings tab of its own. The account those bots trade
  into and the risk limits they trade under stay where the rest of the account
  settings live: Trading & Market, under Paper Trading and Risk & Kill Switch.

  Nothing here can author a `send` document: this tab writes `simulate`, and
  `authorise(Send)` refuses a `simulate` document in the core, pinned by a test.
-->

<script lang="ts">
    import { decimalText } from "../../../utils/inputUtils";
    import { fromAction } from "svelte/attachments";
    import { settingsState } from "../../../stores/settings.svelte";
    import { onDestroy, tick } from "svelte";
    import { SvelteSet } from "svelte/reactivity";
    import Button from "../../shared/Button.svelte";
    import { _, locale } from "../../../locales/i18n";
    import { refusalFieldLabel } from "../../../lib/alerts/refusalFieldLabel";
    import { isRuleRefusedError, ruleSchema } from "../../../lib/rules/ruleSchema";
    import { buildRuleLineage, type LineageOrigin } from "../../../lib/alerts/ruleLineage";
    import {
        renderConditionSentence,
        renderRuleSentence,
        type SentenceTranslator,
    } from "../../../lib/rules/ruleSentence";
    import type { TranslationKey } from "../../../locales/schema";
    import type {
        GridDocument,
        OrderIntent,
        RuleDocument,
        SizeBasis,
    } from "../../../lib/rules/types";
    import { Decimal } from "decimal.js";
    import { readRuleStore } from "../../../services/alertEngine/armRule";
    import { journalOrphanedGridFills } from "../../../services/alertEngine/gridBookBus";
    import {
        discardHeldGridFill,
        discardUnreadableGridFills,
        gridJournalHold,
        heldFillIds,
        heldGridFills,
        releaseHeldGridFill,
        resetUnreadableJournal,
        unreadableGridFills,
        unreadableJournal,
        type HeldGridFill,
    } from "../../../services/alertEngine/liveGridFillHold";
    import {
        deleteBot,
        isBot,
        setBotEnabled,
    } from "../../../services/alertEngine/botStore";
    import {
        deleteGrid,
        readGrids,
        readGridStates,
    } from "../../../services/alertEngine/gridStore";
    import {
        deriveGridState,
        isIdleSwitchedOffPaperGrid,
        type GridLifeStatus,
    } from "../../../services/alertEngine/gridState";
    import { promoteAlertToBot } from "../../../services/alertEngine/promoteAlert";
    import {
        executingBotAccount,
        isBotAccountExecuting,
    } from "../../../services/alertEngine/botAccount";
    import { paperState } from "../../../stores/paperTrading.svelte";
    import { botExposureIds as botExposureIdsOf } from "../../../services/alertEngine/botExposure";
    import {
        showAlertInDesk,
        showGridInDesk,
        startGridInDesk,
        startNewInDesk,
    } from "../../../stores/alerts/openAlertPanel";
    import { tradeState } from "../../../stores/trade.svelte";
    import { alertPanelState } from "../../../stores/alertPanel.svelte";
    import { projectBotStates } from "../../../services/alertEngine/botProjection";
    import { readRuleStates } from "../../../services/alertEngine/ruleStateStore";
    import type { BotLifeState, BotState } from "../../../services/alertEngine/botState";
    import { marketState } from "../../../stores/market.svelte";
    import { journalState } from "../../../stores/journal.svelte";
    import { uiState } from "../../../stores/ui.svelte";
    import { formatDecimalDynamic, groupThousands } from "../../../lib/i18n/formatDecimal";

    import { botTrackRecords, entriesForTradeMode } from "../../../lib/botTrackRecord";
    import { logger } from "../../../services/logger";
    import {
        alertState,
        disarmGridBot,
        pauseGridBot,
        resumeGridBot,
        startGridBot,
        stopAllBots,
        stopGridBot,
    } from "../../../stores/alerts.svelte";
    import {
        readBotGuards,
        BOT_GUARD_REASON_KEYS as GUARD_REASON_KEYS,
    } from "../../../services/alertEngine/botGuardStore";
    import { intlTagFor } from "../../../lib/i18n/intlTag";
    import { formatDecimalFixed } from "../../../lib/i18n/formatDecimal";
    import Toggle from "../../shared/Toggle.svelte";
    import InfoTip from "../../shared/InfoTip.svelte";
    import ControlTable from "../controlcenter/ControlTable.svelte";
    import { gridPlacementHints, gridRefusalKey, gridRefusalText, gridTrendHintKey, gridRiskOffer, type GridRiskOffer } from "../../shared/gridRefusalKey";
    import { gridRangeView, type GridRangeView } from "../../shared/gridRangeView";
    import LiveGridConfirm from "./LiveGridConfirm.svelte";
    import RowConfirm from "../../shared/RowConfirm.svelte";
    import RowMenu from "../../shared/RowMenu.svelte";
    import LiveGridUnsettled from "./LiveGridUnsettled.svelte";
    import { runGridLive } from "../../../services/alertEngine/runGridLive";
    import { isGridPaperOnly, isLiveGrid } from "../../../services/alertEngine/botAccount";
    import { gridConfirmationRevision, gridRuntime, type GridActionResult, type GridStartOptions } from "../../../services/alertEngine/gridRuntime";
    import { riskState } from "../../../stores/riskLimits.svelte";
    import { activeAccount } from "../../../stores/settings/activeAccount";
    import { gridFilledInWindow } from "../../../lib/calculators/gridLadder";
    import { gridOwnedAmount, gridUnrealizedPnl } from "../../../lib/gridPositionShare";

    /**
     * What to tell the trader about the last failed promotion: the i18n key and
     * the field it names. Cleared on the next attempt.
     *
     * The field travels with the key rather than being hardcoded at the render
     * site: the core refuses `action.order.size` most often, but not only, and a
     * message that always names the size would point at the wrong field the
     * first time it does not.
     */
    let refusal = $state<{ key: string; field: string } | null>(null);
    /* FEAT-0981 — the promote input a refusal is about, so it can point at the message. */
    let promoteRefusedInput = $derived.by((): "size" | "stop" | null => {
        const field = refusal?.field ?? "";
        if (field === "promoteStopDistance" || field.startsWith("action.order.stop")) return "stop";
        // `action.order.size_basis` is the basis select, not the size input.
        if (field === "action.order.size" || field.startsWith("action.order.size.")) return "size";
        return null;
    });

    let sourceId = $state("");
    let side = $state<"buy" | "sell">("buy");
    let sizeBasis = $state<SizeBasis>("percent_of_equity");
    let size = $state("1");
    let stopDistance = $state("");

    /**
     * Reports how many bots are live (armed signal bots plus active grids), so
     * the desk header can say it without the bots section being open, and how
     * many of each there are, for the desk's filter counts (FEAT-0847).
     *
     * `view` (FEAT-0847): the desk's filter decides which section shows, and
     * "all" shows both. Each section carries its own heading and actions; the
     * tab no longer draws a Signal/Grid switcher of its own.
     */
    let {
        onactive,
        view,
        query = "",
    }: {
        /** The desk's search, over name and symbol. */
        query?: string;
        onactive?: (counts: {
            active: number;
            available: boolean;
            signals: number;
            grids: number;
        }) => void;
        view?: "signals" | "grids" | "all";
    } = $props();
    let shownView = $derived(view ?? "all");

    const instanceId = $props.id();

    /*
     * The lifecycle projection answers "as of the last tick". Without this
     * tick a bot whose deadline passes would stay counted as active.
     */
    const BOT_CLOCK_TICK_MS = 30_000;
    let botClock = $state(Date.now());
    $effect(() => {
        botClock = Date.now();
        const handle = setInterval(() => (botClock = Date.now()), BOT_CLOCK_TICK_MS);
        return () => clearInterval(handle);
    });
    let showsSignals = $derived(shownView !== "grids");
    let showsGrids = $derived(shownView !== "signals");

    let promoteButton = $state<HTMLButtonElement | null>(null);
    let promotePopover = $state<HTMLElement | null>(null);
    let gridSettingsButton = $state<HTMLButtonElement | null>(null);
    let gridSettingsPopover = $state<HTMLElement | null>(null);
    let promoteOpen = $state(false);
    let promotionComplete = $state(false);
    let gridSettingsOpen = $state(false);
    let stopTrigger: HTMLButtonElement | null = null;
    let orphanTrigger: HTMLButtonElement | null = null;
    const popoverCleanups = new Map<HTMLElement, () => void>();

    function placePopover(popover: HTMLElement | null, anchor: HTMLButtonElement | null): void {
        if (!popover || !anchor || !popover.matches(":popover-open")) return;
        const anchorRect = anchor.getBoundingClientRect();
        if (anchorRect.bottom <= 0 || anchorRect.top >= window.innerHeight) {
            if (typeof popover.hidePopover === "function") popover.hidePopover();
            else popover.removeAttribute("open");
            return;
        }
        const margin = 8;
        const width = popover.offsetWidth;
        const height = popover.offsetHeight;
        const left = Math.min(
            Math.max(margin, anchorRect.right - width),
            Math.max(margin, window.innerWidth - width - margin),
        );
        const maxTop = Math.max(margin, window.innerHeight - height - margin);
        const preferredTop = anchorRect.bottom + margin;
        const top = Math.min(
            maxTop,
            preferredTop <= maxTop ? preferredTop : Math.max(margin, anchorRect.top - height - margin),
        );
        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;
        popover.style.right = "auto";
        popover.style.bottom = "auto";
    }

    function watchPopover(popover: HTMLElement | null, anchor: HTMLButtonElement | null): void {
        if (!popover) return;
        popoverCleanups.get(popover)?.();
        popoverCleanups.delete(popover);
        if (!anchor || !popover.matches(":popover-open")) return;

        const update = () => placePopover(popover, anchor);
        update();
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
        observer?.observe(popover);
        observer?.observe(anchor);
        window.addEventListener("resize", update);
        window.addEventListener("scroll", update, true);
        popoverCleanups.set(popover, () => {
            observer?.disconnect();
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
        });
    }

    function unwatchPopover(popover: HTMLElement | null): void {
        if (!popover) return;
        popoverCleanups.get(popover)?.();
        popoverCleanups.delete(popover);
    }

    onDestroy(() => {
        for (const cleanup of popoverCleanups.values()) cleanup();
        popoverCleanups.clear();
    });

    /** FEAT-0819 / FEAT-0820 — grid creation, editing, and stop confirmation state. */
    let gridStopConfirmId = $state<string | null>(null);
    /**
     * A delete waiting for its answer. Deleting a bot or a grid throws its
     * settings away, so it asks first, the way the grid stop does: the
     * question takes focus, never the danger button.
     */
    let pendingDelete = $state<{ kind: "bot" | "grid"; id: string; name: string } | null>(null);
    let deleteTrigger: HTMLButtonElement | null = null;
    let gridActionError = $state<Record<string, string>>({});
    // A plain Set in $state is not reactive: the rows would never render busy.
    const pendingGridIds = new SvelteSet<string>();
    /** FEAT-0879 — the paper grid whose "Run live" waits for its confirmation. */
    let liveConfirmId = $state<string | null>(null);
    /* BUG-0976 — the account that question names; the start is held to it. */
    let liveConfirmAccount = $state<{ id: string; name: string } | null>(null);
    /* The paper grid the Run live question described; an edit withdraws it. */
    let liveConfirmRevision = $state<string | null>(null);
    /** The account a live grid would run on now; none while paper executes. */
    let liveAccount = $derived.by(() => {
        if (paperState.enabled || !riskState.liveGridsEnabled) return null;
        const account = activeAccount();
        return account?.exchange === "bitunix" ? account : null;
    });

    /* A confirmation names one account: leaving it withdraws the question. */
    let liveAccountId = $derived(liveAccount?.id);
    $effect(() => {
        void liveAccountId;
        liveConfirmId = null;
        liveConfirmRevision = null;
    });

    /**
     * The rule set, re-read whenever it changes.
     *
     * `rulesVersion` is the read that makes this reactive: the rules live in
     * `localStorage`, which no rune observes, so every writer bumps that
     * counter. Deriving here rather than caching on mount is what keeps the
     * desk honest while the Super-Alert panel is open beside it — a bot
     * promoted there shows up here without closing and reopening the window.
     *
     * A store that cannot be parsed comes back as a refusal rather than as an
     * empty list: this window also hosts the alerts tab, so throwing here would
     * take down the surface a trader opens to find out what went wrong.
     */
    let read = $derived.by<{ rules: RuleDocument[]; failure: string | null }>(() => {
        void alertState.rulesVersion;
        try {
            return { rules: readRuleStore(), failure: null };
        } catch (e) {
            const keyed = (e as { translationKey?: unknown }).translationKey;
            return {
                rules: [],
                failure:
                    typeof keyed === "string"
                        ? keyed
                        : "dashboard.alerts.panel.storeUnreadable",
            };
        }
    });

    /**
     * FEAT-0825 / ADR-0028 — the desk lists only the executing account's
     * bots. While a live account is active no bot account executes, so the
     * paper bots are hidden and the notice says how many and where they are;
     * the list is never a filter a trader has to discover.
     */
    let executingAccount = $derived(executingBotAccount(paperState.enabled));
    let allBots = $derived(read.rules.filter(isBot));
    // Per bot, through the binding — not "all or nothing": a future `send`
    // bot on an exchange account (FEAT-0035) sorts itself correctly here
    // without this surface learning what an account is.
    let bots = $derived(allBots.filter((bot) => isBotAccountExecuting(bot, executingAccount)));
    let hiddenBotCount = $derived(allBots.length - bots.length);
    let alerts = $derived(read.rules.filter((rule) => !isBot(rule)));

    /*
     * FEAT-0847 — where each bot came from, by the core's content hash. A
     * core that cannot hash leaves every origin as its short hash: the index
     * skips what it cannot hash, it never empties the list.
     */
    let lineage = $derived(
        buildRuleLineage(
            read.rules,
            (rule) => ruleSchema.contentHash(rule),
            isBot,
            (rule) => ruleSchema.legacyContentHash(rule),
        ),
    );

    function originLabel(origin: LineageOrigin): string {
        if (origin.kind === "unknown") {
            return $_("settings.automation.derivedFrom", { values: { hash: origin.shortHash } });
        }
        const name = origin.name ?? $_("settings.automation.lineage.unnamed");
        return $_(
            origin.kind === "alarm"
                ? "settings.automation.lineage.fromAlarm"
                : "settings.automation.lineage.versionOf",
            { values: { name } },
        );
    }

    const BOT_STATE_KEY: Record<BotState, TranslationKey> = {
        armed: "botsList.state.armed",
        submitting: "botsList.state.submitting",
        in_position: "botsList.state.in_position",
        closing: "botsList.state.closing",
        closed: "botsList.state.closed",
        paused: "botsList.state.paused",
        account_unavailable: "botsList.state.account_unavailable",
        blocked: "botsList.state.blocked",
        expired: "botsList.state.expired",
        limit_reached: "botsList.state.limit_reached",
        awaiting_confirmation: "botsList.state.awaiting_confirmation",
    };
    const BOT_ACTING_STATES: ReadonlySet<BotState> = new Set([
        "armed",
        "submitting",
        "in_position",
        "closing",
        "awaiting_confirmation",
    ]);

    /*
     * The same projection the sidebar's store uses. The two in-flight sets are
     * left empty: they live in that store, last milliseconds, and both states
     * they would add (`submitting`, `closing`) count as acting either way.
     */
    let botStates = $derived.by(() => {
        void alertState.firingsVersion;
        return projectBotStates(
            {
                bots: allBots,
                ruleStates: readRuleStates(),
                positions: paperState.positions,
                orders: paperState.orders,
                executingAccount,
                submitting: new Set<string>(),
                closing: new Set<string>(),
                unevaluable: new Set(alertState.unevaluableReport.map((rule) => rule.ruleId)),
                awaiting: new Set(alertState.awaitingReport.map((entry) => entry.ruleId)),
                bookUnreadable: paperState.bookUnreadable,
            },
            botClock,
        );
    });

    function botLifeOf(bot: RuleDocument): BotLifeState {
        return botStates.get(bot.id) ?? {
            state: bot.enabled === false ? "paused" : "armed",
            hasPosition: false,
        };
    }

    function isBotLifeActing(life: BotLifeState): boolean {
        return BOT_ACTING_STATES.has(life.state) || (life.state === "paused" && life.hasPosition);
    }

    let activeBotCount = $derived(bots.filter((bot) => isBotLifeActing(botLifeOf(bot))).length);

    /**
     * A bot with a position or any bot-owned order still has runtime exposure.
     * Deleting its rule would remove the exits that manage that exposure, so
     * the delete question says so and its final button stays disabled.
     */
    let botExposureIds = $derived(botExposureIdsOf(paperState));
    let pendingBot = $derived.by(() => {
        const pending = pendingDelete;
        if (pending?.kind !== "bot") return null;
        return allBots.find((bot) => bot.id === pending.id) ?? null;
    });
    let pendingBotDeleteBlocked = $derived(
        pendingBot !== null && (paperState.bookUnreadable || botExposureIds.has(pendingBot.id)),
    );

    /**
     * FEAT-0822 — one bot's guard history, newest first. Read through the
     * version counter so the history is as fresh as the log writes: the
     * ledger itself is localStorage and deliberately not a rune.
     */
    function guardRowsOf(botId: string) {
        void alertState.guardsVersion;
        return readBotGuards(botId);
    }

    /** The guard reasons, in this tab's register — one map, shared with the
     * sidebar row's, so the two surfaces can never disagree about a word. */
    function guardLabel(reason: string): string {
        const key = GUARD_REASON_KEYS[reason];
        return key === undefined ? reason : $_(key);
    }

    /** Locale-aware timestamps, the sidebar row's own discipline. */
    function formatAt(ms: number): string {
        return new Date(ms).toLocaleString(intlTagFor($locale));
    }

    // The notice is what the trader sees; the cause belongs in the log.
    $effect(() => {
        if (read.failure) {
            logger.error("alerts", "[Bots] The rule store could not be read", read.failure);
        }
    });

    // A source that vanished — deleted, or promoted into the bot above it —
    // falls back to the first remaining alert rather than leaving the select
    // on a ghost.
    $effect(() => {
        if (!alerts.some((alert) => alert.id === sourceId)) {
            sourceId = alerts[0]?.id ?? "";
        }
    });

    /**
     * Every write here changes the rule set, which lives in `localStorage` and
     * is invisible to runes. Bumping `rulesVersion` is what tells the alert
     * list, the log, the rail entry and this tab that the set they rendered is
     * stale — without it a promoted or renamed bot kept its old label until
     * reload.
     */
    function notifyChanged() {
        alertState.rulesVersion += 1;
    }

    function storageFailureKey(error: unknown): TranslationKey {
        const key =
            error !== null && typeof error === "object"
                ? (error as { translationKey?: unknown }).translationKey
                : undefined;
        return typeof key === "string"
            ? key as TranslationKey
            : "dashboard.alerts.panel.storeWriteFailed";
    }

    /**
     * The rule as one sentence, in the active locale.
     *
     * `$locale` is read so the sentence re-renders when the trader switches
     * language; `renderRuleSentence` takes the translator as an argument and
     * would otherwise be invisible to Svelte's dependency tracking.
     */
    function sentenceOf(rule: RuleDocument): string {
        void $locale;
        // Cast at the boundary, the way every refusal renderer in the alert
        // panel does: the renderer composes its keys from fragments, so they
        // are strings by construction, and `schema.d.ts` can only check a
        // literal. `translatorFor` in `ruleSentence.test.ts` throws on a
        // missing fragment, which is where that guarantee is actually kept.
        const translate: SentenceTranslator = (key, values) =>
            $_(key as TranslationKey, { values: values || {} });
        return renderRuleSentence(rule, translate);
    }

    function conditionOf(rule: RuleDocument): string {
        void $locale;
        const translate: SentenceTranslator = (key, values) =>
            $_(key as TranslationKey, { values: values || {} });
        return renderConditionSentence(rule, translate);
    }

    function toggleBot(bot: RuleDocument, enabled: boolean) {
        try {
            const updated = setBotEnabled(bot.id, enabled);
            if (!updated) return;
            notifyChanged();
        } catch (e) {
            logger.error("alerts", "[Automation] Changing a bot failed", e);
            uiState.showToast($_(storageFailureKey(e)), "error");
        }
    }

    function matchesSearch(name: unknown, symbol: unknown): boolean {
        const needle = query.trim().toLowerCase();
        if (needle === "") return true;
        return [name, symbol].some((v) => typeof v === "string" && v.toLowerCase().includes(needle));
    }

    function bySymbol(a: { symbol: string; name: string }, b: { symbol: string; name: string }): number {
        return String(a.symbol).localeCompare(String(b.symbol)) || String(a.name).localeCompare(String(b.name));
    }

    let shownBots = $derived(
        bots
            .filter((bot) => pendingDelete?.id === bot.id || matchesSearch(bot.name, bot.symbol))
            .sort(bySymbol),
    );
    /** BUG-0975 — one open question at a time, so an answer cannot go to the wrong one. */
    function closeQuestions(): void {
        gridStopConfirmId = null;
        orphanEndId = null;
        // A run in flight keeps its dialog: the answer has to show somewhere.
        if (runningCopyId === null) {
            liveConfirmId = null;
            liveConfirmRevision = null;
        }
        if (runningLiveId === null) liveAsk = null;
        pendingDelete = null;
    }

    function requestDelete(
        kind: "bot" | "grid",
        id: string,
        name: string,
        trigger: HTMLButtonElement,
    ): void {
        closeQuestions();
        deleteTrigger = trigger;
        pendingDelete = { kind, id, name };
        // Nothing an earlier question showed belongs to this one.
        unreadableFills = "";
        journalText = "";
        journalSaved = false;
        journalResetAsked = false;
        heldFills = [];
    }

    function cancelDelete(): void {
        const trigger = deleteTrigger;
        pendingDelete = null;
        deleteTrigger = null;
        // Back to the row action that opened the question, not to <body>.
        refocusAfterClose(trigger);
    }

    /** BUG-0889 — what the open question shows as unreadable, or "". */
    let unreadableFills = $state("");

    /** Discards only: deleting stays the question's own answer. */
    function discardUnreadable(): void {
        const pending = pendingDelete;
        if (!pending) return;
        if (!discardUnreadableGridFills(pending.id, unreadableFills)) {
            unreadableFills = unreadableGridFills(pending.id);
            uiState.showToast(
                $_("settings.automation.deleteGridDiscardFailed", { values: { name: pending.name } }),
                "error",
            );
            return;
        }
        unreadableFills = "";
    }

    /** ADR-0032 — the stored journal text the open question shows as unreadable, or "". */
    let journalText = $state("");
    let journalSaved = $state(false);
    let journalResetAsked = $state(false);
    /** ADR-0032 — fills a journal reset left, each waiting for the trader's answer. */
    let heldFills = $state<HeldGridFill[]>([]);

    /** ADR-0032 — a reset is offered only while no grid can trade. */
    const gridsIdle = (): boolean =>
        gridViews.every(
            (view) =>
                (view.status === "armed" || view.status === "closed") &&
                view.positions.length === 0 &&
                view.restingOrderCount === 0,
        );

    function saveJournalText(): void {
        if (journalText === "") return;
        try {
            const url = URL.createObjectURL(new Blob([journalText], { type: "text/plain" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = `cachy-journal-unreadable-${new Date().toISOString().slice(0, 10)}.txt`;
            link.click();
            URL.revokeObjectURL(url);
            journalSaved = true;
        } catch (e) {
            logger.error("alerts", "[Automation] The unreadable journal text could not be saved", e);
            uiState.showToast($_("settings.automation.journalSaveFailed"), "error");
        }
    }

    async function resetJournal(): Promise<void> {
        const pending = pendingDelete;
        if (!pending || !journalSaved || !journalResetAsked) return;
        if (journalState.isRestoring) {
            uiState.showToast($_("journal.restoreInProgress"), "error");
            return;
        }
        if (!resetUnreadableJournal(journalText, gridsIdle())) {
            journalText = unreadableJournal() ?? "";
            journalResetAsked = false;
            uiState.showToast($_("settings.automation.journalResetFailed"), "error");
            return;
        }
        // Re-hydrate the store immediately so the unreadable latch lifts (H4).
        await journalState.reload();
        // A fill this page already booked into its journal while the stored one
        // was unreadable waits for the trader's answer like its stored copy: its
        // entry must not reach the new journal first.
        const held = heldFillIds();
        journalState.deleteEntriesWhenAllowed(held);
        if (pendingDelete !== pending) return;
        journalText = "";
        journalSaved = false;
        journalResetAsked = false;
        heldFills = heldGridFills(pending.id);
    }

    function answerHeldFill(held: HeldGridFill, journal: boolean): void {
        const pending = pendingDelete;
        if (!pending) return;
        const done = journal ? releaseHeldGridFill(pending.id, held.id) : discardHeldGridFill(pending.id, held.id);
        heldFills = heldGridFills(pending.id);
        if (!done) uiState.showToast($_("settings.automation.heldFillFailed"), "error");
    }

    function confirmDelete(): void {
        const pending = pendingDelete;
        if (!pending) return;
        if (pending.kind === "grid") {
            // The button was offered for an armed/closed grid without exposure.
            // The runtime can change while the question is open, so the write
            // re-checks the live view instead of trusting that earlier render.
            const current = gridViews.find((view) => view.grid.id === pending.id);
            if (!current) {
                pendingDelete = null;
                deleteTrigger = null;
                uiState.showToast($_("settings.automation.deleteGridChanged"), "error");
                return;
            }
            if (
                paperState.bookUnreadable ||
                (current.status !== "armed" && current.status !== "closed" && !current.idleSwitchedOff) ||
                current.positions.length > 0 ||
                current.restingOrderCount > 0
            ) {
                // Keep the question open: the trader can see why it was refused
                // and stop/close the grid before trying again.
                uiState.showToast(
                    $_("settings.automation.deleteGridRefused", {
                        values: { name: pending.name },
                    }),
                    "error",
                );
                return;
            }
            // BUG-0887: only the grid's document can journal a waiting fill.
            // An orphaned grid's account is gone, so its fills are booked here.
            const orphanedOn = isOrphanedGrid(current.grid)
                ? gridRead.states[pending.id]?.liveAccountId
                : undefined;
            if (orphanedOn !== undefined) {
                try {
                    journalOrphanedGridFills(pending.id, orphanedOn);
                } catch (e) {
                    // The hold below still refuses what stayed unbooked.
                    logger.error("alerts", "[Automation] A grid's waiting fills could not be journalled", e);
                }
            }
            const hold = gridJournalHold(pending.id);
            unreadableFills = hold === "unreadable" ? unreadableGridFills(pending.id) : "";
            journalText = hold === "journal-unreadable" ? (unreadableJournal() ?? "") : "";
            if (journalText === "") {
                journalSaved = false;
                journalResetAsked = false;
            }
            heldFills = hold === "decision" ? heldGridFills(pending.id) : [];
            if (hold !== null) {
                const key =
                    hold === "waiting"
                        ? "settings.automation.deleteGridUnjournalled"
                        : hold === "unreadable"
                          ? "settings.automation.deleteGridFillsUnreadable"
                          : hold === "decision"
                            ? "settings.automation.deleteGridDecision"
                            : "settings.automation.deleteGridJournalUnreadable";
                uiState.showToast($_(key, { values: { name: pending.name } }), "error");
                return;
            }
            if (removeGrid(pending.id)) {
                pendingDelete = null;
                deleteTrigger = null;
            }
            return;
        }
        const target = allBots.find((candidate) => candidate.id === pending.id);
        if (!target) {
            // The row can vanish while the question is open. Say so instead of
            // letting the confirmation disappear as if the delete succeeded.
            pendingDelete = null;
            deleteTrigger = null;
            notifyChanged();
            uiState.showToast($_("settings.automation.botChanged"), "error");
            return;
        }
        if (paperState.bookUnreadable || botExposureIds.has(target.id)) {
            uiState.showToast(
                $_("settings.automation.deleteBotExposure", {
                    values: { name: target.name || target.symbol },
                }),
                "error",
            );
            return;
        }
        try {
            const removed = deleteBot(target.id);
            if (!removed) {
                // Keep the question open: the trader can cancel or retry after
                // the list refresh, but must not read silence as success.
                notifyChanged();
                uiState.showToast($_("settings.automation.botChanged"), "error");
                return;
            }
            pendingDelete = null;
            deleteTrigger = null;
            notifyChanged();
        } catch (e) {
            logger.error("alerts", "[Automation] Deleting a bot failed", e);
            uiState.showToast($_(storageFailureKey(e)), "error");
        }
    }

    function closePromotePopover(): void {
        try {
            if (typeof promotePopover?.hidePopover === "function") {
                promotePopover.hidePopover();
            } else {
                // Older engines expose neither the method nor the top-layer
                // behaviour; removing the attribute is the best available close.
                promotePopover?.removeAttribute("open");
            }
        } catch (e) {
            // The bot has already been written. A DOM close failure must not
            // turn that success into a promotion error or invite a retry.
            logger.warn("alerts", "[Automation] Closing the promote popover failed", e);
        }
        promoteOpen = false;
    }

    function promote() {
        refusal = null;
        if (promotionComplete) return;
        if (!stopDistance.trim()) {
            refusal = { key: "settings.automation.stopRequired", field: "promoteStopDistance" };
            return;
        }
        const order: OrderIntent = {
            side,
            size_basis: sizeBasis,
            size,
            stop: { basis: "percent_of_entry", distance: stopDistance.trim() },
        };
        let promotion: ReturnType<typeof promoteAlertToBot>;
        try {
            promotion = promoteAlertToBot(sourceId, order);
        } catch (e) {
            // The core reports an i18n key per refusal, each naming the field a
            // trader has to change; the first is the one to act on.
            if (isRuleRefusedError(e)) {
                const first = e.refusals[0];
                refusal = {
                    key: first?.i18n_key ?? e.translationKey,
                    field: first?.field ?? "",
                };
                return;
            }
            // `AlertNotFoundError` and `RuleStoreUnreadableError` each carry
            // their own key, and each says something the generic message
            // cannot: the alert was deleted in another tab, or the store could
            // not be read and nothing was written. Falling through to
            // `promoteFailed` would replace a specific answer with a shrug.
            const keyed = (e as { translationKey?: unknown }).translationKey;
            if (typeof keyed === "string") {
                refusal = { key: keyed, field: "" };
                return;
            }
            // Only genuinely unexpected failures reach the log. An alert that
            // vanished between opening this form and confirming it is a race,
            // not a fault.
            refusal = { key: "settings.automation.promoteFailed", field: "" };
            logger.error("alerts", "[Automation] Promoting an alert failed", e);
            return;
        }

        notifyChanged();
        // Said, and the form closed: a popover that stays open and silent
        // invites a second press, which writes a second bot. The bot comes
        // back paused, and the message says how to arm it. UI work is outside
        // the transactional catch above, so it cannot misreport the write.
        promotionComplete = true;
        closePromotePopover();
        // The bot inherits the alert's name, which may be empty.
        uiState.showToast(
            $_("settings.automation.promoted", {
                values: { name: promotion.bot.name || promotion.bot.symbol || "" },
            }),
            "success",
        );
    }

    /**
     * FEAT-0842 — a new bot starts as a blank signal in the inspector and is
     * made on its trade layer; the desk keeps no create form of its own.
     */
    async function createInInspector() {
        await startNewInDesk(tradeState.symbol);
    }

    /**
     * FEAT-0846 — open the bot in the inspector, the one place its signal can
     * be edited. Since FEAT-0848 that inspector is the desk's detail pane.
     * A click that opens nothing says why.
     */
    async function editInInspector(botId: string) {
        const outcome = await showAlertInDesk(botId);
        if (outcome === "loaded" || outcome === "kept") return;
        const key: TranslationKey =
            outcome === "missing"
                ? "dashboard.alerts.editMissing"
                : outcome === "unreadable"
                  ? "dashboard.alerts.editUnreadable"
                  : "dashboard.alerts.editNotEditable";
        uiState.showToast($_(key), "error");
    }

    /** FEAT-0850 — open a grid in the inspector; a failure says why. */
    async function editGridInInspector(gridId: string) {
        const outcome = await showGridInDesk(gridId);
        if (outcome === "loaded" || outcome === "kept") return;
        const key: TranslationKey =
            outcome === "missing"
                ? "settings.automation.grid.changedElsewhere"
                : "dashboard.alerts.panel.storeUnreadable";
        uiState.showToast($_(key), "error");
    }

    /**
     * FEAT-0848 — a click anywhere on a row opens it in the inspector, as a
     * master–detail list is read. Buttons inside the row keep their own
     * press, so Delete still asks instead of selecting on the way.
     */
    function selectRow(event: MouseEvent, id: string, open: (id: string) => void) {
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, select, textarea, summary, details")) return;
        open(id);
    }

    const sizeBases: SizeBasis[] = [
        "percent_of_equity",
        "percent_risk",
        "base_quantity",
        "quote_notional",
    ];

    // ---- FEAT-0819 stage 5 + FEAT-0820 — Grid bots surface -----------------
    let gridRead = $derived.by<{
        grids: GridDocument[];
        states: ReturnType<typeof readGridStates>;
        failure: string | null;
    }>(() => {
        void alertState.gridsVersion;
        try {
            return {
                grids: readGrids(),
                states: readGridStates(),
                failure: null,
            };
        } catch (e) {
            const keyed = (e as { translationKey?: unknown }).translationKey;
            return {
                grids: [],
                states: {},
                failure:
                    typeof keyed === "string"
                        ? keyed
                        : "dashboard.alerts.panel.storeUnreadable",
            };
        }
    });

    let gridRealizedById = $derived.by(() => {
        const records = botTrackRecords(
            entriesForTradeMode(journalState.entries, "paper"),
        ).concat(botTrackRecords(entriesForTradeMode(journalState.entries, "live")));
        const totals = new Map<string, Decimal>();
        for (const rec of records) {
            totals.set(rec.botId, (totals.get(rec.botId) ?? new Decimal(0)).plus(rec.totalPnl));
        }
        return totals;
    });

    interface ControlGridView {
        /** BUG-1031 — never started, holds nothing, paper trading off. */
        idleSwitchedOff: boolean;
        grid: GridDocument;
        status: GridLifeStatus;
        filledCount: number;
        restingOrderCount: number;
        /** FEAT-0871 — the grid's positions: one, or a long and a short on a neutral grid. */
        positions: (typeof paperState.positions)[number][];
        /** Over all of them; null while any is unpriced or none is open. */
        unrealizedPnl: Decimal | null;
        realizedPnl: Decimal;
        mtmPnl: Decimal | null;
        /** FEAT-0851 — prices of the run, or a relative grid's percentages before it starts. */
        range: GridRangeView;
        /** FEAT-0872 — steps the run has trailed, of the most it may; null without trailing. */
        trail: { shifts: number; max: number } | null;
        /** FEAT-0851 — the sentence for a refused triggered start, while the grid is closed on it. */
        startRefusedReason: string | null;
        /** The trend filter holds back new entries. */
        trendHint: TranslationKey | null;
        /** BUG-1034 — why the grid places no order. */
        placementHints: string[];
    }

    /** FEAT-0879 — a live grid bound to an account that no longer exists. */
    function isOrphanedGrid(grid: GridDocument): boolean {
        if (!isLiveGrid(grid)) return false;
        const bound = gridRead.states[grid.id]?.liveAccountId;
        return bound !== undefined && !settingsState.accounts.some((a) => a.id === bound);
    }

    let orphanEndId = $state<string | null>(null);

    async function endOrphan(gridId: string): Promise<void> {
        if (pendingGridIds.has(gridId)) return;
        pendingGridIds.add(gridId);
        orphanEndId = null;
        try {
            const res = await gridRuntime.endOrphanedGrid(gridId, (id) =>
                settingsState.accounts.some((a) => a.id === id),
            );
            alertState.gridsVersion += 1;
            if (!res.ok) gridActionError[gridId] = gridRefusalText($_, res);
        } finally {
            pendingGridIds.delete(gridId);
        }
    }

    /**
     * ADR-0028 — a live grid is listed under the account it is bound to only;
     * an unbound one under any account that could bind it. One whose account is
     * gone is listed everywhere: nowhere else could it be ended.
     */
    let listedGrids = $derived.by(() => {
        const account = paperState.enabled ? undefined : activeAccount();
        return gridRead.grids.filter((grid) => {
            if (!isLiveGrid(grid) || isOrphanedGrid(grid)) return true;
            if (account?.exchange !== "bitunix") return false;
            return (gridRead.states[grid.id]?.liveAccountId ?? account.id) === account.id;
        });
    });
    let hiddenLiveGridCount = $derived(gridRead.grids.length - listedGrids.length);

    /* The venue book is no rune: a listed live grid is read again on a beat. */
    const LIVE_ROW_TICK_MS = 2_000;
    let liveTick = $state(0);
    $effect(() => {
        if (!listedGrids.some(isLiveGrid)) return;
        const handle = setInterval(() => (liveTick += 1), LIVE_ROW_TICK_MS);
        return () => clearInterval(handle);
    });

    let gridBaseViews = $derived.by<ControlGridView[]>(() => {
        const activeGrids = gridRead.grids.map((g) => ({
            grid: g,
            status: gridRead.states[g.id]?.status ?? ("armed" as const),
        }));
        const book = {
            executingAccount,
            positions: paperState.positions,
            orders: paperState.orders,
            activeGrids,
            bookUnreadable: paperState.bookUnreadable,
        };
        void liveTick;
        const venueBook = listedGrids.some(isLiveGrid) ? gridRuntime.liveBook() : null;
        return listedGrids.map((grid) => {
            const rec = gridRead.states[grid.id];
            // Without a venue runtime a live grid reads as account unavailable.
            const own = isLiveGrid(grid) ? (venueBook ?? { ...book, executingAccount: null, positions: [], orders: [] }) : book;
            const life = deriveGridState(grid, rec, own);
            const idleSwitchedOff = isIdleSwitchedOffPaperGrid(grid, rec, own);
            const positions = own.positions.filter(
                (p) => p.origin === "bot" && p.botId === grid.id,
            );
            const restingOrderCount = own.orders.filter(
                (o) => o.origin === "bot" && o.botId === grid.id && o.planGroupId === undefined,
            ).length;
            // FEAT-0872: once trailed, only the window's open slots count.
            const filledCount = Math.min(
                grid.level_count,
                (rec?.trailShifts ?? 0) > 0
                    ? gridFilledInWindow(grid.side, grid.level_count, rec?.trailShifts ?? 0, rec?.openSlots ?? [])
                    : Math.max(rec?.openSlots?.length ?? 0, life.counterOrderCount),
            );
            const realizedPnl = gridRealizedById.get(grid.id) ?? new Decimal(0);
            const trendHint = gridTrendHintKey(grid.trend_filter !== undefined, rec, life.status);
            return {
                idleSwitchedOff,
                grid,
                status: life.status,
                filledCount,
                restingOrderCount,
                positions,
                unrealizedPnl: null,
                realizedPnl,
                mtmPnl: null,
                range: gridRangeView(grid, rec?.rangeAnchor, rec?.trailShifts),
                trail: grid.trailing
                    ? { shifts: rec?.trailShifts ?? 0, max: grid.trailing.max_shifts }
                    : null,
                startRefusedReason:
                    life.status === "closed" && rec?.stopReason === "start_refused"
                        ? gridRefusalText(
                              $_,
                              { reason: rec.startRefusedReason ?? "", refusal: rec.placementRefused },
                              isLiveGrid(grid),
                          )
                        : null,
                trendHint,
                placementHints: gridPlacementHints($_, {
                    status: life.status,
                    live: isLiveGrid(grid),
                    record: rec,
                    resting: restingOrderCount,
                    killSwitch: riskState.isKillSwitchEngaged,
                    held: trendHint !== null || grid.leverage === undefined,
                    // A Run live start stores its copy before the orders rest.
                    pending: pendingGridIds.has(grid.id),
                }),
            };
        });
    });

    /** BUG-0915 — only paper grids freeze with the paper book. */
    let frozenPaperGridCount = $derived(
        gridBaseViews.filter((v) => v.status === "account_unavailable" && !isLiveGrid(v.grid)).length,
    );

    /** Price ticks overlay PnL without re-deriving every grid's lifecycle. */
    let gridViews = $derived.by<ControlGridView[]>(() =>
        gridBaseViews.map((view) => {
            if (view.positions.length === 0) return view;
            const symData = marketState.data[view.grid.symbol.trim().toUpperCase()];
            const mark = symData?.markPrice ?? symData?.lastPrice;
            const pnls = view.positions.map((position) => gridUnrealizedPnl(position, mark));
            const unrealizedPnl = pnls.every((pnl) => pnl !== null)
                ? pnls.reduce<Decimal>((sum, pnl) => sum.plus(pnl!), new Decimal(0))
                : null;
            return {
                ...view,
                unrealizedPnl,
                mtmPnl: unrealizedPnl !== null ? view.realizedPnl.plus(unrealizedPnl) : null,
            };
        }),
    );
    /* A search never hides an open question or a failure waiting to be read. */
    let shownGrids = $derived(
        gridViews
            .filter(
                (view) =>
                    matchesSearch(view.grid.name, view.grid.symbol) ||
                    liveAsk?.id === view.grid.id ||
                    liveConfirmId === view.grid.id ||
                    gridStopConfirmId === view.grid.id ||
                    orphanEndId === view.grid.id ||
                    pendingDelete?.id === view.grid.id ||
                    gridActionError[view.grid.id] !== undefined ||
                    view.startRefusedReason !== null ||
                    (view.status === "account_unavailable" && isLiveGrid(view.grid)),
            )
            .sort((a, b) => bySymbol(a.grid, b.grid)),
    );

    let activeGridCount = $derived(
        gridViews.filter(
            (view) =>
                view.status === "active" ||
                view.status === "stopping" ||
                (view.status === "paused" && (view.positions.length > 0 || view.restingOrderCount > 0)),
        ).length,
    );
    let countsAvailable = $derived(!read.failure && !gridRead.failure && !paperState.bookUnreadable);
    $effect(() => {
        onactive?.({
            active: activeBotCount + activeGridCount,
            available: countsAvailable,
            signals: bots.length,
            grids: gridViews.length,
        });
    });
    let stoppingGrid = $derived(gridViews.find((view) => view.grid.id === gridStopConfirmId) ?? null);
    let goingLive = $derived(gridViews.find((view) => view.grid.id === liveConfirmId)?.grid ?? null);

    const GRID_STATE_KEY: Record<GridLifeStatus, TranslationKey> = {
        armed: "botsList.state.armed",
        waiting: "botsList.state.waiting",
        active: "botsList.state.active",
        paused: "botsList.state.paused",
        stopping: "botsList.state.stopping",
        closed: "botsList.state.closed",
        account_unavailable: "botsList.state.account_unavailable",
    };

    /**
     * FEAT-0853 — a new grid starts in the inspector, on the market the desk
     * shows; the desk keeps no grid form of its own.
     */
    async function createGridInInspector() {
        await startGridInDesk(tradeState.symbol);
    }

    /** FEAT-0874/0876 — the risks a refused start or resume named, which the trader may accept. */
    let gridRiskOffers = $state<Record<string, GridRiskOffer<GridLifeStatus>>>({});

    async function runGridStart(view: ControlGridView, offer?: GridRiskOffer): Promise<void> {
        const gridId = view.grid.id;
        if (pendingGridIds.has(gridId)) return;
        pendingGridIds.add(gridId);
        delete gridActionError[gridId];
        delete gridRiskOffers[gridId];
        try {
            const res = offer
                ? await startGridBot(gridId, { confirmLiquidationRisk: true, acceptedRisks: offer.risks })
                : await startGridBot(gridId);
            alertState.gridsVersion += 1;
            if (!res.ok) {
                gridActionError[gridId] = gridRefusalText($_, res, isLiveGrid(view.grid));
                const next = gridRiskOffer(res.reason, "start", view.status);
                if (next !== null) gridRiskOffers[gridId] = next;
            }
        } finally {
            pendingGridIds.delete(gridId);
        }
    }

    /** The stored grid's canonical revision, or null when it is gone or unreadable. */
    function storedGridRevision(gridId: string): string | null {
        try {
            const stored = gridRead.grids.find((grid) => grid.id === gridId);
            return stored === undefined ? null : gridConfirmationRevision(stored);
        } catch {
            return null;
        }
    }

    /** ADR-0031 decision 2: called by the confirmation only. */
    async function runLiveCopy(
        paperGridId: string,
        accountId: string,
        options: GridStartOptions | undefined,
        confirmedRevision: string,
    ) {
        if (confirmedRevision === "") {
            gridActionError[paperGridId] = $_(gridRefusalKey("grid-changed", true));
            return { ok: false as const, reason: "grid-changed" };
        }
        runningCopyId = paperGridId;
        pendingGridIds.add(paperGridId);
        // A Run live start stores its copy before the orders rest.
        const copyId = `grid-${crypto.randomUUID()}`;
        pendingGridIds.add(copyId);
        try {
            const res = await runGridLive(
                paperGridId,
                { start: startGridBot, newId: () => copyId, now: Date.now },
                {
                    ...options,
                    expectedAccountId: accountId,
                    expectedPaperRevision: confirmedRevision,
                },
            );
            // The account or the grid changed while it ran: the row says what happened.
            const changed = storedGridRevision(paperGridId) !== confirmedRevision;
            if (!res.ok && (liveConfirmId !== paperGridId || changed)) {
                gridActionError[paperGridId] = gridRefusalText($_, res, true);
            }
            return res;
        } finally {
            runningCopyId = null;
            pendingGridIds.delete(paperGridId);
            pendingGridIds.delete(copyId);
            alertState.gridsVersion += 1;
        }
    }

    /**
     * BUG-0975 — a live start, arming or resume waiting for its answer. It
     * names one account, and only that account may answer it.
     */
    let liveAsk = $state<{
        id: string;
        mode: "start" | "arm" | "resume";
        accountId: string;
        accountName: string;
        /** The state the grid was in; a late refusal's offer holds to it. */
        status: GridLifeStatus;
        /** The grid as the question described it. */
        revision: string;
        /** Pressed: the dialog now stays until it has shown the answer. */
        answered: boolean;
        /** FEAT-0876 — risks the row already offered, accepted before this question. */
        offer: GridRiskOffer<GridLifeStatus> | null;
        trigger: HTMLButtonElement;
    } | null>(null);
    let runningLiveId = $state<string | null>(null);
    let runningCopyId = $state<string | null>(null);
    /* A new attempt gets a fresh dialog, so no refusal or offer survives a re-ask. */
    let runLiveAttempt = $state(0);

    /** The account a live grid would trade on now; none when that is not certain. */
    function liveBoundAccount(gridId: string) {
        const account = liveAccount;
        if (!account) return null;
        const bound = gridRead.states[gridId]?.liveAccountId;
        return bound === undefined || bound === account.id ? account : null;
    }

    function askLive(
        view: ControlGridView,
        mode: "start" | "arm" | "resume",
        trigger: HTMLButtonElement,
        offer?: GridRiskOffer<GridLifeStatus>,
    ): void {
        if (runningLiveId !== null || runningCopyId !== null) return;
        const gridId = view.grid.id;
        let revision: string;
        try {
            revision = gridConfirmationRevision(view.grid);
        } catch {
            gridActionError[gridId] = $_(gridRefusalKey("start-failed", true));
            return;
        }
        closeQuestions();
        delete gridActionError[gridId];
        delete gridRiskOffers[gridId];
        const account = liveBoundAccount(gridId);
        if (!account) {
            const reason = riskState.liveGridsEnabled ? "account_unavailable" : "live-not-ready:live-grids-off";
            gridActionError[gridId] = $_(gridRefusalKey(reason, true));
            return;
        }
        liveAsk = {
            id: gridId,
            mode,
            accountId: account.id,
            accountName: account.name,
            status: view.status,
            revision,
            answered: false,
            offer: offer ?? null,
            trigger,
        };
    }

    async function runLiveAsked(options?: GridStartOptions): Promise<GridActionResult> {
        const asked = liveAsk;
        if (!asked || liveBoundAccount(asked.id)?.id !== asked.accountId) {
            return { ok: false, reason: "account_unavailable" };
        }
        const storedRevision = storedGridRevision(asked.id);
        if (storedRevision === null || storedRevision !== asked.revision) {
            return { ok: false, reason: "grid-changed" };
        }
        asked.answered = true;
        runningLiveId = asked.id;
        pendingGridIds.add(asked.id);
        try {
            const run = asked.mode === "resume" ? resumeGridBot : startGridBot;
            // FEAT-0876: an offer accepted on the row carries into the first confirm.
            const accepted =
                options ??
                (asked.offer
                    ? { confirmLiquidationRisk: true, acceptedRisks: asked.offer.risks }
                    : undefined);
            // BUG-0976: the runtime holds the run to the account and grid named here.
            const res = await run(asked.id, {
                ...accepted,
                expectedAccountId: asked.accountId,
                expectedGridRevision: asked.revision,
            });
            const changed = storedGridRevision(asked.id) !== asked.revision;
            if (!res.ok && (liveAsk !== asked || changed)) {
                gridActionError[asked.id] = gridRefusalText($_, res, true);
                const action = asked.mode === "resume" ? "resume" : "start";
                const next = gridRiskOffer(res.reason, action, asked.status);
                if (next !== null) gridRiskOffers[asked.id] = next;
            }
            return res;
        } finally {
            runningLiveId = null;
            pendingGridIds.delete(asked.id);
            alertState.gridsVersion += 1;
        }
    }

    function closeLiveAsk(): void {
        const asked = liveAsk;
        liveAsk = null;
        if (!asked) return;
        // Another question owns the dialog now: leave its focus alone.
        if (liveConfirmId !== null) return;
        // A started grid no longer has its Start button; the row still does.
        refocusAfterClose(asked.trigger, `[data-testid="grid-select-${asked.id}"]`);
    }

    /*
      A question can belong to a row that a search hides again once it closes.
      Focus its trigger while that exists; after the update, move to the
      search field (or the row fallback) if the row is gone.
    */
    function refocusAfterClose(trigger: HTMLElement | null | undefined, fallback?: string): void {
        if (trigger?.isConnected) trigger.focus();
        void tick().then(() => {
            if (trigger?.isConnected) return;
            const row = fallback ? document.querySelector<HTMLElement>(fallback) : null;
            (row ?? document.querySelector<HTMLElement>('[data-testid="desk-search-input"]'))?.focus();
        });
    }

    /* Leaving the account withdraws the question, as for "Run live". */
    $effect(() => {
        void liveAccountId;
        liveAsk = null;
    });

    /* An edit changes what the button would do, so an unanswered question closes. */
    $effect(() => {
        const asked = liveAsk;
        if (!asked || runningLiveId === asked.id) return;
        const stored = gridRead.grids.find((grid) => grid.id === asked.id);
        let current: string | null = null;
        if (stored !== undefined) {
            try {
                current = gridConfirmationRevision(stored);
            } catch {
                current = null;
            }
        }
        if (stored === undefined || current !== asked.revision) {
            // A pressed question stays until its answer arrives; an edit while
            // it runs must not unmount the refusal it is about to show.
            if (!asked.answered) liveAsk = null;
        }
    });

    /* A grid that moved on is not asked about again when it comes back. */
    $effect(() => {
        const asked = liveAsk;
        if (!asked || asked.answered || runningLiveId === asked.id) return;
        const status = gridViews.find((candidate) => candidate.grid.id === asked.id)?.status;
        const applies = asked.mode === "resume" ? status === "paused" : status === "armed" || status === "closed";
        if (!applies) liveAsk = null;
    });

    async function runGridDisarm(gridId: string): Promise<void> {
        if (pendingGridIds.has(gridId)) return;
        pendingGridIds.add(gridId);
        delete gridActionError[gridId];
        try {
            const res = await disarmGridBot(gridId);
            alertState.gridsVersion += 1;
            if (!res.ok) {
                gridActionError[gridId] = gridRefusalText($_, res, gridViews.some((v) => v.grid.id === gridId && isLiveGrid(v.grid)));
            }
        } finally {
            pendingGridIds.delete(gridId);
        }
    }

    async function runGridPauseToggle(view: ControlGridView, offer?: GridRiskOffer): Promise<void> {
        const gridId = view.grid.id;
        if (pendingGridIds.has(gridId)) return;
        pendingGridIds.add(gridId);
        delete gridActionError[gridId];
        delete gridRiskOffers[gridId];
        const resuming = view.status === "paused";
        try {
            // FEAT-0876: a resume passes the liquidation gate of a start.
            const res = !resuming
                ? await pauseGridBot(gridId)
                : offer
                  ? await resumeGridBot(gridId, { confirmLiquidationRisk: true, acceptedRisks: offer.risks })
                  : await resumeGridBot(gridId);
            alertState.gridsVersion += 1;
            if (!res.ok) {
                gridActionError[gridId] = gridRefusalText($_, res, isLiveGrid(view.grid));
                const next = resuming ? gridRiskOffer(res.reason, "resume", view.status) : null;
                if (next !== null) gridRiskOffers[gridId] = next;
            }
        } finally {
            pendingGridIds.delete(gridId);
        }
    }

    async function confirmControlGridStop(gridId: string): Promise<void> {
        if (pendingGridIds.has(gridId)) return;
        pendingGridIds.add(gridId);
        gridStopConfirmId = null;
        delete gridActionError[gridId];
        try {
            const live = gridViews.some((view) => view.grid.id === gridId && isLiveGrid(view.grid));
            const res = await stopGridBot(gridId);
            alertState.gridsVersion += 1;
            if (!res.ok) {
                gridActionError[gridId] = gridRefusalText($_, res, live);
            }
        } finally {
            pendingGridIds.delete(gridId);
        }
    }

    function requestGridStop(gridId: string, trigger: HTMLButtonElement): void {
        closeQuestions();
        stopTrigger = trigger;
        gridStopConfirmId = gridId;
    }

    function cancelGridStop(): void {
        gridStopConfirmId = null;
        refocusAfterClose(stopTrigger);
    }

    function requestEndOrphan(gridId: string, trigger: HTMLButtonElement): void {
        closeQuestions();
        orphanTrigger = trigger;
        orphanEndId = gridId;
    }

    function cancelEndOrphan(): void {
        orphanEndId = null;
        refocusAfterClose(orphanTrigger);
    }

    function requestRunLive(gridId: string): void {
        // One live question at a time: a second would unmount the running one.
        if (runningCopyId !== null || runningLiveId !== null) return;
        const account = liveAccount;
        if (!account) return;
        const stored = gridRead.grids.find((grid) => grid.id === gridId);
        if (!stored) return;
        let revision: string;
        try {
            revision = gridConfirmationRevision(stored);
        } catch {
            return;
        }
        closeQuestions();
        liveConfirmAccount = { id: account.id, name: account.name };
        liveConfirmRevision = revision;
        liveConfirmId = gridId;
        runLiveAttempt += 1;
    }

    function closeRunLive(gridId: string): void {
        if (liveConfirmId === gridId) {
            liveConfirmId = null;
            liveConfirmRevision = null;
            liveConfirmAccount = null;
        }
        // Another question owns the dialog now: leave its focus alone.
        if (liveConfirmId !== null || liveAsk !== null) return;
        const row = document.querySelector<HTMLElement>(`[data-testid="control-grid-row-${gridId}"]`);
        refocusAfterClose(row?.querySelector<HTMLElement>(".row-menu-trigger"));
    }

    /* An edit while the Run live question is open withdraws it. */
    $effect(() => {
        const id = liveConfirmId;
        if (id === null || runningCopyId === id) return;
        const revision = liveConfirmRevision;
        if (revision === null) return;
        const stored = gridRead.grids.find((grid) => grid.id === id);
        if (!stored) {
            liveConfirmId = null;
            return;
        }
        try {
            if (gridConfirmationRevision(stored) !== revision) liveConfirmId = null;
        } catch {
            liveConfirmId = null;
        }
    });

    function removeGrid(gridId: string): boolean {
        try {
            const removed = deleteGrid(gridId);
            if (!removed) return false;
            // FEAT-0853: the desk's inspector shows what the desk lists, so it
            // closes on a grid that is gone. A composer's form stays: its save
            // is refused (`saveGridEdit`), and the trader's input is not
            // dropped unasked.
            if (
                alertPanelState.host === "desk" &&
                alertPanelState.gridMode &&
                alertPanelState.openId === gridId
            ) {
                alertPanelState.closeDeskHost();
            }
            alertState.gridsVersion += 1;
            return true;
        } catch (e) {
            logger.error("alerts", "[Automation] Deleting a grid failed", e);
            uiState.showToast($_(storageFailureKey(e)), "error");
            return false;
        }
    }
</script>

<div class="bots-tab">
    {#if read.failure}
        <p class="text-sm text-[var(--danger-ink)]" role="alert">
            {$_(read.failure as TranslationKey)}
        </p>
    {/if}

    {#snippet signalActions()}
            {#if bots.length > 0}
                <Button
                    variant="ghost-danger"
                    size="xs"
                    onClick={() => {
                        stopAllBots();
                        alertState.rulesVersion += 1;
                    }}
                >
                    {$_("settings.automation.stopAll")}
                </Button>
            {/if}
            <Button variant="outline-accent" size="xs" onClick={createInInspector}>
                {$_("settings.automation.editor.createButton")}
            </Button>
            <div class="popover-anchor">
                <button
                    bind:this={promoteButton}
                    type="button"
                    class="toolbar-button"
                    popovertarget="promote-{instanceId}"
                    aria-expanded={promoteOpen}
                    aria-controls={`promote-${instanceId}`}
                    aria-describedby={alerts.length === 0 ? `promote-no-alerts-${instanceId}` : undefined}
                    disabled={alerts.length === 0}
                >
                    {$_("settings.automation.promoteTitle")}
                </button>
                {#if alerts.length === 0}
                    <span id={`promote-no-alerts-${instanceId}`} class="toolbar-hint">
                        {$_("settings.automation.noAlerts")}
                    </span>
                {/if}
                <div
                    bind:this={promotePopover}
                    id="promote-{instanceId}"
                    class="panel-popover promote-popover"
                    popover="auto"
                    aria-labelledby={`promote-title-${instanceId}`}
                    data-testid="promote-popover"
                    ontoggle={(event) => {
                        promoteOpen = event.newState === "open";
                        if (promoteOpen) {
                            promotionComplete = false;
                            watchPopover(promotePopover, promoteButton);
                        } else unwatchPopover(promotePopover);
                    }}
                >
                    <div class="popover-title">
                        <h2 id={`promote-title-${instanceId}`}>{$_("settings.automation.promoteTitle")}</h2>
                        <InfoTip text={$_("settings.automation.promoteHint")} />
                    </div>
                    <label class="field">
                        <span>{$_("settings.automation.sourceAlert")}</span>
                        <select bind:value={sourceId}>
                            {#each alerts as alert (alert.id)}
                                <option value={alert.id}>
                                    {alert.name} — {alert.symbol} — {conditionOf(alert)}
                                </option>
                            {/each}
                        </select>
                    </label>
                    <div class="field-grid">
                        <label class="field">
                            <span>{$_("settings.automation.side")}</span>
                            <select bind:value={side}>
                                <option value="buy">{$_("rules.sentence.orderSide.buy")}</option>
                                <option value="sell">{$_("rules.sentence.orderSide.sell")}</option>
                            </select>
                        </label>
                        <label class="field">
                            <span>{$_("settings.automation.sizeBasis")}</span>
                            <select bind:value={sizeBasis}>
                                {#each sizeBases as basis (basis)}
                                    <option value={basis}>
                                        {$_(`rules.sentence.basis.${basis}`)}
                                    </option>
                                {/each}
                            </select>
                        </label>
                        <label class="field">
                            <span>{$_("settings.automation.size")}</span>
                            <input
                                id="promote-size"
                                type="text"
                                inputmode="decimal"
                                {@attach fromAction(decimalText, () => size)}
                                bind:value={size}
                                aria-invalid={promoteRefusedInput === "size" ? "true" : "false"}
                                aria-describedby={promoteRefusedInput === "size" ? "promote-refusal" : undefined}
                            />
                        </label>
                        <label class="field" for="promote-stop-distance">
                            <span>{$_("settings.automation.stopDistance")}</span>
                            <input
                                id="promote-stop-distance"
                                type="text"
                                inputmode="decimal"
                                {@attach fromAction(decimalText, () => stopDistance)}
                                bind:value={stopDistance}
                                aria-invalid={promoteRefusedInput === "stop" ? "true" : "false"}
                                aria-describedby={promoteRefusedInput === "stop" ? "promote-refusal" : undefined}
                            />
                        </label>
                    </div>
                    {#if refusal}
                        <p
                            id="promote-refusal"
                            class="text-sm text-[var(--danger-ink)]"
                            role="alert"
                        >
                            {$_(refusal.key as TranslationKey, {
                                values: { field: refusalFieldLabel(refusal.field, $_) },
                            })}
                        </p>
                    {/if}
                    <div class="popover-actions">
                        <Button variant="accent" size="xs" onClick={promote} disabled={!sourceId || promotionComplete}>
                            {$_("settings.automation.promote")}
                        </Button>
                    </div>
                </div>
            </div>
    {/snippet}

    {#snippet gridActions()}
            <Button variant="outline-accent" size="xs" onClick={() => void createGridInInspector()}>
                {$_("settings.automation.grid.createButton")}
            </Button>
            <div class="popover-anchor">
                <button
                    bind:this={gridSettingsButton}
                    type="button"
                    class="toolbar-button toolbar-icon"
                    popovertarget="grid-settings-{instanceId}"
                    aria-label={$_("settings.automation.botToolbar.gridSettings")}
                    aria-expanded={gridSettingsOpen}
                    aria-controls={`grid-settings-${instanceId}`}
                    title={$_("settings.automation.botToolbar.gridSettings")}
                >
                    ⚙
                </button>
                <div
                    bind:this={gridSettingsPopover}
                    id="grid-settings-{instanceId}"
                    class="panel-popover grid-settings-popover"
                    popover="auto"
                    aria-labelledby={`grid-settings-title-${instanceId}`}
                    data-testid="grid-settings-popover"
                    ontoggle={(event) => {
                        gridSettingsOpen = event.newState === "open";
                        if (gridSettingsOpen) watchPopover(gridSettingsPopover, gridSettingsButton);
                        else unwatchPopover(gridSettingsPopover);
                    }}
                >
                    <h2 id={`grid-settings-title-${instanceId}`}>{$_("settings.automation.botToolbar.gridSettings")}</h2>
                    <div class="setting-row" data-testid="grid-manual-adds-policy">
                        <div>
                            <div class="setting-label">
                                <label for="grid-allow-manual-adds">
                                    {$_("botsList.grid.allowManualAdds")}
                                </label>
                                <InfoTip text={$_("botsList.grid.allowManualAddsDesc")} />
                            </div>
                            <p class="setting-state" data-testid="grid-manual-adds-state">
                                {$_(paperState.config.allowManualAddsToGridPositions
                                    ? "botsList.grid.allowManualAddsStateOn"
                                    : "botsList.grid.allowManualAddsStateOff")}
                            </p>
                        </div>
                        <Toggle
                            id="grid-allow-manual-adds"
                            checked={paperState.config.allowManualAddsToGridPositions}
                            onchange={(e) => {
                                const target = e.currentTarget as HTMLInputElement;
                                paperState.setConfig("allowManualAddsToGridPositions", target.checked);
                            }}
                        />
                    </div>
                </div>
            </div>
    {/snippet}

    {#snippet deleteConfirm(kind: "bot" | "grid")}
        {#if pendingDelete?.kind === kind}
            <RowConfirm
                oncancel={cancelDelete}
                testid={`${kind}-delete-confirm-${pendingDelete.id}`}
                cancelLabel={$_("common.cancel")}
                actionLabel={$_("common.delete")}
                onaction={confirmDelete}
                actionDisabled={kind === "bot" && pendingBotDeleteBlocked}
            >
                <span>
                    {$_(kind === "bot"
                        ? "settings.automation.deleteBotConfirm"
                        : "settings.automation.deleteGridConfirm", {
                        values: { name: pendingDelete.name },
                    })}
                </span>
                {#if kind === "bot" && pendingBotDeleteBlocked}
                    <span class="risk-badge" role="status" data-testid="bot-delete-blocked">
                        {$_("settings.automation.deleteBotExposure", {
                            values: { name: pendingDelete.name || pendingBot?.symbol || "" },
                        })}
                    </span>
                {/if}
                {#if kind === "grid" && journalText !== ""}
                    <span class="risk-badge" role="status">
                        {$_("settings.automation.journalResetWarning")}
                    </span>
                    <span data-testid={`grid-delete-journal-save-${pendingDelete.id}`}>
                        <Button variant="ghost" size="xs" onClick={saveJournalText}>
                            {$_("settings.automation.journalSave")}
                        </Button>
                    </span>
                    {#if journalSaved && !journalResetAsked}
                        <span data-testid={`grid-delete-journal-ask-${pendingDelete.id}`}>
                            <Button variant="danger" size="xs" onClick={() => (journalResetAsked = true)}>
                                {$_("settings.automation.journalResetAsk")}
                            </Button>
                        </span>
                    {/if}
                    {#if journalSaved && journalResetAsked}
                        <span class="risk-badge" role="status">
                            {$_("settings.automation.journalResetConfirm")}
                        </span>
                        <span data-testid={`grid-delete-journal-reset-${pendingDelete.id}`}>
                            <Button variant="danger" size="xs" onClick={resetJournal}>
                                {$_("settings.automation.journalReset")}
                            </Button>
                        </span>
                    {/if}
                {/if}
                {#if kind === "grid" && heldFills.length > 0}
                    <span class="risk-badge" role="status">
                        {$_("settings.automation.heldFillWarning")}
                    </span>
                    {#each heldFills as held (held.id)}
                        <span class="held-fill" data-testid={`grid-delete-held-${pendingDelete.id}-${held.id}`}>
                            <code>{held.id}</code>
                            <span data-testid={`grid-delete-held-journal-${held.id}`}>
                                <Button variant="ghost" size="xs" onClick={() => answerHeldFill(held, true)}>
                                    {$_("settings.automation.heldFillJournal")}
                                </Button>
                            </span>
                            <span data-testid={`grid-delete-held-discard-${held.id}`}>
                                <Button variant="danger" size="xs" onClick={() => answerHeldFill(held, false)}>
                                    {$_("settings.automation.heldFillDiscard")}
                                </Button>
                            </span>
                        </span>
                    {/each}
                {/if}
                {#if kind === "grid" && unreadableFills !== ""}
                    <span class="risk-badge" role="status">
                        {$_("settings.automation.deleteGridDiscardWarning")}
                    </span>
                    <pre
                        class="unreadable-fills"
                        data-testid={`grid-delete-unreadable-${pendingDelete.id}`}>{unreadableFills}</pre>
                    <span data-testid={`grid-delete-discard-${pendingDelete.id}`}>
                        <Button variant="danger" size="xs" onClick={discardUnreadable}>
                            {$_("settings.automation.deleteGridDiscard")}
                        </Button>
                    </span>
                {/if}
            </RowConfirm>
        {/if}
    {/snippet}

    {#if hiddenBotCount > 0}
        <p
            class="status-banner warning"
            role="status"
            data-testid="bots-account-inactive"
        >
            {$_("settings.automation.accountInactive", { values: { count: hiddenBotCount } })}
        </p>
    {/if}

    <div
        class="bot-view-panel"
        role="region"
        aria-labelledby="bot-section-{instanceId}-signals"
        data-testid="bots-signal-section"
        hidden={!showsSignals}
    >
            <div class="section-head">
                <h2 id="bot-section-{instanceId}-signals" class="section-title">
                    {$_("settings.automation.botView.signals")}
                    <span class="tab-count">{groupThousands(String(activeBotCount))}/{groupThousands(String(bots.length))}</span>
                    {#if shownBots.length !== bots.length}
                        <span class="tab-count" data-testid="bots-shown">
                            {$_("dashboard.controlCenter.countShown", {
                                values: { shown: groupThousands(String(shownBots.length)), total: groupThousands(String(bots.length)) },
                            })}
                        </span>
                    {/if}
                </h2>
                <div class="toolbar-actions">{@render signalActions()}</div>
            </div>
            <!-- Asked beside its row; here only once the row is gone. -->
            {#if pendingDelete && !bots.some((bot) => bot.id === pendingDelete?.id)}
                {@render deleteConfirm("bot")}
            {/if}

            {#if bots.length === 0 && hiddenBotCount === 0}
                <div class="empty-row">
                    <span>{$_("settings.automation.noBots")}</span>
                </div>
            {:else}
                <ControlTable label={$_("settings.automation.botView.signals")}>
                    <thead>
                        <tr>
                            <th scope="col">{$_("settings.automation.editor.createName")}</th>
                            <th scope="col">{$_("settings.automation.editor.createSymbol")}</th>
                            <th scope="col">{$_("settings.automation.side")}</th>
                            <th scope="col">{$_("dashboard.alerts.manageList.colStatus")}</th>
                            <th scope="col">{$_("settings.automation.stopDistance")}</th>
                            <th scope="col" class="col-wide">{$_("settings.automation.editor.createEntry")}</th>
                            <th scope="col">{$_("dashboard.alerts.manageList.colActions")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#if shownBots.length === 0 && bots.length > 0}
                            <tr><td colspan="7" class="control-table-muted">{$_("dashboard.alerts.manageList.noMatchesBots")}</td></tr>
                        {/if}
                        {#each shownBots as bot (bot.id)}
                            {@const life = botLifeOf(bot)}
                            {@const origin = lineage.originOf(bot)}
                            <tr
                                data-testid={`bot-row-${bot.id}`}
                                class:disabled-row={bot.enabled === false}
                                class:selected={alertPanelState.openId === bot.id}
                                aria-current={alertPanelState.openId === bot.id ? "true" : undefined}
                                onclick={(event) => selectRow(event, bot.id, editInInspector)}
                            >
                                <th scope="row">
                                    <button
                                        type="button"
                                        class="row-select"
                                        data-testid={`bot-select-${bot.id}`}
                                        data-inspector-row={bot.id}
                                        aria-current={alertPanelState.openId === bot.id ? "true" : undefined}
                                        title={$_("dashboard.alerts.manageList.openInInspector")}
                                        onclick={() => editInInspector(bot.id)}
                                    >
                                        {bot.name}
                                    </button>
                                    {#if origin}
                                        <span
                                            class="lineage-line"
                                            class:control-table-mono={origin.kind === "unknown"}
                                            data-testid={`bot-lineage-${bot.id}`}
                                        >
                                            {originLabel(origin)}
                                        </span>
                                    {/if}
                                </th>
                                <td class="control-table-nowrap">{bot.symbol}</td>
                                <td>{$_(`rules.sentence.orderSide.${bot.action.order?.side ?? "buy"}`)}</td>
                                <td>
                                    <span
                                        class="status-badge"
                                        class:active={isBotLifeActing(life)}
                                        class:off={!isBotLifeActing(life)}
                                    >
                                        {$_(BOT_STATE_KEY[life.state])}
                                    </span>
                                </td>
                                <td>
                                    {#if bot.action.order?.stop}
                                        <span class="control-table-mono">
                                            {bot.action.order.stop.distance}{bot.action.order.stop.basis === "percent_of_entry" ? "%" : ""}
                                        </span>
                                    {:else}
                                        <span class="risk-badge" id={`bot-no-stop-${bot.id}`} role="status">
                                            {$_("settings.automation.noStop")}
                                        </span>
                                    {/if}
                                </td>
                                <td
                                    class="control-table-condition sentence control-table-muted col-wide"
                                    title={sentenceOf(bot)}
                                    data-testid={`bot-condition-${bot.id}`}
                                >
                                    {sentenceOf(bot)}
                                </td>
                                <td>
                                    <div class="control-table-actions">
                                        <Button
                                            variant="ghost"
                                            size="xs"
                                            onClick={() => toggleBot(bot, bot.enabled === false)}
                                        >
                                            {bot.enabled === false
                                                ? $_("botsList.resume")
                                                : $_("botsList.pause")}
                                        </Button>
                                        <RowMenu
                                            label={$_("dashboard.alerts.manageList.moreActions")}
                                            items={[
                                                {
                                                    label: $_("settings.automation.delete"),
                                                    testid: `bot-delete-${bot.id}`,
                                                    danger: true,
                                                    onselect: (trigger) => requestDelete("bot", bot.id, bot.name, trigger),
                                                },
                                            ]}
                                        />
                                    </div>
                                </td>
                            </tr>
                            {#if pendingDelete?.id === bot.id}
                                <tr class="confirm-row">
                                    <td colspan="7">{@render deleteConfirm("bot")}</td>
                                </tr>
                            {/if}
                            <tr class="details-row">
                                <td colspan="7">
                                    <details data-testid={`bot-details-${bot.id}`}>
                                        <summary>{$_("dashboard.alerts.configuration")}</summary>
                                        <div class="details-content">
                                            <p>{sentenceOf(bot)}</p>
                                            {#if guardRowsOf(bot.id).length > 0}
                                                <details data-testid="bot-guard-history-{bot.id}">
                                                    <summary>
                                                        {$_("settings.automation.guardHistory", {
                                                            values: { count: guardRowsOf(bot.id).length, shown: groupThousands(String(guardRowsOf(bot.id).length)) },
                                                        })}
                                                    </summary>
                                                    <ul>
                                                        {#each guardRowsOf(bot.id) as guard, i (i)}
                                                            <li>
                                                                <span>{guardLabel(guard.reason)}</span>
                                                                <span class="control-table-mono">
                                                                    ×{groupThousands(String(guard.count))} · {formatAt(guard.lastAtMs)}
                                                                </span>
                                                            </li>
                                                        {/each}
                                                    </ul>
                                                </details>
                                            {/if}
                                        </div>
                                    </details>
                                </td>
                            </tr>
                        {/each}
                    </tbody>
                </ControlTable>
            {/if}
        </div>

    <div
        class="bot-view-panel"
        role="region"
        aria-labelledby="bot-section-{instanceId}-grids"
        data-testid="bots-grid-section"
        hidden={!showsGrids}
    >
            <div class="section-head">
                <h2 id="bot-section-{instanceId}-grids" class="section-title">
                    {$_("settings.automation.botView.grids")}
                    <span class="tab-count">{groupThousands(String(activeGridCount))}/{groupThousands(String(gridViews.length))}</span>
                    {#if shownGrids.length !== gridViews.length}
                        <span class="tab-count" data-testid="grids-shown">
                            {$_("dashboard.controlCenter.countShown", {
                                values: { shown: groupThousands(String(shownGrids.length)), total: groupThousands(String(gridViews.length)) },
                            })}
                        </span>
                    {/if}
                </h2>
                <div class="toolbar-actions">{@render gridActions()}</div>
            </div>
            {#if gridRead.failure}
                <p class="text-sm text-[var(--danger-ink)]" role="alert">
                    {$_(gridRead.failure as TranslationKey)}
                </p>
            {/if}

            {#if !paperState.enabled && frozenPaperGridCount > 0}
                <p
                    class="status-banner warning"
                    role="status"
                    data-testid="grids-account-unavailable"
                >
                    {$_("settings.automation.grid.accountUnavailableBanner", {
                        values: { count: frozenPaperGridCount },
                    })}
                </p>
            {/if}

            <LiveGridUnsettled gridName={(id) => gridRead.grids.find((grid) => grid.id === id)?.name ?? id} />

            {#if hiddenLiveGridCount > 0}
                <p class="text-xs text-[var(--text-secondary)]" role="status" data-testid="grids-live-hidden">
                    {$_(paperState.enabled ? "botsList.grid.liveHiddenPaper" : "botsList.grid.liveHidden", {
                        values: { count: hiddenLiveGridCount },
                    })}
                </p>
            {/if}

            <!-- Asked beside its row; here only once the row is gone. -->
            {#if pendingDelete && !gridViews.some((view) => view.grid.id === pendingDelete?.id)}
                {@render deleteConfirm("grid")}
            {/if}

            {#if gridViews.length === 0}
                <div class="empty-row">
                    <span>{$_("settings.automation.grid.empty")}</span>
                </div>
            {:else}
                <ControlTable label={$_("settings.automation.botView.grids")} wide>
                    <thead>
                        <tr>
                            <th scope="col">{$_("settings.automation.editor.createName")}</th>
                            <th scope="col">{$_("settings.automation.editor.createSymbol")}</th>
                            <th scope="col" class="col-wide">{$_("settings.automation.side")}</th>
                            <th scope="col">{$_("dashboard.alerts.manageList.colStatus")}</th>
                            <th scope="col" class="col-wide">{$_("botsList.grid.rangeLabel")}</th>
                            <th scope="col" class="col-wide">{$_("botsList.grid.progressLabel")}</th>
                            <th scope="col" class="col-wide">
                                <span class="column-with-help">
                                    {$_("settings.automation.grid.realizedLabel")}
                                    <InfoTip text={$_("settings.automation.grid.pnlHelp")} />
                                </span>
                            </th>
                            <th scope="col" class="col-wide">{$_("settings.automation.grid.unrealizedLabel")}</th>
                            <th scope="col">{$_("settings.automation.grid.mtmLabel")}</th>
                            <th scope="col">{$_("dashboard.alerts.manageList.colActions")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#if shownGrids.length === 0}
                            <tr><td colspan="10" class="control-table-muted">{$_("dashboard.alerts.manageList.noMatchesGrids")}</td></tr>
                        {/if}
                        {#each shownGrids as view (view.grid.id)}
                            {@const g = view.grid}
                            {@const offer = gridRiskOffers[g.id]}
                            {@const deletable =
                                (view.status === "armed" || view.status === "closed" || view.idleSwitchedOff) &&
                                view.restingOrderCount === 0 &&
                                view.positions.length === 0}
                            {@const canRunLive = liveAccount !== null && isGridPaperOnly(g)}
                            <tr
                                data-testid={`control-grid-row-${g.id}`}
                                class:selected={alertPanelState.openId === g.id}
                                aria-current={alertPanelState.openId === g.id ? "true" : undefined}
                                onclick={(event) => selectRow(event, g.id, editGridInInspector)}
                            >
                                <th scope="row">
                                    <button
                                        type="button"
                                        class="row-select"
                                        data-testid={`grid-select-${g.id}`}
                                        data-inspector-row={g.id}
                                        aria-current={alertPanelState.openId === g.id ? "true" : undefined}
                                        title={$_("dashboard.alerts.manageList.openInInspector")}
                                        onclick={() => editGridInInspector(g.id)}
                                    >
                                        {g.name}
                                    </button>
                                    <span class="mode-badge" class:live={isLiveGrid(g)} data-testid={`control-grid-mode-${g.id}`}>
                                        {$_(isLiveGrid(g) ? "botsList.grid.mode.live" : "botsList.grid.mode.paper")}
                                    </span>
                                    <span class="col-narrow grid-spacing-label">
                                        {g.side === "long" ? $_("settings.automation.grid.sideLong") : g.side === "short" ? $_("settings.automation.grid.sideShort") : $_("settings.automation.grid.sideNeutral")} · {view.range.kind === "prices"
                                            ? `${view.range.lower} – ${view.range.upper}`
                                            : $_("botsList.grid.relativeRangeShort", {
                                                  values: { below: view.range.below, above: view.range.above },
                                              })}
                                        · {view.filledCount} / {g.level_count}
                                    </span>
                                </th>
                                <td class="control-table-nowrap">{g.symbol}</td>
                                <td class="col-wide">{g.side === "long" ? $_("settings.automation.grid.sideLong") : g.side === "short" ? $_("settings.automation.grid.sideShort") : $_("settings.automation.grid.sideNeutral")}</td>
                                <td>
                                    <span
                                        class="status-badge"
                                        class:active={view.status === "active"}
                                        class:warning={view.status === "stopping"}
                                        class:armed={view.status === "armed" || view.status === "waiting"}
                                        class:danger={view.status === "account_unavailable"}
                                        class:off={view.status === "paused" || view.status === "closed"}
                                        data-testid={`control-grid-state-${g.id}`}
                                    >
                                        {$_(GRID_STATE_KEY[view.status])}
                                    </span>
                                </td>
                                <td class="grid-range-cell col-wide">
                                    <span class="control-table-mono" data-testid={`control-grid-range-${g.id}`}>
                                        {#if view.range.kind === "prices"}
                                            {view.range.lower} – {view.range.upper}
                                        {:else}
                                            {$_("botsList.grid.relativeRangeShort", {
                                                values: { below: view.range.below, above: view.range.above },
                                            })}
                                        {/if}
                                    </span>
                                    <span class="grid-spacing-label">
                                        {g.spacing === "geometric"
                                            ? $_("botsList.grid.spacingGeometric")
                                            : $_("botsList.grid.spacingArithmetic")}
                                    </span>
                                    {#if view.trail}
                                        <span class="grid-spacing-label" data-testid={`control-grid-trail-${g.id}`}>
                                            {$_("botsList.grid.trailShifts", {
                                                values: { shifts: groupThousands(String(view.trail.shifts)), max: groupThousands(String(view.trail.max)) },
                                            })}
                                        </span>
                                    {/if}
                                </td>
                                <td class="control-table-mono col-wide" data-testid={`control-grid-progress-${g.id}`}>
                                    {view.filledCount} / {g.level_count}
                                </td>
                                <td
                                    class="control-table-mono col-wide"
                                    class:positive={view.realizedPnl.toDecimalPlaces(2).gt(0)}
                                    class:negative={view.realizedPnl.toDecimalPlaces(2).lt(0)}
                                    data-testid={`grid-realized-${g.id}`}
                                >
                                    {formatDecimalFixed(view.realizedPnl, 2)}
                                </td>
                                <td
                                    class="control-table-mono col-wide"
                                    class:positive={view.unrealizedPnl?.toDecimalPlaces(2).gt(0)}
                                    class:negative={view.unrealizedPnl?.toDecimalPlaces(2).lt(0)}
                                    data-testid={`grid-unrealized-${g.id}`}
                                >
                                    {view.unrealizedPnl ? formatDecimalFixed(view.unrealizedPnl, 2) : "—"}
                                </td>
                                <td
                                    class="control-table-mono"
                                    class:positive={view.mtmPnl?.toDecimalPlaces(2).gt(0)}
                                    class:negative={view.mtmPnl?.toDecimalPlaces(2).lt(0)}
                                    data-testid={`grid-mtm-${g.id}`}
                                >
                                    {view.mtmPnl ? formatDecimalFixed(view.mtmPnl, 2) : "—"}
                                </td>
                                <td>
                                    <div class="control-table-actions">
                                        {#if isOrphanedGrid(g) && view.status !== "closed"}
                                            <Button
                                                variant="ghost-danger"
                                                size="xs"
                                                onClick={(event) => requestEndOrphan(g.id, event.currentTarget as HTMLButtonElement)}
                                                ariaDisabled={pendingGridIds.has(g.id)} ariaBusy={pendingGridIds.has(g.id)}
                                            >
                                                {$_("botsList.grid.endOrphan.action")}
                                            </Button>
                                        {/if}
                                        {#if view.status === "armed" || view.status === "closed"}
                                            {#if !isOrphanedGrid(g)}
                                                <Button
                                                    variant="accent"
                                                    size="xs"
                                                    onClick={(event) =>
                                                        isLiveGrid(g)
                                                            ? askLive(view, g.start_trigger ? "arm" : "start", event.currentTarget as HTMLButtonElement)
                                                            : void runGridStart(view)}
                                                    ariaDisabled={pendingGridIds.has(g.id)} ariaBusy={pendingGridIds.has(g.id)}
                                                    ariaLabel={$_(g.start_trigger ? "botsList.grid.armNamedMode" : "botsList.grid.startNamedMode", {
                                                        values: {
                                                            name: g.name,
                                                            mode: $_(isLiveGrid(g) ? "dashboard.controlCenter.liveBadge" : "dashboard.controlCenter.paperBadge"),
                                                        },
                                                    })}
                                                >
                                                    <!-- A grid with a start trigger is armed, not started (FEAT-0851). -->
                                                    {g.start_trigger ? $_("botsList.grid.arm") : $_("botsList.grid.start")}
                                                </Button>
                                            {/if}
                                        {/if}
                                        {#if view.status === "waiting"}
                                            <Button
                                                variant="ghost"
                                                size="xs"
                                                onClick={() => void runGridDisarm(g.id)}
                                                ariaDisabled={pendingGridIds.has(g.id)} ariaBusy={pendingGridIds.has(g.id)}
                                            >
                                                {$_("botsList.grid.disarm")}
                                            </Button>
                                        {/if}
                                        {#if view.status === "active" || view.status === "paused"}
                                            <Button
                                                variant="ghost"
                                                size="xs"
                                                onClick={(event) =>
                                                    view.status === "paused" && isLiveGrid(g)
                                                        ? askLive(view, "resume", event.currentTarget as HTMLButtonElement)
                                                        : void runGridPauseToggle(view)}
                                                ariaDisabled={pendingGridIds.has(g.id)} ariaBusy={pendingGridIds.has(g.id)}
                                            >
                                                {view.status === "paused"
                                                    ? $_("botsList.resume")
                                                    : $_("botsList.pause")}
                                            </Button>
                                        {/if}
                                        {#if view.status === "active" || view.status === "paused" || view.restingOrderCount > 0 || view.positions.length > 0}
                                            {#if view.status !== "account_unavailable"}
                                                <Button
                                                    variant="ghost-danger"
                                                    size="xs"
                                                    onClick={(event) => requestGridStop(g.id, event.currentTarget as HTMLButtonElement)}
                                                    ariaDisabled={pendingGridIds.has(g.id)} ariaBusy={pendingGridIds.has(g.id)}
                                                >
                                                    {$_("botsList.stop")}
                                                </Button>
                                            {/if}
                                        {/if}
                                        {#if deletable || canRunLive}
                                            <RowMenu
                                                label={$_("dashboard.alerts.manageList.moreActions")}
                                                items={[
                                                    ...(canRunLive
                                                        ? [
                                                              {
                                                                  label: $_("botsList.grid.runLive.action"),
                                                                  id: `grid-run-live-${g.id}`,
                                                                  busy: pendingGridIds.has(g.id),
                                                                  onselect: () => requestRunLive(g.id),
                                                              },
                                                          ]
                                                        : []),
                                                    ...(deletable
                                                        ? [
                                                              {
                                                                  label: $_("settings.automation.delete"),
                                                                  testid: `grid-delete-${g.id}`,
                                                                  danger: true,
                                                                  busy: pendingGridIds.has(g.id),
                                                                  onselect: (trigger: HTMLButtonElement) =>
                                                                      requestDelete("grid", g.id, g.name, trigger),
                                                              },
                                                          ]
                                                        : []),
                                                ]}
                                            />
                                        {/if}
                                    </div>
                                </td>
                            </tr>
                            {#if stoppingGrid?.grid.id === g.id}
                                <tr class="confirm-row">
                                    <td colspan="10">
                                        <RowConfirm
                                            oncancel={cancelGridStop}
                                            testid={`control-grid-stop-confirm-${g.id}`}
                                            cancelLabel={$_("botsList.grid.stopConfirmCancel")}
                                            actionLabel={$_("botsList.grid.stopConfirmExecute")}
                                            onaction={() => void confirmControlGridStop(g.id)}
                                            actionDisabled={pendingGridIds.has(g.id)}
                                        >
                                            <span>
                                                {#if stoppingGrid.positions.length > 0}
                                                    {$_(isLiveGrid(g) ? "botsList.grid.stopConfirmWithPositionLive" : "botsList.grid.stopConfirmWithPosition", {
                                                        values: {
                                                            orders: stoppingGrid.restingOrderCount,
                                                            side: stoppingGrid.positions.map((p) => p.side.toUpperCase()).join(" + "),
                                                            amount: stoppingGrid.positions
                                                                .map((p) => formatDecimalDynamic(gridOwnedAmount(p).toString(), 4))
                                                                .join(" + "),
                                                            symbol: g.symbol,
                                                        },
                                                    })}
                                                {:else}
                                                    {$_("botsList.grid.stopConfirmOrdersOnly", {
                                                        values: {
                                                            orders: stoppingGrid.restingOrderCount,
                                                            symbol: g.symbol,
                                                        },
                                                    })}
                                                {/if}
                                            </span>
                                        </RowConfirm>
                                    </td>
                                </tr>
                            {/if}
                            {#if orphanEndId === g.id}
                                <tr class="confirm-row">
                                    <td colspan="10">
                                        <RowConfirm
                                            oncancel={cancelEndOrphan}
                                            testid={`grid-end-orphan-confirm-${g.id}`}
                                            cancelLabel={$_("botsList.grid.stopConfirmCancel")}
                                            actionLabel={$_("botsList.grid.endOrphan.execute")}
                                            onaction={() => void endOrphan(g.id)}
                                            actionDisabled={pendingGridIds.has(g.id)}
                                        >
                                            <span>{$_("botsList.grid.endOrphan.confirm")}</span>
                                        </RowConfirm>
                                    </td>
                                </tr>
                            {/if}
                            {#if pendingDelete?.id === g.id}
                                <tr class="confirm-row">
                                    <td colspan="10">{@render deleteConfirm("grid")}</td>
                                </tr>
                            {/if}
                            {#key liveAsk}
                                {#if liveAsk?.id === g.id}
                                    <tr class="confirm-row">
                                        <td colspan="10">
                                            <LiveGridConfirm
                                                mode={liveAsk.mode}
                                                grid={g}
                                                accountName={liveAsk.accountName}
                                                limits={riskState.liveGridLimits()}
                                                initialOffer={liveAsk.offer}
                                                onrun={runLiveAsked}
                                                onclose={() => void closeLiveAsk()}
                                            />
                                        </td>
                                    </tr>
                                {/if}
                            {/key}
                            {#key runLiveAttempt}
                                {#if goingLive?.id === g.id && liveAccount && liveConfirmAccount}
                                    {@const confirmedAccountId = liveConfirmAccount.id}
                                    {@const confirmedRevision = liveConfirmRevision ?? ""}
                                    <tr class="confirm-row">
                                        <td colspan="10">
                                            <LiveGridConfirm
                                                grid={g}
                                                accountName={liveConfirmAccount.name}
                                                limits={riskState.liveGridLimits()}
                                                onrun={(options) => runLiveCopy(g.id, confirmedAccountId, options, confirmedRevision)}
                                                onclose={() => void closeRunLive(g.id)}
                                            />
                                        </td>
                                    </tr>
                                {/if}
                            {/key}
                            {#if g.leverage === undefined}
                                <tr class="error-row" data-testid={`control-grid-leverage-missing-${g.id}`}>
                                    <td colspan="10">
                                        <p class="text-xs text-[var(--warning-ink)]" role="status">
                                            {$_("botsList.grid.leverageMissing")}
                                        </p>
                                    </td>
                                </tr>
                            {/if}
                            {#if view.status === "account_unavailable" && isLiveGrid(g)}
                                <tr class="error-row" data-testid={`control-grid-live-unavailable-${g.id}`}>
                                    <td colspan="10">
                                        <p class="text-xs text-[var(--warning-ink)]" role="status">
                                            {$_("botsList.grid.liveUnavailable")}
                                        </p>
                                    </td>
                                </tr>
                            {/if}
                            {#if view.trendHint}
                                <tr class="error-row" data-testid={`control-grid-trend-blocked-${g.id}`}>
                                    <td colspan="10">
                                        <p class="text-xs text-[var(--warning-ink)]" role="status">
                                            {$_(view.trendHint)}
                                        </p>
                                    </td>
                                </tr>
                            {/if}
                            {#if view.placementHints.length > 0}
                                <tr class="error-row" data-testid={`control-grid-placement-${g.id}`}>
                                    <td colspan="10">
                                        <div role="status">
                                            {#each view.placementHints as hint (hint)}
                                                <p class="text-xs text-[var(--warning-ink)]">{hint}</p>
                                            {/each}
                                        </div>
                                    </td>
                                </tr>
                            {/if}
                            {#if view.startRefusedReason !== null && !gridActionError[g.id]}
                                <tr class="error-row" data-testid={`control-grid-start-refused-${g.id}`}>
                                    <td colspan="10">
                                        <p class="text-xs text-[var(--warning-ink)]" role="status">
                                            {$_("botsList.grid.startRefused", {
                                                values: { reason: view.startRefusedReason },
                                            })}
                                        </p>
                                    </td>
                                </tr>
                            {/if}
                            {#if gridActionError[g.id]}
                                <tr class="error-row">
                                    <td colspan="10">
                                        <p class="text-xs text-[var(--danger-ink)]" role="alert">
                                            {gridActionError[g.id]}
                                        </p>
                                        <!-- FEAT-0876: an offer stands only in the state it was refused in. -->
                                        {#if offer && offer.status === view.status}
                                            <ul class="list-disc pl-4 text-xs text-[var(--warning-ink)]">
                                                {#each offer.keys as key (key)}
                                                    <li>{$_(key)}</li>
                                                {/each}
                                            </ul>
                                            <button
                                                type="button"
                                                class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-0.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
                                                data-testid={`control-grid-start-anyway-${g.id}`}
                                                onclick={(event) =>
                                                    isLiveGrid(g)
                                                        ? askLive(
                                                              view,
                                                              offer.action === "resume" ? "resume" : g.start_trigger ? "arm" : "start",
                                                              event.currentTarget as HTMLButtonElement,
                                                              offer,
                                                          )
                                                        : offer.action === "resume"
                                                          ? runGridPauseToggle(view, offer)
                                                          : runGridStart(view, offer)}
                                            >
                                                {offer.action === "resume"
                                                    ? $_("botsList.grid.resumeAnyway")
                                                    : $_("botsList.grid.startAnyway")}
                                            </button>
                                        {/if}
                                    </td>
                                </tr>
                            {/if}
                        {/each}
                    </tbody>
                </ControlTable>
            {/if}
        </div>

</div>

<style>
    .bots-tab {
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
    }

    .tab-count {
        color: var(--text-secondary);
        font-size: var(--type-2xs);
        font-variant-numeric: tabular-nums;
    }

    .toolbar-actions,
    .control-table-actions {
        flex-wrap: wrap;
    }

    .toolbar-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: var(--space-2);
    }

    .toolbar-button {
        min-block-size: 1.75rem;
        padding: 0 var(--space-3);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
        color: var(--text-primary);
        cursor: pointer;
        font-size: var(--type-xs);
    }

    .toolbar-button:hover {
        border-color: var(--accent-ink);
    }

    .toolbar-button:disabled {
        opacity: 0.75;
        cursor: not-allowed;
    }

    .toolbar-hint {
        max-inline-size: 18rem;
        color: var(--text-secondary);
        font-size: var(--type-2xs);
        line-height: 1.35;
    }

    .toolbar-icon {
        min-inline-size: 1.75rem;
        padding: 0;
        font-size: var(--type-base);
    }

    .popover-anchor {
        position: relative;
    }

    .grid-range-cell {
        white-space: normal;
    }

    .grid-spacing-label {
        display: block;
        margin-block-start: 0.15rem;
        color: var(--text-secondary);
        font-size: var(--text-2xs);
    }

    .panel-popover {
        position: fixed;
        inset: auto;
        z-index: 20;
        margin: 0;
        padding: var(--space-4);
        max-block-size: calc(100vh - 1rem);
        overflow: auto;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
        color: var(--text-primary);
        box-shadow: var(--shadow-popover);
    }

    .panel-popover h2 {
        margin: 0 0 var(--space-3);
        font-size: 0.85rem;
        font-weight: 650;
    }

    .promote-popover {
        inline-size: min(420px, calc(100vw - 2rem));
    }

    .grid-settings-popover {
        inline-size: min(340px, calc(100vw - 2rem));
    }

    .popover-title,
    .setting-label,
    .setting-row,
    .popover-actions {
        display: flex;
        align-items: center;
    }

    .popover-title,
    .setting-label {
        gap: var(--space-2);
    }

    .popover-title {
        justify-content: space-between;
        margin-block-end: var(--space-3);
    }

    .popover-title h2 {
        margin: 0;
    }

    .field-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--space-3);
    }

    .field {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
        min-inline-size: 0;
        color: var(--text-secondary);
        font-size: var(--type-xs);
    }

    .field input,
    .field select {
        min-block-size: 1.9rem;
        min-inline-size: 0;
        padding: 0 var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-primary);
        color: var(--text-primary);
    }

    .popover-actions {
        justify-content: flex-end;
        margin-block-start: var(--space-3);
    }

    .setting-row {
        align-items: flex-start;
        justify-content: space-between;
        gap: var(--space-4);
    }

    .setting-row label {
        color: var(--text-primary);
        font-size: 0.8rem;
        font-weight: 600;
    }

    .setting-state {
        margin: var(--space-1) 0 0;
        color: var(--text-secondary);
        font-size: 0.72rem;
        line-height: 1.45;
    }

    .status-banner {
        margin: 0;
        padding: var(--space-2) var(--space-3);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
        font-size: 0.78rem;
    }

    .status-banner.warning {
        border-inline-start: 3px solid var(--warning-ink);
        color: var(--warning-ink);
    }

    .bot-view-panel {
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
        min-inline-size: 0;
    }

    .section-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3);
        flex-wrap: wrap;
    }

    .section-title {
        display: inline-flex;
        align-items: center;
        gap: var(--space-2);
        margin: 0;
        color: var(--text-primary);
        font-size: 0.82rem;
        font-weight: 650;
    }

    .lineage-line {
        display: block;
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        font-weight: 400;
        overflow-wrap: anywhere;
    }

    .bot-view-panel[hidden] {
        display: none;
    }

    .empty-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3);
        min-block-size: 3rem;
        padding: var(--space-3);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
        color: var(--text-secondary);
        font-size: 0.78rem;
    }

    .status-badge,
    .risk-badge {
        display: inline-flex;
        align-items: center;
        min-block-size: 1.25rem;
        padding: 0 var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        font-size: var(--text-2xs);
        font-weight: 700;
        letter-spacing: 0.05em;
        text-transform: uppercase;
    }

    .status-badge.active {
        border-color: var(--success-ink);
        color: var(--success-ink);
    }

    .status-badge.armed {
        border-color: var(--accent-ink);
        color: var(--accent-ink);
    }

    .status-badge.warning {
        border-color: var(--warning-ink);
        color: var(--warning-ink);
    }

    .status-badge.danger,
    .risk-badge {
        border-color: var(--danger-ink);
        color: var(--danger-ink);
    }

    .status-badge.off {
        color: var(--text-secondary);
    }

    .disabled-row th,
    .disabled-row td {
        opacity: 0.75;
    }

    /* FEAT-0848 — the row the desk's inspector is showing, and the one control
       that selects it from the keyboard: the row's name, styled as text. */
    .selected th,
    .selected td {
        background: var(--bg-tertiary, var(--bg-secondary));
    }

    .row-select {
        min-block-size: 1.5rem;
        padding: 0;
        border: none;
        background: none;
        color: var(--text-primary);
        text-align: start;
        cursor: pointer;
        font: inherit;
        font-weight: 600;
    }

    .row-select:hover,
    .row-select:focus-visible {
        text-decoration: underline;
    }

    .row-select:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: 1px;
    }

    .positive {
        color: var(--success-ink);
    }

    .negative {
        color: var(--danger-ink);
    }

    .column-with-help {
        display: inline-flex;
        align-items: center;
        gap: var(--space-1);
    }

    .error-row td {
        white-space: normal;
    }

    .unreadable-fills {
        flex-basis: 100%;
        max-height: 8rem;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-all;
        user-select: text;
        color: var(--text-secondary);
    }

    .confirm-row td {
        padding-block: var(--space-1);
        white-space: normal;
    }

    .mode-badge {
        display: inline-block;
        margin-inline-start: var(--space-2);
        padding: 0 var(--space-1);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        font-weight: 700;
        text-transform: uppercase;
    }

    .mode-badge.live {
        border-color: var(--warning-color);
        color: var(--text-primary);
    }

    .details-row td {
        padding-block: var(--space-1);
    }

    .details-row summary {
        min-block-size: 1.5rem;
        color: var(--text-secondary);
        cursor: pointer;
        font-size: 0.72rem;
    }

    .details-content {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        padding-block: var(--space-2);
    }

    .details-content p {
        margin: 0;
        color: var(--text-secondary);
        font-size: var(--type-xs);
    }

    .details-content ul {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
        margin: var(--space-2) 0 0;
        padding-inline-start: var(--space-4);
        color: var(--text-secondary);
        font-size: 0.72rem;
    }

    .details-content li {
        display: flex;
        justify-content: space-between;
        gap: var(--space-3);
    }

    @media (max-width: 720px) {
        .section-head {
            align-items: flex-start;
            flex-direction: column;
        }

        .toolbar-actions {
            justify-content: flex-start;
        }

        .field-grid {
            grid-template-columns: 1fr;
        }
    }
</style>
