// @vitest-environment happy-dom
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$app/env", () => ({
  browser: true,
}));

import {
  registerStorageErrorHandler,
  safeLocalStorage,
} from "./storageWrapper";

describe("safeLocalStorage", () => {
  beforeEach(() => {
    localStorage.clear();
    registerStorageErrorHandler(null);
  });

  afterEach(() => {
    registerStorageErrorHandler(null);
    vi.restoreAllMocks();
  });

  it("reads, writes, and removes items in localStorage", () => {
    expect(safeLocalStorage.setItem("k", "v")).toBe(true);
    expect(safeLocalStorage.getItem("k")).toBe("v");
    expect(safeLocalStorage.removeItem("k")).toBe(true);
    expect(safeLocalStorage.getItem("k")).toBeNull();
  });

  it("invokes the registered storage error handler on QuotaExceededError when showError is true", () => {
    const onError = vi.fn();
    registerStorageErrorHandler(onError);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });

    const ok = safeLocalStorage.setItem("big", "payload", { showError: true });

    expect(ok).toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("Speicher voll"));
  });

  it("does not invoke the error handler on QuotaExceededError when showError is false", () => {
    const onError = vi.fn();
    registerStorageErrorHandler(onError);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });

    const ok = safeLocalStorage.setItem("big", "payload");

    expect(ok).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it("returns false without invoking the error handler on non-quota errors even when showError is true", () => {
    const onError = vi.fn();
    registerStorageErrorHandler(onError);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    const ok = safeLocalStorage.setItem("big", "payload", { showError: true });

    expect(ok).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it("returns false without throwing on QuotaExceededError when no error handler is registered", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });

    const ok = safeLocalStorage.setItem("big", "payload", { showError: true });

    expect(ok).toBe(false);
  });
});
