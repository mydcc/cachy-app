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
  gridRunFunding,
  needsFundingCheck,
  readGridFunding,
  needsFinalFunding,
  endGridFunding,
  sampleGridFunding,
} from "./gridRunFunding";

const long = (positionId: string, funding?: string) => ({ positionId, side: "long" as const, funding });

describe("gridRunFunding (FEAT-0904)", () => {
  it("keeps a closed position's last figure and marks the total incomplete", () => {
    const first = sampleGridFunding({}, [long("p1", "-8")]);
    first.p1.verified = "-8";
    const flat = sampleGridFunding(first, []);
    const reopened = sampleGridFunding(flat, [long("p2", "0")]);

    const got = gridRunFunding(reopened, "running");
    expect(got?.total?.toString()).toBe("-8");
    expect(got?.incomplete).toBe(true);
  });

  it("never reads an unread figure as zero", () => {
    expect(gridRunFunding(sampleGridFunding({}, [long("p1")]), "running")?.total).toBeNull();
  });

  it("keeps the last figure when a read comes without one", () => {
    const first = sampleGridFunding({}, [long("p1", "-1")]);
    expect(sampleGridFunding(first, [long("p1")]).p1.amount).toBe("-1");
  });

  it("shows no total until the trades were checked at the current figure", () => {
    const first = sampleGridFunding({}, [long("p1", "-1")]);
    expect(needsFundingCheck(first.p1)).toBe(true);
    expect(gridRunFunding(first, "running")?.total).toBeNull();

    first.p1.verified = "-1";
    expect(gridRunFunding(first, "running")).toMatchObject({ incomplete: false });
    expect(gridRunFunding(first, "running")?.total?.toString()).toBe("-1");
    expect(gridRunFunding(sampleGridFunding(first, [long("p1", "-2")]), "running")?.total).toBeNull();
  });

  it("shows no total for a shared position", () => {
    const map = { p1: { side: "long" as const, amount: "-1", verified: "-1", shared: true } };
    expect(gridRunFunding(map, "running")?.total).toBeNull();
  });

  it("marks an ended run's total incomplete and shows nothing without positions", () => {
    const map = { p1: { side: "long" as const, amount: "0" } };
    expect(gridRunFunding(map, "ended")?.incomplete).toBe(true);
    expect(gridRunFunding({}, "running")).toBeNull();
    expect(gridRunFunding(undefined, "running")).toBeNull();
  });

  it("survives a reload; a damaged amount is unread", () => {
    const map = { p1: { side: "short" as const, amount: "-1", verified: "-1", closed: true } };
    expect(readGridFunding(JSON.parse(JSON.stringify(map)))).toEqual(map);
    expect(readGridFunding({ p1: { amount: "x" } })?.p1.amount).toBeNull();
    expect(readGridFunding({})).toEqual({});
    expect(readGridFunding(undefined)).toBeUndefined();
  });
});

describe("a closed position's final figure (FEAT-0904)", () => {
  const closed = { side: "long" as const, amount: "-1", verified: "-1", closed: true };

  it("is wanted until it was read", () => {
    expect(needsFinalFunding(closed)).toBe(true);
    expect(needsFinalFunding({ ...closed, final: true })).toBe(false);
    expect(needsFinalFunding({ side: "long", amount: "-1" })).toBe(false);
    // A shared position's figure is not the grid's, however final.
    expect(needsFinalFunding({ ...closed, shared: true })).toBe(false);
  });

  it("does not call a shared closed position incomplete", () => {
    expect(gridRunFunding({ p1: { ...closed, shared: true } }, "running")?.incomplete).toBe(false);
  });

  it("completes the total, unless the row is frozen", () => {
    const map = { p1: { ...closed, final: true } };
    expect(gridRunFunding(map, "running")?.incomplete).toBe(false);
    expect(gridRunFunding(map, "ended")?.incomplete).toBe(false);
    expect(gridRunFunding(map, "frozen")?.incomplete).toBe(true);
  });

  it("keeps a final or shared entry of an ended run as it is", () => {
    const map = {
      done: { ...closed, final: true },
      mixed: { ...closed, shared: true },
    };
    const both = new Set(["done", "mixed"]);
    expect(endGridFunding(map, both, both)).toEqual(map);
  });

  it("calls a final figure incomplete until its trades were checked", () => {
    const map = { p1: { side: "long" as const, amount: "-1", closed: true, final: true } };
    expect(gridRunFunding(map, "ended")).toEqual({ total: null, incomplete: true });
    expect(gridRunFunding(map, "running")?.incomplete).toBe(true);
  });

  it("calls an ended run incomplete while a position it held has no final figure", () => {
    const map = { p1: { side: "long" as const, amount: "-1", verified: "-1" } };
    expect(gridRunFunding(map, "running")?.incomplete).toBe(false);
    expect(gridRunFunding(map, "ended")?.incomplete).toBe(true);
  });

  it("is kept over a reload and forgotten when the position shows up again", () => {
    const map = { p1: { ...closed, final: true } };
    expect(readGridFunding(JSON.parse(JSON.stringify(map)))).toEqual(map);
    const again = sampleGridFunding(map, [{ positionId: "p1", side: "long", funding: "-1" }]);
    expect(again.p1.final).toBeUndefined();
  });
});
