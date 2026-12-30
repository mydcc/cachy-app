import { describe, it, expect } from "vitest";
import { liveEntries, mirroredEntries, unmirrored } from "./check-bitunix-changelog.mjs";

const anchor = `<a class="header-anchor" href="#x" aria-label="Permalink">\u200b</a>`;
const page = (body) => `<nav><h2>2020-01-01</h2></nav><main><h1>Change Log ${anchor}</h1>${body}</main>`;
const day = (date) => `<h2 id="_${date}" tabindex="-1">${date} ${anchor}</h2>`;
const title = (text) => `<h3 id="t" tabindex="-1">${text} ${anchor}</h3>`;

const mirror = "# Change Log\n\n## Cachy amendments (since crawl)\n\n## 2026-06-15\n\n### WebSocket Connection Limits\n\ntext\n";

describe("check-bitunix-changelog", () => {
  it("names each entry of the vendor page by date and title", () => {
    const html = page(day("2026-10-27") + title("Get Kline &amp; more") + title("Second") + day("2026-10-08"));
    expect(liveEntries(html)).toEqual(["2026-10-27 Get Kline & more", "2026-10-27 Second", "2026-10-08"]);
  });

  it("reports only what the mirror does not hold", () => {
    const html = page(day("2026-10-15") + title("MARK_PRICE fix") + day("2026-06-15") + title("WebSocket Connection Limits"));
    expect(unmirrored(liveEntries(html), mirroredEntries(mirror))).toEqual(["2026-10-15 MARK_PRICE fix"]);
  });

  // A page that changed its markup must not pass for "nothing new".
  it.each([
    ["has no main part", "<div>gone</div>"],
    ["holds no dated entry", page("<p>Loading</p>")],
  ])("refuses a page that %s", (_case, html) => {
    expect(() => liveEntries(html)).toThrow(/change log/i);
  });
});
