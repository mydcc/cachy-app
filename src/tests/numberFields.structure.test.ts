import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "svelte/compiler";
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
    "VisualsBackground.svelte: settingsState.backgroundUrl",
    "VisualsLayout.svelte: nextRuleSymbol",
    "VisualsLayout.svelte: rule.match.value",
    // Takes its type from the caller; the default, "number", is covered at run time.
    "IndicatorField.svelte: no value",
];

const NOT_TEXT =
    /^(checkbox|radio|range|color|date|file|password|time|datetime-local|search|email|url|hidden)$/;

const components = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return components(path);
        return path.endsWith(".svelte") && !path.includes("TestHost") ? [path] : [];
    });

// The compiler, not a pattern: a handler with braces must not hide its field.
const inputs = (node: unknown, source: string, found: string[] = []): string[] => {
    if (Array.isArray(node)) node.forEach((child) => inputs(child, source, found));
    if (!node || typeof node !== "object" || Array.isArray(node)) return found;
    const element = node as { type?: string; name?: string; attributes?: { name: string; type: string; start: number; end: number }[] };
    if (element.type === "RegularElement" && element.name === "input") {
        const text = (name: string) => {
            const attribute = element.attributes!.find((a) => a.name === name);
            return attribute ? source.slice(attribute.start, attribute.end) : "";
        };
        const type = /^type="([\w-]+)"$/.exec(text("type"))?.[1] ?? "";
        const marked =
            type === "number" ||
            /decimal|numeric/.test(text("inputmode")) ||
            element.attributes!.some(
                (a) =>
                    a.name === "data-number" ||
                    (a.type === "UseDirective" && /^(numberInput|decimalText)$/.test(a.name)),
            );
        if (!marked && !NOT_TEXT.test(type)) {
            const held = /(?:bind:value|value)=\{([\s\S]*)\}/.exec(text("value"));
            found.push(held?.[1] ?? "no value");
        }
    }
    Object.values(node).forEach((child) => inputs(child, source, found));
    return found;
};

const unmarked = (path: string, source: string) =>
    inputs(parse(source, { modern: true }).fragment, source).map(
        (held) => `${path.split("/").pop()}: ${held}`,
    );

describe("BUG-1028 — no number field bypasses the shared rule", () => {
    it("knows every field that is not marked as a number", () => {
        const found = components("src").flatMap((path) => unmarked(path, readFileSync(path, "utf8")));
        expect(found.sort()).toEqual([...NOT_NUMBERS].sort());
    });

    it("sees a field whose handler has braces", () => {
        const field = '<input bind:value={v} oninput={() => { const o = { a: 1 }; }} />';
        expect(unmarked("X.svelte", field)).toEqual(["X.svelte: v"]);
    });
});
