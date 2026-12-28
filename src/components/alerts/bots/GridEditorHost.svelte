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
  FEAT-0850 — the one host for the grid editor.

  `GridBotEditor` stays store-free; this host gives it the account and
  market data (fee rate, equity, candles, steps, leverage, tiers), the market
  a new grid starts on, and the save paths.
  It imports no store either: the app hands it `context`
  (`gridEditorContext` from the alerts store), which keeps this file out of
  the import cycle the stores sit in.
  Only `AlertPanelView` mounts it, in the composer and in the desk's
  inspector alike (FEAT-0853), so a grid saves the same way from either:
  through `saveGridEdit`, which refuses a stale form and a grid that started
  since it was opened.
-->

<script lang="ts">
    import { untrack } from "svelte";
    import { _, locale } from "../../../locales/i18n";
    import type { TranslationKey } from "../../../locales/schema";
    import { isRuleRefusedError } from "../../../lib/rules/ruleSchema";
    import type { SentenceTranslator } from "../../../lib/rules/ruleSentence";
    import type { GridDocument } from "../../../lib/rules/types";
    import {
        GridConflictError,
        GridFillWaitingError,
        GridPaperOffError,
        GridPaperUnreadError,
        GridRunningError,
        GridVenueUnreadError,
        saveGridEdit,
        type GridEditorContext,
    } from "../../../services/alertEngine/editGrid";
    import { logger } from "../../../services/logger";
    import { gridRefusalText } from "../../shared/gridRefusalKey";
    import type { GridStartOptions } from "../../../services/alertEngine/gridRuntime";
    import GridBotEditor from "./GridBotEditor.svelte";

    let {
        grid,
        context,
        startable = true,
        defaultSymbol,
        onedit,
        onsaved,
        oncancel,
    }: {
        /** The grid as it was opened, or `null` for a new one. */
        grid: GridDocument | null;
        /** The account, the market and the runtime, read live. */
        context: GridEditorContext;
        /**
         * Offer Save & start (still only while paper trading is on). A stored
         * grid opened for editing is saved only, as it always was.
         */
        startable?: boolean;
        /** FEAT-0853 — the market a new grid starts on. */
        defaultSymbol?: string;
        /** FEAT-0853 — an edit no input or change event reports. */
        onedit?: () => void;
        /** The grid was written; `started` when Save & start also started it. */
        onsaved: (written: GridDocument, started: boolean) => void;
        oncancel: () => void;
    } = $props();

    /*
     * What the store holds for this grid since the last write from this form.
     * A Save & start whose start is refused has still written the grid; the
     * next press must compare against that, not against the grid as opened.
     */
    let baseline = $state<GridDocument | null>(untrack(() => grid));

    // The editor keeps the level on save, so the opened grid names the account.
    let live = $derived(grid?.consequence_level === "send");
    let feeRate = $derived(context.feeRate(live));
    let makerFeeRate = $derived(context.makerFeeRate(live));
    let equity = $derived(context.equity);

    function translator(): SentenceTranslator {
        void $locale;
        return (key, values) => $_(key as TranslationKey, { values: values || {} });
    }

    function messageOf(e: unknown): string {
        if (isRuleRefusedError(e)) {
            const first = e.refusals[0];
            return $_((first?.i18n_key ?? e.translationKey) as TranslationKey, {
                values: { field: first?.field ?? "" },
            });
        }
        const keyed = (e as { translationKey?: unknown }).translationKey;
        if (typeof keyed === "string") return $_(keyed as TranslationKey);
        return $_("settings.automation.editFailed");
    }

    /** Write `draft`: the refusal message, or the grid as written. */
    function write(draft: GridDocument): { error: string } | { written: GridDocument } {
        try {
            const written = saveGridEdit({ snapshot: baseline, edited: draft }, context.book(live));
            baseline = written;
            context.changed();
            return { written };
        } catch (e) {
            // A refusal is an answer; anything else is a failure worth a trace.
            const refused =
                e instanceof GridConflictError ||
                e instanceof GridRunningError ||
                e instanceof GridPaperOffError ||
                e instanceof GridPaperUnreadError ||
                e instanceof GridVenueUnreadError ||
                e instanceof GridFillWaitingError ||
                isRuleRefusedError(e);
            if (!refused) logger.error("alerts", "grid edit could not be written", e);
            return { error: messageOf(e) };
        }
    }

    function save(draft: GridDocument): string | null {
        const result = write(draft);
        if ("error" in result) return result.error;
        onsaved(result.written, false);
        return null;
    }

    async function saveAndStart(
        draft: GridDocument,
        options?: GridStartOptions,
    ): Promise<string | null> {
        const result = write(draft);
        if ("error" in result) return result.error;
        const started = await context.start(result.written.id, options);
        context.changed();
        if (!started.ok) return gridRefusalText($_, started);
        onsaved(result.written, true);
        return null;
    }
</script>

<GridBotEditor
    {grid}
    {feeRate}
    {makerFeeRate}
    accountEquity={equity}
    candlesFor={context.candlesFor}
    loadCandles={context.loadCandles}
    stepsFor={context.stepsFor}
    symbols={context.symbols?.()}
    leverageFor={(symbol) => context.leverageFor(symbol)}
    tiersFor={(symbol) => context.tiersFor(symbol)}
    t={translator()}
    onsave={save}
    onbacktest={context.backtest ? (draft, options) => context.backtest!(draft, options) : undefined}
    onsaveandstart={startable && context.paperEnabled ? saveAndStart : undefined}
    {oncancel}
    {defaultSymbol}
    {onedit}
/>
