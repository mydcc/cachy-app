import { describe, it, expect } from "vitest";
import {
  bitgetEntries,
  bitgetMonths,
  bitunixEntries,
  mirroredEntries,
  reviewedEntries,
  unmirrored,
} from "./check-exchange-changelog.mjs";

const anchor = `<a class="header-anchor" href="#x" aria-label="Permalink">\u200b</a>`;
const page = (body) => `<nav><h2>2020-01-01</h2></nav><main><h1>Change Log ${anchor}</h1>${body}</main>`;
const day = (date) => `<h2 id="_${date}" tabindex="-1">${date} ${anchor}</h2>`;
const title = (text) => `<h3 id="t" tabindex="-1">${text} ${anchor}</h3>`;

const mirror = "# Change Log\n\n## Cachy amendments (since crawl)\n\n## 2026-06-15\n\n### WebSocket Connection Limits\n\ntext\n";

describe("check-exchange-changelog: Bitunix", () => {
  it("names each entry of the vendor page by date and title", () => {
    const html = page(day("2026-10-27") + title("Get Kline &amp; more") + title("Second") + day("2026-10-08"));
    expect(bitunixEntries(html)).toEqual(["2026-10-27 Get Kline & more", "2026-10-27 Second", "2026-10-08"]);
  });

  it("reports only what the mirror does not hold", () => {
    const html = page(day("2026-10-15") + title("MARK_PRICE fix") + day("2026-06-15") + title("WebSocket Connection Limits"));
    expect(unmirrored(bitunixEntries(html), mirroredEntries(mirror))).toEqual(["2026-10-15 MARK_PRICE fix"]);
  });

  // A page that changed its markup must not pass for "nothing new".
  it.each([
    ["has no main part", "<div>gone</div>"],
    ["holds no dated entry", page("<p>Loading</p>")],
  ])("refuses a page that %s", (_case, html) => {
    expect(() => bitunixEntries(html)).toThrow(/change log|main part/i);
  });
});

describe("check-exchange-changelog: Bitget", () => {
  const h2 = (value) => `<h2 id="x">${value}<a href="#x" class="anchor"><svg></svg></a></h2>`;

  it("lists the month pages from the mirror's crawl on, per account family", () => {
    const nav = [
      "/docs/classic/changelog/2026-10",
      "/docs/classic/changelog/2026-08",
      "/docs/classic/changelog/2026-09",
      "/docs/classic/changelog/2026-10",
      "/docs/uta/changelog/2026-12",
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join("");
    expect(bitgetMonths(nav, "classic")).toEqual(["2026-09", "2026-10"]);
    expect(() => bitgetMonths("<a>gone</a>", "uta")).toThrow(/month page/i);
  });

  it("names each entry and reports those not reviewed", () => {
    const html = `<main>${h2("[October 16, 2026] Spot&#x27;s depth")}${h2("[October 1, 2026] Old")}</main>`;
    const live = bitgetEntries(html, "classic 2026-10");
    const reviewed = reviewedEntries("# comment\n\nclassic 2026-10 [October 1, 2026] Old\n");
    expect(unmirrored(live, reviewed)).toEqual(["classic 2026-10 [October 16, 2026] Spot's depth"]);
  });

  it("refuses a page without a main part", () => {
    expect(() => bitgetEntries("<div>gone</div>", "uta 2026-10")).toThrow(/main part/i);
  });
});
