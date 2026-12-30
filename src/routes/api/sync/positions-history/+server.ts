/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { z } from "zod";
import { checkClientToken } from "../../../../lib/server/clientToken";
import { sanitizeErrorMessage } from "../../../../types/apiSchemas";
import { readExchangeJson } from "../../../../utils/server/exchangeResponse";
import { safeJsonParse } from "../../../../utils/safeJson";
import { logger } from "#lib/server/logger.js";
import { redactString } from "../../../../utils/redact";
import { fetchWithTimeout, upstreamErrorStatus } from "../../../../utils/server/fetchWithTimeout";
import {
  bitunixCallHeaders,
  checkPresignedRequest,
  type PresignedEnvelope,
} from "../../../../utils/server/presignedEnvelope";
import { canonicalQueryString } from "../../../../utils/exchange/restSigningPlan";
import { buildPositionsHistoryQueryParams } from "../../../../utils/exchange/venueQueries";

const CACHY_PATH = "/api/sync/positions-history";
const BITUNIX_BASE_URL = "https://fapi.bitunix.com";
const BITUNIX_PATH = "/api/v1/futures/position/get_history_positions";

const RequestSchema = z.object({
  limit: z.number().optional(),
  skip: z.number().int().min(0).optional(),
  positionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
});

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const authError = checkClientToken(request, getClientAddress());
  if (authError) return authError;

  let body: unknown;
  try {
    body = safeJsonParse(await request.text());
  } catch {
    return json({ error: "Invalid JSON" }, { status: 400 });
  }

  const result = RequestSchema.safeParse(body);
  if (!result.success) {
    return json(
      { error: "Invalid request data", details: result.error.format() },
      { status: 400 },
    );
  }

  const check = checkPresignedRequest(request, {
    cachyPath: CACHY_PATH,
    rebuilt: canonicalQueryString(buildPositionsHistoryQueryParams(result.data)),
  });
  if (!check.ok) {
    return json({ error: `Signature envelope rejected: ${check.code}` }, { status: 400 });
  }

  try {
    const positions = await fetchBitunixHistoryPositions(check.envelope);
    return json({ data: positions });
  } catch (e) {
    const rawMsg = e instanceof Error ? e.message : String(e);
    const safeMsg = sanitizeErrorMessage(redactString(rawMsg), 1000);

    logger.error(`[Sync] Error fetching history positions from Bitunix: ${safeMsg}`);

    // Return sanitized message
    return json(
      { error: safeMsg || "Failed to fetch history positions" },
      { status: upstreamErrorStatus(e) ?? 500 },
    );
  }
};

async function fetchBitunixHistoryPositions(
  envelope: PresignedEnvelope,
): Promise<unknown[]> {
  const { query } = envelope;
  const url = query
    ? `${BITUNIX_BASE_URL}${BITUNIX_PATH}?${query}`
    : `${BITUNIX_BASE_URL}${BITUNIX_PATH}`;

  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: bitunixCallHeaders(envelope),
  });

  if (!response.ok) {
    const text = await response.text();
    // Truncate text to avoid massive logs or leaking too much info
    const safeText = text.length > 200 ? text.substring(0, 200) + "..." : text;
    throw new Error(`Bitunix API error: ${response.status} ${safeText}`);
  }

  const data = await readExchangeJson(response);

  if (data.code !== 0 && data.code !== "0") {
    throw new Error(
      `Bitunix API error code: ${data.code} - ${data.msg || "Unknown error"}`,
    );
  }

  return data.data?.positionList || [];
}
