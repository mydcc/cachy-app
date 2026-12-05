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

import { describe, it, expect } from "vitest";
import {
  buildPendingOrdersQueryParams,
  buildPositionsHistoryQueryParams,
  buildSyncOrdersQueryParams,
  buildSyncQueryParams,
} from "./venueQueries";

describe("buildPositionsHistoryQueryParams", () => {
  it("defaults to 50 when no limit is given", () => {
    expect(buildPositionsHistoryQueryParams({})).toEqual({ limit: "50" });
  });

  it("passes through a venue-valid page size unchanged", () => {
    expect(buildPositionsHistoryQueryParams({ limit: 10 })).toEqual({ limit: "10" });
  });

  it("clamps to the venue ceiling of 100", () => {
    // The venue documents Maximum: 100 — an out-of-spec page size is either
    // rejected (loud sync failure) or silently capped (quiet journal gap),
    // so the shared builder holds both sides to the ceiling instead.
    expect(buildPositionsHistoryQueryParams({ limit: 500 })).toEqual({ limit: "100" });
  });

  it("clamps a non-positive limit up to 1", () => {
    expect(buildPositionsHistoryQueryParams({ limit: 0 })).toEqual({ limit: "1" });
  });

  it("falls back to the default on NaN", () => {
    expect(buildPositionsHistoryQueryParams({ limit: NaN })).toEqual({ limit: "50" });
  });

  it("agrees with buildSyncQueryParams on the shared ceiling", () => {
    expect(buildSyncQueryParams({ limit: 500 }).limit).toBe("100");
  });
});

describe("buildSyncQueryParams — the trades of one position or order (FEAT-0879)", () => {
  it("filters by the position or the order the venue names", () => {
    expect(buildSyncQueryParams({ positionId: "1234567890123456789", limit: 100 })).toEqual({
      limit: "100",
      positionId: "1234567890123456789",
    });
    expect(buildSyncQueryParams({ orderId: "987" })).toEqual({ limit: "50", orderId: "987" });
  });

  it("pages by the documented skip, leaving the first page's out (N11)", () => {
    expect(buildSyncQueryParams({ positionId: "1", limit: 100, skip: 200 })).toEqual({
      limit: "100",
      positionId: "1",
      skip: "200",
    });
    expect(buildSyncQueryParams({ positionId: "1", limit: 100, skip: 0 })).toEqual({ limit: "100", positionId: "1" });
  });

  it("leaves an empty id out rather than filtering by nothing", () => {
    expect(buildSyncQueryParams({ positionId: "", orderId: "" })).toEqual({ limit: "50" });
  });
});

describe("buildSyncOrdersQueryParams", () => {
  it("defaults to 100 when no limit is given", () => {
    expect(buildSyncOrdersQueryParams({})).toEqual({ limit: "100" });
  });

  it("clamps to the venue ceiling of 100", () => {
    // Same ceiling as the sibling builders (`docs/bitunix-api/07_trade.md`:
    // Maximum 100); the real caller already sends 100, so the clamp only
    // guards out-of-range values the route schema lets through.
    expect(buildSyncOrdersQueryParams({ limit: 500 })).toEqual({ limit: "100" });
  });

  it("clamps a non-positive limit up to 1", () => {
    expect(buildSyncOrdersQueryParams({ limit: 0 })).toEqual({ limit: "1" });
  });

  it("falls back to the default on NaN and keeps endTime", () => {
    expect(buildSyncOrdersQueryParams({ limit: NaN, endTime: 123 })).toEqual({
      limit: "100",
      endTime: "123",
    });
  });
});

// FEAT-0879: Bitunix lists 10 pending orders unless asked for more (limit up
// to 100, then `skip`; docs/bitunix-api/07_trade.md, Get Pending Orders). A
// live grid with more than ten resting orders read only ten after a reload
// and would have laid the others a second time.
describe("buildPendingOrdersQueryParams", () => {
  it("asks Bitunix for a full page of 100, from the start", () => {
    expect(buildPendingOrdersQueryParams("bitunix")).toEqual({ limit: "100", skip: "0" });
  });

  it("asks Bitunix for the page after the ones already read", () => {
    expect(buildPendingOrdersQueryParams("bitunix", { skip: 200 })).toEqual({
      limit: "100",
      skip: "200",
    });
  });

  it("leaves Bitget's read as it was", () => {
    expect(buildPendingOrdersQueryParams("bitget", { skip: 200 })).toEqual({
      category: "USDT-FUTURES",
    });
  });
});
