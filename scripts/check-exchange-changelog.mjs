/**
 * Names the entries of an exchange's API change log that nobody has taken note
 * of yet: `node scripts/check-exchange-changelog.mjs bitunix|bitget`.
 *
 * Bitunix is compared with the headings of docs/bitunix-api/10_change_log.md.
 * Bitget's mirror is a filtered, rewritten selection, so it is compared with
 * docs/bitget-api/changelog-reviewed.txt instead.
 *
 * Exit 0: none. Exit 1: the new entries are printed, one per line.
 * Exit 2: a page could not be read, which is not the same as "nothing new".
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BITUNIX_PAGE = "https://www.bitunix.com/api-docs/futures/log/change_log.html";
const BITUNIX_MIRROR = new URL("../docs/bitunix-api/10_change_log.md", import.meta.url);
const BITGET_DOCS = "https://www.bitget.com/docs";
const BITGET_REVIEWED = new URL("../docs/bitget-api/changelog-reviewed.txt", import.meta.url);
/** The Bitget mirror was crawled on 2026-09-28; earlier months are in it. */
const BITGET_FIRST_MONTH = "2026-09";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const ENTITIES = { quot: '"', lt: "<", gt: ">", amp: "&", apos: "'", nbsp: " " };

/** Drops every tag, including an unterminated one, so no "<" survives. */
const stripTags = (html) =>
  html
    .split("<")
    .map((part, i) => (i === 0 ? part : part.includes(">") ? part.slice(part.indexOf(">") + 1) : ""))
    .join("");

const text = (html) =>
  stripTags(html)
    // What is left of a heading anchor.
    .replace(/\u200b/g, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
      if (name[0] !== "#") return ENTITIES[name] ?? whole;
      return String.fromCodePoint(Number(name[1] === "x" ? `0${name.slice(1)}` : name.slice(1)));
    })
    .replace(/\s+/g, " ")
    .trim();

function headingsOf(html, levels) {
  const main = /<main[\s>].*?<\/main>/s.exec(html)?.[0];
  if (main === undefined) throw new Error("A change log page has no main part; its layout may have changed.");
  return [...main.matchAll(new RegExp(`<h([${levels}])[^>]*>(.*?)</h\\1>`, "gs"))].map((m) => ({
    level: Number(m[1]),
    value: text(m[2]),
  }));
}

/** One name per title under a date; a date without a title stands for itself. */
function namesOf(headings) {
  const names = [];
  let date;
  let titled = true;
  const close = () => {
    if (date !== undefined && !titled) names.push(date);
  };
  for (const { level, value } of headings) {
    if (level === 2) {
      close();
      date = DATE.test(value) ? value : undefined;
      titled = false;
    } else if (date !== undefined) {
      names.push(`${date} ${value}`);
      titled = true;
    }
  }
  close();
  return names;
}

export function bitunixEntries(html) {
  const names = namesOf(headingsOf(html, "23"));
  if (names.length === 0) throw new Error("No dated entry found on the Bitunix change log page.");
  return names;
}

export function mirroredEntries(markdown) {
  return namesOf(
    [...markdown.matchAll(/^(##|###) +(.+)$/gm)].map((m) => ({ level: m[1].length, value: m[2].trim() })),
  );
}

/** The month pages a Bitget change log links to, oldest first. */
export function bitgetMonths(html, family) {
  const links = html.matchAll(new RegExp(`/docs/${family}/changelog/(\\d{4}-\\d{2})`, "g"));
  const months = [...new Set([...links].map((m) => m[1]))].filter((month) => month >= BITGET_FIRST_MONTH).sort();
  if (months.length === 0) throw new Error(`No month page found for the Bitget ${family} change log.`);
  return months;
}

export const bitgetEntries = (html, label) => headingsOf(html, "2").map(({ value }) => `${label} ${value}`);

export const reviewedEntries = (list) =>
  list
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

export const unmirrored = (live, known) => live.filter((name) => !known.includes(name));

async function page(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}.`);
  return response.text();
}

async function bitgetLive() {
  const live = [];
  for (const family of ["classic", "uta"]) {
    const index = await page(`${BITGET_DOCS}/${family}/changelog/${BITGET_FIRST_MONTH}`);
    for (const month of bitgetMonths(index, family)) {
      const html = month === BITGET_FIRST_MONTH ? index : await page(`${BITGET_DOCS}/${family}/changelog/${month}`);
      const entries = bitgetEntries(html, `${family} ${month}`);
      if (entries.length === 0) throw new Error(`No entry found for Bitget ${family} ${month}.`);
      live.push(...entries);
    }
  }
  // Announced changes. An empty preview page is a normal state.
  live.push(...bitgetEntries(await page(`${BITGET_DOCS}/uta/update-preview`), "uta preview"));
  return live;
}

const VENDORS = {
  bitunix: async () =>
    unmirrored(bitunixEntries(await page(BITUNIX_PAGE)), mirroredEntries(readFileSync(BITUNIX_MIRROR, "utf8"))),
  bitget: async () => unmirrored(await bitgetLive(), reviewedEntries(readFileSync(BITGET_REVIEWED, "utf8"))),
};

async function main(vendor) {
  if (!Object.hasOwn(VENDORS, vendor)) throw new Error(`Unknown exchange "${vendor}".`);
  const fresh = await VENDORS[vendor]();
  for (const name of fresh) console.log(name);
  process.exitCode = fresh.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
