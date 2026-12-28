import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * BUG-1028 — every text field is either a number field, and so covered by
 * `guardNumberFields`, or listed here as holding something else. A new field
 * fails this test until someone has said which it is.
 */
const NOT_NUMBERS = [
    "AccountCard.svelte: account.keys.key",
    "AccountCard.svelte: account.keys.passphrase",
    "AccountCard.svelte: account.keys.secret",
    "AccountList.svelte: account.name",
    "AiModelPicker.svelte: model",
    "AiProviderManager.svelte: provider.baseUrl",
    "AiProviderManager.svelte: provider.label",
    "AiTab.svelte: settingsState.discordChannels[i]",
    "AlertPanelView.svelte: alertPanelState.draft.name",
    "AlertPanelView.svelte: alertPanelState.draft.symbol",
    "AssistantView.svelte: messageText",
    "CandlestickPatternsView.svelte: searchQuery",
    "ChartPatternsView.svelte: searchQuery",
    "CloudTab.svelte: messageText",
    "CloudTab.svelte: settingsState.cloudDbName",
    "CloudTab.svelte: settingsState.cloudHost",
    "ConnectionsTab.svelte: settingsState.appAccessToken",
    "ConnectionsTab.svelte: settingsState.appAccessToken",
    "ConnectionsTab.svelte: settingsState.imgbbApiKey",
    "DialogView.svelte: inputValue",
    "ExternalChannelSettings.svelte: config.email.domain",
    "ExternalChannelSettings.svelte: config.email.to",
    "ExternalChannelSettings.svelte: config.telegram.chatId",
    "GridBotEditor.svelte: name",
    "GridBotEditor.svelte: symbol",
    "IndicatorLessonsView.svelte: searchQuery",
    "JournalEntryTags.svelte: tagInput",
    "JournalFilters.svelte: searchQuery",
    "ProviderCard.svelte: entry.baseUrl",
    "SymbolPickerView.svelte: searchQuery",
    "TagInputs.svelte: tagInput",
    "TimeframeDropdown.svelte: customInput",
    "TimeframeSelector.svelte: inputValue",
    "TradeSetupInputs.svelte: localSymbol",
    "VisualsLayout.svelte: nextRuleSymbol",
    "VisualsLayout.svelte: rule.match.value",
    // Takes its type from the caller; the default, "number", is covered at run time.
    "IndicatorField.svelte: no value",
];

const INPUT = /<input\b(?:[^>"{}]|"[^"]*"|\{(?:[^{}]|\{[^{}]*\})*\})*>/g;
const OTHER_TYPES =
    /\btype="(checkbox|radio|range|color|date|file|password|time|datetime-local|search|email|url|hidden)"/;
const NUMBER_MARK =
    /\btype="number"|\binputmode=("|\{[^}]*")(decimal|numeric)"|\bdata-number\b|use:(numberInput|decimalText)\b/;

const components = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return components(path);
        return path.endsWith(".svelte") && !path.includes("TestHost") ? [path] : [];
    });

const unmarkedFields = () =>
    components("src").flatMap((path) =>
        (readFileSync(path, "utf8").match(INPUT) ?? [])
            .filter((tag) => !OTHER_TYPES.test(tag) && !NUMBER_MARK.test(tag))
            .map((tag) => {
                const held = /(?:bind:value|value)=\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(tag);
                return `${path.split("/").pop()}: ${held?.[1] ?? "no value"}`;
            }),
    );

describe("BUG-1028 — no number field bypasses the shared rule", () => {
    it("knows every field that is not marked as a number", () => {
        expect(unmarkedFields().sort()).toEqual([...NOT_NUMBERS].sort());
    });
});
