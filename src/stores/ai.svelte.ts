/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { browser } from "$app/env";
import { Decimal } from "decimal.js";
import { get } from "svelte/store";
import { _ } from "../locales/i18n";

import { settingsState, type AiProvider } from "./settings.svelte";
import type { StreamUsage } from "../lib/ai/streamAdapters";
import {
  resolveChatTarget,
  streamCompletion,
  describeTarget,
  ProviderRequestError,
  type ChatMessage,
  type CompletionResult,
  type ResolveChatInput,
} from "../lib/ai/completion";
import {
  isRetryableProviderStatus,
  providerFailureMessage,
} from "../lib/ai/completion";
import { isSessionId, newSessionId } from "../lib/ai/sessionId";
import { peekCachedModel } from "../services/aiModelsService";
import { buildSystemPromptParts } from "../lib/ai/prompts/promptBuilder";
import { executeTradeActionsTool } from "../lib/ai/prompts/actionSchema";
import {
  AI_ALLOWED_ACTIONS_DEFAULT,
  filterPermittedActions,
  isKnownAiAction,
  shouldForceConfirm,
} from "../lib/ai/actionPolicy";
import {
  validateAiAction,
  type ValidatedAiAction,
} from "../lib/ai/actionValidation";
import {
  type ActionPriceCheck,
  type UnverifiedPrice,
} from "../lib/ai/actionContextCheck";
import { droppedActionNames, triageAiActions } from "../lib/ai/actionTriage";
import { tradeState } from "./trade.svelte";
import { isSameSymbol } from "../lib/symbolInputs";
import { marketState } from "./market.svelte";
import { accountState } from "./account.svelte";
import { paperState } from "./paperTrading.svelte";
import { journalState } from "./journal.svelte";
import { cmcService } from "../services/cmcService";
import { indicatorState } from "./indicator.svelte";
import { technicalsService } from "../services/technicalsService";
import { activeExchange } from "../services/exchange";
import { newsService } from "../services/newsService";
import { parseAiValue, generateId } from "../utils/utils";
import { effectiveRiskPercentage } from "../lib/risk";
import { isOwnTrade } from "../lib/calculators/stats";
import { logger } from "../services/logger";
import type { JournalEntry } from "./types";
import { app, MAX_TAKE_PROFIT_TARGETS } from "../services/app";
import {
  cmcSection,
  higherTimeframeSection,
  lookupMarketData,
  marketDetailsSection,
  newsSection,
  openPositionsSection,
  portfolioStats,
  technicalsSection,
  type CmcSection,
} from "../lib/ai/contextSections";
import type { MarketData } from "./market/types";
import type { TechnicalsData } from "../services/technicalsTypes";
import { safeLocalStorage } from "../utils/storageWrapper";

// Shape returned by gatherContext(), passed to the AI provider and exposed
// to the UI via lastContext for the context-gathered indicators.
export interface AiContext {
  // Absent when gatherContext() times out — see the fallback in sendMessage().
  currentTime?: string;
  portfolioStats?: { totalTrades: number; winrate: string; totalPnl: string; accountSize: string };
  activeSymbol?: string | null;
  REAL_TIME_PRICE?: string;
  priceChange24h?: string;
  marketDetails?: Record<string, unknown> | null;
  technicals?: Record<string, unknown> | null;
  openPositions?: Array<Record<string, unknown>>;
  recentHistory?: Array<Record<string, unknown>>;
  tradeSetup?: Record<string, unknown>;
  marketIntelligence?: CmcSection | null;
  latestNews?: Array<Record<string, unknown>> | null;
  error?: string;
}

export interface AiMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  provider?: AiProvider;
  /**
   * Token usage the provider reported, when it reports any. `costUsd` is only
   * set when a price for the model is known (e.g. OpenRouter's catalog).
   */
  usage?: StreamUsage & { costUsd?: number };
}

export interface AiAction {
  action: string;
  value?: string | number | boolean;
  index?: number;
  percent?: number | string;
  atrMultiplier?: number | string;
  tags?: string[];
}

export interface PendingAction {
  id: string;
  actions: AiAction[];
  timestamp: number;
  /** The symbol the model was asked about; its levels fit no other one. */
  symbol?: string;
  /**
   * Price actions the context cannot vouch for (BUG-0704). The confirmation
   * block names them; the user can still apply the batch, because correcting
   * a model value is not this guard's job.
   */
  unverifiedPrices?: UnverifiedPrice[];
  /**
   * True when the batch carries a price but the context carried no price at
   * all (a gather timeout, a missing ticker). The block then says the prices
   * could not be checked instead of staying silent.
   */
  pricesUnchecked?: boolean;
}

const LOCAL_STORAGE_KEY = "cachy_ai_history";
const MAX_MESSAGES = 50;

/** Estimated USD cost from token counts and a per-1M-token price, if known. */
function estimateCostUsd(
  usage: StreamUsage,
  price: { inputPrice?: number; outputPrice?: number } | undefined,
): number | undefined {
  if (!price || (price.inputPrice == null && price.outputPrice == null)) {
    return undefined;
  }
  const inputCost =
    ((usage.inputTokens ?? 0) / 1_000_000) * (price.inputPrice ?? 0);
  const outputCost =
    ((usage.outputTokens ?? 0) / 1_000_000) * (price.outputPrice ?? 0);
  return inputCost + outputCost;
}

/** One journal trade as seen by the AI prompt: money stays an exact string. */
export interface RecentTradeEntry {
    symbol: string;
    entry: string | undefined;
    exit: string | undefined;
    pnl: string;
    won: boolean;
    [key: string]: unknown;
}

/**
 * Maps a journal entry to its AI prompt row without a lossy float step.
 * `pnl` stays the exact decimal string — the neighbors in the same payload
 * (`openPositions`, `REAL_TIME_PRICE`) already serialize money with
 * `.toString()` — and `won` uses `Decimal.gt`.
 */
export function toRecentTradeEntry(t: JournalEntry): RecentTradeEntry {
    const pnl = new Decimal(t.totalNetProfit || 0);
    return {
        symbol: t.symbol,
        entry: t.entryDate,
        exit: t.exitDate,
        pnl: pnl.toString(),
        won: pnl.gt(0),
    };
}

/*
 * The provider-failure vocabulary lives in `lib/ai/completion.ts` now that two
 * consumers share the transport. Re-exported here because this module's public
 * surface (and its tests) has always named them.
 */
export { isRetryableProviderStatus, providerFailureMessage, ProviderRequestError };

class AiManager {
  messages = $state<AiMessage[]>([]);
  isStreaming = $state(false);
  error = $state<string | null>(null);
  /**
   * The provider status behind `error`, when there is one. The view needs it to
   * tell a rate limit from a rejected key without matching on message text —
   * a provider is free to write "quota" in any error (BUG-0694).
   */
  errorStatus = $state<number | null>(null);
  /**
   * Stable id for the current conversation. OpenCode Go requires it as
   * `x-opencode-session` and rejects a request without one (BUG-0701); every
   * other provider ignores the header. `clearHistory()` rotates it, because a
   * new conversation should not inherit the old one's routing.
   *
   * Deliberately not `$state`: it is read imperatively when sending and never
   * rendered, so a reactive proxy would buy nothing.
   */
  sessionId: string = newSessionId();
  pendingActions = $state<Map<string, PendingAction>>(new Map());
  lastContext = $state<AiContext | null>(null); // Expose context for UI indicators
  contextSummary = $state<{
    durationMs: number;
    newsCount: number;
    hasTechnicals: boolean;
    hasCmc: boolean;
    timedOut: boolean;
  } | null>(null);
  private _toolCallBuffer: string = "";

  constructor() {
    if (browser) {
      this.load();
    }
  }

  private load() {
    try {
      const stored = safeLocalStorage.getItem(LOCAL_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.messages) {
          this.messages = parsed.messages;
        }
        // A stored id that no longer fits the header shape would be replaced by
        // a fresh one on every request; keep the generated one instead.
        if (isSessionId(parsed.sessionId)) {
          this.sessionId = parsed.sessionId;
        }
      }
    } catch (e) {
      if (import.meta.env.DEV) {
        console.error("Failed to load AI history", e);
      }
    }
  }

  private save() {
    if (!browser) return;
    try {
      safeLocalStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify({
          messages: this.messages,
          sessionId: this.sessionId,
          isStreaming: false,
          error: null,
        }),
      );
    } catch (e) {
      if (import.meta.env.DEV) {
        console.error("Failed to save AI history", e);
      }
    }
  }

  clearHistory() {
    this.messages = [];
    this.error = null;
    this.errorStatus = null;
    this.sessionId = newSessionId();
    this.isStreaming = false;
    this.save();
  }

  async sendMessage(text: string) {
    const settings = settingsState;
    const askedSymbol = tradeState.symbol;
    this._toolCallBuffer = "";

    // 1. Add User Message
    const userMsg: AiMessage = {
      id: generateId(),
      role: "user",
      content: text,
      timestamp: Date.now(),
    };

    this.messages = [...this.messages, userMsg].slice(-MAX_MESSAGES);
    this.isStreaming = true;
    this.error = null;
    this.errorStatus = null;
    this.save();

    try {
      // 2b. Measure context gathering duration
      const contextStart = Date.now();
      const contextPromise = this.gatherContext();
      const timeoutPromise = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), 5000),
      );

      const context: AiContext = (await Promise.race([
        contextPromise,
        timeoutPromise,
      ])) || {
        error: "Context gathering timed out, proceeding with minimal data.",
      };
      this.lastContext = context; // Update exposed context

      // Record real measured facts — no fake states
      const timedOut = !!(context as AiContext).error?.includes("timed out");
      this.contextSummary = {
        durationMs: Date.now() - contextStart,
        newsCount: context.latestNews?.length ?? 0,
        hasTechnicals: !!(context as AiContext).technicals,
        hasCmc: !!(context as AiContext).marketIntelligence?.global && (context as AiContext).marketIntelligence?.global !== "Unavailable",
        timedOut,
      };

      // 3. Prepare Messages (History + System + User)
      // Determine language for AI response: follow the user's app locale
      const appLocale = (typeof localStorage !== "undefined"
        ? safeLocalStorage.getItem("locale")
        : null) ?? "en";

      const promptParts = buildSystemPromptParts({
        mode: settings.aiAnalysisMode || "risk",
        customSystemPrompt: settings.customSystemPrompt,
        context,
        appLocale,
      });

      // ADR-0019: credentials are Class A, so browser-direct is the default
      // and the server relay is an explicit opt-in for providers that block
      // cross-origin requests. Nothing transits Cachy infrastructure unless
      // the user turned the relay on.
      //
      // FEAT-0678: target resolution and the transport live in
      // `lib/ai/completion.ts`, because the Academy needs the same path. What
      // stays here is the transcript.
      const target = resolveChatTarget(this.resolveInput());

      const systemPrompt = target.flavor === "anthropic-messages"
        ? JSON.stringify(promptParts)
        : `${promptParts.staticInstruction}\n\n${promptParts.dynamicContext}`;

      // Construct Payload Messages
      const payloadMessages: ChatMessage[] = [
        { role: "system", content: systemPrompt },
        ...this.messages.map((m) => ({ role: m.role, content: m.content })),
      ];

      // 4. Init Placeholder for Assistant Message
      const aiMsgId = generateId();
      const aiMsg: AiMessage = {
        id: aiMsgId,
        role: "assistant",
        content: "", // Start empty for streaming
        timestamp: Date.now(),
        provider: target.provider,
      };

      this.messages = [...this.messages, aiMsg];
      this.isStreaming = true;

      // 5. Call the provider. Direct versus relay, the retry window, the local
      // fail-closed rule and the stream parser are `streamCompletion`'s job.
      const result = await streamCompletion(target, {
        messages: payloadMessages,
        // Trade-action tools belong to the chat. The Academy request omits
        // them on purpose: a lesson must never change the trade form.
        tools: target.kind === "local" ? executeTradeActionsTool : undefined,
        onDelta: (content) => {
          if (this.error) {
            this.error = null;
            this.errorStatus = null;
          }
          const idx = this.messages.findIndex((m) => m.id === aiMsgId);
          if (idx !== -1) {
            this.messages[idx].content = content;
          }
        },
        onToolCall: (buffer) => {
          this._toolCallBuffer = buffer;
        },
        onRetryNotice: (message) => {
          this.error = message;
        },
      });

      // The answer arrived, so whatever a retry said on the way is no longer
      // the state. Cleared here rather than in `onDelta`: an empty stream emits
      // no delta, and the stale "HTTP 5xx" would outlive the success.
      this.error = null;
      this.errorStatus = null;

      const streamUsage = result.usage;

      // Attach the usage the provider reported. Cost is added only when a
      // price for the model is cached (OpenRouter and similar); otherwise the
      // token counts stand alone.
      if (streamUsage.inputTokens != null || streamUsage.outputTokens != null) {
        const price = peekCachedModel(
          target.provider,
          {
            apiKey: target.kind === "relay" || target.kind === "direct" ? target.apiKey : "",
            baseUrl: target.baseUrl,
          },
          target.model,
        );
        const costUsd = estimateCostUsd(streamUsage, price);
        const idx = this.messages.findIndex((m) => m.id === aiMsgId);
        if (idx !== -1) {
          this.messages[idx].usage = costUsd != null
            ? { ...streamUsage, costUsd }
            : { ...streamUsage };
        }
      }

      this.applyModelActions(
        result.content,
        aiMsgId,
        context,
        context.activeSymbol ?? askedSymbol,
      );

      this.isStreaming = false;
      this.save();
    } catch (e) {
      this.isStreaming = false;
      this.error = e instanceof Error ? e.message : String(e);
      // The transport throws a typed error for a provider answer; the chat has
      // always shown that status next to the message.
      if (e instanceof ProviderRequestError) {
        this.errorStatus = e.status;
      }
    }
  }

  /**
   * Turns the model's answer into trade-form changes: parses the actions
   * (tool call over fenced JSON), runs them through `triageAiActions`, hides
   * the action JSON from the transcript, then queues the permitted batch for
   * confirmation or applies a benign-only batch directly, and posts one
   * notice for everything dropped. Never throws: a broken answer must not
   * fail the chat turn.
   */
  private applyModelActions(
    fullContent: unknown,
    aiMsgId: string,
    context: AiContext,
    symbol: string,
  ) {
    try {
      const safeContent = typeof fullContent === "string" ? fullContent : "";
      let actions: unknown[] = this.parseActions(safeContent) || [];

      // Check if we captured a structured tool call instead
      if (this._toolCallBuffer) {
         try {
           const parsedTool = JSON.parse(this._toolCallBuffer);
           if (parsedTool.actions && Array.isArray(parsedTool.actions)) {
               actions = parsedTool.actions;
           }
         } catch {
           // Fallback to regex if tool call parsing fails
         }
         this._toolCallBuffer = "";
      }

      if (!Array.isArray(actions) || actions.length === 0) return;

      // The local `context` is passed rather than `this.lastContext`: a
      // second send can overwrite the shared field before this stream's
      // actions run.
      const triage = triageAiActions(
        actions,
        settingsState.aiAllowedActions ?? AI_ALLOWED_ACTIONS_DEFAULT,
        context,
      );
      const { permitted, blocked, invalid, malformedCount, priceCheck } = triage;

      // Dropped shape: the regex path casts JSON, so non-objects carry no
      // action name to show — warn loudly instead of swallowing them.
      if (malformedCount > 0) {
        logger.warn("ai", "AI actions dropped as malformed", {
          count: malformedCount,
        });
      }
      if (invalid.length > 0) {
        logger.warn("ai", "AI actions dropped as invalid", {
          invalid: invalid.map((action) => action.action),
        });
      }
      if (blocked.length > 0) {
        logger.warn("ai", "AI actions blocked by permission policy", {
          blocked: blocked.map((action) => action.action),
        });
      }
      if (priceCheck.unverified.length > 0) {
        logger.warn("ai", "AI action prices not found in context", {
          actions: priceCheck.unverified.map((entry) => entry.action),
        });
      }
      // Code-level R:R guard: a mathematically poor setup always asks.
      const forceConfirm = triage.lowRiskReward !== null;
      if (forceConfirm) {
        logger.warn("ai", "Low R:R setup generated - forcing confirmation", {
          rr: triage.lowRiskReward,
        });
      }

      // Hide ALL JSON code blocks that contain trading actions
      const cleanedContent = safeContent
        .replace(/```json\s*[\s\S]*?"action"[\s\S]*?```/g, "")
        .trim();

      const idx = this.messages.findIndex((m) => m.id === aiMsgId);
      if (idx !== -1) {
        this.messages[idx].content = cleanedContent;
      }

      // Execute or queue the permitted actions. Every trade-changing action
      // always asks for confirmation; only the benign note/tag pair follows
      // the `aiConfirmActions` toggle.
      const confirmActions =
        (settingsState.aiConfirmActions ?? false) ||
        forceConfirm ||
        shouldForceConfirm(permitted);

      if (permitted.length > 0) {
        if (confirmActions) {
          // Create a batch pending action
          const actionId = this.addPendingAction(permitted, priceCheck, symbol);

          // Add ONE system message for the whole batch
          const sysMsg: AiMessage = {
            id: generateId(),
            role: "system",
            content: `[PENDING:${actionId}]`,
            timestamp: Date.now(),
          };
          this.messages = [...this.messages, sysMsg];
        } else {
          // Benign-only batch and the toggle is off: apply immediately.
          permitted.forEach((action) => {
            try {
              this.executeAction(action, false);
            } catch (err) {
              if (import.meta.env.DEV) {
                console.error("Single action failed", err);
              }
            }
          });
        }
      }

      // One system notice when the model asked for something it may not do
      // (or sent an unreadable or invalid shape), so a dropped action never
      // looks like a no-op bug.
      const t = get(_);
      const droppedNames = droppedActionNames(triage, (count) =>
        t("settings.ai.permissions.malformedCount", { values: { count } }),
      );
      if (droppedNames) {
        this.messages = [
          ...this.messages,
          {
            id: generateId(),
            role: "system",
            content: `⛔ ${t("settings.ai.permissions.blockedNotice", {
              values: {
                actions: droppedNames.join(", "),
              },
            })}`,
            timestamp: Date.now(),
          },
        ];
      }
    } catch (actionErr) {
      if (import.meta.env.DEV) {
        console.error("Action parsing error:", actionErr);
      }
    }
  }

  /**
   * The provider-registry input, assembled once. Every caller resolves its
   * target from this, so a new settings key reaches them at the same time.
   *
   * Public since FEAT-0817. Rule authoring is a third consumer and has to
   * decide about the resolved target itself: it refuses the ADR-0019 server
   * relay, which `sendMessage` and `askOnce` accept. Re-deriving the
   * settings-to-input mapping over there is precisely the drift this single
   * place exists to prevent, so the mapping is shared and the *decision* is
   * not.
   */
  resolveInput(): ResolveChatInput {
    const settings = settingsState;
    return {
      userProviders: settings.userProviders,
      activeProviderId: settings.activeProviderId,
      aiProvider: settings.aiProvider,
      legacy: {
        openai: {
          apiKey: settings.openaiApiKey,
          model: settings.openaiModel,
          baseUrl: settings.openaiBaseUrl,
        },
        anthropic: {
          apiKey: settings.anthropicApiKey,
          model: settings.anthropicModel,
          baseUrl: settings.anthropicBaseUrl,
        },
        gemini: {
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
          baseUrl: settings.geminiBaseUrl,
        },
        openrouter: {
          apiKey: settings.openrouterApiKey,
          model: settings.openrouterModel,
          baseUrl: settings.openrouterBaseUrl,
        },
        ollama: {
          apiKey: "",
          model: settings.ollamaModel,
          baseUrl: settings.ollamaBaseUrl,
        },
      },
      sessionId: this.sessionId,
    };
  }

  /**
   * Which provider would answer right now, and whether it is configured
   * (FEAT-0678). The Academy renders this before the control is pressed, so the
   * recipient of the request is named before any request exists (ADR-0011).
   */
  providerStatus(): { ready: boolean; label: string } {
    return describeTarget(this.resolveInput());
  }

  /**
   * One question, one streamed answer, no transcript (FEAT-0678).
   *
   * The Academy asks here instead of `sendMessage`, because a lesson is not a
   * chat turn: nothing is appended to `messages`, nothing is persisted, and no
   * trade action is parsed out of the answer. Without tools in the request the
   * model cannot even ask to change the form.
   *
   * Throws every failure unchanged, including an abort, so the caller can tell
   * "cancelled" (silent) from "broken" (shown).
   */
  async askOnce(
    messages: readonly ChatMessage[],
    options: { onDelta?: (content: string) => void; signal?: AbortSignal } = {},
  ): Promise<CompletionResult> {
    const target = resolveChatTarget(this.resolveInput());
    return streamCompletion(target, {
      messages,
      onDelta: options.onDelta,
      signal: options.signal,
    });
  }

  private async gatherContext(): Promise<AiContext> {
    const trade = tradeState;
    const market = marketState.data;
    const account = accountState;
    // Real trades only: the assistant should not reason about the user's
    // performance from simulated fills.
    const journal = journalState.analysisEntries || [];
    const settings = settingsState;

    const cmcContext = await this.fetchCmcContext();
    const newsContext = await this.fetchNewsContext();

    // BUG-0565: the assistant reasons about the balance of the active mode,
    // not whichever writer ran last.
    const usdtBalance = account.readUsdtBalance(paperState.enabled ? "paper" : "live");
    const accountSize = usdtBalance ? usdtBalance.total.toString() : "Unknown";

    const limit = settings.aiTradeHistoryLimit || 50;
    const symbol = trade.symbol;
    const marketData = lookupMarketData(market, symbol);

    const recentTrades = Array.isArray(journal)
      ? journal
          // BUG-1047: a marked trade has no result to reason about yet, and
          // one booked in another row is no trade of its own.
          .filter((t) => t.unresolvedSince === undefined && isOwnTrade(t))
          .slice(0, limit)
          .map(toRecentTradeEntry)
      : [];

    const technicalsContext =
      symbol && settings.showTechnicals
        ? await this.fetchTechnicalsContext(symbol, marketData)
        : null;

    const shareTradeContext = settings.aiShareTradeContext ?? false;

    return {
      currentTime: new Date().toISOString(),
      portfolioStats: shareTradeContext
        ? portfolioStats(journal, accountSize)
        : undefined,
      activeSymbol: symbol,
      REAL_TIME_PRICE: marketData?.lastPrice?.toString() || "Unknown", // RENAMED to be very loud
      priceChange24h: marketData?.priceChangePercent
        ? Number(marketData.priceChangePercent).toFixed(2) + "%" // audit: safe — display formatting: 24h price-change % string converted for toFixed() UI label
        : "Unknown",
      marketDetails: marketData ? marketDetailsSection(marketData) : null,
      technicals: technicalsContext,
      openPositions: shareTradeContext
        ? (Array.isArray(account.positions) ? openPositionsSection(account.positions) : [])
        : undefined,
      recentHistory: shareTradeContext ? recentTrades : undefined,
      tradeSetup: shareTradeContext
        ? {
          tradeType: trade.tradeType,
          entry: trade.entryPrice,
          sl: trade.stopLossPrice,
          tp: trade.targets,
          // The stored percentage is the edited side only in unlocked mode;
          // under a lock the trade is sized against the lens value, so that
          // is what the model must reason about.
          risk: effectiveRiskPercentage(trade).toString() + "%",
          atrMultiplier: trade.atrMultiplier,
          useAtrSl: trade.useAtrSl,
          ...this.calculateRR(trade),
        }
        : undefined,
      marketIntelligence: cmcContext,
      latestNews: newsContext,
    };
  }

  /** CMC global metrics and coin metadata; null when off, empty or failing. */
  private async fetchCmcContext(): Promise<CmcSection | null> {
    const settings = settingsState;
    if (!settings.enableCmcContext || !settings.cmcApiKey) return null;
    try {
      // Fetch in parallel for speed
      const [globalMetrics, coinMeta] = await Promise.all([
        cmcService.getGlobalMetrics(settings.cmcApiKey),
        tradeState.symbol
          ? cmcService.getCoinMetadata(tradeState.symbol, settings.cmcApiKey)
          : Promise.resolve(null),
      ]);
      return cmcSection(globalMetrics, coinMeta);
    } catch (e) {
      if (import.meta.env.DEV) {
        console.warn("Failed to gather CMC context:", e);
      }
      return null;
    }
  }

  /** Recent headlines for the active symbol; null when off, empty or failing. */
  private async fetchNewsContext(): Promise<Array<Record<string, unknown>> | null> {
    const settings = settingsState;
    const hasRss =
      (settings.rssPresets && settings.rssPresets.length > 0) ||
      (settings.customRssFeeds && settings.customRssFeeds.length > 0);
    if (
      !settings.enableNewsAnalysis ||
      !(settings.cryptoPanicApiKey || settings.newsApiKey || hasRss)
    ) {
      return null;
    }
    try {
      // Import locale from i18n to get current language
      const { locale } = await import("../locales/i18n");
      const { get } = await import("svelte/store");
      const currentLocale = get(locale) || "en";

      // Determine language for time strings (de or en)
      const lang = currentLocale.startsWith("de") ? "de" : "en";

      // Fetch recent news for active symbol or general crypto if none
      return newsSection(await newsService.fetchNews(tradeState.symbol || "crypto"), lang);
    } catch (e) {
      if (import.meta.env.DEV) {
        console.warn("Failed to gather News context:", e);
      }
      return null;
    }
  }

  /**
   * Indicators of the analysis timeframe plus the 4h trend bias. Cached
   * technicals win; missing ones are calculated from fetched klines. Keeps
   * whatever was built before a fetch failed.
   */
  private async fetchTechnicalsContext(
    symbol: string,
    marketData: MarketData | null | undefined,
  ): Promise<Record<string, unknown> | null> {
    let technicalsContext: Record<string, unknown> | null = null;
    try {
      const timeframe = tradeState.analysisTimeframe || "1h";
      const data = await this.technicalsFor(
        symbol, timeframe, marketData, indicatorState.historyLimit || 750,
      );
      if (data) {
        technicalsContext = technicalsSection(
          data, timeframe, indicatorState.precision ?? 4, indicatorState.pivots?.type,
        );
      }

      // --- Multi-Timeframe Trend Context ---
      // Fetch higher timeframe (e.g. 4h) for trend bias
      const trendTimeframe = "4h";
      if (technicalsContext && timeframe !== trendTimeframe) {
        const trendData = await this.technicalsFor(symbol, trendTimeframe, marketData, 200);
        if (trendData) {
          technicalsContext.higherTimeframe = higherTimeframeSection(trendData, trendTimeframe);
        }
      }
    } catch (e) {
      if (import.meta.env.DEV) {
        console.warn("Failed to gather Technicals context:", e);
      }
    }
    return technicalsContext;
  }

  /** Cached technicals of `timeframe`, else calculated from `limit` fetched klines. */
  private async technicalsFor(
    symbol: string,
    timeframe: string,
    marketData: MarketData | null | undefined,
    limit: number,
  ): Promise<TechnicalsData | undefined> {
    const cached = marketData?.technicals?.[timeframe];
    if (cached) return cached;
    const klines = await activeExchange().marketData.fetchKlines(symbol, timeframe, limit);
    if (klines && klines.length > 0) {
      return await technicalsService.calculateTechnicals(klines, indicatorState);
    }
    return undefined;
  }

  /**
   * Pre-calculate Risk/Reward so the AI doesn't have to (and hallucinate).
   * Returns calculatedRR (string like "1:2.5") and rrVerdict (VALID / WARNING / REJECT).
   */
  private calculateRR(trade: typeof tradeState): {
    calculatedRR: string;
    rrVerdict: "VALID" | "WARNING" | "REJECT" | "N/A";
  } {
    try {
      const entry = trade.entryPrice ? new Decimal(trade.entryPrice) : null;
      const sl = trade.stopLossPrice ? new Decimal(trade.stopLossPrice) : null;
      const tps = trade.targets?.filter((t) => t.price != null && t.price !== "");

      if (!entry || !sl || !tps || tps.length === 0) {
        return { calculatedRR: "N/A", rrVerdict: "N/A" };
      }

      const risk = entry.minus(sl).abs();
      if (risk.isZero()) return { calculatedRR: "N/A", rrVerdict: "N/A" };

      // Use the first TP (TP1) as the reference reward
      const tp1 = new Decimal(tps[0].price as string | number);
      const reward = tp1.minus(entry).abs();

      const rrRatio = reward.div(risk);
      const rrFormatted = `1:${rrRatio.toFixed(2)}`;

      let verdict: "VALID" | "WARNING" | "REJECT";
      if (rrRatio.gte(2)) {
        verdict = "VALID";
      } else if (rrRatio.gte(1.5)) {
        verdict = "WARNING";
      } else {
        verdict = "REJECT";
      }

      return { calculatedRR: rrFormatted, rrVerdict: verdict };
    } catch {
      return { calculatedRR: "N/A", rrVerdict: "N/A" };
    }
  }

  private parseActions(text: string): AiAction[] {
    const actions: AiAction[] = [];
    const regex = /```json\s*(\[\s*\{.*?\}\s*\])\s*```/s;
    const match = text.match(regex);

    if (match && match[1]) {
      try {
        const parsed = JSON.parse(match[1]);
        if (Array.isArray(parsed)) return parsed as AiAction[];
      } catch {
        /* ignore */
      }
    }

    const singleRegex = /```json\s*(\{.*?\})\s*```/s;
    const singleMatch = text.match(singleRegex);
    if (singleMatch && singleMatch[1]) {
      try {
        const parsed = JSON.parse(singleMatch[1]);
        return [parsed as AiAction];
      } catch {
        /* ignore */
      }
    }

    return actions;
  }

  /** The number `raw` states, or null when the action has to be refused. */
  private readAiNumber(action: AiAction, raw: unknown) {
    const value = parseAiValue(raw as string);
    if (value === null) {
      logger.warn("ai", "AI action refused: unreadable number", {
        action: action.action,
      });
    }
    return value;
  }

  /** Every trade field `executeAction` can write. */
  private snapshotSetup() {
    return {
      entryPrice: tradeState.entryPrice,
      stopLossPrice: tradeState.stopLossPrice,
      targets: tradeState.targets.map((target) => ({ ...target })),
      leverage: tradeState.leverage,
      riskPercentage: tradeState.riskPercentage,
      riskAmount: tradeState.riskAmount,
      atrMultiplier: tradeState.atrMultiplier,
      useAtrSl: tradeState.useAtrSl,
      tradeType: tradeState.tradeType,
      tradeNotes: tradeState.tradeNotes,
      tags: [...tradeState.tags],
      // Sizing drops the lock when it fails for a half-applied batch.
      isPositionSizeLocked: tradeState.isPositionSizeLocked,
      lockedPositionSize: tradeState.lockedPositionSize,
    };
  }

  private restoreSetup(snapshot: ReturnType<AiManager["snapshotSetup"]>) {
    tradeState.update((state) => ({ ...state, ...snapshot }));
  }

  private executeAction(action: AiAction, confirmNeeded: boolean): boolean {
    // confirmNeeded is now handled at the batch level in processResponse
    if (confirmNeeded) return false;

    // Defense in depth (BUG-0472): sendMessage only queues catalog actions,
    // but refuse unknown ones here as well so a future direct caller can
    // never replay a dropped action (setSymbol, resetSetup, …).
    if (!isKnownAiAction(action.action)) {
      logger.warn("ai", "AI action refused: unknown to permission policy", {
        action: action.action,
      });
      return false;
    }

    try {
      // Cases mirror AI_ACTION_CATALOG — anything else is refused by the
      // guard above, so adding a new executable action means adding the
      // catalog entry and its case here together.
      switch (action.action) {
        case "setEntryPrice":
          if (action.value !== undefined) {
            const price = this.readAiNumber(action, action.value);
            if (price === null) return false;
            tradeState.entryPrice = price.toString();
          }
          break;
        case "setStopLoss":
          if (action.value !== undefined) {
            const price = this.readAiNumber(action, action.value);
            if (price === null) return false;
            tradeState.stopLossPrice = price.toString();
          }
          break;
        case "setTakeProfit":
          if (typeof action.index === "number") {
            const idx = action.index;
            // Access targets array directly
            const currentTargets = tradeState.targets;
            // Robust bounds check
            if (
              idx >= 0 &&
              idx < currentTargets.length &&
              currentTargets[idx]
            ) {
              // Deep reactivity in Svelte 5 allows modifying properties directly
              // However, since it's an array of objects, we ensure reactivity triggers
              // by reassigning or mutating properly. Runes proxies handle deep mutation.
              // Read both before writing either: never half an action.
              const price = action.value === undefined ? undefined : this.readAiNumber(action, action.value);
              const percent = action.percent === undefined ? undefined : this.readAiNumber(action, action.percent);
              if (price === null || percent === null) return false;
              if (price) currentTargets[idx].price = price.toString();
              if (percent) currentTargets[idx].percent = percent.toString();
            } else {
              logger.warn("ai", "Invalid TP index", { index: idx, total: currentTargets.length });
              return false;
            }
          }
          break;
        case "setLeverage":
          if (action.value !== undefined) {
            const leverage = this.readAiNumber(action, action.value);
            if (leverage === null) return false;
            tradeState.leverage = leverage.toString();
          }
          break;
        case "setRisk":
          if (action.value !== undefined) {
            // The percentage field is the edited side only in unlocked mode.
            // Under an amount lock the AI's percent is converted to the
            // locked amount so the intent takes effect; under a size lock
            // neither side is editable, so the action is refused instead of
            // silently writing a value nothing reads.
            const risk = this.readAiNumber(action, action.value);
            if (risk === null) return false;
            if (tradeState.isPositionSizeLocked) {
              logger.warn("ai", "setRisk refused: position size is locked");
              return false;
            } else if (tradeState.isRiskAmountLocked) {
              const account = parseAiValue(tradeState.accountSize);
              if (account?.gt(0)) {
                tradeState.riskAmount = risk
                  .div(100)
                  .times(account)
                  .toString();
              } else {
                logger.warn("ai", "setRisk refused: account size is not positive or unreadable");
                return false;
              }
            } else {
              tradeState.riskPercentage = risk.toString();
            }
          }
          break;
        case "setAtrMultiplier": {
          const mult = action.value || action.atrMultiplier;
          if (mult !== undefined) {
            const multiplier = this.readAiNumber(action, mult);
            if (multiplier === null) return false;
            tradeState.atrMultiplier = multiplier.toString();
            tradeState.useAtrSl = true;
          }
          break;
        }
        case "setUseAtrSl":
          if (typeof action.value === "boolean") {
            tradeState.useAtrSl = action.value;
          }
          break;
        case "setTradeType":
          if (action.value === "long" || action.value === "short") {
            tradeState.tradeType = action.value;
          }
          break;
        case "addTakeProfit": {
          // Read before adding the row, so a refusal leaves no empty one behind.
          const price = action.value === undefined ? undefined : this.readAiNumber(action, action.value);
          const percent = action.percent === undefined ? undefined : this.readAiNumber(action, action.percent);
          if (price === null || percent === null) return false;
          const newIdx = app.addTakeProfitRow();
          if (newIdx === null) {
            // BUG-0705: the setup is full. Writing to `length - 1` here used to
            // overwrite TP4 while the confirmation said "add". Refuse visibly
            // instead of silently replacing a configured target.
            const t = get(_);
            this.messages = [
              ...this.messages,
              {
                id: generateId(),
                role: "system",
                content: `⛔ ${t("settings.ai.permissions.tpCapNotice")}`,
                timestamp: Date.now(),
              },
            ];
            return false;
          }
          if (price) tradeState.targets[newIdx].price = price.toString();
          if (percent) tradeState.targets[newIdx].percent = percent.toString();
          break;
        }
        case "removeTakeProfit":
          // TP1 cannot be removed, and an unknown index would still make
          // removeTakeProfitRow redistribute the percentages.
          if (
            typeof action.index !== "number" ||
            action.index < 1 ||
            action.index >= tradeState.targets.length
          ) {
            return false;
          }
          app.removeTakeProfitRow(action.index);
          break;
        case "setNotes":
          if (typeof action.value === "string") {
            tradeState.tradeNotes = action.value.substring(0, 500);
          }
          break;
        case "setTags":
          if (Array.isArray(action.tags)) {
            tradeState.tags = action.tags.map(String).slice(0, 10);
          } else if (Array.isArray(action.value)) {
            tradeState.tags = action.value.map(String).slice(0, 10);
          }
          break;
      }
      return true;
    } catch (e) {
      if (import.meta.env.DEV) {
        console.error("AI Action Execution Failed", e);
      }
      return false;
    }
  }

  /**
   * Describe an action in compact human-readable format
   */
  public describeAction(action: AiAction): string {
    switch (action.action) {
      case "setEntryPrice":
        return `Einstieg: ${action.value}`;
      case "setStopLoss":
        return `Stopp-Loss: ${action.value}`;
      case "setTakeProfit":
        return `TP${(action.index ?? 0) + 1}: ${action.value}`;
      case "setLeverage":
        return `Hebel: ${action.value}x`;
      case "setRisk":
        return `Risiko: ${action.value}%`;
      case "setSymbol":
        return `Symbol: ${action.value}`;
      case "setAtrMultiplier":
      case "setStopLossATR": {
        const mult = action.value || action.atrMultiplier;
        return `ATR SL: ${mult}x`;
      }
      case "setUseAtrSl":
        return action.value ? "ATR SL: AN" : "ATR SL: AUS";
      case "setTradeType":
        return `Richtung: ${String(action.value).toUpperCase()}`;
      case "addTakeProfit":
        // BUG-0705: the confirmation must not promise an addition the setup
        // cannot take. At the cap the action is refused, and saying "add"
        // would be the same false label that let TP4 be overwritten. The badge
        // is a static preview: a batch that removes a row before adding can
        // still show "refused" and then succeed.
        return tradeState.targets.length >= MAX_TAKE_PROFIT_TARGETS
          ? `⛔ ${get(_)("settings.ai.permissions.tpCapBadge")}`
          : `TP Hinzufügen: ${action.value} (${action.percent ?? 0}%)`;
      case "removeTakeProfit":
        return `TP Entfernen: Index ${(action.index ?? 0) + 1}`;
      case "setAtrMode":
        return `ATR Modus: ${action.value}`;
      case "setAtrTimeframe":
        return `ATR Timeframe: ${action.value}`;
      case "setAnalysisTimeframe":
        return `Analyse Timeframe: ${action.value}`;
      case "setAutoPrice":
        return action.value ? "Live-Preis: AN" : "Live-Preis: AUS";
      case "setAccountSize":
        return `Kontogröße: ${action.value}`;
      case "resetSetup":
        return "Setup zurücksetzen";
      case "setNotes":
        return "Trade-Notizen aktualisiert";
      case "setTags":
        return "Tags aktualisiert";
      default:
        return `Aktion: ${action.action}`;
    }
  }

  /**
   * Add action to pending queue for user confirmation
   */
  private addPendingAction(
    actions: AiAction[],
    priceCheck: ActionPriceCheck,
    symbol: string,
  ): string {
    const id = generateId();
    this.pendingActions.set(id, {
      id,
      actions,
      symbol,
      timestamp: Date.now(),
      ...(priceCheck.unverified.length > 0
        ? { unverifiedPrices: priceCheck.unverified }
        : {}),
      ...(priceCheck.checked ? {} : { pricesUnchecked: true }),
    });
    return id;
  }

  /**
   * Confirm and execute a pending action
   */
  confirmAction(actionId: string) {
    const pending = this.pendingActions.get(actionId);
    if (!pending) return;

    // BUG-1016: levels suggested for one symbol are not applied to another.
    // The batch stays queued, so going back to its symbol still works.
    // A question without a symbol does not fit any symbol chosen later either.
    if (pending.symbol !== undefined && !isSameSymbol(pending.symbol, tradeState.symbol)) {
      const t = get(_);
      this.messages = [
        ...this.messages,
        {
          id: generateId(),
          role: "system",
          content: `⛔ ${t("settings.ai.permissions.otherSymbolNotice", {
            values: { symbol: pending.symbol || "—" },
          })}`,
          timestamp: Date.now(),
        },
      ];
      return;
    }

    // Re-validate the shape (BUG-0474): the batch may have been injected
    // into the queue directly, bypassing the sendMessage filter, so a value
    // that the lenient parsers would silently turn into 0 must not execute.
    const revalidated: ValidatedAiAction[] = [];
    const invalidNames: string[] = [];
    for (const queued of pending.actions) {
      const valid = validateAiAction(queued);
      if (valid) {
        revalidated.push(valid);
      } else {
        invalidNames.push(
          typeof queued?.action === "string" ? queued.action : "(malformed)",
        );
      }
    }
    if (invalidNames.length > 0) {
      logger.warn("ai", "AI actions dropped as invalid before confirm", {
        invalid: invalidNames,
      });
    }

    // Re-validate against the live permission set (BUG-0472): an action may
    // have been allowed when queued but switched off before confirm, or the
    // batch may have been injected into the queue directly, bypassing the
    // sendMessage filter. Only still-permitted actions may execute.
    const { permitted, blocked } = filterPermittedActions(
      revalidated,
      settingsState.aiAllowedActions ?? AI_ALLOWED_ACTIONS_DEFAULT,
    );

    if (blocked.length > 0) {
      logger.warn("ai", "AI actions revoked before confirm", {
        blocked: blocked.map((action) => action.action),
      });
    }
    if (blocked.length > 0 || invalidNames.length > 0) {
      const t = get(_);
      this.messages = [
        ...this.messages,
        {
          id: generateId(),
          role: "system",
          content: `⛔ ${t("settings.ai.permissions.blockedNotice", {
            values: {
              actions: [
                ...blocked.map((action) => action.action),
                ...invalidNames,
              ].join(", "),
            },
          })}`,
          timestamp: Date.now(),
        },
      ];
    }

    // All or nothing (BUG-1067): half a setup (new entry, old stop) must not
    // stay behind. A batch with no applied action never looks confirmed.
    const before = this.snapshotSetup();
    const failed = permitted.filter((action) => !this.executeAction(action, false));
    if (failed.length > 0) {
      this.restoreSetup(before);
      // Results may still show the half batch, and the calculator skips inputs
      // equal to the ones it last saw.
      app.calculateAndDisplay();
      const t = get(_);
      this.messages = [
        ...this.messages,
        {
          id: generateId(),
          role: "system",
          content: `⛔ ${t("settings.ai.permissions.notAppliedNotice", {
            values: { actions: failed.map((action) => action.action).join(", ") },
          })}`,
          timestamp: Date.now(),
        },
      ];
    }

    // Remove from pending
    this.pendingActions.delete(actionId);

    // Update message to show confirmed status — "rejected" when nothing was
    // still permitted or the batch was not applied.
    this.updateActionMessage(
      actionId,
      permitted.length > 0 && failed.length === 0 ? "confirmed" : "rejected",
    );
    this.save();
  }

  /**
   * Reject a pending action
   */
  rejectAction(actionId: string) {
    const pending = this.pendingActions.get(actionId);
    if (!pending) return;

    // Remove from pending
    this.pendingActions.delete(actionId);

    // Update message to show rejected status
    this.updateActionMessage(actionId, "rejected");
    this.save();
  }

  /**
   * Update action message to show status
   */
  private updateActionMessage(
    actionId: string,
    status: "confirmed" | "rejected",
  ) {
    const idx = this.messages.findIndex((m) =>
      m.content.includes(`[PENDING:${actionId}]`),
    );
    if (idx !== -1) {
      const statusEmoji = status === "confirmed" ? "✅" : "❌";
      const t = get(_);
      const statusText = status === "confirmed" ? t("settings.ai.status.confirmed") : t("settings.ai.status.rejected");

      // Remove [PENDING:id] and add status
      this.messages[idx].content = this.messages[idx].content.replace(
        `[PENDING:${actionId}]`,
        `[${statusEmoji} ${statusText}]`,
      );
    }
  }

  // Compatibility
  subscribe(
    fn: (value: {
      messages: AiMessage[];
      isStreaming: boolean;
      error: string | null;
    }) => void,
  ) {
    fn({
      messages: this.messages,
      isStreaming: this.isStreaming,
      error: this.error,
    });
    return $effect.root(() => {
      $effect(() => {
        fn({
          messages: this.messages,
          isStreaming: this.isStreaming,
          error: this.error,
        });
      });
    });
  }
}

export const aiState = new AiManager();
