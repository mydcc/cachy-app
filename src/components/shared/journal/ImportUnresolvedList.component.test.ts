// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";

const { confirmed, toast } = vi.hoisted(() => ({ confirmed: vi.fn(async () => true), toast: vi.fn() }));
vi.mock("../../../stores/ui.svelte", () => ({ uiState: { showToast: toast } }));

vi.mock("$app/env", () => ({ browser: true }));
vi.mock("../../../stores/modal.svelte", () => ({ modalState: { show: confirmed } }));
vi.mock("../../../locales/i18n", () => ({
  _: {
    subscribe: (fn: (val: (key: string, opts?: unknown) => string) => void) => {
      fn((key: string, opts?: unknown) => (opts ? `${key}:${JSON.stringify(opts)}` : key));
      return () => {};
    },
  },
}));

import ImportUnresolvedList from "./ImportUnresolvedList.svelte";
import { importUnresolved, type UnresolvedRow } from "../../../stores/importUnresolved.svelte";

const row = (key: string, over: Partial<UnresolvedRow> = {}): UnresolvedRow => ({
  key, row: 2, id: key, symbol: "BTCUSDT", status: "Lost", amount: "-80", paper: false, open: false, column: "Status", ...over,
});

describe("ImportUnresolvedList", () => {
  let host: HTMLDivElement;
  let component: ReturnType<typeof mount>;
  const all = (testid: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)];
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  };

  beforeEach(() => {
    localStorage.clear();
    confirmed.mockResolvedValue(true);
    host = document.body.appendChild(document.createElement("div"));
  });

  afterEach(() => {
    unmount(component);
    host.remove();
  });

  const render = () => {
    component = mount(ImportUnresolvedList, { target: host });
    flushSync();
  };

  it("shows nothing without rows", () => {
    render();
    expect(host.textContent?.trim()).toBe("");
  });

  it("marks the rows that hold today's limit and discards one", async () => {
    importUnresolved.add([row("a"), row("b", { open: true, status: "Open" })]);
    render();
    expect(all("unresolved-row")).toHaveLength(2);
    expect(all("unresolved-blocks")).toHaveLength(1);

    all("unresolved-discard")[0].click();
    await settle();
    expect(all("unresolved-row")).toHaveLength(1);
    expect(all("unresolved-blocks")).toHaveLength(0);
  });

  it("keeps the rows when the trader does not confirm", async () => {
    confirmed.mockResolvedValue(false);
    importUnresolved.add([row("a")]);
    render();
    all("unresolved-discard-all")[0].click();
    await settle();
    expect(importUnresolved.list.rows).toHaveLength(1);
  });

  it("offers only discard-all when the stored rows are damaged", () => {
    localStorage.setItem("cachy_import_unresolved_v1", JSON.stringify([row("a"), { key: "x" }]));
    render();
    expect(all("unresolved-row")).toHaveLength(1);
    expect(all("unresolved-discard")).toHaveLength(0);
    expect(all("unresolved-discard-all")).toHaveLength(1);
  });

  it("says when a discard could not be stored", async () => {
    importUnresolved.add([row("a")]);
    render();
    const remove = vi.spyOn(localStorage, "removeItem").mockImplementation(() => {
      throw new Error("denied");
    });
    all("unresolved-discard-all")[0].click();
    await settle();
    remove.mockRestore();
    expect(toast).toHaveBeenCalledWith("journal.unresolvedImport.notStored", "error");
  });
});
