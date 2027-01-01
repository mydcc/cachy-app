---
id: BUG-1066
title: UI styling uses fixed values instead of design tokens
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1066 — UI styling uses fixed values instead of design tokens

## Symptom

Parts of the interface ignore the theme and the token scales, so changing a theme
or a token does not change them. Colours, spacing, sizes, font sizes and layers
should come from tokens; a fixed value needs a stated reason.

## Evidence

*Derived* from reading the code. Only the order lists were read; they are
examples, not the full list.

- `OrderHistoryList.svelte` and `OpenOrdersList.svelte`: the buy/sell badge uses
  the raw palette classes `bg-green-900`, `text-green-300`, `bg-red-900` and
  `text-red-300`. `AGENTS.md` forbids hardcoded colours.
- Both files and `OrderDetailsTooltip.svelte`: literal sizes such as
  `text-[9px]`, `text-[10px]`, `text-[11px]`, `w-[100px]` and `max-h-[500px]`.
- `src/config/orderPopover.ts`: the order panel size and padding are numbers in
  script, not theme tokens.

## Cause

Unknown. The token foundation (FEAT-0336, FEAT-0337, FEAT-0340) is marked done;
why these places were left out was not examined.

## Fix

1. Search the whole interface for fixed values and list what was found.
2. Replace them with theme colours and token scales from `src/themes.css`,
   adding a token where none fits.
3. Keep an exception only with a reason written next to it.

BUG-1046 moved the order panel size and close delay into
`src/config/orderPopover.ts` and its layer into `--z-popover`.

## Acceptance criteria

- [x] Every component under `src/` was checked and the findings are listed
- [x] No raw palette colour classes or hardcoded colours remain, apart from
      those listed with a reason in the colour tests and five rules in
      `themes.css` (BUG-1097)
- [x] Spacing, size, font-size and layer values come from tokens, or carry a
      reason: the remaining literals are counted in the token tests, which the
      product owner accepted as their reason (2026-12-31). Sizes set by scripts
      moved to BUG-1097
- [x] A check fails when a new fixed value is added, in the forms the tests
      name. Sizes and spacing set by scripts are not covered (BUG-1097)

## Progress

- Step 1 (#5289): raw palette classes are gone. Where one followed no theme it
  now takes the theme's colour. The assistant's terminal colours moved into
  `--terminal-*` tokens with unchanged values.
- Step 2 (branch `refactor/design-tokens-colors`): black/white classes moved into
  `--shade` and `--on-shade`, and literal fallbacks behind theme variables are
  gone. The fallbacks had hidden raw signal colours used as text from the
  contrast check, so toast icons, the indicator value and marked text now use
  the checked ink and button tokens and can look different.
- `src/tests/themeColors.structure.test.ts` fails on a new one of these three.

Open at that point: literal colours in chart or canvas code, including fallbacks in script; sizes, font sizes and layers; and a check for each of those.

- Step 3 (branch `fix/undeclared-theme-vars`): 17 variables were read but
  declared nowhere, so their styles never applied. They now use declared tokens,
  and the test fails on a new one. Borders, the onboarding highlight, the news
  sentiment colour, the journal heatmap, hover and shadow effects and the chart
  pattern zones can look different.

- Step 4a (branch `refactor/fixed-colours`): no literal colour is left in a
  style block, `style` attribute, `style:` directive or arbitrary-value class;
  a test fails on a new hex, colour function or named colour. Colours that a
  script builds for `style={…}` are not covered. Appearance is
  unchanged. Colours in chart, canvas and script code are still open.

- Step 4b (branch `refactor/live-chart-theme`): the live chart sets candle
  border colours and the pane separator from the theme; its fallback colours
  live in `src/lib/chart/chartColors.ts` with their earlier values, and a test
  requires every chart token in `:root`. Existing price lines now take new
  colours. Journal, lesson and pattern charts are still open.

- The live chart recolours only when a value in `CHART_TOKENS` changes; a new
  colour it reads has to be listed in `chartColors.ts`.

- Step 4c (branch `refactor/journal-lesson-chart-theme`): the journal charts
  take text, grid and data colours from the theme. Lesson, candle and pattern
  charts already did; their literals are fallbacks or mapped to tokens.
- Step 5a (branch `refactor/layer-size-tokens`): z-index values from 100 up
  come from `--z-*` tokens, or are named one-offs in
  `layerTokens.structure.test.ts`. Values are unchanged. Open: font sizes (5b),
  widths, heights and radii (5c).
- Step 5b (branch `refactor/font-size-tokens`): 9, 10 and 11 px have fixed
  tokens, and CSS sizes equal to a `--type-*` step use it. Values are
  unchanged. Sizes between the steps have no token; their uses are counted in
  `fontSizeTokens.structure.test.ts`.
- Step 5c (branch `refactor/box-size-tokens`): corner radii that equal a radius
  token use it, and sizes that recur with one role (scrollbars, status dots,
  dialog, list, chart and library sizes) have tokens in `themes.css`. One-off
  measures and radii without a token stay, counted in
  `boxSizeTokens.structure.test.ts`.
- Step 6 (branch `refactor/spacing-tokens`): padding, margin and gap values that
  equal a `--space-*` step use it. Values off the scale stay and are counted in
  `spacingTokens.structure.test.ts`; rounding them to the scale would change the
  look and is not decided.
  Spacing that a script sets is not covered. The minimized window chip keeps
  `4px` because its height is fixed.
- Step 7 (branch `refactor/script-colour-guard`): colours written in scripts and
  markup were read and none was found drawing past the theme by mistake. They are
  fallbacks, pattern data mapped to tokens, theme maps and console styles, and
  colours that are the same in every theme on purpose (white highlights and scene
  lights, 3D tints, the classic fire, the brand mark, user defaults).
  `scriptColours.structure.test.ts` lists the files with count and reason and
  names the forms it does not see. `themes.css` is read by neither colour test;
  five rules in it still hold literals (BUG-1097). Not checked in a browser.
- Visual comparison before closing: steps 5a to 6 were compared in Chromium,
  the build before step 5a against `develop`. 120 views in the dark, light and
  VIP themes showed no different pixel, computed style or element. Not covered:
  WebGL effects (switched off), the Market Activity panel, dialogs that need
  account data, mobile widths other than the calculator, a changed browser font
  size. The earlier colour steps were meant to change looks and were not compared.

## Out of scope

Changing how anything looks. This item moves values into tokens.

## Links

- FEAT-0336, BUG-1046, BUG-1097

## Findings

Pattern scan of the `.svelte`, `.ts` and `.css` files under `src/` after step 1,
without tests, locales and `themes.css`. Counts are matches, not confirmed
defects: some are canvas or chart values and some may earn a stated reason.
Not matched: durations, and plain numbers in script such as
`src/config/orderPopover.ts`.

| File (under `src/`) | palette | bw | hex | rgb | tw-arbitrary | tw-z | css-size | css-named | css-z |
| --- | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| `actions/burn.ts` |  |  | 2 |  |  |  |  |  |  |
| `app.css` |  |  | 4 | 3 |  |  | 3 |  |  |
| `components/alerts/AlertPanelView.svelte` |  |  |  |  |  |  | 14 |  |  |
| `components/alerts/RuleLifecycleFields.svelte` |  |  |  |  |  |  | 8 |  |  |
| `components/alerts/bots/BotsTab.svelte` |  |  |  |  |  |  | 16 |  | 1 |
| `components/alerts/bots/GridBotEditor.svelte` |  |  |  |  |  |  | 6 |  |  |
| `components/alerts/bots/GridRiskPanel.svelte` |  |  |  |  |  |  | 20 |  |  |
| `components/alerts/bots/LiveGridConfirm.svelte` |  |  |  |  |  |  | 1 |  |  |
| `components/alerts/controlcenter/ControlCenterView.svelte` |  |  |  |  |  |  | 6 |  | 1 |
| `components/alerts/controlcenter/ControlTable.svelte` |  |  |  |  |  |  | 3 |  | 3 |
| `components/alerts/inspector/AddConditionMenu.svelte` |  |  |  |  |  |  | 8 |  | 1 |
| `components/alerts/inspector/InspectorSection.svelte` |  |  |  |  |  |  | 5 |  |  |
| `components/alerts/inspector/Segmented.svelte` |  |  |  |  |  |  | 4 |  |  |
| `components/alerts/inspector/SignalConditions.svelte` |  |  |  |  |  |  | 2 |  |  |
| `components/alerts/inspector/TradeSection.svelte` |  |  |  |  |  |  | 5 |  |  |
| `components/alerts/manage/AlertFilters.svelte` |  |  |  |  |  |  | 5 |  | 1 |
| `components/alerts/manage/AlertRow.svelte` |  |  |  |  |  |  | 7 |  |  |
| `components/alerts/manage/FiringLog.svelte` |  |  |  |  |  |  | 3 |  |  |
| `components/alerts/manage/ManagePanel.svelte` |  |  |  |  |  |  | 6 |  |  |
| `components/alerts/tabs/AuthoringTab.svelte` |  |  |  |  |  |  | 19 |  |  |
| `components/alerts/tabs/DrawingTab.svelte` |  |  |  |  |  |  | 6 |  |  |
| `components/alerts/tabs/TemplatesTab.svelte` |  |  |  |  |  |  | 7 |  |  |
| `components/alerts/tabs/combo/ComboFeedLeaf.svelte` |  |  |  |  |  |  | 2 |  |  |
| `components/alerts/tabs/combo/ComboIndicatorLeaf.svelte` |  |  |  |  |  |  | 4 |  |  |
| `components/alerts/tabs/combo/ComboLeafRow.svelte` |  |  |  |  |  |  | 8 |  |  |
| `components/alerts/tabs/combo/ComboPatternLeaf.svelte` |  |  |  |  |  |  | 1 |  |  |
| `components/alerts/tabs/combo/ComboPriceLeaf.svelte` |  |  |  |  |  |  | 2 |  |  |
| `components/alerts/tabs/combo/ComboRegimeLeaf.svelte` |  |  |  |  |  |  | 2 |  |  |
| `components/alerts/tabs/combo/ComboSessionLeaf.svelte` |  |  |  |  |  |  | 2 |  |  |
| `components/alerts/tabs/combo/ConditionTree.svelte` |  |  |  |  |  |  | 3 |  |  |
| `components/alerts/veto/VetoSection.svelte` |  |  |  |  |  |  | 1 |  |  |
| `components/inputs/ExchangeAccountControls.svelte` |  |  |  |  | 3 |  | 2 |  |  |
| `components/inputs/GeneralInputs.svelte` |  |  |  |  | 2 |  | 9 |  |  |
| `components/inputs/PortfolioInputs.svelte` |  |  |  |  | 4 |  |  |  | 1 |
| `components/inputs/TagInputs.svelte` |  |  |  |  | 3 |  |  |  | 1 |
| `components/inputs/TradeSetupInputs.svelte` |  |  |  |  | 10 | 4 | 2 |  | 1 |
| `components/layout/SidebarResizeHandle.svelte` |  |  |  |  |  |  | 9 |  | 2 |
| `components/results/PlaceOrderPanel.svelte` |  |  |  |  | 1 |  | 8 |  |  |
| `components/settings/AccountCard.svelte` |  |  |  |  |  |  | 6 |  |  |
| `components/settings/AccountList.svelte` |  |  |  |  |  |  | 4 |  |  |
| `components/settings/AiModelPicker.svelte` |  |  |  |  | 3 |  |  |  |  |
| `components/settings/AiProviderManager.svelte` |  |  |  |  | 1 |  | 7 |  |  |
| `components/settings/CalculationSettings.svelte` |  |  |  |  |  |  | 23 |  |  |
| `components/settings/ConfirmationSettings.svelte` |  |  |  |  | 5 |  |  |  |  |
| `components/settings/EngineDebugPanel.svelte` |  |  |  |  |  |  | 14 |  |  |
| `components/settings/ExternalChannelCard.svelte` |  |  |  |  | 3 |  |  |  |  |
| `components/settings/ExternalChannelSettings.svelte` |  |  |  |  | 14 |  |  |  |  |
| `components/settings/HotkeySettings.svelte` |  |  |  |  | 1 |  |  |  |  |
| `components/settings/NotificationSettings.svelte` |  |  |  |  | 11 |  |  |  |  |
| `components/settings/OrderAuditSettings.svelte` |  |  |  |  | 7 |  | 7 |  |  |
| `components/settings/PaperTradingSettings.svelte` |  |  |  |  | 4 |  | 1 |  |  |
| `components/settings/ProviderCard.svelte` |  |  |  |  | 1 |  | 3 |  |  |
| `components/settings/RiskLimitsSettings.svelte` |  |  |  |  | 22 |  | 2 |  |  |
| `components/settings/SettingsContent.svelte` |  |  |  |  |  |  | 3 |  |  |
| `components/settings/SettingsSearch.svelte` |  |  |  |  |  | 1 |  |  |  |
| `components/settings/TabBar.svelte` |  |  |  |  |  |  | 3 |  |  |
| `components/settings/tabs/AiTab.svelte` |  |  |  |  | 1 |  | 14 |  |  |
| `components/settings/tabs/ChartTab.svelte` |  |  |  |  | 9 |  |  |  |  |
| `components/settings/tabs/CloudTab.svelte` |  |  |  |  |  |  | 6 |  |  |
| `components/settings/tabs/ConnectionsTab.svelte` |  |  |  |  | 1 |  | 2 |  |  |
| `components/settings/tabs/IndicatorAlertAction.svelte` |  |  |  |  |  |  | 4 |  |  |
| `components/settings/tabs/IndicatorCard.svelte` |  |  |  | 1 |  |  | 1 |  |  |
| `components/settings/tabs/IndicatorSettings.svelte` |  |  |  |  |  |  | 2 |  |  |
| `components/settings/tabs/SystemTab.svelte` |  | 1 |  |  | 22 |  |  |  |  |
| `components/settings/tabs/TradingTab.svelte` |  |  |  |  | 16 |  | 2 |  |  |
| `components/settings/tabs/VisualsAppearance.svelte` |  |  |  |  | 4 |  | 2 |  |  |
| `components/settings/tabs/VisualsBackground.svelte` |  |  |  |  | 9 |  | 5 |  |  |
| `components/settings/tabs/VisualsDuck.svelte` |  |  |  |  | 1 |  |  |  |  |
| `components/settings/tabs/VisualsLayout.svelte` |  |  |  |  | 18 |  | 5 |  |  |
| `components/shared/AccountSummary.svelte` |  |  |  |  | 3 |  |  |  |  |
| `components/shared/AccountTooltip.svelte` |  |  |  |  | 8 | 1 |  |  |  |
| `components/shared/ActiveAccountChip.svelte` |  |  |  |  |  |  | 5 |  |  |
| `components/shared/AddToPositionInput.svelte` |  |  |  |  | 3 |  |  |  |  |
| `components/shared/AddToPositionModal.svelte` |  |  |  |  | 2 |  |  |  |  |
| `components/shared/AdjustMarginModal.svelte` |  |  |  |  | 7 |  |  |  |  |
| `components/shared/AmbientTopline.svelte` |  |  |  |  |  |  | 1 |  | 1 |
| `components/shared/AutoBackupRestoreModal.svelte` |  | 1 |  |  |  |  |  |  |  |
| `components/shared/BackgroundAnimations.svelte` |  |  |  |  |  |  | 6 |  |  |
| `components/shared/BackgroundRenderer.svelte` |  |  |  |  |  |  |  |  | 1 |
| `components/shared/BotsList.svelte` |  |  |  |  | 20 |  |  |  |  |
| `components/shared/CalculationDashboard.svelte` |  |  |  |  |  |  | 22 | 3 |  |
| `components/shared/CandlestickChart.svelte` |  |  | 4 |  |  |  |  |  |  |
| `components/shared/CandlestickPatternsView.svelte` |  |  |  |  | 2 |  | 3 |  |  |
| `components/shared/ChartPatternChart.svelte` |  |  |  |  | 1 |  | 1 |  |  |
| `components/shared/ChartPatternsView.svelte` |  |  |  |  | 2 |  | 3 |  |  |
| `components/shared/ClosePositionModal.svelte` |  |  |  |  | 2 |  |  |  |  |
| `components/shared/ConfirmActionModal.svelte` |  |  |  |  | 2 |  |  |  |  |
| `components/shared/ConnectionStatus.svelte` |  |  |  |  |  | 1 |  |  |  |
| `components/shared/ContentRenderer.svelte` |  |  |  |  |  |  | 1 |  |  |
| `components/shared/DepthBar.svelte` |  |  |  |  | 1 |  |  |  |  |
| `components/shared/DisclaimerModal.svelte` |  |  |  |  | 2 |  |  |  |  |
| `components/shared/FlashCard.svelte` |  | 1 |  |  | 1 | 2 |  |  |  |
| `components/shared/FloatingIframeButton.svelte` |  |  |  |  | 2 |  |  |  |  |
| `components/shared/FundingRatePopover.svelte` |  |  |  |  | 6 |  | 3 |  | 1 |
| `components/shared/IndicatorLessonChart.svelte` |  |  | 23 | 10 | 1 |  |  |  |  |
| `components/shared/IndicatorLessonsView.svelte` |  |  |  |  | 3 |  | 2 |  |  |
| `components/shared/IndicatorPaneHeader.svelte` |  |  | 1 |  |  |  | 5 |  | 1 |
| `components/shared/InfoTip.svelte` |  |  |  |  |  |  | 4 |  |  |
| `components/shared/JournalContent.svelte` |  | 1 | 5 |  | 4 | 2 | 10 |  |  |
| `components/shared/JournalEntryTags.svelte` |  |  |  |  | 3 | 1 | 1 |  |  |
| `components/shared/LeftControlPanel.svelte` |  |  |  |  | 2 | 2 | 10 |  |  |
| `components/shared/LeverageModal.svelte` |  |  |  |  | 4 |  | 3 |  |  |
| `components/shared/LiveExplanation.svelte` |  |  |  |  | 1 |  |  |  |  |
| `components/shared/MarginModeModal.svelte` |  |  |  |  | 2 |  | 11 |  |  |
| `components/shared/MarketDashboardModal.svelte` |  |  |  |  | 34 | 1 |  |  |  |
| `components/shared/MarketOverview.svelte` |  |  |  |  | 5 | 2 |  |  | 1 |
| `components/shared/MarketStructureView.svelte` |  |  |  |  | 4 |  |  |  |  |
| `components/shared/NewsSentimentPanel.svelte` |  |  |  |  | 7 | 1 | 2 |  |  |
| `components/shared/OfflineBanner.svelte` |  |  |  | 1 |  |  |  |  |  |
| `components/shared/OnboardingSpotlight.svelte` |  |  |  |  |  | 1 | 1 |  |  |
| `components/shared/OpenOrdersList.svelte` |  |  |  |  | 10 | 1 |  |  |  |
| `components/shared/OrderDetailsTooltip.svelte` |  |  |  |  | 4 |  |  |  |  |
| `components/shared/OrderHistoryList.svelte` |  |  |  |  | 15 |  |  |  |  |
| `components/shared/PartialCloseInput.svelte` |  |  |  |  | 4 |  |  |  |  |
| `components/shared/PerformanceMonitor.svelte` |  |  |  | 1 |  |  | 16 |  |  |
| `components/shared/PositionHistoryList.svelte` |  |  |  |  | 4 |  |  |  |  |
| `components/shared/PositionsList.svelte` |  |  |  |  | 30 | 1 |  |  |  |
| `components/shared/PositionsSidebar.svelte` |  |  |  |  | 2 | 1 |  |  |  |
| `components/shared/PowerToggle.svelte` |  |  | 4 | 17 |  |  | 4 |  |  |
| `components/shared/RangeSlider.svelte` |  |  |  |  | 1 |  | 8 |  |  |
| `components/shared/RowConfirm.svelte` |  |  |  |  |  |  | 1 |  |  |
| `components/shared/RowMenu.svelte` |  |  |  |  |  |  | 1 |  |  |
| `components/shared/SelectDropdown.svelte` |  |  |  |  |  | 1 | 2 |  |  |
| `components/shared/TakeProfitRow.svelte` |  |  |  |  | 1 |  |  |  |  |
| `components/shared/TechnicalsPanel.svelte` |  |  |  |  | 13 |  | 2 |  |  |
| `components/shared/ThreeBackground.svelte` |  |  | 5 |  |  |  |  |  |  |
| `components/shared/TimeframeDropdown.svelte` |  |  |  |  | 1 | 1 |  |  |  |
| `components/shared/TimeframeSelector.svelte` |  |  |  |  | 2 | 1 |  |  |  |
| `components/shared/ToastContainer.svelte` |  |  |  |  |  |  | 7 |  |  |
| `components/shared/ToastItem.svelte` |  |  | 13 | 1 |  |  | 4 |  |  |
| `components/shared/Toggle.svelte` |  |  |  |  | 4 |  |  |  |  |
| `components/shared/Tooltip.svelte` |  |  |  | 1 |  |  | 4 |  | 1 |
| `components/shared/TpSlCreateModal.svelte` |  |  |  |  | 4 |  |  |  |  |
| `components/shared/TpSlEditModal.svelte` |  |  |  |  | 1 |  |  |  |  |
| `components/shared/TpSlList.svelte` |  |  |  |  | 7 |  |  |  |  |
| `components/shared/TpSlPriceInput.svelte` |  |  |  |  | 6 |  |  |  |  |
| `components/shared/VisualBar.svelte` |  |  |  | 1 |  |  | 16 | 1 | 2 |
| `components/shared/backgrounds/TradeFlowBackground.svelte` |  |  | 10 |  |  |  |  |  | 1 |
| `components/shared/backgrounds/engines/StarDustEngine.ts` |  |  | 1 |  |  |  |  |  |  |
| `components/shared/backgrounds/tradeFlow.worker.ts` |  |  | 1 |  |  |  |  |  |  |
| `components/shared/charts/BarChart.svelte` |  |  |  |  | 3 | 1 |  |  |  |
| `components/shared/charts/BubbleChart.svelte` |  |  | 5 | 2 | 3 | 1 |  |  |  |
| `components/shared/charts/CalendarHeatmap.svelte` |  |  | 9 | 2 | 2 |  | 3 |  | 3 |
| `components/shared/charts/DoughnutChart.svelte` |  |  |  |  | 3 | 1 |  |  |  |
| `components/shared/charts/LineChart.svelte` |  |  |  |  | 3 | 1 |  |  |  |
| `components/shared/charts/RadarChart.svelte` |  |  | 3 | 3 | 3 | 1 |  |  |  |
| `components/shared/charts/ScatterChart.svelte` |  |  | 5 | 10 | 3 | 1 |  |  |  |
| `components/shared/journal/JournalBotCards.svelte` |  |  |  |  |  |  | 19 |  |  |
| `components/shared/journal/JournalBulkTimeframeBar.svelte` |  |  |  |  | 1 |  |  |  |  |
| `components/shared/journal/JournalCharts.svelte` |  |  | 3 |  | 19 |  |  |  |  |
| `components/shared/journal/JournalDeepDive.svelte` |  | 3 |  |  | 8 | 2 |  |  |  |
| `components/shared/journal/JournalFilters.svelte` |  |  |  | 1 | 2 |  | 35 |  | 1 |
| `components/shared/journal/JournalStatistics.svelte` |  |  |  |  |  |  | 8 |  |  |
| `components/shared/journal/JournalTable.svelte` |  | 7 |  | 1 | 24 | 2 | 8 |  | 3 |
| `components/shared/journal/TradeDetailDrawer.svelte` |  | 5 |  |  | 17 | 3 |  |  |  |
| `components/shared/windows/AssistantView.svelte` |  | 2 | 4 | 5 | 5 | 1 | 53 | 1 | 1 |
| `components/shared/windows/CandleChartView.svelte` |  |  | 18 | 9 | 8 | 8 | 1 |  | 1 |
| `components/shared/windows/IframeView.svelte` |  |  |  |  | 2 |  | 2 |  |  |
| `components/shared/windows/ModalFrameContent.svelte` |  |  |  |  |  |  | 1 |  |  |
| `components/shared/windows/SymbolPickerView.svelte` |  |  |  | 3 | 3 |  | 7 |  |  |
| `components/shared/windows/UnverifiedPriceWarning.svelte` |  |  |  |  |  |  | 7 |  |  |
| `components/shared/windows/WindowContainer.svelte` |  |  |  | 1 |  |  | 2 |  |  |
| `components/shared/windows/WindowFrame.svelte` |  |  | 1 | 4 |  |  | 62 | 1 | 3 |
| `components/shared/windows/WindowSwitcher.svelte` |  |  |  |  |  |  | 9 |  |  |
| `lib/chart/indicatorLayer.ts` |  |  | 41 |  |  |  |  |  |  |
| `lib/chartSetup.ts` | 2 |  | 3 |  |  |  |  |  |  |
| `lib/themeBackgrounds.ts` |  |  | 29 |  |  |  |  |  |  |
| `lib/themeColors.ts` |  |  | 6 |  |  |  |  |  |  |
| `routes/+layout.svelte` |  |  | 11 |  |  |  | 6 |  | 1 |
| `routes/+page.svelte` |  |  |  |  | 1 | 4 | 2 |  |  |
| `routes/[[lang]]/(seo)/+layout.svelte` |  |  |  |  |  | 1 |  |  |  |
| `services/candlestickPatterns.ts` |  |  | 22 | 117 |  |  |  |  |  |
| `services/chart/priceLineManager.ts` |  |  | 6 |  |  |  |  |  |  |
| `services/chartPatterns.helpers.ts` |  |  | 14 |  |  |  |  |  |  |
| `services/logger.ts` |  |  | 10 |  |  |  | 1 |  |  |
| `stores/fireStore.svelte.ts` |  |  | 1 |  |  |  |  |  |  |
| `stores/settings/settingsTypes.ts` |  |  | 3 |  |  |  |  |  |  |
| `utils/colors.ts` |  |  | 1 | 2 |  |  |  |  |  |
