/**
 * Names the entries of the Bitunix API change log that our mirror
 * (docs/bitunix-api/10_change_log.md) does not hold.
 *
 * Exit 0: none. Exit 1: the new entries are printed, one per line.
 * Exit 2: the page could not be read, which is not the same as "nothing new".
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PAGE = "https://www.bitunix.com/api-docs/futures/log/change_log.html";
const MIRROR = new URL("../docs/bitunix-api/10_change_log.md", import.meta.url);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const text = (html) =>
  html
    .replace(/<a class="header-anchor".*?<\/a>/gs, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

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

export function liveEntries(html) {
  const main = /<main[\s>].*?<\/main>/s.exec(html)?.[0] ?? "";
  const names = namesOf(
    [...main.matchAll(/<h([23])[^>]*>(.*?)<\/h\1>/gs)].map((m) => ({ level: Number(m[1]), value: text(m[2]) })),
  );
  if (names.length === 0) throw new Error("No dated entry found on the change log page; its layout may have changed.");
  return names;
}

export function mirroredEntries(markdown) {
  return namesOf(
    [...markdown.matchAll(/^(##|###) +(.+)$/gm)].map((m) => ({ level: m[1].length, value: m[2].trim() })),
  );
}

export const unmirrored = (live, mirrored) => live.filter((name) => !mirrored.includes(name));

async function main() {
  const response = await fetch(PAGE, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`The change log page answered HTTP ${response.status}.`);
  const fresh = unmirrored(liveEntries(await response.text()), mirroredEntries(readFileSync(MIRROR, "utf8")));
  for (const name of fresh) console.log(name);
  process.exitCode = fresh.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
