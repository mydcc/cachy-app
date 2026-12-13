---
id: BUG-0951
title: Journal CSV export truncates on # characters, drops key trade fields, and import fails silently on errors (Wave 3)
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: []
---

# BUG-0951 — Journal CSV export truncates on # characters, drops key trade fields, and import fails silently on errors (Wave 3)

## Symptom

1. Exporting a journal containing `#` characters (e.g. in `#tags` or notes) via `app.exportToCSV()` can produce a truncated CSV file.
2. Exported CSVs lose precision on sub-cent prices and drop several fields (`positionSize`, `atrValue`, `entryFee`, `exitFee`, `exitDate`, `isPaper`, `origin`, `botId`, `strategyHash`, `accountId`), so a round-trip export → import alters or loses trade data.
3. Importing an invalid or oversized CSV (or re-importing the same file after fixing it) gives no error message to the user and silently drops invalid rows.

## Evidence

**Derived** from inspecting `src/services/app.ts`, `src/services/csvService.ts`, and `src/components/shared/JournalContent.svelte`:

1. **`encodeURI` on `data:text/csv` URI (`src/services/app.ts:431`, `src/services/csvService.ts:181`):**
   - `exportToCSV` sets `link.href = encodeURI(csv)` where `csv` starts with `"data:text/csv;charset=utf-8,"`. `encodeURI` does **not** encode `#`, `&`, or `?`, so the first `#` in any note or tag is interpreted as a URL fragment and truncates the downloaded file. Large journals also hit `data:` URL length limits.
2. **Incomplete round-trip schema & precision loss (`src/services/csvService.ts:79-178`):**
   - Missing columns: `positionSize`, `atrValue`, `entryFee`, `exitFee`, `exitDate`, `isPaper`, `origin`, `botId`, `strategyHash`, `accountId`, `provider`.
   - `entryPrice`, `exitPrice`, `stopLossPrice`, `mae`, `mfe` are formatted with `.toFixed(4)` (zeroing out tokens priced below `0.0001`), and `accountSize`, `totalNetProfit`, `totalFees`, `efficiency` with `.toFixed(2)`.
   - `symbol`, `tradeId`, `orderId` are not quoted in `generateCSV`, and `escapeCSVValue` runs before quote-doubling on `notes`.
3. **Silent import failures & input handling (`src/services/app.ts:436-461`, `src/services/csvService.ts:231-492`, `src/components/shared/JournalContent.svelte:640-647`):**
   - `app.importFromCSV` calls `csvService.parseCSVContent(...)` inside `reader.onload` without `try/catch` or `reader.onerror`, so `csvTooManyLines`, `csvEmpty`, and `csvMissingColumns` errors are swallowed with no toast/error modal.
   - Invalid rows return `null` (`csvService.ts:486`) with only `console.warn` — the user is never told how many rows were skipped.
   - `handleImportCsv` in `JournalContent.svelte:640-647` never resets `(event.target as HTMLInputElement).value = ""`, preventing re-selection of the same file.
   - `cleanCSVValue` (`csvService.ts:220`) strips any leading `'` unconditionally, corrupting legitimate text starting with an apostrophe.
   - `stopLossPrice` is in `requiredKeys` (`csvService.ts:321`) even though synced exchange trades frequently have no stop loss (`0` / empty), and `entryDate` (`csvService.ts:477`) calls `new Date(...).toISOString()` without checking `isNaN`, throwing `RangeError` and dropping the row.

## Cause

`csvService.ts` and `app.ts` were built around an early manual-trade CSV schema using `data:` URIs and fixed-decimal formatting without full round-trip tests or error surfacing.

## Fix

1. **Export via `Blob` + `URL.createObjectURL`:** Replace `data:text/csv` + `encodeURI` in `app.ts` / `csvService.ts` with `new Blob([csvContent], { type: "text/csv;charset=utf-8;" })` (with UTF-8 BOM or clean UTF-8) and `URL.revokeObjectURL`.
2. **Full-fidelity CSV schema & RFC-4180 quoting:**
   - Preserve full `Decimal` string precision (no `.toFixed(2)`/`.toFixed(4)` truncation on prices/PnL/amounts).
   - Properly quote all string fields containing `,`, `"`, `\n`, `\r` and only strip the CSV-injection `'` prefix when followed by `[=+\-@]`.
   - Add missing round-trip columns (`positionSize`, `atrValue`, `entryFee`, `exitFee`, `exitDate`, `isPaper`, `origin`, `botId`, `strategyHash`, `accountId`, `provider`) while remaining backwards-compatible with older CSVs.
3. **Robust import with clear user feedback:**
   - Wrap `parseCSVContent` in `try/catch` and handle `reader.onerror` in `app.importFromCSV`, surfacing errors via `uiState.showError(...)` / toast.
   - Return `{ entries, skippedCount, errors }` (or similar) so the import confirmation/toast reports both imported and skipped rows.
   - Reset the file input value after handling `onchange` in `JournalContent.svelte`.
   - Guard `entryDate` parsing against invalid dates and allow missing/empty `Stop Loss` on synced trades.

## Acceptance criteria

- [ ] Round-trip test (export → import) preserves `#` tags, multiline/quoted notes, sub-cent `Decimal` prices, `positionSize`, `atrValue`, `entryFee`/`exitFee`, `exitDate`, `isPaper`, and bot/account attribution
- [ ] `exportToCSV` uses `Blob` instead of `data:` + `encodeURI` and does not truncate on `#`
- [ ] `importFromCSV` surfaces parse errors and skipped-row counts to the user and resets the file input
- [ ] Backwards-compatible with existing German/English CSV exports

## Out of scope

- Tab I UI/UX layout & native control replacement (`FEAT-0948`)
- KPI / table / `0.0R` calculation fixes (`BUG-0949`)
- JSON backup/restore in `SystemTab.svelte`

## Links

- `src/services/app.ts`
- `src/services/csvService.ts`
- `src/components/shared/JournalContent.svelte`
