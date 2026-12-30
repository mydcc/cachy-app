// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import type { JournalEntry } from "../../../stores/types";

const { entries } = vi.hoisted(() => ({ entries: [] as JournalEntry[] }));

vi.mock("../../../stores/journal.svelte", () => ({
  journalState: {
    get entries() {
      return entries;
    },
  },
}));
vi.mock("../../../locales/i18n", () => ({
  _: {
    subscribe: (fn: (val: (key: string, opts?: unknown) => string) => void) => {
      fn((key: string, opts?: unknown) => (opts ? `${key}:${JSON.stringify(opts)}` : key));
      return () => {};
    },
  },
}));
// The window stack is not under test; render the dialog's content in place.
vi.mock("../ModalFrame.svelte", async () => ({
  default: (await import("../../../tests/helpers/InlineModalFrame.svelte")).default,
}));

import ImportReviewModal from "./ImportReviewModal.svelte";
import { importReview } from "../../../stores/importReview.svelte";
import { csvService } from "../../../services/csvService";
import { buildImportPlan, emptyChoices } from "../../../services/csvImportReview";

const options = { useUtcDateParsing: true };
const file = (...rows: string[]) =>
  ["ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg", ...rows].join("\n");
const row = (id: string, status: string) => `${id},2026-02-01,10:00:00,BTCUSDT,Long,${status},50000`;

describe("ImportReviewModal", () => {
  let host: HTMLDivElement;
  let component: ReturnType<typeof mount> | undefined;

  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"));
    entries.length = 0;
    localStorage.clear();
  });

  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    importReview.finish(null);
    host.remove();
  });

  const open = (text: string) => {
    const answer = importReview.ask(text, options);
    component = mount(ImportReviewModal, { target: host });
    flushSync();
    return answer;
  };
  const pick = (testid: string, value: string) => {
    const select = host.querySelector<HTMLSelectElement>(`[data-testid="${testid}"]`)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
  };
  const confirm = () => host.querySelector<HTMLButtonElement>('[data-testid="import-confirm"]')!;

  it("says when the button also releases held rows", () => {
    const text = file(row("1", "Won"), row("2", "WIN"));
    const parsed = csvService.parseCSVContentDetailed(text, options);
    entries.push(...parsed.entries);
    localStorage.setItem(
      "cachy_import_unresolved_v1",
      JSON.stringify([{ ...parsed.rows[0], column: "Status" }]),
    );
    open(text);
    expect(confirm().textContent).toContain("modals.import.keepAndReleaseRows");
  });

  it("returns the choices made for a stored trade and an unknown status", async () => {
    entries.push(...csvService.parseCSVContent(file(row("1", "Won")), options));
    const answer = open(file(row("1", "Lost"), row("2", "WIN")));

    expect(host.querySelector<HTMLSelectElement>('[data-testid="import-change-1"]')!.value).toBe("keep");
    expect(confirm().textContent).toContain("modals.import.keepRows");

    pick("import-change-1", "replace");
    pick("import-status-win", "Won");
    expect(confirm().disabled).toBe(false);
    expect(confirm().textContent).toContain('"shown":"2"');
    confirm().click();

    const choices = (await answer)!;
    expect(choices.changes.get("1")?.choice).toBe("replace");
    expect(choices.status.get("win")).toBe("Won");
  });

  it("offers each row of a shared ID", async () => {
    const answer = open(file(row("7", "Won"), row("7", "Lost")));
    expect(host.textContent).toContain('modals.import.unresolvedNote:{"values":{"count":2,"shown":"2"}}');
    pick("import-conflict-7", "3");
    confirm().click();
    expect((await answer)!.conflicts.get("7")).toBe(3);
  });

  it("answers null on cancel and when it goes away unanswered", async () => {
    const cancelled = open(file(row("1", "Won")));
    host.querySelector<HTMLButtonElement>('[data-testid="import-cancel"]')!.click();
    expect(await cancelled).toBeNull();
    unmount(component!);

    const abandoned = open(file(row("1", "Won")));
    unmount(component!);
    component = undefined;
    expect(await abandoned).toBeNull();
  });

  it("says that there is nothing to import and offers to close", () => {
    entries.push(...csvService.parseCSVContent(file(row("1", "Won")), options));
    open(file(row("1", "Won")));
    expect(host.textContent).toContain("modals.import.nothing");
    expect(host.querySelector('[data-testid="import-cancel"]')!.textContent).toContain("modals.import.close");
  });

  it("leaves out a trade deleted while the dialog is open", () => {
    entries.push(...csvService.parseCSVContent(file(row("1", "Open")), options));
    open(file(row("1", "Lost")));
    entries.length = 0;
    pick("import-change-1", "replace");
    expect(host.textContent).toContain("modals.import.vanished");
    expect(confirm().disabled).toBe(true);
  });

  it("cuts a long list of unreadable rows", () => {
    open(file(row("0", "Won"), ...Array.from({ length: 60 }, (_, i) => `${i + 1},x,10:00:00,BTCUSDT,Long,Won,1`)));
    expect(host.querySelectorAll('[data-testid="import-unreadable"]')).toHaveLength(50);
    expect(host.textContent).toContain('modals.import.more:{"values":{"count":10,"shown":"10"}}');
  });

  it("keeps a money warning out of the line that is cut off", () => {
    entries.push(...csvService.parseCSVContent(file(row("1", "Open")), options));
    open(file(row("1", "Lost")));
    const warnings = [...host.querySelectorAll('[data-testid="import-warning"]')];
    expect(warnings.map((w) => w.textContent!.trim())).toEqual(["modals.import.noCloseDay", "modals.import.noResult"]);
    expect(warnings.every((w) => w.closest(".truncate") === null)).toBe(true);
  });

  it("lets rows be kept when nothing can be imported (FEAT-1079)", async () => {
    const answer = open(file(row("1", "WIN")));
    expect(confirm().disabled).toBe(false);
    confirm().click();
    expect(await answer).not.toBeNull();
  });
});

describe("BUG-1086 — cancel of a colliding import", () => {
  let host: HTMLDivElement;
  let component: ReturnType<typeof mount> | undefined;

  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"));
    entries.length = 0;
    localStorage.clear();
  });

  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    importReview.finish(null);
    host.remove();
  });

  const cancel = () => {
    host.querySelector<HTMLButtonElement>('[data-testid="import-cancel"]')!.click();
    flushSync();
  };
  const ask = (text: string) => {
    const answer = importReview.ask(text, options);
    component = mount(ImportReviewModal, { target: host });
    flushSync();
    return answer;
  };
  const choose = (testid: string, value: string) => {
    const select = host.querySelector<HTMLSelectElement>(`[data-testid="${testid}"]`)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
  };

  it("hands the rows to hold to the import", async () => {
    const split = (() => {
      const made = emptyChoices();
      made.conflicts.set("1", "all");
      return buildImportPlan(file(row("1", "Won"), row("1", "Lost")), [], made, options).writes[1].id;
    })();
    const answer = ask(file(row("1", "Won"), row("1", "Lost"), row(String(split), "Won")));
    choose("import-conflict-1", "all");
    cancel();
    const result = await answer;
    expect(result?.heldOnCancel?.map((r) => r.row).sort()).toEqual([2, 3, 4]);
  });

  it("stores nothing on an ordinary cancel", async () => {
    const answer = ask(file(row("1", "Won")));
    cancel();
    expect(await answer).toBeNull();
  });
});

describe("BUG-1086 — what a cancel does is said", () => {
  let host: HTMLDivElement;
  let component: ReturnType<typeof mount> | undefined;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"));
    entries.length = 0;
    localStorage.clear();
  });
  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    importReview.finish(null);
    host.remove();
  });
  const show = (text: string) => {
    void importReview.ask(text, options);
    component = mount(ImportReviewModal, { target: host });
    flushSync();
  };

  it("says a cancel stores nothing", () => {
    show(file(row("1", "Won"), row("2", "WIN")));
    expect(host.textContent).toContain("modals.import.cancelStoresNothing");
  });

  it("does not say so where the cancel holds the rows", () => {
    const made = emptyChoices();
    made.conflicts.set("1", "all");
    const split = buildImportPlan(file(row("1", "Won"), row("1", "Lost")), [], made, options).writes[1].id;
    show(file(row("1", "Won"), row("1", "Lost"), row(String(split), "Won")));
    const select = host.querySelector<HTMLSelectElement>('[data-testid="import-conflict-1"]')!;
    select.value = "all";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(host.textContent).toContain("modals.import.unresolvedNote");
    expect(host.textContent).not.toContain("modals.import.cancelStoresNothing");
  });
});
