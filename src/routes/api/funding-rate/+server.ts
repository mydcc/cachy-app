/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import type { RequestHandler } from "@sveltejs/kit";
import { json } from "@sveltejs/kit";
import { cache } from "#lib/server/cache.js";
import { safeJsonParse } from "../../../utils/safeJson";
import { fetchWithTimeout, DEFAULT_UPSTREAM_TIMEOUT_MS } from "../../../utils/server/fetchWithTimeout";
import { marketDataErrorResponse } from "../../../utils/server/marketDataError";
import { sanitizeSymbol } from "../../../utils/server/symbolParam";

// Bitunix funding rate proxy:
// 1. If `symbol` is specified: proxies GET /api/v1/futures/market/get_funding_rate_history
// 2. If no `symbol`: proxies GET /api/v1/futures/market/funding_rate/batch (all pairs)
export const GET: RequestHandler = async ({ url, fetch }) => {
  const provider = url.searchParams.get("provider") || "bitunix";
  const rawSymbol = url.searchParams.get("symbol");
  // Sanitised before it reaches either sink — the upstream URL and the cache
  // key. The key used to carry the raw string, so `BTCUSDT&x=1` addressed an
  // entry no other caller could produce (BUG-0723).
  const symbol = rawSymbol === null ? null : sanitizeSymbol(rawSymbol);
  // Parsed and clamped once, before the cache key. The key used to carry the
  // raw `limit`, so `30`, `abc` and `30.9` were three entries for the same
  // upstream response (BUG-0723).
  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = parseInt(rawLimit ?? "", 10);
  const limit = isNaN(parsedLimit) ? 30 : Math.min(Math.max(parsedLimit, 1), 200);

  // FEAT-0904: pages the history backwards; digits only, it reaches the
  // upstream URL and the cache key. Moved to the next full hour: the venue
  // leaves out the settlement at `endTime` itself, and nearby reads share an
  // entry. The caller drops rows newer than it asked for.
  const rawEndTime = url.searchParams.get("endTime");
  const validEndTime = rawEndTime !== null && /^\d{1,15}$/.test(rawEndTime);
  if (rawEndTime !== null && !validEndTime) {
    return json({ message: "Invalid 'endTime' parameter" }, { status: 400 });
  }
  const endTime = validEndTime ? (Math.floor(Number(rawEndTime) / 3_600_000) + 1) * 3_600_000 : null;

  if (provider !== "bitunix") {
    return json({ message: "Unsupported provider" }, { status: 400 });
  }

  if (rawSymbol !== null && symbol === "") {
    return json({ message: "Invalid 'symbol' parameter" }, { status: 400 });
  }

  const cacheKey = symbol
    ? `funding-rate-history:${provider}:${symbol}:${limit}:${endTime ?? ""}`
    : `funding-rate:${provider}`;

  try {
    const data = await cache.getOrFetch(
      cacheKey,
      async () => {
        let apiUrl = "https://fapi.bitunix.com/api/v1/futures/market/funding_rate/batch";
        if (symbol) {
          apiUrl = `https://fapi.bitunix.com/api/v1/futures/market/get_funding_rate_history?symbol=${encodeURIComponent(symbol)}&limit=${limit}${endTime === null ? "" : `&endTime=${endTime}`}`;
        }
        const response = await fetchWithTimeout(apiUrl, {}, DEFAULT_UPSTREAM_TIMEOUT_MS, fetch);

        if (!response.ok) {
          const errorText = await response.text();
          throw { status: response.status, message: errorText };
        }

        const text = await response.text();
        return safeJsonParse(text);
      },
      30000,
    );

    return json(data);
  } catch (error: unknown) {
    return marketDataErrorResponse(error, "funding-rate");
  }
};
