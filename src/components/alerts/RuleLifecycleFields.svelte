<!--
  FEAT-0393 — the lifecycle fields: how often a rule announces, until when, on
  which channels, and the note saying why it was armed.

  FEAT-0843 — section ② "Notify" of the rule inspector, as a label | control
  grid. Shared by alerts and bots: a bot announces through the same fields.

  A component of its own rather than more lines in AlertPanelView, which is
  already 500 lines and owns the header, the tab strip and the arm button. These
  four controls are one cohesive thing and they belong together where they can
  be read — and tested — without the shell around them.

  Every field writes straight into `alertPanelState.draft`. None of them changes
  the document's content hash, so editing them never turns the rule under
  construction into a different strategy.
-->
<script lang="ts">
    import { _, locale } from "../../locales/i18n";
    import InspectorSection from "./inspector/InspectorSection.svelte";
    import Segmented from "./inspector/Segmented.svelte";
    import { intlTagFor } from "../../lib/i18n/intlTag";
    import { alertPanelState } from "../../stores/alertPanel.svelte";
    import {
        EXTERNAL_METHODS,
        FREQUENCY_KEYS,
        LOCAL_METHODS,
        METHOD_KEYS,
        channelsLabel,
    } from "../../lib/alerts/lifecycleLabels";
    import {
        channelSelection,
        isSilentSet,
    } from "../../lib/alerts/effectiveChannels";
    import { externalChannelsStore } from "../../stores/externalChannels.svelte";
    import { ruleEffectiveChannels, sendTestAnnouncement } from "../../stores/alertDelivery";
    import {
        NOTE_MAX_CHARS,
        type TriggerFrequency,
        type TriggerMethod,
    } from "../../lib/rules/types";

    const FREQUENCIES: TriggerFrequency[] = ["once", "every_time", "once_per_candle_close"];

    const draft = $derived(alertPanelState.draft);

    const selection = $derived(channelSelection(draft.trigger_methods));

    /**
     * External channels the trader could actually use. An unconfigured one is
     * absent rather than present-and-inert — FEAT-0748: a tick that delivers
     * nothing is the silent alarm this feature exists to prevent.
     *
     * A channel already ticked stays visible after it is paused or its
     * credentials lapse, and stays **operable for unchecking**: disabling it
     * would leave a method in the draft with no way out of this panel, and
     * re-enabling the channel later would silently re-arm a choice nobody
     * confirmed. Only the hint says it will not deliver right now.
     */
    const externalMethods = $derived(
        EXTERNAL_METHODS.filter((method) => {
            const id = method as "email" | "discord" | "telegram";
            return externalChannelsStore.isActive(id) || (selection.external?.includes(id) ?? false);
        }),
    );

    /** `ok`, `needsSetup` or `paused`; local methods are always usable here. */
    function methodState(method: TriggerMethod): "ok" | "needsSetup" | "paused" {
        if (!EXTERNAL_METHODS.includes(method)) return "ok";
        return externalChannelsStore.state(method as "email" | "discord" | "telegram");
    }

    const effective = $derived(ruleEffectiveChannels(draft));

    const effectiveLabel = $derived(channelsLabel(effective, $_));

    /** Native to the draft it describes, so opening another rule cannot inherit it. */
    let testStatus = $state<{ draftId: string; text: string } | null>(null);

    function sendTest(): void {
        const outcome = sendTestAnnouncement(draft);
        // Composed from what the service actually did, not from the plan: a
        // refused local channel degrades to the in-app floor, and the message
        // must name what was dispatched rather than what was configured.
        const sent = channelsLabel(
            { local: outcome.delivered, external: outcome.external },
            $_,
        );
        const text = outcome.duplicate
            ? $_("dashboard.alerts.panel.lifecycle.testSuppressed")
            : sent === ""
              ? $_("dashboard.alerts.panel.lifecycle.testNothing")
              : $_("dashboard.alerts.panel.lifecycle.testDispatched", {
                    values: { channels: sent },
                });
        testStatus = { draftId: draft.id, text };
    }

    /**
     * An `Intl` locale tag for the app's language, not the browser's.
     *
     * `toLocaleString()` follows the OS locale, so a German UI on an English
     * machine rendered an English date inside a German sentence. The hybrid
     * `de-tech` locale is not a tag `Intl` accepts, so it maps to plain `de`.
     */
    const intlTag = $derived(intlTagFor($locale));

    /**
     * The expiry as a `datetime-local` value, or "" when the rule never expires.
     *
     * `datetime-local` has no timezone, so it reads and writes the browser's
     * local time — which is what a trader means by "valid until Friday
     * evening". The stored value stays epoch milliseconds, so the core never
     * has to know which zone it was typed in.
     */
    const validUntilLocal = $derived.by(() => {
        const ms = draft.valid_until_ms;
        if (ms === undefined) return "";

        const at = new Date(ms);
        // `toISOString` would shift into UTC. Build the local wall-clock string
        // instead, which is what the input round-trips.
        const pad = (n: number) => String(n).padStart(2, "0");
        return (
            `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` +
            `T${pad(at.getHours())}:${pad(at.getMinutes())}`
        );
    });

    function setValidUntil(value: string) {
        // A `datetime-local` input reports "" for anything it cannot parse,
        // incomplete input included — there is no garbage-string case to guard
        // against, so "" is the only signal for "no expiry yet". That does mean
        // the value blanks while a date is being typed and returns when it is
        // complete, which is the input's own behaviour rather than something
        // worth papering over with a debounce.
        if (value === "") {
            draft.valid_until_ms = undefined;
            return;
        }
        draft.valid_until_ms = new Date(value).getTime();
    }

    function setNote(value: string) {
        // Empty means "no note". The core refuses a present-but-blank note, so
        // normalising here keeps a cleared textarea from becoming a refusal the
        // trader cannot act on.
        draft.note = value.trim() === "" ? undefined : value;
    }

    function toggleMethod(method: TriggerMethod, on: boolean) {
        const current = draft.trigger_methods ?? [];
        // A new array rather than a splice: the draft is shared state and the
        // old array may already have been read elsewhere this tick.
        draft.trigger_methods = on
            ? [...current.filter((m) => m !== method), method]
            : current.filter((m) => m !== method);
    }

    const noteLength = $derived(draft.note?.length ?? 0);
    const noteTooLong = $derived(noteLength > NOTE_MAX_CHARS);

    /**
     * The current lifecycle in one line, for the collapsed summary.
     *
     * The fields live behind a disclosure because this is a side panel of fixed
     * height: expanded, four controls squeeze the builder and the arm button off
     * screen, and the arm button is the one thing that must always be reachable.
     * The summary keeps the settings *readable* without expanding, which is what
     * "shown in the footer" is actually for.
     */
    const summary = $derived.by(() => {
        const parts = [
            $_(FREQUENCY_KEYS[draft.frequency ?? "once"]),
        ];
        if (draft.valid_until_ms !== undefined) {
            parts.push(
                $_("dashboard.alerts.panel.lifecycle.summaryUntil", {
                    values: {
                        date: new Intl.DateTimeFormat(intlTag, {
                            dateStyle: "medium",
                            timeStyle: "short",
                        }).format(new Date(draft.valid_until_ms)),
                    },
                }),
            );
        }
        // The effective set, not the raw ticks: the closed summary sits above
        // a line that may say "no channel is active", and they must agree.
        parts.push(
            isSilentSet(effective)
                ? $_("dashboard.alerts.panel.lifecycle.effectiveNoneShort")
                : effectiveLabel,
        );
        if (draft.note !== undefined) {
            parts.push($_("dashboard.alerts.panel.lifecycle.summaryNoted"));
        }
        return parts.join(" · ");
    });
</script>

<InspectorSection
    step={2}
    title={$_("dashboard.alerts.inspector.section.notify")}
    scope="shared"
    {summary}
    open={false}
    testid="section-notify"
>
    <div class="props">
        <span class="prop-label">{$_("dashboard.alerts.panel.lifecycle.frequency")}</span>
        <Segmented
            label={$_("dashboard.alerts.panel.lifecycle.frequency")}
            options={FREQUENCIES.map((frequency) => ({ value: frequency, label: $_(FREQUENCY_KEYS[frequency]) }))}
            value={draft.frequency ?? "once"}
            onchange={(frequency) => (draft.frequency = frequency)}
            testid="frequency"
        />

        <span class="prop-label">{$_("dashboard.alerts.panel.lifecycle.triggerMethod")}</span>
        <div class="methods" role="group" aria-label={$_("dashboard.alerts.panel.lifecycle.triggerMethod")}>
            {#each [...LOCAL_METHODS, ...externalMethods] as method (method)}
                {@const state = methodState(method)}
                <label class="method" class:unavailable={state !== "ok"}>
                    <input
                        type="checkbox"
                        checked={(draft.trigger_methods ?? []).includes(method)}
                        onchange={(e) => toggleMethod(method, e.currentTarget.checked)}
                    />
                    <span>{$_(METHOD_KEYS[method])}</span>
                    {#if state !== "ok"}
                        <span class="method-hint">
                            {state === "paused"
                                ? $_("dashboard.alerts.panel.lifecycle.methodPaused")
                                : $_("dashboard.alerts.panel.lifecycle.methodNeedsSetup")}
                        </span>
                    {/if}
                </label>
            {/each}
        </div>

        <span class="prop-label">{$_("dashboard.alerts.inspector.delivers")}</span>
        <div class="effective">
            <span class="effective-label">
                {#if isSilentSet(effective)}
                    {$_("dashboard.alerts.panel.lifecycle.effectiveNone")}
                {:else}
                    {$_("dashboard.alerts.panel.lifecycle.effective", {
                        values: { channels: effectiveLabel },
                    })}
                {/if}
            </span>
            <button
                type="button"
                class="test-btn"
                onclick={sendTest}
                disabled={isSilentSet(effective)}
            >
                {$_("dashboard.alerts.panel.lifecycle.sendTest")}
            </button>
            <!-- Always rendered: a live region inserted together with its text is
                 not announced by every screen reader. -->
            <span class="test-status" aria-live="polite">
                {isSilentSet(effective) || testStatus?.draftId !== draft.id
                    ? ""
                    : testStatus.text}
            </span>
            <span class="help">{$_("dashboard.alerts.panel.lifecycle.triggerMethodHint")}</span>
        </div>

        <label class="prop-label" for="rule-valid-until">{$_("dashboard.alerts.panel.lifecycle.validUntil")}</label>
        <div class="expiry">
            <input
                id="rule-valid-until"
                class="field-input"
                type="datetime-local"
                value={validUntilLocal}
                oninput={(e) => setValidUntil(e.currentTarget.value)}
                aria-describedby="rule-valid-until-help"
            />
            <span class="help" id="rule-valid-until-help">{$_("dashboard.alerts.panel.lifecycle.validUntilHint")}</span>
        </div>

        <label class="prop-label" for="rule-note">{$_("dashboard.alerts.panel.lifecycle.note")}</label>
        <div class="note">
            <textarea
                id="rule-note"
                class="field-input note-input"
                rows="2"
                maxlength={NOTE_MAX_CHARS}
                value={draft.note ?? ""}
                placeholder={$_("dashboard.alerts.panel.lifecycle.notePlaceholder")}
                oninput={(e) => setNote(e.currentTarget.value)}
            ></textarea>
            <span class="field-hint" class:over={noteTooLong}>
                {noteLength} / {NOTE_MAX_CHARS}
            </span>
        </div>
    </div>
</InspectorSection>

<style>
    /* Label | control, one property per row; stacked in a narrow panel. */
    .props {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        align-items: center;
        gap: var(--space-2) var(--space-3);
    }
    @container inspector (max-width: 20rem) {
        .props {
            grid-template-columns: minmax(0, 1fr);
        }
    }
    .prop-label {
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }
    .field-input {
        width: 100%;
        min-width: 0;
        padding: var(--space-1) 0.4rem;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-primary);
        color: var(--text-primary);
        font-size: var(--text-sm);
    }
    input[type="datetime-local"].field-input {
        max-width: 14rem;
    }
    .note {
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
        min-width: 0;
    }
    .note-input {
        resize: vertical;
        font-family: inherit;
    }
    .expiry {
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
        min-width: 0;
    }
    .help {
        flex-basis: 100%;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        line-height: 1.4;
    }
    .field-hint {
        align-self: flex-end;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        font-variant-numeric: tabular-nums;
    }
    .field-hint.over {
        color: var(--danger-ink);
    }
    /* Channels as toggle chips: the checkbox stays the control. */
    .methods {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-1);
    }
    .method {
        display: inline-flex;
        align-items: center;
        min-block-size: 1.5rem;
        gap: 0.3rem;
        padding: 0.15rem var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-full);
        color: var(--text-secondary);
        font-size: var(--text-xs);
        cursor: pointer;
    }
    .method input {
        inline-size: 1.5rem;
        block-size: 1.5rem;
        margin: 0;
        flex: none;
    }
    .method:has(input:checked) {
        border-color: var(--accent-ink);
        color: var(--text-primary);
    }
    .method input {
        margin: 0;
        accent-color: var(--accent-color);
    }
    .method.unavailable {
        border-style: dashed;
    }
    .method-hint {
        color: var(--warning-ink);
    }
    .effective {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-2);
        min-width: 0;
    }
    .effective-label {
        color: var(--text-primary);
        font-size: var(--text-xs);
    }
    .test-btn {
        min-block-size: 1.5rem;
        padding: 0.1rem var(--space-2);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-secondary);
        font-size: var(--text-xs);
        cursor: pointer;
    }
    .test-btn:hover:not(:disabled) {
        border-color: var(--accent-ink);
        color: var(--text-primary);
    }
    .test-btn:disabled {
        opacity: 0.75;
        cursor: not-allowed;
    }
    .test-status {
        color: var(--text-secondary);
        font-size: var(--text-xs);
    }
</style>
