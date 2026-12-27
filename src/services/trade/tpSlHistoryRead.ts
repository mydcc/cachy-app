/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/** Rows per page; the venue's documented maximum. */
export const HISTORY_PAGE = 100;
/** Pages read before a longer history is reported as incomplete. */
export const HISTORY_MAX_PAGES = 5;

export type HistoryPageReader = (params: Record<string, string>) => Promise<Record<string, unknown>>;

export interface TpSlHistoryRead {
    rows: unknown[];
    /** False when rows the venue counts are not among `rows`. */
    complete: boolean;
    /** Set when not one page could be read; the venue's own wording when it gave one. */
    error?: string;
}

const readTotal = (value: unknown): number | undefined => {
    const total = typeof value === "string" && value.trim() !== "" ? Number(value) : value; // audit: safe — a row count
    return typeof total === "number" && Number.isInteger(total) && total >= 0 ? total : undefined;
};

/**
 * One symbol's ended TP/SL plans (BUG-1017). The venue answers
 * `{ total, orderList }`, ten rows a page unless asked for more. An answer
 * without the list is a failed read, never "no plans".
 */
export async function readTpSlHistory(
    symbol: string | undefined,
    readPage: HistoryPageReader,
): Promise<TpSlHistoryRead> {
    const rows: unknown[] = [];
    for (let page = 0; page < HISTORY_MAX_PAGES; page++) {
        const data = await readPage({
            ...(symbol ? { symbol } : {}),
            limit: String(HISTORY_PAGE),
            ...(rows.length > 0 ? { skip: String(rows.length) } : {}),
        });
        const list = data.error ? undefined : data.orderList;
        if (!Array.isArray(list)) {
            if (page > 0) return { rows, complete: false };
            return { rows, complete: false, error: String(data.error || "no order list in the answer") };
        }
        rows.push(...list);
        const total = readTotal(data.total);
        if (total === undefined) return { rows, complete: false };
        if (rows.length >= total) return { rows, complete: true };
        if (list.length === 0) break;
    }
    return { rows, complete: false };
}
